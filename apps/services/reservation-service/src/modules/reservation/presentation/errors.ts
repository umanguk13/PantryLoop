import { AppError } from "@pantryloop/backend-common";

/**
 * PL-007 error factories (requirements FS-007 to FS-014, FS-019). Codes and statuses are the stable values of the
 * failure scenarios table. Messages are fixed and safe: they never carry a submitted value, an address or a
 * contact. Generic cases (UNAUTHENTICATED, TOKEN_EXPIRED, FORBIDDEN, NOT_FOUND, VALIDATION_FAILED) reuse the
 * factories in `libs/backend/common`.
 */

/** FS-009. Another Active_Reservation won the race for the donation. */
export const donationAlreadyReserved = (): AppError =>
  new AppError(
    409,
    "DONATION_ALREADY_RESERVED",
    "The donation already has an active reservation.",
  );

/** FS-010. The donation is not in a reservable state. */
export const donationNotReservable = (): AppError =>
  new AppError(
    409,
    "DONATION_NOT_RESERVABLE",
    "The donation cannot be reserved.",
  );

/**
 * FS-011. A mandatory eligibility check failed. `reasonCodes` are stable check codes, never submitted values.
 */
export const notEligible = (reasonCodes: readonly string[] = []): AppError =>
  new AppError(
    422,
    "NOT_ELIGIBLE",
    "The organization is not eligible for this donation.",
    reasonCodes.length === 0
      ? undefined
      : { reasonCode: reasonCodes[0], reasonCodes: [...reasonCodes] },
  );

/** FS-012. Illegal status transition or a lost transition race. */
export const invalidStateTransition = (): AppError =>
  new AppError(
    409,
    "INVALID_STATE_TRANSITION",
    "The requested status change is not allowed.",
  );

/** FS-013. A required policy value has not been configured. */
export const policyNotConfigured = (): AppError =>
  new AppError(
    503,
    "POLICY_NOT_CONFIGURED",
    "A required policy value is not configured.",
  );

/** FS-014 and FS-019. A dependency or the database is unavailable. Fails closed. */
export const upstreamUnavailable = (): AppError =>
  new AppError(
    503,
    "UPSTREAM_UNAVAILABLE",
    "A required dependency is temporarily unavailable.",
  );

/** FS-007. The reserve request has no Idempotency-Key. */
export const idempotencyKeyRequired = (): AppError =>
  new AppError(
    400,
    "IDEMPOTENCY_KEY_REQUIRED",
    "The Idempotency-Key header is required.",
  );

/** FS-008. The Idempotency-Key was reused with a different payload. */
export const idempotencyKeyReused = (): AppError =>
  new AppError(
    422,
    "IDEMPOTENCY_KEY_REUSED",
    "The Idempotency-Key was already used with a different request.",
  );
