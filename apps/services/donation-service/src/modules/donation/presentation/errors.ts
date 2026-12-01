import {
  AppError,
  organizationSuspended as commonOrganizationSuspended,
} from "@pantryloop/backend-common";

/**
 * PL-004 error factories (requirements.md failure scenarios FS-005 to FS-021).
 * Messages are fixed and safe. Factories never accept submitted values, so a
 * response cannot echo them. `details` carries only non-private metadata.
 * Codes shared across services (UNAUTHENTICATED, TOKEN_EXPIRED, FORBIDDEN,
 * NOT_FOUND, VALIDATION_FAILED, PAYLOAD_TOO_LARGE, RATE_LIMITED) come from
 * `@pantryloop/backend-common`.
 */

/** FS-011 */
export const versionConflict = (currentVersion?: number): AppError =>
  new AppError(
    409,
    "VERSION_CONFLICT",
    "The donation was changed by someone else. Reload and try again.",
    currentVersion === undefined ? undefined : { currentVersion },
  );

/** FS-012 */
export const invalidStateTransition = (): AppError =>
  new AppError(
    409,
    "INVALID_STATE_TRANSITION",
    "The donation cannot move to that status from its current status.",
  );

/** FS-013 */
export const editLockedByReservation = (): AppError =>
  new AppError(
    409,
    "EDIT_LOCKED_BY_RESERVATION",
    "The donation cannot be edited while a reservation is active.",
  );

/** FS-014 */
export const donationNotEditable = (): AppError =>
  new AppError(
    409,
    "DONATION_NOT_EDITABLE",
    "The donation is closed and cannot be edited.",
  );

/** FS-015 */
export const donationIncomplete = (
  missingFields?: readonly string[],
): AppError =>
  new AppError(
    422,
    "DONATION_INCOMPLETE",
    "Required donation fields are missing.",
    missingFields === undefined
      ? undefined
      : { missingFields: [...missingFields] },
  );

/** FS-016 */
export const publicLabelContainsPrivateData = (): AppError =>
  new AppError(
    422,
    "PUBLIC_LABEL_CONTAINS_PRIVATE_DATA",
    "The public label must not contain a private address.",
  );

/** FS-017 */
export const imageRejected = (): AppError =>
  new AppError(
    422,
    "IMAGE_REJECTED",
    "The image was rejected. Check its type and size.",
  );

/** FS-006 */
export const organizationNotVerified = (): AppError =>
  new AppError(
    403,
    "ORGANIZATION_NOT_VERIFIED",
    "The organization is not verified for this action.",
  );

/** FS-005. Single definition lives in backend-common; re-exposed here. */
export const organizationSuspended = (): AppError =>
  commonOrganizationSuspended("The organization is suspended.");

/** FS-007 */
export const organizationTypeNotAllowed = (): AppError =>
  new AppError(
    422,
    "ORGANIZATION_TYPE_NOT_ALLOWED",
    "Only donor organizations can use this feature.",
  );

/** FS-019 */
export const policyNotConfigured = (): AppError =>
  new AppError(
    503,
    "POLICY_NOT_CONFIGURED",
    "A required policy value is not configured.",
  );

/** FS-009 */
export const idempotencyKeyRequired = (): AppError =>
  new AppError(
    400,
    "IDEMPOTENCY_KEY_REQUIRED",
    "The Idempotency-Key header is required.",
  );

/** FS-010 */
export const idempotencyKeyReused = (): AppError =>
  new AppError(
    422,
    "IDEMPOTENCY_KEY_REUSED",
    "The Idempotency-Key was already used with a different request.",
  );

/** FS-020 */
export const storageUnavailable = (): AppError =>
  new AppError(
    503,
    "STORAGE_UNAVAILABLE",
    "File storage is temporarily unavailable.",
  );

/** FS-021 */
export const upstreamUnavailable = (): AppError =>
  new AppError(
    503,
    "UPSTREAM_UNAVAILABLE",
    "A required service is temporarily unavailable.",
  );

/** FS-018. Used by the image route when the file is larger than the configured limit (FR-051). */
export const payloadTooLarge = (): AppError =>
  new AppError(413, "PAYLOAD_TOO_LARGE", "The request body is too large.");
