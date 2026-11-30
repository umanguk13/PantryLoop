import type { ApiError } from "@pantryloop/frontend/shared/models";

/**
 * Hand-written sample errors for the gallery. Test fixtures from `shared/testing` are not used
 * because that library is forbidden in non-test code. The values are synthetic.
 */
export const SAMPLE_RETRYABLE_ERROR: ApiError = {
  kind: "network",
  code: "NETWORK_ERROR",
  retryable: true,
  i18nKey: "ui.errors.network",
};

export const SAMPLE_FORBIDDEN_ERROR: ApiError = {
  kind: "forbidden",
  code: "FORBIDDEN",
  status: 403,
  correlationId: "gallery-sample-correlation-id",
  retryable: false,
  i18nKey: "ui.errors.forbidden",
};

export const SAMPLE_ERRORS: readonly ApiError[] = [
  SAMPLE_RETRYABLE_ERROR,
  SAMPLE_FORBIDDEN_ERROR,
];
