// eslint-disable-next-line @nx/enforce-module-boundaries -- contract test deliberately reads PL-002 gateway sources (no lib export exists)
import type {
  AccessMode,
  HttpMethod,
  RateClass,
  RouteEntry,
} from "../../../../api-gateway/src/authorization/route-registry.ts";

// PL-003 task 14.4 (AC-037, OD-17, OD-18). The Gateway route-policy entries PL-003 needs, written
// in the PL-002 `RouteEntry` shape (apps/api-gateway/src/authorization/route-registry.ts). This is a
// TEST FIXTURE. It does not edit or import-for-effect any PL-002 file (only types are imported).
// Applying the entries to the Gateway is a separate PL-002 task. See
// docs/api/pl-002-change-requests-from-pl-003.md.
//
// Paths follow apps/services/organization-service/openapi.yaml, which is the contract. Access modes
// follow the requirements.md "API route inventory": Admin_Role routes list the three administrator
// roles, Platform_Admin routes use PLATFORM_ADMIN, and routes whose allowed actors are mixed
// (members read, admins write; self leave; public profile) stay ANY_AUTHENTICATED because the
// Gateway policy is coarse and the Organization Service re-checks authorization itself.

const ADMIN_ROLES = ["DONOR_ADMIN", "NGO_ADMIN", "DELIVERY_ADMIN"] as const;

const ANY_AUTH: AccessMode = { kind: "ANY_AUTHENTICATED" };
const ADMIN: AccessMode = { kind: "ROLES", roles: ADMIN_ROLES };
const PLATFORM_ADMIN: AccessMode = { kind: "PLATFORM_ADMIN" };

const ORG = "/api/v1/organizations";
const ORG_ID = `${ORG}/{organizationId}`;
const CASES = `${ORG_ID}/verification-cases`;
const ADMIN_CASES = "/api/v1/verification-cases";

/**
 * OD-18 body-size override for document upload. The spec states NO concrete number: the value is
 * the Product Owner's OD-01 policy (`ORG_VERIFICATION_MAX_DOCUMENT_BYTES`, unset). It is therefore
 * a parameter and not a constant. The Gateway side is its `BODY_LIMIT_UPLOAD_DOCUMENT_BYTES`
 * setting, which must be at least the policy value plus multipart framing overhead.
 */
export const DOCUMENT_UPLOAD_BODY_LIMIT = Object.freeze({
  bodyClass: "upload-document" as const,
  timeoutClass: "upload" as const,
  /** Gateway setting that carries the limit (apps/api-gateway/src/middleware/body-limit.ts). */
  gatewaySetting: "BODY_LIMIT_UPLOAD_DOCUMENT_BYTES",
  /** Organization Service policy reference that defines the value (OD-01, unset). */
  policyRef: "ORG_VERIFICATION_MAX_DOCUMENT_BYTES",
  /** Intentionally null: no value is invented. Supplied by the Product Owner under OD-01. */
  valueBytes: null as number | null,
});

interface Row {
  readonly id: string;
  readonly methods: readonly HttpMethod[];
  readonly pattern: string;
  readonly access: AccessMode;
  readonly rate?: RateClass;
  readonly upload?: boolean;
}

const rows: readonly Row[] = [
  { id: "PL3-01", methods: ["GET"], pattern: `${ORG}/ping`, access: ANY_AUTH },
  { id: "PL3-02", methods: ["POST", "GET"], pattern: ORG, access: ANY_AUTH },
  { id: "PL3-03", methods: ["GET"], pattern: ORG_ID, access: ANY_AUTH },
  {
    id: "PL3-04",
    methods: ["GET"],
    pattern: `${ORG_ID}/public-profile`,
    access: ANY_AUTH,
  },
  {
    id: "PL3-05",
    methods: ["PATCH"],
    pattern: `${ORG_ID}/profile`,
    access: ADMIN,
  },
  {
    id: "PL3-06",
    methods: ["POST"],
    pattern: `${ORG}/accounts/{userId}/disable`,
    access: PLATFORM_ADMIN,
  },
  {
    id: "PL3-07",
    methods: ["POST"],
    pattern: `${ORG}/accounts/{userId}/enable`,
    access: PLATFORM_ADMIN,
  },
  // Invitations. Acceptance is `sensitive` (OD-18). Creation is a SEC-011 candidate.
  {
    id: "PL3-08",
    methods: ["POST"],
    pattern: `${ORG}/invitations/accept`,
    access: ANY_AUTH,
    rate: "sensitive",
  },
  {
    id: "PL3-09",
    methods: ["POST"],
    pattern: `${ORG_ID}/invitations`,
    access: ADMIN,
    rate: "sensitive",
  },
  {
    id: "PL3-10",
    methods: ["GET"],
    pattern: `${ORG_ID}/invitations`,
    access: ADMIN,
  },
  {
    id: "PL3-11",
    methods: ["DELETE"],
    pattern: `${ORG_ID}/invitations/{invitationId}`,
    access: ADMIN,
  },
  // Members.
  {
    id: "PL3-12",
    methods: ["GET"],
    pattern: `${ORG_ID}/members`,
    access: ANY_AUTH,
  },
  {
    id: "PL3-13",
    methods: ["POST"],
    pattern: `${ORG_ID}/members/me/leave`,
    access: ANY_AUTH,
  },
  {
    id: "PL3-14",
    methods: ["PATCH", "DELETE"],
    pattern: `${ORG_ID}/members/{membershipId}`,
    access: ADMIN,
  },
  // Contacts. The list read returns Private_Contact (SEC-011 `sensitive`).
  {
    id: "PL3-15",
    methods: ["GET"],
    pattern: `${ORG_ID}/contacts`,
    access: ADMIN,
    rate: "sensitive",
  },
  {
    id: "PL3-16",
    methods: ["POST"],
    pattern: `${ORG_ID}/contacts`,
    access: ADMIN,
  },
  {
    id: "PL3-17",
    methods: ["PATCH", "DELETE"],
    pattern: `${ORG_ID}/contacts/{contactId}`,
    access: ADMIN,
  },
  // Locations. The `/private` read returns the exact address (SEC-011 `sensitive`).
  {
    id: "PL3-18",
    methods: ["GET"],
    pattern: `${ORG_ID}/locations`,
    access: ANY_AUTH,
  },
  {
    id: "PL3-19",
    methods: ["POST"],
    pattern: `${ORG_ID}/locations`,
    access: ADMIN,
  },
  {
    id: "PL3-20",
    methods: ["PUT"],
    pattern: `${ORG_ID}/locations/{locationId}`,
    access: ADMIN,
  },
  {
    id: "PL3-21",
    methods: ["GET"],
    pattern: `${ORG_ID}/locations/{locationId}/private`,
    access: ADMIN,
    rate: "sensitive",
  },
  {
    id: "PL3-22",
    methods: ["PUT", "DELETE"],
    pattern: `${ORG_ID}/locations/{locationId}/storefront-designation`,
    access: ADMIN,
  },
  // Service areas and capabilities.
  {
    id: "PL3-23",
    methods: ["GET"],
    pattern: `${ORG_ID}/service-areas`,
    access: ANY_AUTH,
  },
  {
    id: "PL3-24",
    methods: ["POST"],
    pattern: `${ORG_ID}/service-areas`,
    access: ADMIN,
  },
  {
    id: "PL3-25",
    methods: ["PUT", "DELETE"],
    pattern: `${ORG_ID}/service-areas/{serviceAreaId}`,
    access: ADMIN,
  },
  {
    id: "PL3-26",
    methods: ["GET"],
    pattern: `${ORG_ID}/capabilities`,
    access: ANY_AUTH,
  },
  {
    id: "PL3-27",
    methods: ["PUT"],
    pattern: `${ORG_ID}/capabilities`,
    access: ADMIN,
  },
  {
    id: "PL3-28",
    methods: ["GET"],
    pattern: `${ORG_ID}/capabilities/versions`,
    access: ANY_AUTH,
  },
  // Verification, organization side. Upload carries the OD-18 body override and `sensitive`.
  { id: "PL3-29", methods: ["GET", "POST"], pattern: CASES, access: ADMIN },
  {
    id: "PL3-30",
    methods: ["POST"],
    pattern: `${CASES}/{caseId}/documents`,
    access: ADMIN,
    rate: "sensitive",
    upload: true,
  },
  {
    id: "PL3-31",
    methods: ["DELETE"],
    pattern: `${CASES}/{caseId}/documents/{documentId}`,
    access: ADMIN,
  },
  {
    id: "PL3-32",
    methods: ["GET"],
    pattern: `${CASES}/{caseId}/documents/{documentId}/access`,
    access: ADMIN,
    rate: "sensitive",
  },
  {
    id: "PL3-33",
    methods: ["POST"],
    pattern: `${CASES}/{caseId}/submit`,
    access: ADMIN,
  },
  // Verification, Platform_Admin side. These paths are outside `/api/v1/organizations/**`.
  {
    id: "PL3-34",
    methods: ["GET"],
    pattern: ADMIN_CASES,
    access: PLATFORM_ADMIN,
  },
  {
    id: "PL3-35",
    methods: ["POST"],
    pattern: `${ADMIN_CASES}/{caseId}/start-review`,
    access: PLATFORM_ADMIN,
  },
  {
    id: "PL3-36",
    methods: ["POST"],
    pattern: `${ADMIN_CASES}/{caseId}/approve`,
    access: PLATFORM_ADMIN,
  },
  {
    id: "PL3-37",
    methods: ["POST"],
    pattern: `${ADMIN_CASES}/{caseId}/reject`,
    access: PLATFORM_ADMIN,
  },
  {
    id: "PL3-38",
    methods: ["GET"],
    pattern: `${ADMIN_CASES}/{caseId}/private-contacts`,
    access: PLATFORM_ADMIN,
    rate: "sensitive",
  },
  {
    id: "PL3-39",
    methods: ["GET"],
    pattern: `${ADMIN_CASES}/{caseId}/documents/{documentId}/access`,
    access: PLATFORM_ADMIN,
    rate: "sensitive",
  },
  // Status and audit.
  {
    id: "PL3-40",
    methods: ["POST"],
    pattern: `${ORG_ID}/suspend`,
    access: PLATFORM_ADMIN,
  },
  {
    id: "PL3-41",
    methods: ["POST"],
    pattern: `${ORG_ID}/reactivate`,
    access: PLATFORM_ADMIN,
  },
  // Platform_Admin or Admin_Role: mixed actors, so ANY_AUTHENTICATED at the Gateway.
  {
    id: "PL3-42",
    methods: ["GET"],
    pattern: `${ORG_ID}/status-history`,
    access: ANY_AUTH,
  },
  {
    id: "PL3-43",
    methods: ["GET"],
    pattern: `${ORG_ID}/audit-events`,
    access: ANY_AUTH,
  },
];

export const PL003_ROUTE_ENTRIES: readonly RouteEntry[] = Object.freeze(
  rows.map((r) =>
    Object.freeze({
      id: r.id,
      methods: r.methods,
      pattern: r.pattern,
      owner: "organization-service" as const,
      access: r.access,
      activeOrganization: "OPTIONAL" as const,
      suspendedMode: "BLOCK_ALL" as const,
      rateClass: r.rate ?? "general",
      bodyClass:
        r.upload === true ? DOCUMENT_UPLOAD_BODY_LIMIT.bodyClass : "default",
      timeoutClass:
        r.upload === true ? DOCUMENT_UPLOAD_BODY_LIMIT.timeoutClass : "default",
    } satisfies RouteEntry),
  ),
);

/** The `sensitive` entries PL-003 requires: OD-18 (accept, document access) and SEC-011. */
export const REQUIRED_SENSITIVE_PATTERNS: readonly string[] = Object.freeze([
  `${ORG}/invitations/accept`,
  `${ORG_ID}/invitations`,
  `${ORG_ID}/contacts`,
  `${ORG_ID}/locations/{locationId}/private`,
  `${CASES}/{caseId}/documents`,
  `${CASES}/{caseId}/documents/{documentId}/access`,
  `${ADMIN_CASES}/{caseId}/private-contacts`,
  `${ADMIN_CASES}/{caseId}/documents/{documentId}/access`,
]);
