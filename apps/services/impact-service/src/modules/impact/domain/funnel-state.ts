// PL-010 domain funnel state machine (tasks 2.1, 2.2, 2.4, 2.6). Pure: no I/O, no
// framework or ORM imports (NFR-002). One transition rule per Source_Event, each
// writing only its own tracked quantity and leaving every other quantity untouched
// (FR-003 to FR-010). Stale or out-of-order events are ignored, never applied
// (FR-012); literal eventId redelivery is the Inbox guard's outer concern.

export type FulfillmentModeCode = "NGO_SELF_PICKUP" | "DELIVERY_PARTNER";

export interface Quantity {
  /** Decimal as string; the domain never does floating-point arithmetic on it. */
  readonly amount: string;
  readonly unitCode: string;
}

export type CompletionOutcome =
  "PENDING" | "COMPLETED" | "UNRECONCILED" | "ENDED_WITHOUT_COMPLETION";

export type SourceEventType =
  | "DonationPublished"
  | "DonationReserved"
  | "FulfillmentPickedUp"
  | "FulfillmentDelivered"
  | "RecipientReceiptConfirmed"
  | "QuantityDiscrepancyReported"
  | "DonationCompleted"
  | "ReservationCancelled"
  | "ReservationExpired"
  | "DonationCancelled"
  | "DonationExpired";

/** One row per donation. Six tracked quantities, never merged (FR-003). */
export interface DonationFunnelState {
  readonly donationId: string;
  readonly donorOrganizationId: string;
  readonly ngoOrganizationId?: string;
  readonly deliveryOrganizationId?: string;
  /** From DonationReserved; correlates reservation-keyed fulfillment events. */
  readonly reservationId?: string;
  readonly fulfillmentMode?: FulfillmentModeCode;
  readonly categoryCode?: string;
  readonly localityLabel?: string;
  readonly approxGridCell?: string;
  readonly listedQuantity?: Quantity;
  readonly reservedQuantity?: Quantity;
  readonly handedOverQuantity?: Quantity;
  readonly partnerCollectedQuantity?: Quantity;
  readonly deliveredQuantity?: Quantity;
  readonly recipientConfirmedQuantity?: Quantity;
  readonly verifiedCompletedQuantity?: Quantity;
  readonly completionOutcome: CompletionOutcome;
  readonly publishedAtUtc?: string;
  readonly completedAtUtc?: string;
  readonly pendingDiscrepancy?: {
    readonly correctedQuantity: Quantity;
    readonly reasonCode: string;
  };
  /** Per-event-type version watermark (FR-012). Absent type = never applied. */
  readonly lastAppliedVersions: Readonly<
    Partial<Record<SourceEventType, number>>
  >;
}

/** Typed per-event payloads, validated by the consumer's Zod boundary before this
 * function runs. Only fields this service reads appear here. */
export type FunnelEvent = { readonly eventId: string } & (
  | {
      readonly type: "DonationPublished";
      readonly aggregateVersion: number;
      readonly payload: {
        readonly donationId: string;
        readonly donorOrganizationId: string;
        readonly quantity: Quantity;
        readonly categoryCode?: string;
        readonly localityLabel?: string;
        readonly approxGridCell?: string;
        readonly occurredAtUtc?: string;
      };
    }
  | {
      readonly type: "DonationReserved";
      readonly aggregateVersion: number;
      readonly payload: {
        readonly ngoOrganizationId: string;
        readonly fulfillmentMode: FulfillmentModeCode;
        readonly reservationId?: string;
      };
    }
  | {
      readonly type: "FulfillmentPickedUp";
      readonly aggregateVersion: number;
      readonly payload: {
        readonly quantity: Quantity;
        readonly fulfillmentMode?: FulfillmentModeCode;
        readonly deliveryOrganizationId?: string;
      };
    }
  | {
      readonly type: "FulfillmentDelivered";
      readonly aggregateVersion: number;
      readonly payload: { readonly quantity: Quantity };
    }
  | {
      readonly type: "RecipientReceiptConfirmed";
      readonly aggregateVersion: number;
      readonly payload: { readonly quantity: Quantity };
    }
  | {
      readonly type: "QuantityDiscrepancyReported";
      readonly aggregateVersion: number;
      readonly payload: {
        readonly correctedQuantity: Quantity;
        readonly reasonCode: string;
      };
    }
  | {
      readonly type: "DonationCompleted";
      readonly aggregateVersion: number;
      readonly payload: {
        /** PL-008's published contract carries the verified quantity directly. */
        readonly verifiedQuantity?: Quantity;
        readonly occurredAtUtc?: string;
      };
    }
  | {
      readonly type:
        | "ReservationCancelled"
        | "ReservationExpired"
        | "DonationCancelled"
        | "DonationExpired";
      readonly aggregateVersion: number;
      readonly payload: Record<string, never>;
    }
);

export type AuditSignal = "DISCREPANCY_ADJUSTMENT" | "UNRECONCILED_COMPLETION";

export type FunnelResult =
  | {
      readonly next: DonationFunnelState;
      readonly auditSignal?: AuditSignal;
      /** Set with a DISCREPANCY_ADJUSTMENT signal: the value the adjustment replaced. */
      readonly previousVerifiedQuantity?: Quantity;
      readonly discrepancyReasonCode?: string;
    }
  | "STALE_IGNORED";

const withVersion = (
  state: DonationFunnelState,
  event: FunnelEvent,
): Readonly<Partial<Record<SourceEventType, number>>> => ({
  ...state.lastAppliedVersions,
  [event.type]: event.aggregateVersion,
});

/**
 * Pure transition function. Returns "STALE_IGNORED" when the event's version is not
 * newer than the stored watermark for its type; never throws on legitimate
 * re-ordering. The first event for a donation must be DonationPublished; any other
 * event without existing state is ignored as out-of-order (it will be redelivered
 * after the publishing event arrives, or dead-lettered by the caller's retry policy).
 */
export function applyFunnelEvent(
  state: DonationFunnelState | undefined,
  event: FunnelEvent,
): FunnelResult {
  if (state === undefined) {
    if (event.type !== "DonationPublished") return "STALE_IGNORED";
    const payload = event.payload;
    return {
      next: {
        donationId: payload.donationId,
        donorOrganizationId: payload.donorOrganizationId,
        ...(payload.categoryCode !== undefined && {
          categoryCode: payload.categoryCode,
        }),
        ...(payload.localityLabel !== undefined && {
          localityLabel: payload.localityLabel,
        }),
        ...(payload.approxGridCell !== undefined && {
          approxGridCell: payload.approxGridCell,
        }),
        listedQuantity: payload.quantity,
        ...(payload.occurredAtUtc !== undefined && {
          publishedAtUtc: payload.occurredAtUtc,
        }),
        completionOutcome: "PENDING",
        lastAppliedVersions: { [event.type]: event.aggregateVersion },
      },
    };
  }
  const applied = state.lastAppliedVersions[event.type];
  if (applied !== undefined && event.aggregateVersion <= applied) {
    return "STALE_IGNORED";
  }
  const versions = withVersion(state, event);
  switch (event.type) {
    case "DonationPublished":
      // Replayed publication with a newer version refreshes only its own fields.
      return {
        next: {
          ...state,
          listedQuantity: event.payload.quantity,
          lastAppliedVersions: versions,
        },
      };
    case "DonationReserved":
      return {
        next: {
          ...state,
          ngoOrganizationId: event.payload.ngoOrganizationId,
          fulfillmentMode: event.payload.fulfillmentMode,
          ...(event.payload.reservationId !== undefined && {
            reservationId: event.payload.reservationId,
          }),
          // Reservation claims the whole donation, so Reserved = Listed
          // (business-rules.md; the event carries no quantity of its own).
          ...(state.listedQuantity !== undefined && {
            reservedQuantity: state.listedQuantity,
          }),
          lastAppliedVersions: versions,
        },
      };
    case "FulfillmentPickedUp": {
      const mode = event.payload.fulfillmentMode ?? state.fulfillmentMode;
      if (mode === undefined) return "STALE_IGNORED";
      return {
        next: {
          ...state,
          ...(event.payload.deliveryOrganizationId !== undefined && {
            deliveryOrganizationId: event.payload.deliveryOrganizationId,
          }),
          ...(mode === "NGO_SELF_PICKUP"
            ? { handedOverQuantity: event.payload.quantity }
            : { partnerCollectedQuantity: event.payload.quantity }),
          lastAppliedVersions: versions,
        },
      };
    }
    case "FulfillmentDelivered":
      // Delivery confirmation alone is never impact (business-rules.md).
      return {
        next: {
          ...state,
          deliveredQuantity: event.payload.quantity,
          lastAppliedVersions: versions,
        },
      };
    case "RecipientReceiptConfirmed":
      return {
        next: {
          ...state,
          recipientConfirmedQuantity: event.payload.quantity,
          lastAppliedVersions: versions,
        },
      };
    case "QuantityDiscrepancyReported": {
      if (state.verifiedCompletedQuantity !== undefined) {
        return {
          next: {
            ...state,
            verifiedCompletedQuantity: event.payload.correctedQuantity,
            lastAppliedVersions: versions,
          },
          auditSignal: "DISCREPANCY_ADJUSTMENT",
          previousVerifiedQuantity: state.verifiedCompletedQuantity,
          discrepancyReasonCode: event.payload.reasonCode,
        };
      }
      return {
        next: {
          ...state,
          pendingDiscrepancy: {
            correctedQuantity: event.payload.correctedQuantity,
            reasonCode: event.payload.reasonCode,
          },
          lastAppliedVersions: versions,
        },
      };
    }
    case "DonationCompleted": {
      const base =
        event.payload.verifiedQuantity ?? state.recipientConfirmedQuantity;
      if (base === undefined) {
        // Completion without any confirmed receipt: never counted as impact.
        return {
          next: {
            ...state,
            completionOutcome: "UNRECONCILED",
            ...(event.payload.occurredAtUtc !== undefined && {
              completedAtUtc: event.payload.occurredAtUtc,
            }),
            lastAppliedVersions: versions,
          },
          auditSignal: "UNRECONCILED_COMPLETION",
        };
      }
      const { pendingDiscrepancy: pending, ...rest } = state;
      const next: DonationFunnelState = {
        ...rest,
        verifiedCompletedQuantity: pending?.correctedQuantity ?? base,
        completionOutcome: "COMPLETED",
        ...(event.payload.occurredAtUtc !== undefined && {
          completedAtUtc: event.payload.occurredAtUtc,
        }),
        lastAppliedVersions: versions,
      };
      if (pending !== undefined) {
        return {
          next,
          auditSignal: "DISCREPANCY_ADJUSTMENT",
          previousVerifiedQuantity: base,
          discrepancyReasonCode: pending.reasonCode,
        };
      }
      return { next };
    }
    case "ReservationCancelled":
    case "ReservationExpired":
    case "DonationCancelled":
    case "DonationExpired":
      if (state.completionOutcome === "COMPLETED") {
        return { next: { ...state, lastAppliedVersions: versions } };
      }
      return {
        next: {
          ...state,
          completionOutcome: "ENDED_WITHOUT_COMPLETION",
          lastAppliedVersions: versions,
        },
      };
  }
}
