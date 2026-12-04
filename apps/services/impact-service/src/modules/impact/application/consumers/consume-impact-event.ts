// Shared consumption path of every implemented impact consumer (tasks 5.3, 5.6, 5.7,
// and the correlatable parts of 5.5; task 5.8 rollup wiring). One transaction per
// event through the Inbox guard: schema validation happens before the transaction, a
// schema-invalid payload is non-retryable and dead-letters (EVT-005, FS-012), and a
// thrown transient error is retried by the messaging layer with no partial state left
// behind (Property 1).
//
// BLOCKED (tasks 5.4 and the uncorrelatable part of 5.5): `FulfillmentPickedUp`,
// `FulfillmentDelivered` and `QuantityDiscrepancyReported` carry only `fulfillmentId`
// with no donationId/reservationId, so they are acknowledged without effect and
// WITHOUT an Inbox record, so a future approved contract revision can replay them.
import { validateEventPayload } from "@pantryloop/contracts";
import type { EventEnvelope } from "@pantryloop/contracts";
import { z } from "zod";
import { applyFunnelEvent } from "../../domain/funnel-state.ts";
import type {
  DonationFunnelState,
  FunnelEvent,
} from "../../domain/funnel-state.ts";
import {
  rollupDeltasForTransition,
  type QuantityStage,
} from "../../domain/aggregate.ts";
import { bucketByTime } from "../../domain/time-bucket.ts";
import { writeAuditEvent } from "../../infrastructure/audit/audit-writer.ts";
import { withInboxGuard } from "../../infrastructure/messaging/inbox-guard.ts";
import type { ImpactTx } from "../../infrastructure/prisma/client.ts";
import type { PrismaClient } from "../../infrastructure/prisma/generated/client.ts";
import { DashboardAggregateDailyRepository } from "../../infrastructure/prisma/dashboard-aggregate-daily.repository.ts";
import type { RollupDeltas } from "../../infrastructure/prisma/dashboard-aggregate-daily.repository.ts";
import { DonationImpactStateRepository } from "../../infrastructure/prisma/donation-impact-state.repository.ts";
import { QuantityDiscrepancyAdjustmentRepository } from "../../infrastructure/prisma/quantity-discrepancy-adjustment.repository.ts";

export const EVENT_CONSUMER_ACTOR = "system:impact-event-consumer";

/** Thrown for payloads that can never become valid; dead-letters without retry. */
export class NonRetryableEventError extends Error {}
export class EventSchemaInvalidError extends NonRetryableEventError {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super("Event payload failed schema validation.");
    this.name = "EventSchemaInvalidError";
    this.issues = issues;
  }
}

export type ConsumeOutcome =
  | "APPLIED"
  | "ALREADY_PROCESSED"
  | "STALE_IGNORED"
  | "BLOCKED_UNCORRELATED"
  | "IGNORED";

const mode = z.enum(["NGO_SELF_PICKUP", "DELIVERY_PARTNER"]);
const decimal = z.string().regex(/^\d+(\.\d+)?$/);
const version = z.number().int().min(0);

/** Zod boundary per event type, applied after JSON Schema validation. */
const PARSERS = {
  DonationPublished: z.object({
    donationId: z.uuid(),
    donorOrganizationId: z.uuid(),
    aggregateVersion: version,
    categoryCode: z.string().min(1),
    originalQuantity: decimal,
    originalUnitCode: z.string().min(1),
  }),
  DonationReserved: z.object({
    reservationId: z.uuid(),
    donationId: z.uuid(),
    ngoOrganizationId: z.uuid(),
    fulfillmentMode: mode,
    aggregateVersion: version,
  }),
  RecipientReceiptConfirmed: z.object({
    reservationId: z.uuid(),
    recipientReceivedQuantity: decimal,
    unitCode: z.string().min(1),
    aggregateVersion: version,
  }),
  DonationCompleted: z.object({
    donationId: z.uuid(),
    reservationId: z.uuid(),
    verifiedQuantity: decimal,
    unitCode: z.string().min(1),
    aggregateVersion: version,
  }),
  ReservationCancelled: z.object({
    donationId: z.uuid(),
    aggregateVersion: version,
  }),
  ReservationExpired: z.object({
    donationId: z.uuid(),
    aggregateVersion: version,
  }),
  DonationCancelled: z.object({
    donationId: z.uuid(),
    aggregateVersion: version,
  }),
  DonationExpired: z.object({
    donationId: z.uuid(),
    aggregateVersion: version,
  }),
  OrganizationSuspended: z.object({ organizationId: z.uuid() }),
  OrganizationReactivated: z.object({ organizationId: z.uuid() }),
} as const;

export type ConsumedEventType = keyof typeof PARSERS;

/** Tasks 5.4 / 5.5 (blocked part): no donation or reservation correlation exists. */
export const BLOCKED_UNCORRELATED_EVENT_TYPES = [
  "FulfillmentPickedUp",
  "FulfillmentDelivered",
  "QuantityDiscrepancyReported",
] as const;

export const isConsumedEventType = (type: string): type is ConsumedEventType =>
  type in PARSERS;

type QuantityDeltaField = Exclude<keyof RollupDeltas, "completedDonationCount">;

const STAGE_FIELD: Record<QuantityStage, QuantityDeltaField> = {
  listed: "listedQuantitySum",
  reserved: "reservedQuantitySum",
  handedOver: "handedOverQuantitySum",
  partnerCollected: "partnerCollectedQuantitySum",
  delivered: "deliveredQuantitySum",
  recipientConfirmed: "recipientConfirmedQuantitySum",
  verifiedCompleted: "verifiedCompletedQuantitySum",
};

function parse<T extends ConsumedEventType>(
  type: T,
  envelope: EventEnvelope,
): z.output<(typeof PARSERS)[T]> {
  const schemaCheck = validateEventPayload(type, 1, envelope.payload);
  if (!schemaCheck.valid) {
    throw new EventSchemaInvalidError(
      schemaCheck.errors?.map((issue) => String(issue)) ?? ["schema-invalid"],
    );
  }
  const parsed = PARSERS[type].safeParse(envelope.payload);
  if (!parsed.success) {
    throw new EventSchemaInvalidError(
      parsed.error.issues.map((issue) => issue.path.join(".")),
    );
  }
  return parsed.data as z.output<(typeof PARSERS)[T]>;
}

export interface ConsumeDeps {
  readonly client: PrismaClient;
  readonly consumer: string;
}

/**
 * Applies one source event to the funnel projection, the daily rollup and the audit
 * trail in a single transaction. Returns the outcome; throws on transient failure.
 */
export async function consumeImpactEvent(
  deps: ConsumeDeps,
  envelope: EventEnvelope,
  correlationId: string,
): Promise<ConsumeOutcome> {
  const type = envelope.eventType;
  if ((BLOCKED_UNCORRELATED_EVENT_TYPES as readonly string[]).includes(type)) {
    return "BLOCKED_UNCORRELATED";
  }
  if (!isConsumedEventType(type)) return "IGNORED";

  // Inbox-only acknowledgement (task 5.7): no projection change.
  if (type === "OrganizationSuspended" || type === "OrganizationReactivated") {
    parse(type, envelope);
    const outcome = await withInboxGuard(
      deps.client,
      envelope.eventId,
      deps.consumer,
      async () => "APPLIED" as const,
    );
    return outcome === "ALREADY_PROCESSED" ? "ALREADY_PROCESSED" : "APPLIED";
  }

  const mapped = toFunnelEvent(type, envelope);
  const outcome = await withInboxGuard(
    deps.client,
    envelope.eventId,
    deps.consumer,
    async (tx) => applyWithinTransaction(tx, envelope, correlationId, mapped),
  );
  return outcome === "ALREADY_PROCESSED" ? "ALREADY_PROCESSED" : outcome;
}

interface MappedEvent {
  readonly funnelEvent: FunnelEvent;
  /** Exactly one of the two correlation keys. */
  readonly donationId?: string;
  readonly reservationId?: string;
}

function toFunnelEvent(
  type: Exclude<
    ConsumedEventType,
    "OrganizationSuspended" | "OrganizationReactivated"
  >,
  envelope: EventEnvelope,
): MappedEvent {
  const eventId = envelope.eventId;
  switch (type) {
    case "DonationPublished": {
      const payload = parse(type, envelope);
      return {
        donationId: payload.donationId,
        funnelEvent: {
          type,
          eventId,
          aggregateVersion: payload.aggregateVersion,
          payload: {
            donationId: payload.donationId,
            donorOrganizationId: payload.donorOrganizationId,
            quantity: {
              amount: payload.originalQuantity,
              unitCode: payload.originalUnitCode,
            },
            categoryCode: payload.categoryCode,
            // DonationPublished exposes no public-location field yet, so the
            // geography bucket stays UNKNOWN (never inferred from an address).
            occurredAtUtc: envelope.occurredAt,
          },
        },
      };
    }
    case "DonationReserved": {
      const payload = parse(type, envelope);
      return {
        donationId: payload.donationId,
        funnelEvent: {
          type,
          eventId,
          aggregateVersion: payload.aggregateVersion,
          payload: {
            ngoOrganizationId: payload.ngoOrganizationId,
            fulfillmentMode: payload.fulfillmentMode,
            reservationId: payload.reservationId,
          },
        },
      };
    }
    case "RecipientReceiptConfirmed": {
      const payload = parse(type, envelope);
      return {
        reservationId: payload.reservationId,
        funnelEvent: {
          type,
          eventId,
          aggregateVersion: payload.aggregateVersion,
          payload: {
            quantity: {
              amount: payload.recipientReceivedQuantity,
              unitCode: payload.unitCode,
            },
          },
        },
      };
    }
    case "DonationCompleted": {
      const payload = parse(type, envelope);
      return {
        donationId: payload.donationId,
        funnelEvent: {
          type,
          eventId,
          aggregateVersion: payload.aggregateVersion,
          payload: {
            verifiedQuantity: {
              amount: payload.verifiedQuantity,
              unitCode: payload.unitCode,
            },
            occurredAtUtc: envelope.occurredAt,
          },
        },
      };
    }
    case "ReservationCancelled":
    case "ReservationExpired":
    case "DonationCancelled":
    case "DonationExpired": {
      const payload = parse(type, envelope);
      return {
        donationId: payload.donationId,
        funnelEvent: {
          type,
          eventId,
          aggregateVersion: payload.aggregateVersion,
          payload: {},
        },
      };
    }
  }
}

async function applyWithinTransaction(
  tx: ImpactTx,
  envelope: EventEnvelope,
  correlationId: string,
  mapped: MappedEvent,
): Promise<"APPLIED" | "STALE_IGNORED"> {
  const states = new DonationImpactStateRepository(tx);
  let previous: DonationFunnelState | undefined;
  if (mapped.donationId !== undefined) {
    await states.lockDonation(mapped.donationId);
    previous = await states.findByDonationId(mapped.donationId);
  } else if (mapped.reservationId !== undefined) {
    previous = await states.findByReservationId(mapped.reservationId);
    if (previous !== undefined) await states.lockDonation(previous.donationId);
  }
  if (
    previous === undefined &&
    mapped.funnelEvent.type !== "DonationPublished"
  ) {
    // Out of order: the publishing event has not arrived. Retry, then DLQ.
    throw new Error("The donation projection does not exist yet.");
  }
  const result = applyFunnelEvent(previous, mapped.funnelEvent);
  if (result === "STALE_IGNORED") return "STALE_IGNORED";
  const next = result.next;
  await states.upsertFromEvent(next);

  // Task 5.8: the daily rollup changes in the same transaction as the state.
  const { deltas, completedDelta } = rollupDeltasForTransition(previous, next);
  if (deltas.length > 0 || completedDelta !== 0) {
    const rollups = new DashboardAggregateDailyRepository(tx);
    const timeBucket = bucketByTime(envelope.occurredAt, "day", "Asia/Kolkata");
    const organizations: (string | null)[] = [next.donorOrganizationId];
    if (next.ngoOrganizationId !== undefined) {
      organizations.push(next.ngoOrganizationId);
    }
    if (next.deliveryOrganizationId !== undefined) {
      organizations.push(next.deliveryOrganizationId);
    }
    organizations.push(null); // Platform-wide row.
    const countUnit =
      next.verifiedCompletedQuantity?.unitCode ?? deltas[0]?.unitCode ?? null;
    for (const organizationId of organizations) {
      const key = (unitCode: string | null) => ({
        organizationId,
        timeBucket,
        unitCode,
        fulfillmentMode: next.fulfillmentMode ?? null,
        localityLabel: next.localityLabel ?? null,
        categoryCode: next.categoryCode ?? null,
      });
      const byUnit = new Map<string, { [K in QuantityDeltaField]?: string }>();
      for (const delta of deltas) {
        const entry = byUnit.get(delta.unitCode) ?? {};
        entry[STAGE_FIELD[delta.stage]] = delta.delta;
        byUnit.set(delta.unitCode, entry);
      }
      for (const [unitCode, entry] of byUnit) {
        await rollups.upsertRollupDelta(key(unitCode), {
          ...entry,
          ...(completedDelta !== 0 && unitCode === countUnit
            ? { completedDonationCount: completedDelta }
            : {}),
        });
      }
      if (byUnit.size === 0 && completedDelta !== 0) {
        await rollups.upsertRollupDelta(key(countUnit), {
          completedDonationCount: completedDelta,
        });
      }
    }
  }

  if (result.auditSignal === "DISCREPANCY_ADJUSTMENT") {
    const adjusted = next.verifiedCompletedQuantity;
    const before = result.previousVerifiedQuantity;
    if (adjusted !== undefined && before !== undefined) {
      await new QuantityDiscrepancyAdjustmentRepository(tx).append({
        donationId: next.donationId,
        previousQuantity: before,
        newQuantity: adjusted,
        reasonCode: result.discrepancyReasonCode ?? "UNSPECIFIED",
        sourceEventId: envelope.eventId,
      });
      await writeAuditEvent(tx, {
        actor: EVENT_CONSUMER_ACTOR,
        outcome: "SUCCESS",
        correlationId,
        entry: {
          action: "DISCREPANCY_ADJUSTMENT",
          resource: "donation-impact",
          metadata: {
            donationId: next.donationId,
            reasonCode: result.discrepancyReasonCode ?? "UNSPECIFIED",
            sourceEventId: envelope.eventId,
          },
        },
      });
    }
  }
  if (result.auditSignal === "UNRECONCILED_COMPLETION") {
    await writeAuditEvent(tx, {
      actor: EVENT_CONSUMER_ACTOR,
      outcome: "SUCCESS",
      correlationId,
      entry: {
        action: "UNRECONCILED_COMPLETION",
        resource: "donation-impact",
        metadata: {
          donationId: next.donationId,
          sourceEventId: envelope.eventId,
        },
      },
    });
  }
  return "APPLIED";
}
