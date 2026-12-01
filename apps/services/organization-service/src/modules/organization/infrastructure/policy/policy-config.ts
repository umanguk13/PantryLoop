import type { ServiceConfig } from "../../../../config/config.ts";

export type OrganizationType = "DONOR" | "NGO" | "DELIVERY_PARTNER";

/**
 * Policy values owned by the Product Owner. Every field is optional on purpose:
 * an unset field is a real state (POLICY_NOT_CONFIGURED), not an accident.
 * Only the list limits may carry engineering defaults (A-08).
 */
export interface OrganizationPolicyConfig {
  readonly publicCoordinatePrecisionMeters?: number; // OD-10
  readonly invitationLifetimeSeconds?: number; // OD-03
  readonly invitationFailedAttemptLimit?: number; // OD-03
  readonly serviceAreaMaxRadiusMeters?: number; // OD-08
  readonly serviceAreaMaxVertices?: number; // OD-08
  readonly serviceAreaMaxPerOrganization?: number; // OD-08
  readonly verificationDocumentRequirements?: Readonly<
    Partial<Record<OrganizationType, readonly string[]>>
  >; // OD-01
  readonly verificationAllowedContentTypes?: readonly string[]; // OD-01
  readonly verificationMaxDocumentBytes?: number; // OD-01
  readonly consentPolicyVersions?: Readonly<Record<string, string>>; // OD-11
  readonly storageSignedUrlTtlSeconds?: number; // OD-12
  readonly listDefaultLimit?: number;
  readonly listMaxLimit?: number;
}

/**
 * Typed accessors over the validated config. Unset values stay `undefined`;
 * nothing is guessed here. Keys with an undefined value are omitted.
 */
export function createOrganizationPolicyConfig(
  config: ServiceConfig,
): OrganizationPolicyConfig {
  const candidate: Record<string, unknown> = {
    publicCoordinatePrecisionMeters:
      config.ORG_PUBLIC_COORDINATE_PRECISION_METERS,
    invitationLifetimeSeconds: config.ORG_INVITATION_LIFETIME_SECONDS,
    invitationFailedAttemptLimit: config.ORG_INVITATION_FAILED_ATTEMPT_LIMIT,
    serviceAreaMaxRadiusMeters: config.ORG_SERVICE_AREA_MAX_RADIUS_METERS,
    serviceAreaMaxVertices: config.ORG_SERVICE_AREA_MAX_VERTICES,
    serviceAreaMaxPerOrganization: config.ORG_SERVICE_AREA_MAX_PER_ORGANIZATION,
    verificationDocumentRequirements:
      config.ORG_VERIFICATION_DOCUMENT_REQUIREMENTS,
    verificationAllowedContentTypes:
      config.ORG_VERIFICATION_ALLOWED_CONTENT_TYPES,
    verificationMaxDocumentBytes: config.ORG_VERIFICATION_MAX_DOCUMENT_BYTES,
    consentPolicyVersions: config.ORG_CONSENT_POLICY_VERSIONS,
    storageSignedUrlTtlSeconds: config.STORAGE_SIGNED_URL_TTL_SECONDS,
    listDefaultLimit: config.ORG_LIST_DEFAULT_LIMIT,
    listMaxLimit: config.ORG_LIST_MAX_LIMIT,
  };
  return Object.fromEntries(
    Object.entries(candidate).filter(([, value]) => value !== undefined),
  ) as OrganizationPolicyConfig;
}
