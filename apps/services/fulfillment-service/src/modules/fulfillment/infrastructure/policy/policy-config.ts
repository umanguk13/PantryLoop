import type { OtpPolicy } from "../../domain/otp.ts";

export interface FulfillmentPolicyConfig {
  readonly otp?: OtpPolicy;
  readonly locationGrantTtlSeconds?: number;
  readonly deliverySelfAssignmentEnabled?: boolean;
  readonly evidence?: {
    readonly maxSizeBytes: number;
    readonly allowedContentTypes: readonly string[];
    readonly signedUrlTtlSeconds: number;
  };
  readonly materialDiscrepancyThreshold?: number;
  readonly listDefaultLimit: number;
  readonly listMaxLimit: number;
}

interface FulfillmentPolicySource {
  readonly OTP_FORMAT?: string | undefined;
  readonly OTP_TTL_SECONDS?: number | undefined;
  readonly OTP_MAX_ATTEMPTS?: number | undefined;
  readonly FULFILLMENT_LOCATION_GRANT_TTL_SECONDS?: number | undefined;
  readonly FULFILLMENT_DELIVERY_SELF_ASSIGNMENT_ENABLED?: boolean | undefined;
  readonly FULFILLMENT_EVIDENCE_MAX_BYTES?: number | undefined;
  readonly FULFILLMENT_EVIDENCE_ALLOWED_CONTENT_TYPES?:
    readonly string[] | undefined;
  readonly STORAGE_SIGNED_URL_TTL_SECONDS?: number | undefined;
  readonly FULFILLMENT_MATERIAL_DISCREPANCY_THRESHOLD?: number | undefined;
  readonly FULFILLMENT_LIST_DEFAULT_LIMIT: number;
  readonly FULFILLMENT_LIST_MAX_LIMIT: number;
}

export const FULFILLMENT_POLICY_ENV_VARS = [
  "OTP_FORMAT",
  "OTP_TTL_SECONDS",
  "OTP_MAX_ATTEMPTS",
  "FULFILLMENT_LOCATION_GRANT_TTL_SECONDS",
  "FULFILLMENT_DELIVERY_SELF_ASSIGNMENT_ENABLED",
  "FULFILLMENT_EVIDENCE_MAX_BYTES",
  "FULFILLMENT_EVIDENCE_ALLOWED_CONTENT_TYPES",
  "STORAGE_SIGNED_URL_TTL_SECONDS",
  "FULFILLMENT_MATERIAL_DISCREPANCY_THRESHOLD",
] as const;

export function toFulfillmentPolicyConfig(
  source: FulfillmentPolicySource,
): FulfillmentPolicyConfig {
  return {
    ...(source.OTP_FORMAT !== undefined &&
      source.OTP_TTL_SECONDS !== undefined &&
      source.OTP_MAX_ATTEMPTS !== undefined && {
        otp: {
          format: source.OTP_FORMAT,
          ttlSeconds: source.OTP_TTL_SECONDS,
          maxAttempts: source.OTP_MAX_ATTEMPTS,
        },
      }),
    ...(source.FULFILLMENT_LOCATION_GRANT_TTL_SECONDS !== undefined && {
      locationGrantTtlSeconds: source.FULFILLMENT_LOCATION_GRANT_TTL_SECONDS,
    }),
    ...(source.FULFILLMENT_DELIVERY_SELF_ASSIGNMENT_ENABLED !== undefined && {
      deliverySelfAssignmentEnabled:
        source.FULFILLMENT_DELIVERY_SELF_ASSIGNMENT_ENABLED,
    }),
    ...(source.FULFILLMENT_EVIDENCE_MAX_BYTES !== undefined &&
      source.FULFILLMENT_EVIDENCE_ALLOWED_CONTENT_TYPES !== undefined &&
      source.STORAGE_SIGNED_URL_TTL_SECONDS !== undefined && {
        evidence: {
          maxSizeBytes: source.FULFILLMENT_EVIDENCE_MAX_BYTES,
          allowedContentTypes: [
            ...source.FULFILLMENT_EVIDENCE_ALLOWED_CONTENT_TYPES,
          ],
          signedUrlTtlSeconds: source.STORAGE_SIGNED_URL_TTL_SECONDS,
        },
      }),
    ...(source.FULFILLMENT_MATERIAL_DISCREPANCY_THRESHOLD !== undefined && {
      materialDiscrepancyThreshold:
        source.FULFILLMENT_MATERIAL_DISCREPANCY_THRESHOLD,
    }),
    listDefaultLimit: source.FULFILLMENT_LIST_DEFAULT_LIMIT,
    listMaxLimit: source.FULFILLMENT_LIST_MAX_LIMIT,
  };
}
