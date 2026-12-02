/**
 * Reservation status machine (pure, no I/O, no framework or ORM imports).
 *
 * This function is the Lifecycle table of PL-007 requirements.md expressed once.
 * Any (status, action, mode) combination not listed there yields an
 * InvalidTransition value, which callers map to the stable error code
 * INVALID_STATE_TRANSITION. It never throws.
 */

export const RESERVATION_STATUSES = [
  "RESERVED",
  "ACCEPTED",
  "REJECTED",
  "EXPIRED",
  "CANCELLED",
  "NO_SHOW",
] as const;
export type ReservationStatus = (typeof RESERVATION_STATUSES)[number];

export const RESERVATION_ACTIONS = [
  "create",
  "acceptDeliveryMode",
  "donorApprove",
  "donorDeny",
  "rejectByDonation",
  "cancel",
  "expire",
  "recordNoShow",
] as const;
export type ReservationAction = (typeof RESERVATION_ACTIONS)[number];

export const FULFILLMENT_MODES = [
  "NGO_SELF_PICKUP",
  "DELIVERY_PARTNER",
] as const;
export type FulfillmentMode = (typeof FULFILLMENT_MODES)[number];

/** Statuses in the Active_Status_Set (at most one per donation). */
export const ACTIVE_RESERVATION_STATUSES: readonly ReservationStatus[] = [
  "RESERVED",
  "ACCEPTED",
];

export type InvalidTransitionReason =
  | "ILLEGAL_FROM_STATUS"
  | "MODE_MISMATCH"
  | "MODE_REQUIRED"
  | "CREATE_REQUIRES_NO_CURRENT_STATUS";

export interface InvalidTransition {
  readonly kind: "INVALID_TRANSITION";
  readonly code: "INVALID_STATE_TRANSITION";
  readonly reason: InvalidTransitionReason;
  readonly current: ReservationStatus | null;
  readonly action: ReservationAction;
  readonly fulfillmentMode: FulfillmentMode | undefined;
}

export function isInvalidTransition(
  value: ReservationStatus | InvalidTransition,
): value is InvalidTransition {
  return typeof value === "object";
}

function invalid(
  reason: InvalidTransitionReason,
  current: ReservationStatus | null,
  action: ReservationAction,
  fulfillmentMode: FulfillmentMode | undefined,
): InvalidTransition {
  return {
    kind: "INVALID_TRANSITION",
    code: "INVALID_STATE_TRANSITION",
    reason,
    current,
    action,
    fulfillmentMode,
  };
}

/** Mode-gated acceptance: RESERVED -> ACCEPTED only in the required mode (FR-030, FR-031, FR-034). */
function acceptIn(
  required: FulfillmentMode,
  current: ReservationStatus | null,
  action: ReservationAction,
  mode: FulfillmentMode | undefined,
  target: ReservationStatus,
): ReservationStatus | InvalidTransition {
  if (current !== "RESERVED")
    return invalid("ILLEGAL_FROM_STATUS", current, action, mode);
  if (mode === undefined)
    return invalid("MODE_REQUIRED", current, action, mode);
  if (mode !== required) return invalid("MODE_MISMATCH", current, action, mode);
  return target;
}

export function nextReservationStatus(
  current: ReservationStatus | null,
  action: ReservationAction,
  fulfillmentMode?: FulfillmentMode,
): ReservationStatus | InvalidTransition {
  switch (action) {
    case "create":
      // (none) -> RESERVED
      return current === null
        ? "RESERVED"
        : invalid(
            "CREATE_REQUIRES_NO_CURRENT_STATUS",
            current,
            action,
            fulfillmentMode,
          );

    case "acceptDeliveryMode":
      // RESERVED -> ACCEPTED, DELIVERY_PARTNER only (FR-030)
      return acceptIn(
        "DELIVERY_PARTNER",
        current,
        action,
        fulfillmentMode,
        "ACCEPTED",
      );

    case "donorApprove":
      // RESERVED -> ACCEPTED, NGO_SELF_PICKUP only (FR-031, FR-032)
      return acceptIn(
        "NGO_SELF_PICKUP",
        current,
        action,
        fulfillmentMode,
        "ACCEPTED",
      );

    case "donorDeny":
      // RESERVED -> CANCELLED, NGO_SELF_PICKUP only (FR-033)
      return acceptIn(
        "NGO_SELF_PICKUP",
        current,
        action,
        fulfillmentMode,
        "CANCELLED",
      );

    case "rejectByDonation":
      // RESERVED -> REJECTED, compensation (FR-005); mode independent
      return current === "RESERVED"
        ? "REJECTED"
        : invalid("ILLEGAL_FROM_STATUS", current, action, fulfillmentMode);

    case "cancel":
      // RESERVED | ACCEPTED -> CANCELLED (FR-040, FR-041, FR-042); mode independent
      return current === "RESERVED" || current === "ACCEPTED"
        ? "CANCELLED"
        : invalid("ILLEGAL_FROM_STATUS", current, action, fulfillmentMode);

    case "expire":
      // RESERVED | ACCEPTED -> EXPIRED (FR-050); mode independent
      return current === "RESERVED" || current === "ACCEPTED"
        ? "EXPIRED"
        : invalid("ILLEGAL_FROM_STATUS", current, action, fulfillmentMode);

    case "recordNoShow":
      // ACCEPTED -> NO_SHOW (FR-060); mode independent
      return current === "ACCEPTED"
        ? "NO_SHOW"
        : invalid("ILLEGAL_FROM_STATUS", current, action, fulfillmentMode);

    default: {
      // Unknown action at runtime (untyped caller): fail closed, never throw.
      const unknownAction: never = action;
      return invalid(
        "ILLEGAL_FROM_STATUS",
        current,
        unknownAction,
        fulfillmentMode,
      );
    }
  }
}
