import { AppError } from "@pantryloop/backend-common";

export const policyNotConfigured = () =>
  new AppError(
    503,
    "POLICY_NOT_CONFIGURED",
    "A required policy is not configured.",
  );

export const templateValidationFailed = () =>
  new AppError(
    400,
    "VALIDATION_FAILED",
    "The notification template is invalid.",
  );

export const deepLinkRejected = () =>
  new AppError(400, "VALIDATION_FAILED", "The notification link is invalid.");
