// PL-010 error factories (task 1.2). Exactly one factory per stable code of the
// failure-scenario table that maps to an HTTP response (FS-001 to FS-011). Messages are
// safe: no stack trace, no submitted value, no private data (NFR-003).
import { AppError } from "@pantryloop/backend-common";

export const validationFailed = () =>
  new AppError(400, "VALIDATION_FAILED", "The request is invalid.");

export const unauthenticated = () =>
  new AppError(401, "UNAUTHENTICATED", "Authentication is required.");

export const forbidden = () =>
  new AppError(403, "FORBIDDEN", "You do not have access to this resource.");

export const notFound = () =>
  new AppError(404, "NOT_FOUND", "The requested resource was not found.");

export const policyNotConfigured = () =>
  new AppError(
    503,
    "POLICY_NOT_CONFIGURED",
    "A required policy is not configured.",
  );

export const upstreamUnavailable = () =>
  new AppError(
    503,
    "UPSTREAM_UNAVAILABLE",
    "A required service is temporarily unavailable.",
  );
