import { AppError } from "@pantryloop/backend-common";

export const pickupNotAuthorized = (): AppError =>
  new AppError(403, "PICKUP_NOT_AUTHORIZED", "Pickup has not been authorized.");
export const assignmentConflict = (): AppError =>
  new AppError(409, "ASSIGNMENT_CONFLICT", "The task assignment has changed.");
export const discrepancyReasonRequired = (): AppError =>
  new AppError(
    422,
    "DISCREPANCY_REASON_REQUIRED",
    "A reconciliation reason is required.",
  );
export const otpInvalid = (): AppError =>
  new AppError(422, "OTP_INVALID", "The one-time code is invalid.");
export const otpExpired = (): AppError =>
  new AppError(422, "OTP_EXPIRED", "The one-time code has expired.");
export const otpAttemptsExceeded = (): AppError =>
  new AppError(
    429,
    "OTP_ATTEMPTS_EXCEEDED",
    "The one-time code attempt limit was reached.",
  );
export const accessGrantInvalid = (): AppError =>
  new AppError(
    403,
    "ACCESS_GRANT_INVALID",
    "Address access is not authorized.",
  );
export const fulfillmentOnHold = (): AppError =>
  new AppError(403, "FULFILLMENT_ON_HOLD", "The fulfillment is on hold.");
export const quantityOutOfRange = (): AppError =>
  new AppError(
    400,
    "VALIDATION_FAILED",
    "The declared quantity is out of range.",
    { reasonCode: "QUANTITY_OUT_OF_RANGE" },
  );
export const invalidStateTransition = (): AppError =>
  new AppError(
    409,
    "INVALID_STATE_TRANSITION",
    "The requested status change is not allowed.",
  );
export const policyNotConfigured = (): AppError =>
  new AppError(
    503,
    "POLICY_NOT_CONFIGURED",
    "A required policy value is not configured.",
  );
export const upstreamUnavailable = (): AppError =>
  new AppError(
    503,
    "UPSTREAM_UNAVAILABLE",
    "A required dependency is temporarily unavailable.",
  );
export const idempotencyKeyRequired = (): AppError =>
  new AppError(
    400,
    "IDEMPOTENCY_KEY_REQUIRED",
    "The Idempotency-Key header is required.",
  );
export const idempotencyKeyReused = (): AppError =>
  new AppError(
    422,
    "IDEMPOTENCY_KEY_REUSED",
    "The Idempotency-Key was already used with a different request.",
  );
