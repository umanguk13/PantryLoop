// eslint-disable-next-line @nx/enforce-module-boundaries -- contract fixture deliberately reads PL-002 gateway sources (types only, no lib export exists)
import type {
  AccessMode,
  HttpMethod,
  RateClass,
  RouteEntry,
} from "../../../../api-gateway/src/authorization/route-registry.ts";

// PL-006 task 11.4 (API-001, OD-14). The Gateway route-policy entries PL-006 needs, written in the PL-002
// `RouteEntry` shape (apps/api-gateway/src/authorization/route-registry.ts). This is a TEST FIXTURE. It
// imports PL-002 types only and edits no PL-002 file. Applying any difference is a separate PL-002 task that
// starts after Product Owner approval. See docs/api/pl-002-change-requests-from-pl-006.md.
//
// Paths and methods follow apps/services/matching-service/openapi.yaml, which is the contract. Access modes
// follow the requirements.md "API route inventory" and the registry rows RT-16 to RT-18 as they stand today.
// The coarse Gateway policy only gates by role. The Matching Service re-checks token, membership, NGO
// verification status, donor ownership and Platform_Admin role itself on every request.
//
// `/internal/v1/**` is never routed by the Gateway, so it has no entry here.

const N_STAR = ["NGO_ADMIN", "NGO_STAFF"] as const;
const D_STAR = ["DONOR_ADMIN", "DONOR_STAFF"] as const;

const NGO_ROLES: AccessMode = { kind: "ROLES", roles: N_STAR };
const DONOR_OR_ADMIN: AccessMode = {
  kind: "ROLES",
  roles: [...D_STAR, "PLATFORM_ADMIN"],
};
const PLATFORM_ADMIN: AccessMode = { kind: "PLATFORM_ADMIN" };

const MARKETPLACE = "/api/v1/marketplace";
const MATCHES = "/api/v1/matches";
const POLICIES = "/api/v1/match-policies";

interface Row {
  /** Gateway registry row this entry mirrors, or the proposed row. */
  readonly id: string;
  readonly methods: readonly HttpMethod[] | "ALL";
  readonly pattern: string;
  readonly access: AccessMode;
  readonly rate: RateClass;
  /** True when the entry differs from the registry as it is today (a proposal, not applied). */
  readonly proposal?: true;
  /** Why this entry exists. Shown in the change-request document. */
  readonly reason: string;
}

const rows: readonly Row[] = [
  {
    id: "RT-16",
    methods: ["GET"],
    pattern: `${MARKETPLACE}/**`,
    access: NGO_ROLES,
    rate: "general",
    reason: "Marketplace search and listing detail, for NGO members only.",
  },
  {
    id: "RT-16",
    methods: ["GET"],
    pattern: `${MATCHES}/for-ngo`,
    access: NGO_ROLES,
    rate: "general",
    reason: "Recommended donations for the caller's NGO.",
  },
  {
    id: "RT-17",
    methods: ["GET"],
    pattern: `${MATCHES}/for-donation/{donationId}`,
    access: DONOR_OR_ADMIN,
    rate: "general",
    reason:
      "Recommended NGOs for one donation. The service allows the owning donor or a Platform_Admin.",
  },
  {
    id: "RT-18",
    methods: "ALL",
    pattern: `${POLICIES}/**`,
    access: PLATFORM_ADMIN,
    rate: "general",
    reason: "Policy versions and projection rebuild, Platform_Admin only.",
  },
  {
    // More literal segments than RT-18, so the Gateway's `resolveRoute` picks it for this path.
    id: "PL6-RATE-01",
    methods: ["POST"],
    pattern: `${POLICIES}/rebuild-projections`,
    access: PLATFORM_ADMIN,
    rate: "sensitive",
    proposal: true,
    reason:
      "PROPOSAL (OD-14). The route starts a bulk read of two other services. A `sensitive` limit keeps repeated clicks from queuing runs. The rebuild is also guarded in the service by a state lock.",
  },
];

export const PL006_ROUTE_ENTRIES: readonly RouteEntry[] = Object.freeze(
  rows.map((r) =>
    Object.freeze({
      id: r.id,
      methods: r.methods,
      pattern: r.pattern,
      owner: "matching-service" as const,
      access: r.access,
      activeOrganization: "OPTIONAL" as const,
      suspendedMode: "BLOCK_ALL" as const,
      rateClass: r.rate,
      bodyClass: "default" as const,
      timeoutClass: "default" as const,
    } satisfies RouteEntry),
  ),
);

/** Why each entry exists, keyed by `id` + pattern. */
export const PL006_ENTRY_REASONS: Readonly<Record<string, string>> =
  Object.freeze(
    Object.fromEntries(rows.map((r) => [`${r.id} ${r.pattern}`, r.reason])),
  );

/** The entries that differ from the registry today. Everything else mirrors RT-16 to RT-18. */
export const PL006_PROPOSED_PATTERNS: readonly string[] = Object.freeze(
  rows.filter((r) => r.proposal === true).map((r) => r.pattern),
);

/**
 * OD-14 recommendation. A PROPOSAL: the Product Owner has not decided it, and no threshold number is proposed
 * here (the spec calls the numeric values an engineering value). The Gateway has two rate classes today
 * (`general`, `sensitive`).
 */
export const OD14_RATE_RECOMMENDATION = Object.freeze({
  status: "PROPOSAL" as const,
  decision: "OD-14",
  marketplaceSearch: Object.freeze({
    route: `GET ${MARKETPLACE}`,
    recommendedClass: "general" as const,
    rationale:
      "Verified NGO members only, approximate location only, paged. `sensitive` would throttle normal browsing with filters and page turns. Revisit if the numeric `general` limit proves too loose for the PostGIS search.",
  }),
  internalEvaluate: Object.freeze({
    route: "POST /internal/v1/eligibility/evaluate",
    gatewayClass: null,
    rationale:
      "Not routed by the Gateway, so no Gateway rate class applies. Callers are authenticated services. If a per-caller limit is wanted it belongs in the service (Redis), which is a separate decision with its own numbers.",
  }),
});
