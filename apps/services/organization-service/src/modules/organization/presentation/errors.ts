import { AppError } from "@pantryloop/backend-common";

/**
 * PL-003 error factories. Each stable code of FS-006 to FS-023 is produced by
 * exactly one factory. Messages are fixed and safe: they never carry submitted
 * values, invitation codes, contact data or storage locations.
 * Codes reused from the shared layer (VALIDATION_FAILED, RATE_LIMITED,
 * PAYLOAD_TOO_LARGE, UPSTREAM_UNAVAILABLE, FORBIDDEN, UNAUTHENTICATED) stay there.
 */

export const versionConflict = (
  message = "The resource was changed by someone else. Reload and try again.",
) => new AppError(409, "VERSION_CONFLICT", message);

export const invalidStateTransition = (
  message = "The requested change is not allowed in the current state.",
) => new AppError(409, "INVALID_STATE_TRANSITION", message);

export const lastAdminProtected = (
  message = "The organization must always have one administrator.",
) => new AppError(409, "LAST_ADMIN_PROTECTED", message);

/** Uniform for every cause (unknown, expired, revoked, used). */
export const invitationInvalid = (message = "The invitation is not valid.") =>
  new AppError(404, "INVITATION_INVALID", message);

export const membershipAlreadyExists = (
  message = "The user is already a member of this organization.",
) => new AppError(409, "MEMBERSHIP_ALREADY_EXISTS", message);

export const documentRejected = (
  message = "The document was rejected.",
  details?: Record<string, unknown>,
) => new AppError(422, "DOCUMENT_REJECTED", message, details);

export const verificationRequirementsNotMet = (
  message = "The verification requirements are not met.",
  details?: Record<string, unknown>,
) => new AppError(422, "VERIFICATION_REQUIREMENTS_NOT_MET", message, details);

export const consentRequired = (
  message = "Consent is required for this action.",
) => new AppError(422, "CONSENT_REQUIRED", message);

export const policyNotConfigured = (
  message = "A required policy value is not configured.",
) => new AppError(503, "POLICY_NOT_CONFIGURED", message);

export const idempotencyKeyRequired = (
  message = "The Idempotency-Key header is required.",
) => new AppError(400, "IDEMPOTENCY_KEY_REQUIRED", message);

export const idempotencyKeyReused = (
  message = "The Idempotency-Key was already used with a different request.",
) => new AppError(422, "IDEMPOTENCY_KEY_REUSED", message);

export const roleIncompatible = (
  message = "The role is not compatible with the organization type.",
) => new AppError(422, "ROLE_INCOMPATIBLE_WITH_ORGANIZATION_TYPE", message);

export const organizationTypeNotAllowed = (
  message = "This feature is not allowed for the organization type.",
) => new AppError(422, "ORGANIZATION_TYPE_NOT_ALLOWED", message);

export const organizationSuspended = (
  message = "The organization is suspended.",
) => new AppError(403, "ORGANIZATION_SUSPENDED", message);

export const storageUnavailable = (
  message = "Document storage is temporarily unavailable.",
) => new AppError(503, "STORAGE_UNAVAILABLE", message);
