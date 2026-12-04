# PL-006 Design

Status: Proposed, waiting for Product Owner approval of `requirements.md`, this file and `tasks.md`, and specifically of the open decisions OD-01 through OD-15 in `requirements.md` (OD-01 to OD-09 are the Policy_Config_Catalog this spec explicitly does not invent). Depends on PL-000 (`apps/services/matching-service` skeleton, `libs/backend/common`, `libs/contracts`, baseline migration), PL-003 (Organization `EligibilitySnapshot`, bulk snapshots, capability/service-area events), and on a Donation Service spec and a Reservation Service spec that do not exist yet. Tasks that need the concrete Donation/Reservation contract are marked blocked in `tasks.md`. Items marked (proposal) are not yet Product Owner decisions.

## Overview

PL-006 turns the `matching-service` skeleton into PantryLoop's marketplace discovery and recommendation engine. It answers two questions for two different audiences, from its own local projections, never from a live call to another service's database:

1. **For an NGO browsing the marketplace**: "which published donations can I see, filtered how I like, and for the ones I could reserve, what score and reasons explain the ranking?"
2. **For Reservation, at the moment of commit**: "is this NGO allowed to reserve this donation, right now, according to authoritative data?" — answered by the same pure `eligibility/evaluate` function, but fed Reservation's freshly fetched snapshots, never Matching's projection.

Three design choices shape everything below:

1. **One pure eligibility/scoring core, two callers.** `eligibility/evaluate` and the scoring function take a `DonationSnapshot`, an `OrganizationSnapshot` and a `PolicyVersion` as plain data and return a plain result. They never touch Prisma, Express or the event bus. The internal HTTP handler and the marketplace read path both call this same function; the only difference is where the snapshot comes from (Reservation's authoritative payload vs. Matching's own projection row, mapped to the same shape).
2. **Projections are a cache with a version guard, never an authority.** Every projection write is conditioned on `incoming.aggregateVersion > stored.aggregateVersion`. A stale or duplicate event is a no-op, not an error. Matching answers marketplace reads from this cache alone (NFR-011); it never calls Donation or Organization synchronously on a read path, and `architecture.md`'s critical invariant ("projections never authorize a state change") is enforced by construction: no projection row is ever passed to the code path that commits a reservation, because that path lives in Reservation, not here.
3. **Every Policy_Config_Catalog value fails closed, not with an invented default.** `business-rules.md` lists matching weights, distance/service-area rules and category catalogs as "Not decided yet." Where PL-006 needs one of these (scoring weights, distance rule, category allowlist, tie-breaker fields, readiness/lead-time thresholds), the dependent endpoint returns `503 POLICY_NOT_CONFIGURED` or rejects the write with `422 POLICY_VERSION_INCOMPLETE` instead of guessing a number.

## Architecture

### Position in the system

```mermaid
flowchart LR
    subgraph Clients
        Web[Angular PWA / Capacitor / Electron]
    end
    subgraph GW[API Gateway]
        AUTHN[AuthN/AuthZ]
    end
    subgraph MATCH[Matching Service - PL-006]
        PUB["Public API /api/v1/marketplace, /matches, /match-policies"]
        INT["Internal API /internal/v1 (eligibility/evaluate)"]
        DOM["Domain layer: eligibility/evaluate, scoring (pure)"]
        PROJ[Projection maintainer]
        REPO[(matching schema: donation_projection, ngo_projection, policy_version)]
        INBOX[(inbox)]
    end
    MQ[(RabbitMQ: organization.events, donation.events)]
    ORG[Organization Service]
    DON[Donation Service]
    RES[Reservation Service]

    Web --> AUTHN --> PUB --> DOM
    PUB --> REPO
    RES -. Service_Token, own snapshots .-> INT --> DOM
    MQ -- OrganizationVerified, NgoCapabilitiesChanged, ... --> PROJ
    MQ -- DonationPublished, DonationUpdated, ... --> PROJ
    PROJ --> INBOX
    PROJ --> REPO
    PROJ -. bulk snapshot rebuild .-> ORG
    PROJ -. bulk snapshot rebuild .-> DON
```

Matching never calls Donation or Organization on the request path of `GET /marketplace`, `GET /matches/*` or the internal `eligibility/evaluate` endpoint (NFR-011, FR-025). The only synchronous calls Matching makes to another service are the paged bulk-snapshot reads used for projection rebuild (FR-007), which run outside the request path (admin-triggered job).

### Component responsibilities

| Component | Responsibility |
|---|---|
| Public router (`/api/v1/marketplace`, `/api/v1/matches`, `/api/v1/match-policies`) | Search/filter, listing detail, recommendations, policy read/create/activate |
| Internal router (`/internal/v1/eligibility/evaluate`, `/internal/v1/match-policies/active`) | Authoritative evaluation for Reservation, current-policy lookup |
| AuthN (shared middleware) | Re-validates the user token (`AuthProvider` from `libs/backend/common`) |
| Internal AuthN | Verifies `Service_Token` audience and scopes (`requireServiceIdentity`) |
| Domain layer (`src/modules/matching/domain`) | Pure `eligibility/evaluate`, pure scoring + tie-break + explanation builder, pure projection-merge functions (version-guarded apply). No framework or ORM import |
| Application layer (`src/modules/matching/application`) | Use cases: marketplace query, recommendation query, policy management, event-to-projection orchestration (inbox check + domain merge + repository write in one transaction) |
| Infrastructure layer (`src/modules/matching/infrastructure`) | Prisma repositories, PostGIS-backed geo query, event consumers, snapshot-API clients (`DonationServiceClient`, `OrganizationServiceClient`) used only by the rebuild job |
| Presentation layer (`src/modules/matching/presentation`) | Express routers, Zod schemas, response shaping (never includes a forbidden private field) |
| Outbox relay | Existing PL-000 mechanism; PL-006 publishes only `AuditEventRecorded` (EVT-004) |
| Event consumers | Subscribe to `organization.events` and `donation.events` queues bound to the existing topic exchange; dead-letter on schema failure or exhausted retries |

### Project structure (delta within `apps/services/matching-service/src`)

```
apps/services/matching-service/src/
  app.ts                                      # extended: mounts public + internal routers
  config/config.ts                            # extended: policy-catalog port, pagination bounds
  messaging/
    consumers/organization-events.consumer.ts # OrganizationVerified, OrganizationSuspended, NgoCapabilitiesChanged, OrganizationServiceAreaChanged
    consumers/donation-events.consumer.ts     # DonationPublished, DonationUpdated, DonationPaused, DonationCancelled, DonationExpired, DonationReserved, DonationCompleted
  modules/matching/
    domain/
      eligibility.ts                          # eligibility/evaluate: six checks, fixed order, reason codes
      scoring.ts                              # score (0-100), tie-break, explanation builder
      projection-merge.ts                     # version-guarded merge for DonationProjection / NgoProjection
      snapshot-types.ts                       # DonationSnapshot, OrganizationSnapshot (A-10/A-13/OD-11 placeholders)
      policy-version.ts                       # PolicyVersion value type, completeness validation (FR-055)
    application/
      consume-organization-event.ts
      consume-donation-event.ts
      rebuild-projection.ts                    # paged rebuild from bulk snapshot APIs
      query-marketplace.ts
      query-recommendations-for-ngo.ts
      query-recommendations-for-donation.ts
      evaluate-eligibility.ts                  # internal endpoint use case (projection-free)
      manage-policy-versions.ts                # create, activate, read
    infrastructure/
      prisma/donation-projection.repository.ts
      prisma/ngo-projection.repository.ts
      prisma/policy-version.repository.ts
      prisma/geo-query.ts                      # explicit tested PostGIS SQL (ST_DWithin, geography cast)
      snapshot-clients/donation-service-client.ts   # rebuild-only
      snapshot-clients/organization-service-client.ts # rebuild-only
      policy/policy-catalog-port.ts            # typed accessor over configured Policy_Config_Catalog, undefined when unset
    presentation/
      routes/marketplace.router.ts
      routes/matches.router.ts
      routes/match-policies.router.ts
      routes/internal.router.ts
      schemas/*.schema.ts
      middleware/require-verified-ngo.middleware.ts
      middleware/require-platform-admin.middleware.ts
```

No change to `libs/backend/common`'s public surface beyond what PL-002/PL-003 already add. PL-006 adds its own Zod schemas and policy-catalog port inside its own `src`, consistent with "services never import another service's code" and "domain layer has no framework or ORM imports."

### Dependency map

`matching-service` stays tagged `scope:matching`, depending only on `type:lib` libraries (`libs/backend/common`, `libs/contracts`). New third-party dependencies this spec would need (reported for Product Owner approval, none installed by this document): a PostGIS-aware raw-SQL helper is not a new dependency (`pg`/Prisma raw query are already workspace dependencies). `fast-check` is already a workspace dependency and needs no new approval.

## Components and Interfaces

### Domain layer: eligibility and scoring (pure)

```ts
interface DonationSnapshot {
  readonly donationId: string;
  readonly aggregateVersion: number;
  readonly listingStatus: "DRAFT" | "PUBLISHED" | "PAUSED" | "CANCELLED" | "EXPIRED" | "RESERVED" | "COMPLETED"; // A-13, OD-11
  readonly categoryCode: string;
  readonly quantity: number;
  readonly unit: string;
  readonly collectionDeadline: string; // ISO 8601 UTC
  readonly pickupWindow: { readonly from: string; readonly to: string };
  readonly handlingStorageTags: readonly string[];
  readonly approxLat: number;
  readonly approxLng: number;
  readonly approxPrecisionMeters: number;
}

interface OrganizationSnapshot {
  readonly organizationId: string;
  readonly aggregateVersion: number;
  readonly organizationType: "NGO";
  readonly verificationStatus: "PENDING" | "VERIFIED" | "REJECTED" | "SUSPENDED";
  readonly serviceAreas: readonly ServiceAreaSummary[];
  readonly capabilityCodes: readonly string[];
  readonly capacityValue?: number;
  readonly capacityUnit?: string;
  readonly readinessFlag?: boolean; // present only once OD-05's catalog defines it
}

type EligibilityReasonCode =
  | "ORG_NOT_VERIFIED_OR_DONATION_NOT_RESERVABLE"   // precondition (FR-022)
  | "SERVICE_AREA_INELIGIBLE"                        // check 1
  | "CATEGORY_NOT_ACCEPTED"                           // check 2
  | "QUANTITY_CAPACITY_INCOMPATIBLE"                  // check 3
  | "HANDLING_STORAGE_INCOMPATIBLE"                   // check 4
  | "NOT_COLLECTION_READY"                            // check 5
  | "DEADLINE_NOT_SUITABLE";                          // check 6

interface EligibilityResult {
  readonly status: "ELIGIBLE" | "INELIGIBLE";
  readonly failedChecks: readonly EligibilityReasonCode[]; // fixed order (FR-021), empty iff ELIGIBLE
}

/** Pure. No I/O. Evaluates the precondition, then the six checks in fixed order (FR-021, FR-022, FR-023, FR-024). */
function evaluateEligibility(
  donation: DonationSnapshot,
  org: OrganizationSnapshot,
  policy: PolicyVersion,
): EligibilityResult;

interface MatchExplanationEntry {
  readonly factor: string;     // e.g. "distance", "capacityMatch"
  readonly contribution: number; // signed points toward the 0-100 score
  readonly description: string;  // human-readable, LLM-rephraseable later (FR-035)
}

interface ScoreResult {
  readonly score: number; // integer 0-100 inclusive (FR-030)
  readonly policyVersionId: string; // FR-032
  readonly explanation: readonly MatchExplanationEntry[]; // non-empty (FR-034)
}

/** Pure. Called only when evaluateEligibility(...).status === "ELIGIBLE" (FR-030). Deterministic (FR-031). */
function scoreMatch(
  donation: DonationSnapshot,
  org: OrganizationSnapshot,
  policy: PolicyVersion,
): ScoreResult;

/** Pure. Orders eligible (org, score) pairs by score descending, then the policy's tie-breaker
 *  sequence, then organizationId ascending (FR-033). */
function rankMatches(
  candidates: readonly { readonly organizationId: string; readonly score: ScoreResult }[],
  policy: PolicyVersion,
): readonly { readonly organizationId: string; readonly score: ScoreResult }[];
```

`evaluateEligibility`, `scoreMatch` and `rankMatches` are unit- and property-tested with no database, no Express and no Prisma import, per NFR-002. The six checks' internal thresholds (what counts as "collection ready," the capacity comparison rule, the category allowlist, the distance rule) are read from `PolicyVersion`'s configured parameters, never hardcoded, so that an unset catalog value surfaces as `POLICY_NOT_CONFIGURED` at the policy-loading boundary rather than inside the pure function.

### Policy version

```ts
interface PolicyVersion {
  readonly id: string;
  readonly createdAt: string;
  readonly isActive: boolean;
  readonly eligibilityParameters: {
    readonly acceptedCategoryCodes: readonly string[];                 // OD-01
    readonly serviceAreaRule: { readonly maxRadiusMeters: number };    // OD-02
    readonly capacityComparisonRule: "UNIT_EXACT";                     // OD-03 (only value until catalog defines more)
    readonly handlingStorageMapping: Readonly<Record<string, readonly string[]>>; // OD-04
    readonly readinessRequiresFlag: boolean;                           // OD-05
    readonly minimumLeadTimeSeconds: number;                           // OD-06
  };
  readonly scoringWeights: Readonly<Record<string, number>>;           // OD-08, OD-09 (no reliability factor until approved)
  readonly tieBreakers: readonly { readonly field: string; readonly direction: "ASC" | "DESC" }[]; // OD-07
  readonly reasonCodeCatalog: Readonly<Record<EligibilityReasonCode, string>>; // display text
}

/** Pure. Rejects a PolicyVersion missing a required field (FR-055). Returns a list of missing field paths. */
function validatePolicyVersionCompleteness(candidate: unknown): readonly string[];
```

Every field above is required once a `PolicyVersion` row is accepted; `validatePolicyVersionCompleteness` is what makes creation fail with `POLICY_VERSION_INCOMPLETE` (FS-008) rather than silently defaulting a weight to zero. `GET /match-policies` with no Active_Policy_Version configured means the table is empty or no row has `isActive = true`; every dependent read fails `POLICY_NOT_CONFIGURED` (FR-054), not a hardcoded fallback.

### Projection merge (version-guarded, pure)

```ts
interface VersionedProjection {
  readonly aggregateVersion: number;
}

/** Pure. Returns the incoming projection if its aggregateVersion is strictly greater than the
 *  stored one, otherwise returns the stored one unchanged (FR-003, FR-004). Used for both
 *  DonationProjection and NgoProjection by passing the appropriate mapper. */
function mergeIfNewer<T extends VersionedProjection>(stored: T | undefined, incoming: T): T | undefined;
```

The application-layer event consumers call `mergeIfNewer`, then persist the result inside the same transaction as the Inbox insert (FR-005). If `mergeIfNewer` returns the stored value unchanged (because the incoming event was stale), the consumer still inserts the Inbox row (so a stale redelivery is also recognized next time) but issues no update to the projection table.

### Internal eligibility endpoint

```ts
// POST /internal/v1/eligibility/evaluate
interface EvaluateEligibilityRequest {
  readonly donation: DonationSnapshot;      // caller-supplied, authoritative (Reservation's own fetch)
  readonly organization: OrganizationSnapshot; // caller-supplied, authoritative
  readonly policyVersionId?: string;        // defaults to the Active_Policy_Version (FR-051)
  readonly includeScore: boolean;           // Reservation may skip scoring; it only needs ELIGIBLE/INELIGIBLE
}

interface EvaluateEligibilityResponse {
  readonly result: EligibilityResult;
  readonly score?: ScoreResult; // present only if includeScore and result.status === "ELIGIBLE"
  readonly policyVersionId: string;
}
```

The handler loads the named or active `PolicyVersion` from Matching's own `policy_version` table (the one piece of Matching state this endpoint reads), then calls `evaluateEligibility`/`scoreMatch` directly on the request body's snapshots. It never reads `donation_projection` or `ngo_projection` (FR-025, AC-017). Response carries `Cache-Control: no-store` (SEC-008), consistent with other internal disclosure-adjacent reads, even though this endpoint returns no private data, because its payload echoes caller-supplied snapshot data that should not be cached by an intermediary.

### Marketplace query (projection-sourced)

```ts
interface MarketplaceFilters {
  readonly categoryCodes?: readonly string[];
  readonly geo?: { readonly centerLat: number; readonly centerLng: number; readonly radiusMeters: number } | { readonly withinOwnServiceAreas: true };
  readonly pickupWindow?: { readonly from: string; readonly to: string };
  readonly quantity?: { readonly min?: number; readonly max?: number };
  readonly requiredHandlingStorageTags?: readonly string[];
  readonly cursor?: string;
  readonly limit?: number;
}

/** Reads only donation_projection (+ the caller's own ngo_projection row for withinOwnServiceAreas).
 *  Applies every supplied filter with AND (FR-016). Geo filtering uses tested PostGIS SQL (FR-012). */
function queryMarketplace(filters: MarketplaceFilters, callerOrgId: string): Promise<{ items: readonly MarketplaceListing[]; nextCursor: string | null }>;

interface MarketplaceListing {
  readonly donationId: string;
  readonly categoryCode: string;
  readonly quantity: number;
  readonly unit: string;
  readonly collectionDeadline: string;
  readonly pickupWindow: { readonly from: string; readonly to: string };
  readonly handlingStorageTags: readonly string[];
  readonly approxLocation: { readonly lat: number; readonly lng: number; readonly label?: string };
  // deliberately no address, no exact coordinates, no donor contact (FR-017, PRV-001, PRV-002)
}
```

### PostGIS geo query (explicit tested SQL)

```sql
-- geo-query.ts: parameterized, never string-concatenated.
SELECT dp.donation_id
FROM matching.donation_projection dp
WHERE dp.listing_status = 'PUBLISHED'
  AND dp.collection_deadline > now()
  AND ST_DWithin(
        dp.approx_location::geography,
        ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography,
        $3
      )
ORDER BY dp.collection_deadline ASC, dp.donation_id ASC
LIMIT $4;
```

`approx_location` is stored as `geography(Point,4326)` populated from the projection's `approxLat`/`approxLng` (never recomputed to a finer precision than the source provided, PRV-002). The boundary behavior of `ST_DWithin` (inclusive at exactly the radius) is pinned by AC-004's property test against both random points and points placed exactly at the radius.

### Error handling building blocks

Reused from PL-000/PL-002/PL-003 without modification: `AppError`, `errorHandler`, `buildErrorEnvelope`, `badRequest`/`unauthorized`/`forbidden`/`notFound` helpers (`libs/backend/common/src/errors.ts`). New `AppError` factory functions added in this spec (PL-006-specific stable codes): `ngoNotVerified`, `policyVersionNotFound`, `policyNotConfigured`, `policyVersionIncomplete`, `projectionNotFound`.

## Data Models

### Prisma schema additions (schema `matching`, delta over the PL-000 baseline)

```prisma
model DonationProjection {
  donationId            String   @id @db.Uuid
  aggregateVersion      Int
  listingStatus         String   // DRAFT | PUBLISHED | PAUSED | CANCELLED | EXPIRED | RESERVED | COMPLETED
  categoryCode          String
  quantity              Float
  unit                  String
  collectionDeadline    DateTime @db.Timestamptz(3)
  pickupWindowFrom      DateTime @db.Timestamptz(3)
  pickupWindowTo        DateTime @db.Timestamptz(3)
  handlingStorageTags   String[]
  approxLat             Float
  approxLng             Float
  approxPrecisionMeters Float
  updatedAt             DateTime @updatedAt @db.Timestamptz(3)

  @@index([listingStatus, collectionDeadline])
  @@map("donation_projection")
}
// Migration adds a generated/maintained PostGIS column via raw SQL:
//   ALTER TABLE matching.donation_projection ADD COLUMN approx_location geography(Point,4326);
//   -- maintained by the same write that sets approxLat/approxLng (application layer), with a
//   -- GiST index: CREATE INDEX ON matching.donation_projection USING GIST (approx_location);
// Prisma cannot express a geography column or GiST index declaratively; raw SQL per tech.md.

model NgoProjection {
  organizationId   String   @id @db.Uuid
  aggregateVersion Int
  verificationStatus String // PENDING | VERIFIED | REJECTED | SUSPENDED
  capabilityCodes  String[]
  capacityValue    Float?
  capacityUnit     String?
  readinessFlag    Boolean?
  updatedAt        DateTime @updatedAt @db.Timestamptz(3)

  serviceAreas     NgoProjectionServiceArea[]

  @@map("ngo_projection")
}

model NgoProjectionServiceArea {
  id             String @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  organizationId String @db.Uuid
  kind           String // RADIUS | POLYGON, mirrored from Organization's ServiceArea (PL-003)
  centerLat      Float?
  centerLng      Float?
  radiusMeters   Float?
  // polygon geometry mirrored via raw SQL as geography(Polygon,4326), same pattern as PL-003.
  ngoProjection  NgoProjection @relation(fields: [organizationId], references: [organizationId])

  @@index([organizationId])
}

/// FR-050/FR-056: immutable once created except for the isActive flag, which moves atomically.
model PolicyVersion {
  id                     String   @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  isActive               Boolean  @default(false)
  eligibilityParameters  Json     // EligibilityParameters shape, validated at creation (FR-055)
  scoringWeights         Json
  tieBreakers            Json
  reasonCodeCatalog      Json
  createdAt              DateTime @default(now()) @db.Timestamptz(3)
  createdByUserId        String
  activatedAt            DateTime? @db.Timestamptz(3)
  activatedByUserId       String?

  @@index([isActive])
}
// A partial unique index enforces at most one active row:
//   CREATE UNIQUE INDEX policy_version_single_active ON matching.policy_version (is_active) WHERE is_active;
// added via raw SQL migration (NFR-006: activation is idempotent because setting isActive=true on
// the already-active row is a no-op update, and activating a new one is one transaction that flips
// the old row to false and the new row to true).
```

`Outbox`, `Inbox` and `AuditEvent` are the existing PL-000 baseline models and are not redefined here. The Inbox's `consumer` value is `"matching-service"` for every event this service handles (FR-005). Database roles stay `matching_rt` (DML on schema `matching`, no DDL; `SELECT`/`INSERT` only on `audit_event`) and `matching_mig` (DDL on schema `matching` only), per the existing bootstrap mechanism in `database/matching/bootstrap.sql`.

### Policy catalog configuration port (fails closed when unset)

```ts
interface MatchingPolicyCatalogConfig {
  readonly listDefaultLimit?: number;   // engineering value, may ship with a default (A-08 pattern from PL-003)
  readonly listMaxLimit?: number;       // engineering value, may ship with a default
  readonly geoSearchMaxRadiusMeters?: number; // OD-02 ceiling on caller-supplied radius
}
```

This config port is deliberately thin: almost every Policy_Config_Catalog value (OD-01 to OD-09) lives inside a `PolicyVersion` row, not in environment configuration, because those values are versioned business policy, not technical configuration. `geoSearchMaxRadiusMeters` is a technical ceiling (protects the database from an unbounded `ST_DWithin` scan) and is distinct from the business service-area rule inside `PolicyVersion.eligibilityParameters.serviceAreaRule`.

### Event payloads consumed (no new schema owned by Matching; references existing/expected contracts)

| Event | Producer | Matching's handling |
|---|---|---|
| `OrganizationVerified` | Organization (PL-003) | Merge into `NgoProjection.verificationStatus` if `aggregateVersion` newer |
| `OrganizationSuspended` | Organization (PL-003) | Merge into `NgoProjection.verificationStatus` if `aggregateVersion` newer |
| `NgoCapabilitiesChanged` | Organization (PL-003) | Merge into `NgoProjection.capabilityCodes`/capacity fields if `aggregateVersion` newer |
| `OrganizationServiceAreaChanged` | Organization (PL-003) | Replace `NgoProjectionServiceArea` rows for the organization if `aggregateVersion` newer |
| `DonationPublished` | Donation (not yet specced) | Upsert `DonationProjection` if `aggregateVersion` newer (A-14) |
| `DonationUpdated` | Donation | Merge into `DonationProjection` if `aggregateVersion` newer |
| `DonationPaused` | Donation | Merge `listingStatus` if `aggregateVersion` newer |
| `DonationCancelled` | Donation | Merge `listingStatus` if `aggregateVersion` newer |
| `DonationExpired` | Donation | Merge `listingStatus` if `aggregateVersion` newer |
| `DonationReserved` | Reservation (producer per PL-000 design) | Merge `listingStatus` if `aggregateVersion` newer, so `Reservable` filtering excludes it |
| `DonationCompleted` | Fulfillment (producer per PL-000 design) | Merge `listingStatus` if `aggregateVersion` newer |

Matching emits only `AuditEventRecorded` (EVT-004); it is not a producer of any event another service's authoritative logic depends on.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Eligibility result exactly reflects the six checks, in fixed order

*For any* donation snapshot and organization snapshot that both satisfy the precondition (organization `VERIFIED`, donation `PUBLISHED` and reservable), evaluating `eligibility/evaluate` under any `PolicyVersion` returns `INELIGIBLE` with a `failedChecks` list equal to exactly the subsequence, in the fixed order (service-area, category, quantity/capacity, handling/storage, collection readiness, deadline), of the checks that independently fail for that input, and returns `ELIGIBLE` with an empty list if and only if every check passes; `score` is computed if and only if the result is `ELIGIBLE`.

**Validates: Requirements FR-021, FR-023, FR-024, FR-030**

### Property 2: Precondition failure dominates the six checks

*For any* donation snapshot and organization snapshot where the organization is not `VERIFIED` or the donation is not `PUBLISHED`-and-reservable, `eligibility/evaluate` returns `INELIGIBLE` with `failedChecks` equal to exactly `["ORG_NOT_VERIFIED_OR_DONATION_NOT_RESERVABLE"]`, regardless of whether the six checks would otherwise pass or fail.

**Validates: Requirements FR-022**

### Property 3: Match score is in range and deterministic

*For any* donation snapshot, organization snapshot and `PolicyVersion` for which `eligibility/evaluate` returns `ELIGIBLE`, `scoreMatch` returns an integer score in the closed range 0 to 100 inclusive, a non-empty `explanation`, and the `policyVersionId` equal to the `PolicyVersion`'s own id; calling `scoreMatch` twice with the same three inputs returns an identical score and an identical explanation.

**Validates: Requirements FR-030, FR-031, FR-032, FR-034**

### Property 4: Ranking respects score order, tie-breakers, then organization id

*For any* set of eligible `(organizationId, score)` pairs for one donation and any `PolicyVersion`, `rankMatches` returns them ordered by score descending; for any two entries with equal scores, ordered by the `PolicyVersion`'s configured tie-breaker sequence applied in order; for any two entries that still tie after every configured tie-breaker, ordered by `organizationId` ascending.

**Validates: Requirements FR-033**

### Property 5: Projection merge is monotonic in aggregate version

*For any* stored projection (or no stored projection) and any sequence of incoming versioned projections of the same aggregate, applying `mergeIfNewer` in sequence yields a final `aggregateVersion` equal to the maximum version seen, and applying any single incoming projection whose version is less than or equal to the currently stored version leaves the stored projection unchanged.

**Validates: Requirements FR-003, FR-004**

### Property 6: Duplicate event delivery has no additional effect

*For any* event and any starting projection state, applying the event's projection effect once and then applying the identical event (same `eventId`) a second time produces the same final projection state as applying it once, because the second delivery is recognized by the Inbox and skipped.

**Validates: Requirements FR-005**

### Property 7: Schema-invalid events never mutate a projection

*For any* malformed payload that fails validation against its event's registered schema, attempting to consume it leaves every projection row exactly as it was before the attempt.

**Validates: Requirements FR-006**

### Property 8: Marketplace filters are a strict conjunction

*For any* set of `DonationProjection` rows and any combination of category, geographic, pickup-window, quantity-range and handling/storage filters, every row returned by `queryMarketplace` satisfies every supplied filter, and no row that fails at least one supplied filter is returned.

**Validates: Requirements FR-010, FR-011, FR-013, FR-014, FR-015, FR-016**

### Property 9: Geographic filtering matches exactly within the radius

*For any* center point, radius and donation location, the donation is included in a geographic-filtered result if and only if its approximate location is within the radius of the center point under geodesic distance (inclusive at the boundary), including donations placed exactly at the radius distance.

**Validates: Requirements FR-012**

### Property 10: No private field ever appears in a public-facing shape

*For any* `DonationProjection`, `NgoProjection`, `MarketplaceListing`, recommendation entry or `eligibility/evaluate` response, serializing it to JSON produces no key or value drawn from the forbidden private-field set (exact address, exact coordinates, donor contact, NGO contact) recognized by `libs/contracts/src/private-data-guard.ts`.

**Validates: Requirements FR-001, FR-002, FR-017, PRV-001**

### Property 11: Approximate location is a pass-through, never a refinement

*For any* `DonationSnapshot` carrying an approximate location and precision, the `MarketplaceListing` derived from it carries the identical coordinates and a precision no finer than the source precision.

**Validates: Requirements PRV-002**

### Property 12: Recommendations contain only eligible entries

*For any* set of candidate donations or candidate NGOs and the current projections, every entry in a recommendation response has `Eligibility_Result` `ELIGIBLE` for the paired donation/NGO, and every entry carries a `Match_Score` and non-empty `Match_Explanation`.

**Validates: Requirements FR-040, FR-041**

### Property 13: Unconfigured policy state fails every dependent request closed

*For any* request to the marketplace, recommendation or `eligibility/evaluate` endpoints made while no `PolicyVersion` has `isActive = true`, the response is `503 POLICY_NOT_CONFIGURED` and no score or eligibility result is returned.

**Validates: Requirements FR-054**

### Property 14: Policy version creation rejects any missing required field

*For any* candidate `PolicyVersion` payload missing one or more of its required fields (any field under `eligibilityParameters`, `scoringWeights`, `tieBreakers`), `validatePolicyVersionCompleteness` reports at least one missing field path and creation is rejected with `POLICY_VERSION_INCOMPLETE`; for any payload with every required field present and well-typed, creation succeeds.

**Validates: Requirements FR-055**

### Redundancy notes

The eligible/ineligible branches originally drafted as separate items (FR-023, FR-024) are merged into Property 1 because they are two branches of the same check-outcome-to-result mapping. Property 10 subsumes narrower per-endpoint field-shape checks (FR-001, FR-002, FR-017): testing the general "no forbidden field anywhere" invariant against every output shape makes a separate check per endpoint redundant. Property 5 (version-ordering across a sequence of distinct updates) and Property 6 (exact redelivery of one event) are kept distinct even though both are forms of idempotence, because their generators and failure modes differ enough that collapsing them would hide bugs where one holds and the other does not — for example, a merge function that is correctly monotonic but an Inbox check that is missing. FR-052/FR-056 (activation effect, historical explainability) and FR-042 (Refresh_Lag field presence) are left as example/integration tests per the prework classification, not properties, because they describe a specific small state transition and a field-presence check rather than a behavior that varies meaningfully across a large input space.

## Error Handling

- Every handler-thrown error passes through the shared `errorHandler`, producing the `Safe_Error_Envelope` with a stable UPPER_SNAKE_CASE code (API-003) and `Cache-Control: no-store` where the response would otherwise carry caller-supplied snapshot data (SEC-008).
- `eligibility/evaluate` and `scoreMatch` never throw for a well-typed input; they return a typed result. A Zod parse failure on the request body is the only source of a thrown error on that route, mapped to `VALIDATION_FAILED`.
- `POLICY_NOT_CONFIGURED` (503) is returned by the policy-loading step of every public and internal endpoint that needs an eligibility or scoring decision, before any domain function runs, so a missing catalog value never surfaces as a wrong answer, only as a refusal.
- `PROJECTION_NOT_FOUND` (404) is returned when a marketplace detail or recommendation request names a `donationId`/`organizationId` with no projection row yet; the caller is told to retry once the owning service's event or a rebuild has caught up, never served a guessed shape.
- Event-consumption errors: a schema-validation failure routes straight to the dead-letter queue (no retry, since the message will never become valid). A handler exception (e.g., database timeout) is retried with bounded backoff per `testing.md`'s messaging tests, then dead-lettered after the configured retry limit.
- Projection rebuild errors: a failed page fetch from the owning service's bulk snapshot API stops the rebuild job at the last successfully committed cursor; already-committed batches are not rolled back, and the job is safely re-run from that cursor.

## Testing Strategy

**Property-based tests** (fast-check, already a workspace dependency, minimum 100 iterations each, tagged `// Feature: pl-006-marketplace-matching, Property N: <title>`): implement Properties 1 to 14 above, each as one property-based test against the pure domain functions (`evaluateEligibility`, `scoreMatch`, `rankMatches`, `mergeIfNewer`, `validatePolicyVersionCompleteness`) and, for Properties 8, 9, 10 and 12, against the query/serialization layer using generated projection rows and an in-memory or test-container-backed repository so the PostGIS SQL itself is exercised for Property 9.

**Unit tests**: one test per `AppError` factory (code, status, no leaked data); domain unit tests for named representative cases of each of the six eligibility checks (one pass case and one fail case per check, independent of the property test's randomized coverage); `validatePolicyVersionCompleteness` named-field-omission examples; tie-breaker direction (`ASC`/`DESC`) unit tests with two or three fixed fixtures.

**Integration tests** (real PostgreSQL/PostGIS container per `testing.md`): projection rebuild resumability after a simulated mid-batch interruption (FR-007, AC-016); policy activation sequence (activate A, score, activate B, re-fetch A's historical policy and confirm its stored score is still explainable, FR-052/FR-056); `GET /internal/v1/eligibility/evaluate` confirmed to issue no query against `donation_projection`/`ngo_projection` (FR-025, AC-017), verified by asserting no SQL statement referencing those tables executes during the call (a query-log assertion, not a mock, since this is a real-database integration test).

**Contract tests**: OpenAPI response validation for every public and internal route; event schema validation for every consumed event type against `libs/contracts/events/<EventType>.v1.schema.json`, including a deliberately malformed payload per event type to confirm dead-lettering (FR-006, Property 7).

**Concurrency tests**: two projection-update transactions for the same aggregate racing with out-of-order `aggregateVersion` values, confirming the higher version always wins regardless of commit order (extends Property 5 into a real-transaction setting); two simultaneous `PolicyVersion` activations, confirming the partial unique index leaves exactly one active row.

**Messaging tests**: correlation ID from a consumed event's AMQP header appears in the audit record written while processing it (EVT-006); a poison message (handler that always throws) reaches the dead-letter queue after the configured retry limit; a replayed event creates no duplicate projection effect (Property 6, exercised against the real Inbox table).

**Privacy tests**: Property 10 and Property 11 run against every response shape this service can produce, including error payloads, confirming no forbidden field ever appears; a dedicated test confirms the internal `eligibility/evaluate` response sets `Cache-Control: no-store`.

**E2E scope**: PL-006 contributes no Playwright E2E test on its own; it is exercised as part of the donor -> NGO -> fulfillment E2E flow once Donation and Reservation exist, at which point the marketplace read and the `eligibility/evaluate` call are both exercised end to end. No E2E test is added by this spec.
