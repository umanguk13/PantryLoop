import { AppError } from "@pantryloop/backend-common";

/**
 * PL-006 error factories (requirements.md failure scenarios FS-003 and FS-006 to FS-009).
 * Messages are fixed and safe. Factories never accept submitted values, so a
 * response cannot echo them. `details` carries field paths only.
 * Codes shared across services (UNAUTHENTICATED, TOKEN_EXPIRED, FORBIDDEN,
 * NOT_FOUND, VALIDATION_FAILED) come from `@pantryloop/backend-common`.
 */

/** FS-003 */
export const ngoNotVerified = (): AppError =>
  new AppError(
    403,
    "NGO_NOT_VERIFIED",
    "The organization must be verified to use the marketplace.",
  );

/** FS-012. A required dependency (database, Organization) is unavailable, so the request fails closed. */
export const upstreamUnavailable = (): AppError =>
  new AppError(
    503,
    "UPSTREAM_UNAVAILABLE",
    "A required service is temporarily unavailable.",
  );

/** FS-006 */
export const policyVersionNotFound = (): AppError =>
  new AppError(
    404,
    "POLICY_VERSION_NOT_FOUND",
    "The policy version was not found.",
  );

/** FS-007 */
export const policyNotConfigured = (): AppError =>
  new AppError(
    503,
    "POLICY_NOT_CONFIGURED",
    "The matching policy is not configured.",
  );

/** FS-008. `missingFields` are field paths such as `scoringWeights`, never values. */
export const policyVersionIncomplete = (
  missingFields?: readonly string[],
): AppError =>
  new AppError(
    422,
    "POLICY_VERSION_INCOMPLETE",
    "Required policy parameters are missing.",
    missingFields === undefined
      ? undefined
      : { missingFields: [...missingFields] },
  );

/** FS-009 */
export const projectionNotFound = (): AppError =>
  new AppError(
    404,
    "PROJECTION_NOT_FOUND",
    "No marketplace data is available yet for this item. Try again later.",
  );

/**
 * The projection rebuild needs a setting that is not configured (batch size, snapshot API URL, signing key or
 * the Donation coordinate precision). None has a default, so the rebuild fails closed and fetches nothing.
 */
export const rebuildNotConfigured = (): AppError =>
  new AppError(
    503,
    "REBUILD_NOT_CONFIGURED",
    "The projection rebuild is not configured.",
  );
