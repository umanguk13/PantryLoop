# Requirements Document

## Introduction

PL-006 delivers the Matching Service domain: the NGO marketplace discovery projection, published-donation search and filtering, deterministic mandatory eligibility checks, deterministic scoring of eligible NGOs, visible-reason explanations, recommendations (never reservations), eligibility policy versioning and configuration, projection refresh from events, and public-safe, approximate-location payload shapes. It builds on the `apps/services/matching-service` skeleton delivered in PL-000 (health, readiness, metrics, correlation, error envelope, baseline `outbox`, `inbox` and `audit_event` tables).

Matching owns no donation truth and no organization truth. It never reads the Donation or Organization database. It consumes `OrganizationVerified`, `OrganizationSuspended`, `NgoCapabilitiesChanged`, `OrganizationServiceAreaChanged`, `DonationPublished`, `DonationUpdated`, `DonationPaused`, `DonationCancelled`, `DonationExpired`, `DonationReserved` and `DonationCompleted` events, and calls Donation's and Organization's `/internal/v1` snapshot APIs for projection rebuild, to build and maintain local, eventually consistent projections. Those projections serve marketplace discovery and recommendation display only. They never authorize a state change. Reservation re-evaluates every mandatory check at reservation time against Donation's and Organization's authoritative data through Matching's own pure `eligibility/evaluate` function, never against Matching's projection (ADR-0003, ADR-0006).

Status: DRAFT, waiting for Product Owner review. Items that need a Product Owner decision proceed on a documented assumption (section "Assumptions") and are listed in "Open decisions for Product Owner". No undecided value from `business-rules.md` ("Not decided yet") is invented in this document: matching weights, distance/service-area rules and food/handling/storage category catalogs are explicitly out of this document's authority and fail closed until supplied.

Depends on `.kiro/specs/pl-000-foundation` (skeleton, outbox/inbox, audit table, contracts, event envelope), `.kiro/specs/pl-003-organization-membership-verification` (Organization eligibility snapshot, bulk snapshots, capability and service-area events) and a Donation Service spec not yet written (PL-004/PL-005, referenced here only through its internal snapshot contract and events, which this document treats as a dependency to be confirmed, not invented). Cross-service decisions: ADR-0003 (cross-service interaction), ADR-0005 (microservice boundaries and data ownership), ADR-0006 (reservation integrity), ADR-0007 (event reliability). All are Proposed.

ID namespaces in this document are local to PL-006: `FR` functional, `NFR` non-functional, `SEC` security, `PRV` privacy, `DO` data ownership, `API` API, `EVT` event, `FS` failure scenario, `A` assumption, `OD` open decision, `AC` acceptance criterion. IDs are stable and are never renumbered or reused.

## Glossary

- **Matching_Service**: The Node.js/Express/TypeScript service at `apps/services/matching-service`, owning PostgreSQL schema `matching`, runtime role `matching_rt` and migration role `matching_mig`.
- **Donation_Service**: The service that owns donations, listing lifecycle and public/private location. Its `DonationSnapshot` and `DonationReservabilitySnapshot` internal contracts are consumed here; its own spec is not yet written and is referenced only as a dependency (A-14).
- **Organization_Service**: The service delivered by PL-003 that owns organizations, verification, capabilities and service areas, and serves `EligibilitySnapshot` and bulk snapshots.
- **Reservation_Service**: The service that calls `eligibility/evaluate` synchronously at reservation time with authoritative snapshots (ADR-0006). Not built in this spec.
- **Gateway**: The `apps/api-gateway` application. Routes `/marketplace`, `/matches` and `/match-policies` to Matching_Service and never routes `/internal/v1`.
- **Donation_Projection**: Matching's local, eventually consistent copy of a donation's marketplace-relevant fields, built from Donation events and the Donation snapshot API, keyed by `donationId` and `aggregateVersion`.
- **Ngo_Projection**: Matching's local, eventually consistent copy of an NGO's marketplace-relevant fields (verification status, capabilities, service areas), built from Organization events and the Organization snapshot API, keyed by `organizationId` and `aggregateVersion`.
- **Eligibility_Check**: One of the six mandatory, deterministic, non-scored checks of `business-rules.md` ("Matching"): service-area eligibility, food category acceptance, quantity and capacity compatibility, handling and storage compatibility, collection readiness, collection deadline suitability.
- **Eligibility_Result**: The outcome of evaluating all six Eligibility_Checks for one NGO against one donation: `ELIGIBLE` or `INELIGIBLE` with the ordered list of failed check reason codes.
- **Eligibility_Reason_Code**: A stable, machine-readable code identifying which Eligibility_Check failed (one code per check; see "Eligibility reason codes").
- **Match_Score**: An integer from 0 to 100 inclusive, computed only for an NGO with Eligibility_Result `ELIGIBLE`, under one Policy_Version's weights.
- **Match_Explanation**: The ordered list of human-readable (LLM-phraseable) reason entries, each naming a scoring factor and its contribution, that justifies a Match_Score. Never a source of the eligibility decision.
- **Policy_Version**: An immutable, numbered configuration of eligibility-check parameters, scoring weights, tie-breakers and the reason-code catalog in effect at one point in time. Mandatory checks themselves (the six) are fixed by this specification; a Policy_Version configures their parameters (thresholds, weights), not which checks exist.
- **Active_Policy_Version**: The single Policy_Version that new evaluations and recommendations use. Exactly one Policy_Version is active at a time.
- **Recommendation**: A ranked, explained list of eligible NGOs for one donation, computed from the current projections and the Active_Policy_Version, for display only. A Recommendation is never a reservation and confers no entitlement to collect.
- **Marketplace_Listing**: The public-safe, approximate-location projection of one `PUBLISHED` and reservable donation, as shown to NGO users browsing or searching.
- **Approximate_Location**: Locality name and coarse coordinates/distance band, with no exact address and no exact coordinates, consistent with `security.md`'s location-privacy rule.
- **Reservable**: A donation whose Donation_Projection shows listing status `PUBLISHED`, collection deadline in the future, and no active reservation, per the authoritative status Donation itself owns; Matching's own copy of this flag is a projection, not an authorization.
- **Refresh_Lag**: The time between an upstream event's `occurredAt` and the moment the corresponding projection write is durably applied.
- **Policy_Config_Catalog**: The Product-Owner-supplied reference data this spec depends on and never invents: scoring weights, tie-breakers, distance/service-area rules, and the food/handling/storage category catalogs owned by Donation and Organization that Matching's checks reference by code.
- **Internal_API**: Routes under `/internal/v1`, reachable only on the private network and protected by Service_Tokens.
- **Service_Token**: A short-lived signed token carrying caller, audience and scopes, verified through `ServiceIdentityVerifier` from `libs/backend/common`.
- **Outbox**: The transactional table that records an event in the same transaction as the state change.
- **Inbox**: The idempotent-consumer table recording one row per `(eventId, consumer)`, preventing duplicate projection effects from a replayed event.
- **Safe_Error_Envelope**: The `{ error: { code, message, correlationId, details? } }` response shape with a stable code.

## Requirements

### Objective

Provide a deterministic, explainable, privacy-preserving marketplace discovery and matching projection so that verified NGOs can search and filter published donations, see which donations they are eligible to reserve and why, see a deterministic 0-100 score and visible reasons for eligible donations, and receive recommendations that are advisory only, while Reservation independently re-validates every mandatory check against authoritative data before any reservation commits.

### Business context

PantryLoop orchestrates food rescue between donors and NGOs. `business-rules.md` fixes six mandatory eligibility checks (not scored) and requires that scoring run only on eligible NGOs, be deterministic, versioned, carry tie-breakers and visible reasons, and never be decided by an LLM. `architecture.md`'s critical invariants require that Matching's projections never authorize a state change and that Reservation re-validate synchronously against authoritative data at reservation time, never against Matching's projection. `security.md`'s location-privacy rule requires that marketplace payloads carry only approximate locality and coordinates, never an exact address or private coordinates. This spec is the discovery and recommendation layer; it is not the reservation gate.

### Scope

In PL-006:

- The Donation_Projection and Ngo_Projection tables and their event-driven and snapshot-driven maintenance (build, refresh, invalidate, rebuild from the owner's snapshot API).
- Marketplace listing search and filtering: category, geographic proximity (PostGIS, explicit tested SQL), pickup availability window, quantity range, storage/handling requirement tags, free-text match on food name/category (scope of free-text matching is an open decision, OD-10).
- The six mandatory Eligibility_Checks as a pure, versioned function (`eligibility/evaluate`) over supplied Donation and Organization snapshots, with stable Eligibility_Reason_Codes, usable both for Matching's own projection-based display and for Reservation's authoritative call.
- Deterministic 0-100 scoring over eligible NGOs only, under the Active_Policy_Version's weights and tie-breakers, with a Match_Explanation.
- Policy_Version configuration, storage, activation and versioning, with fail-closed behavior when a required policy value is unset.
- Recommendation read endpoints for a donation (ranked eligible NGOs) and for an NGO (ranked eligible donations), both advisory.
- Public-safe marketplace listing responses carrying only Approximate_Location and no private data.
- Internal `eligibility/evaluate` endpoint for Reservation's synchronous, authoritative-data call.
- Event consumption with an idempotent inbox, dead-letter handling for poison messages, and projection staleness/version handling.
- OpenAPI for public and internal routes, event-consumption contracts, Prisma schema and migration, bootstrap SQL review, tests per `testing.md`.
- Gateway route-policy entries for `/marketplace`, `/matches`, `/match-policies` (a change request to PL-002 artifacts, not a rewrite).

### Out of scope

- Donation listing lifecycle, donor-side donation management, donation images, and the authoritative reservability flag (Donation Service, a spec not yet written). PL-006 only projects what Donation publishes.
- Organization registration, verification workflow, capability and service-area management (PL-003). PL-006 only projects what Organization publishes.
- Reservation creation, the active-reservation unique-index invariant, and the authoritative re-evaluation call path's transaction boundary (Reservation Service). PL-006 supplies the pure `eligibility/evaluate` function Reservation calls; it does not own the reservation decision or commit.
- Fulfillment, notification delivery, and impact accounting.
- Donor approval and exact-address disclosure (ADR-0002, Fulfillment-owned). PL-006 never receives, stores or displays an exact address or exact coordinates.
- Any LLM-authored eligibility or scoring decision. An LLM may only phrase an existing Match_Explanation's wording in a later spec; this spec defines no such integration.
- Defining matching weights, distance/service-area rules, or food/handling/storage category catalogs. These are Policy_Config_Catalog values owned by the Product Owner (and, for category catalogs, co-owned with Donation's and Organization's specs) and are listed as open decisions here, never invented.
- Angular, Capacitor and Electron screens (PL-001 and later feature specs).
- Provisioning of any cloud resource. Nothing is provisioned by this spec.
- Retention and deletion policy values, SLOs, and any other value listed under "Not decided yet" in `business-rules.md`.
- PL-015. This spec does not create or reference any PL-015 artifact.

### Actors

- **NGO user** (`NGO_ADMIN`, `NGO_STAFF`): Browses and searches the marketplace, reads recommendations and explanations for their own organization.
- **Reservation_Service**: Calls the internal `eligibility/evaluate` endpoint with a Service_Token, supplying its own freshly fetched Donation and Organization snapshots.
- **Platform_Admin**: Reads and activates Policy_Versions, reads projection health.
- **Donation_Service, Organization_Service**: Event producers and snapshot-API providers that Matching consumes; never callers of Matching's domain logic.
- **Product Owner**: Decides the open decisions below, including every Policy_Config_Catalog value.

### Functional requirements

#### Marketplace discovery and projections

- FR-001. THE Matching_Service SHALL maintain one Donation_Projection row per donation, keyed by `donationId`, carrying only marketplace-relevant fields (listing status, category, quantity and unit, collection deadline, pickup availability window, approximate location, handling/storage tags, `aggregateVersion`) and no exact address or exact coordinates.
- FR-002. THE Matching_Service SHALL maintain one Ngo_Projection row per NGO organization, keyed by `organizationId`, carrying only marketplace-relevant fields (verification status, active Service_Areas, Capability_Set version and codes, `aggregateVersion`) and no private contact or private location data.
- FR-003. WHEN Matching_Service consumes a `DonationPublished`, `DonationUpdated`, `DonationPaused`, `DonationCancelled`, `DonationExpired`, `DonationReserved` or `DonationCompleted` event, THE Matching_Service SHALL apply it to the Donation_Projection only if the event's `aggregateVersion` is strictly greater than the projection's stored `aggregateVersion`, and SHALL otherwise discard the event without modifying the projection.
- FR-004. WHEN Matching_Service consumes an `OrganizationVerified`, `OrganizationSuspended`, `NgoCapabilitiesChanged` or `OrganizationServiceAreaChanged` event, THE Matching_Service SHALL apply it to the Ngo_Projection only if the event's `aggregateVersion` is strictly greater than the projection's stored `aggregateVersion`, and SHALL otherwise discard the event without modifying the projection.
- FR-005. THE Matching_Service SHALL record, for every consumed event, an Inbox row keyed by `(eventId, consumer)` in the same transaction as the projection write, and SHALL discard a re-delivered event whose `(eventId, consumer)` already exists in the Inbox without reapplying its effect.
- FR-006. IF a consumed event cannot be parsed against its registered schema, THEN THE Matching_Service SHALL route it to the dead-letter queue without acknowledging normal processing and SHALL NOT modify any projection.
- FR-007. WHEN a Platform_Admin or an internal rebuild job requests a full projection rebuild for Donation or for Organization, THE Matching_Service SHALL page through the owning service's bulk snapshot API by cursor, replace the affected projection rows transactionally in batches, and SHALL NOT serve partial-batch state to a concurrent read as the authoritative current state of the rebuild.
- FR-008. THE Matching_Service SHALL expose a readiness indicator of projection staleness (maximum observed `Refresh_Lag` across consumed event types) for operational visibility, and SHALL NOT use that indicator to authorize or block any request.

#### Marketplace search and filtering

- FR-010. WHEN an NGO user requests the marketplace listing with no filter, THE Matching_Service SHALL return only Donation_Projection rows that are `Reservable`, ordered by a stable key, with cursor pagination.
- FR-011. WHERE a category filter is supplied, THE Matching_Service SHALL return only Marketplace_Listing rows whose category matches one of the supplied values.
- FR-012. WHERE a geographic filter (center point and radius, or the caller NGO's own Service_Areas) is supplied, THE Matching_Service SHALL return only Marketplace_Listing rows whose donation location, evaluated through tested PostGIS distance SQL, falls within the supplied or implied area.
- FR-013. WHERE a pickup-availability-window filter is supplied, THE Matching_Service SHALL return only Marketplace_Listing rows whose collection deadline and pickup window overlap the supplied window.
- FR-014. WHERE a quantity-range filter is supplied, THE Matching_Service SHALL return only Marketplace_Listing rows whose quantity falls within the supplied minimum and maximum.
- FR-015. WHERE a storage/handling-requirement filter is supplied, THE Matching_Service SHALL return only Marketplace_Listing rows whose handling/storage tags are a superset of the supplied required tags.
- FR-016. THE Matching_Service SHALL combine every supplied filter with logical AND.
- FR-017. THE Matching_Service SHALL return each Marketplace_Listing with Approximate_Location only, and SHALL NOT include exact address, exact coordinates, donor private contact, or any field not listed in FR-001's public-safe projection.
- FR-018. IF the caller NGO organization's Verification_Status, read from its own Ngo_Projection, is not `VERIFIED`, THEN THE Matching_Service SHALL reject a marketplace or recommendation request with HTTP 403 and the stable code `NGO_NOT_VERIFIED`.

#### Eligibility evaluation

- FR-020. THE Matching_Service SHALL implement `eligibility/evaluate` as a pure function of one donation snapshot, one organization snapshot and one Policy_Version, with no database read or write and no network call inside the function body.
- FR-021. THE Matching_Service SHALL evaluate, for every call to `eligibility/evaluate`, exactly these six Eligibility_Checks in this fixed order, each independently pass/fail: (1) service-area eligibility, (2) food category acceptance, (3) quantity and capacity compatibility, (4) handling and storage compatibility, (5) collection readiness, (6) collection deadline suitability.
- FR-022. THE Matching_Service SHALL treat the organization's Verification_Status being `VERIFIED` and active, and the donation's listing status being `PUBLISHED` and reservable, as preconditions evaluated before the six Eligibility_Checks, and SHALL return `INELIGIBLE` with the stable precondition reason code immediately when a precondition fails, without evaluating the six checks.
- FR-023. IF any one of the six Eligibility_Checks fails, THEN THE Matching_Service SHALL return Eligibility_Result `INELIGIBLE` carrying the Eligibility_Reason_Code of every failed check, in the fixed order of FR-021, and SHALL compute no Match_Score.
- FR-024. WHEN all six Eligibility_Checks pass, THE Matching_Service SHALL return Eligibility_Result `ELIGIBLE` carrying an empty failed-check list.
- FR-025. THE Matching_Service SHALL expose `eligibility/evaluate` on the Internal_API for Reservation's authoritative, synchronous call, accepting the caller-supplied donation snapshot, organization snapshot and Policy_Version identifier as request parameters, and SHALL NOT read Matching's own projection to answer this call.
- FR-026. THE Matching_Service SHALL make the identical `eligibility/evaluate` function available to its own marketplace and recommendation read paths, applied to projection-sourced snapshots, so that the displayed eligibility reasons are produced by the same logic Reservation uses, differing only in snapshot freshness.

#### Scoring

- FR-030. THE Matching_Service SHALL compute a Match_Score only for an NGO with Eligibility_Result `ELIGIBLE` for the given donation, as an integer in the closed range 0 to 100 inclusive.
- FR-031. THE Matching_Service SHALL compute the Match_Score as a deterministic function of the donation snapshot, the organization snapshot and the Active_Policy_Version's weights, so that two evaluations of the same snapshots and Policy_Version produce the same Match_Score.
- FR-032. THE Matching_Service SHALL compute the Match_Score under the versioned weights of exactly one named Policy_Version, and SHALL record which Policy_Version produced each stored or returned score.
- FR-033. WHEN two or more eligible NGOs for one donation receive an equal Match_Score, THE Matching_Service SHALL order them by the Active_Policy_Version's configured tie-breaker sequence, applied in order until the tie is broken, and SHALL fall back to `organizationId` ascending if every configured tie-breaker still ties.
- FR-034. THE Matching_Service SHALL return, with every Match_Score, a Match_Explanation listing each scoring factor that contributed and its effect, in a stable order, so that the score is never returned without a visible reason.
- FR-035. THE Matching_Service SHALL NOT delegate any part of the Eligibility_Check or Match_Score decision to a large language model; an LLM integration, if added by a later spec, may only rephrase an already-computed Match_Explanation's wording.

#### Recommendations

- FR-040. WHEN an NGO user requests recommendations for their own organization, THE Matching_Service SHALL return eligible donations only, each with its Match_Score, Match_Explanation and the Policy_Version used, ranked highest score first with FR-033's tie-break order, and SHALL label the response as a recommendation, not a reservation.
- FR-041. WHEN a donor or a Platform_Admin requests recommended NGOs for one donation, THE Matching_Service SHALL return eligible NGOs only, each with its Match_Score, Match_Explanation and the Policy_Version used, ranked the same way, and SHALL label the response as a recommendation, not a reservation.
- FR-042. THE Matching_Service SHALL compute every Recommendation from the current Donation_Projection and Ngo_Projection state and the Active_Policy_Version, and SHALL mark the response with the projection's observed `Refresh_Lag` so that a caller can see how current the recommendation is.
- FR-043. THE Matching_Service SHALL NOT create, modify or reference any reservation record, and SHALL expose no endpoint that commits a reservation.

#### Policy configuration and versioning

- FR-050. THE Matching_Service SHALL store each Policy_Version as an immutable row once created: eligibility-check parameters, scoring weights, tie-breaker sequence and the Eligibility_Reason_Code catalog in effect.
- FR-051. THE Matching_Service SHALL maintain exactly one Active_Policy_Version at any time, and SHALL use it for every new evaluation, score and Recommendation unless the caller of the internal `eligibility/evaluate` endpoint explicitly names a different existing Policy_Version.
- FR-052. WHEN a Platform_Admin activates an existing Policy_Version, THE Matching_Service SHALL make it the Active_Policy_Version for every subsequent request without requiring a service restart, and SHALL record the change with an actor and timestamp.
- FR-053. IF a request depends on a Policy_Version identifier that does not exist, THEN THE Matching_Service SHALL reject it with HTTP 404 and the stable code `POLICY_VERSION_NOT_FOUND`.
- FR-054. IF no Active_Policy_Version is configured, THEN THE Matching_Service SHALL reject every marketplace, recommendation and `eligibility/evaluate` request with HTTP 503 and the stable code `POLICY_NOT_CONFIGURED`, and SHALL NOT substitute an invented default weight, distance rule or category catalog.
- FR-055. THE Matching_Service SHALL validate that a Policy_Version's scoring weights, service-area/distance parameters and category-catalog references come only from configuration or seeded reference data the Product Owner supplies, and SHALL reject creation of a Policy_Version missing a required parameter with the stable code `POLICY_VERSION_INCOMPLETE`.
- FR-056. THE Matching_Service SHALL keep every previously active Policy_Version readable after a new one is activated, so that a past score can be explained under the Policy_Version that produced it.

### Non-functional requirements

- NFR-001. THE Matching_Service SHALL compile under the workspace's strict TypeScript configuration with no `any` lacking a justified comment.
- NFR-002. THE Matching_Service SHALL keep `eligibility/evaluate` and the scoring function in the domain layer with no framework or ORM imports, and SHALL cover them with pure unit and property tests.
- NFR-003. THE Matching_Service SHALL validate every external input at the boundary with Zod and SHALL return the Safe_Error_Envelope for every failure.
- NFR-004. THE Matching_Service SHALL write all logs as structured JSON carrying the correlation ID, SHALL redact secrets through `libs/backend/common`, and SHALL never log an exact address, exact coordinates, phone number or email, none of which this service stores.
- NFR-005. THE Matching_Service SHALL store timestamps in UTC.
- NFR-006. THE Matching_Service SHALL make projection application from a consumed event idempotent through the Inbox, and SHALL make Policy_Version activation idempotent (activating an already-active version has no additional effect).
- NFR-007. THE Matching_Service SHALL apply cursor pagination to every list endpoint using the convention of `docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md` section 18, with the default and maximum `limit` set by configuration.
- NFR-008. THE Matching_Service SHALL accept Unicode in free-text search input and SHALL return UTF-8.
- NFR-009. THE Matching_Service SHALL expose no behavior that requires the Gateway to be trusted as the only check; the internal `eligibility/evaluate` endpoint re-validates the Service_Token itself.
- NFR-010. THE Matching_Service SHALL start with technical configuration (database, RabbitMQ, JWKS/service-identity keys) validated and SHALL refuse to start on invalid technical configuration, while an unset Policy_Config_Catalog value SHALL fail only the dependent endpoint with `POLICY_NOT_CONFIGURED`.
- NFR-011. THE Matching_Service SHALL answer a marketplace or recommendation read entirely from its own projections and configuration, with no synchronous call to Donation_Service or Organization_Service on the read path.

### Security requirements

- SEC-001. THE Matching_Service SHALL authenticate every `/api/v1` request through the shared user-token middleware, accepting only a token with a non-empty `sub` and `role` equal to `authenticated`.
- SEC-002. THE Matching_Service SHALL authorize every `/api/v1` marketplace and recommendation request on the caller's active NGO membership and that NGO's Verification_Status, and SHALL treat UI hiding and Gateway routing as non-authoritative.
- SEC-003. THE Matching_Service SHALL authenticate every `/internal/v1` request through a Service_Token verified by `ServiceIdentityVerifier`, checking audience and every required scope, and SHALL reject any `/internal/v1` request that carries only a user token.
- SEC-004. THE Matching_Service SHALL NOT expose any route that accepts an exact address or exact coordinates as input or returns one as output.
- SEC-005. THE Matching_Service SHALL rate-limit the marketplace search route and the internal `eligibility/evaluate` route through the Gateway's configured classes and through its own limits.
- SEC-006. THE Matching_Service SHALL configure the `matching_rt` role with DML on its own schema and no DDL, `matching_mig` with DDL on its own schema, and neither role with rights on another service's schema.
- SEC-007. THE Matching_Service SHALL grant `matching_rt` only INSERT and SELECT on `audit_event`, so that update and delete are rejected by the database.
- SEC-008. THE Matching_Service SHALL set `Cache-Control: no-store` on every response from the internal `eligibility/evaluate` endpoint, consistent with the no-store handling of disclosure-adjacent internal reads.

### Privacy requirements

- PRV-001. THE Matching_Service SHALL never store, log, cache or return an exact address, exact coordinates, donor private contact, or NGO private contact in any Donation_Projection row, Ngo_Projection row, Marketplace_Listing, Recommendation, event, log, audit record or error payload.
- PRV-002. THE Matching_Service SHALL derive Approximate_Location for every Marketplace_Listing only from the approximate fields already present in the Donation snapshot or `DonationPublished`/`DonationUpdated` event payload, and SHALL NOT compute or request a more precise location than its upstream source provides.
- PRV-003. THE Matching_Service SHALL keep event payload field names it consumes and emits clear of the forbidden names recognized by `libs/contracts/src/private-data-guard.ts`.
- PRV-004. THE Matching_Service SHALL NOT participate in the ADR-0002 disclosure-grant flow and SHALL expose no endpoint that releases a private address or private contact.

### Data ownership requirements

- DO-001. THE Matching_Service SHALL own and be the only writer of the data of schema `matching`: Donation_Projection, Ngo_Projection, Policy_Version, Recommendation cache (if any), outbox, inbox and audit events.
- DO-002. THE Matching_Service SHALL use only schema `matching`, through roles `matching_rt` (runtime) and `matching_mig` (migration), and SHALL never read another service's schema or database.
- DO-003. THE Matching_Service SHALL treat every Donation_Projection and Ngo_Projection field as a non-authoritative copy; Donation_Service and Organization_Service remain the sole source of truth for their respective data.
- DO-004. THE Matching_Service SHALL serve other services only through its Internal_API (`eligibility/evaluate`) and SHALL NOT import or share ORM models with another service.
- DO-005. THE Matching_Service SHALL NOT own reservation, fulfillment, impact or notification data, and SHALL NOT own a donation's pickup location or an organization's private location.

### API requirements

- API-001. THE Matching_Service SHALL serve all public routes under `/api/v1/marketplace`, `/api/v1/matches` and `/api/v1/match-policies`, because the Gateway routes only those prefixes to this service, and SHALL document them in `apps/services/matching-service/openapi.yaml` (OpenAPI 3.x).
- API-002. THE Matching_Service SHALL serve all Internal_API routes under `/internal/v1`, documented in the same OpenAPI file under a distinct tag, and SHALL never be routed by the Gateway.
- API-003. THE Matching_Service SHALL return the Safe_Error_Envelope for every error and SHALL use stable codes in UPPER_SNAKE_CASE.
- API-004. THE Matching_Service SHALL validate its runtime responses against the OpenAPI document in contract tests.
- API-005. THE Matching_Service SHALL list the route set in section "API route inventory" below and SHALL add no undocumented route.
- API-006. THE Matching_Service SHALL pass the `Accept-Language` header through without localizing error messages.

**API route inventory** (public, behind the Gateway; every route is authenticated):

| Area | Method and path | Allowed actors |
|---|---|---|
| Marketplace | `GET /api/v1/marketplace` (filters as query parameters, cursor pagination) | NGO roles of a `VERIFIED` organization |
| Marketplace detail | `GET /api/v1/marketplace/{donationId}` (Marketplace_Listing plus the caller NGO's own Eligibility_Result and Match_Score if eligible) | NGO roles of a `VERIFIED` organization |
| Recommendations for NGO | `GET /api/v1/matches/for-ngo` (caller's own organization, cursor pagination) | NGO roles of a `VERIFIED` organization |
| Recommendations for donation | `GET /api/v1/matches/for-donation/{donationId}` | Donor roles who own the donation (ownership checked via Donation's snapshot), Platform_Admin |
| Policy versions | `GET /api/v1/match-policies`, `GET /api/v1/match-policies/{id}` | Platform_Admin, read-only for others per OD-13 |
| Policy activation | `POST /api/v1/match-policies/{id}/activate` | Platform_Admin |
| Policy creation | `POST /api/v1/match-policies` | Platform_Admin, gated by PO-supplied Policy_Config_Catalog (OD-01 to OD-04) |

**Internal route inventory** (`/internal/v1`, Service_Token required, scopes are proposals):

| Method and path | Scope | Consumer |
|---|---|---|
| `POST /internal/v1/eligibility/evaluate` | `matching:evaluate` | Reservation_Service (authoritative, synchronous) |
| `GET /internal/v1/match-policies/active` | `matching:read-policy` | Reservation_Service (to learn the current Policy_Version identifier) |

### Event requirements

- EVT-001. THE Matching_Service SHALL consume `OrganizationVerified`, `OrganizationSuspended`, `NgoCapabilitiesChanged`, `OrganizationServiceAreaChanged`, `DonationPublished`, `DonationUpdated`, `DonationPaused`, `DonationCancelled`, `DonationExpired`, `DonationReserved` and `DonationCompleted`, and SHALL consume no other event type in PL-006.
- EVT-002. THE Matching_Service SHALL validate every consumed event against its registered JSON Schema at `libs/contracts/events/<EventType>.v1.schema.json` before applying it, and SHALL route a schema-invalid event to the dead-letter queue (FR-006).
- EVT-003. THE Matching_Service SHALL apply the Inbox idempotency check (FR-005) before any projection mutation for every consumed event.
- EVT-004. THE Matching_Service SHALL emit no domain event in PL-006 other than `AuditEventRecorded`, because Matching's projections and policy state are not inputs to any other service's authoritative decision.
- EVT-005. THE Matching_Service SHALL retry a failed event-handler execution with bounded backoff and SHALL route the event to the dead-letter queue after the configured retry limit, per `testing.md`'s messaging tests.
- EVT-006. THE Matching_Service SHALL carry the RabbitMQ message header `correlationId` from the consumed event into any audit record it writes while processing that event.

### Failure scenarios

| ID | Scenario | Stable code | HTTP status |
|---|---|---|---|
| FS-001 | Missing, malformed or wrong-role user token on `/api/v1` | `UNAUTHENTICATED` | 401 |
| FS-002 | Expired user token | `TOKEN_EXPIRED` | 401 |
| FS-003 | Caller NGO not `VERIFIED` | `NGO_NOT_VERIFIED` | 403 |
| FS-004 | Caller requests a donation-recommendation for a donation they do not own and is not Platform_Admin | `FORBIDDEN` | 403 |
| FS-005 | Invalid body or query | `VALIDATION_FAILED` | 400 |
| FS-006 | Referenced Policy_Version does not exist | `POLICY_VERSION_NOT_FOUND` | 404 |
| FS-007 | No Active_Policy_Version configured, or a required Policy_Config_Catalog value is unset | `POLICY_NOT_CONFIGURED` | 503 |
| FS-008 | Policy_Version creation missing a required parameter | `POLICY_VERSION_INCOMPLETE` | 422 |
| FS-009 | Donation or NGO referenced in a request has no projection row yet (not yet observed via event or rebuild) | `PROJECTION_NOT_FOUND` | 404 |
| FS-010 | Internal call with user token only, wrong audience or missing scope | `FORBIDDEN` | 403 |
| FS-011 | Internal call with expired or malformed Service_Token | `UNAUTHENTICATED` | 401 |
| FS-012 | Database unavailable | `UPSTREAM_UNAVAILABLE` | 503 |
| FS-013 | RabbitMQ unavailable | Writes succeed where possible, consumption pauses, `/ready` reports `degraded` | not applicable |
| FS-014 | Poison message (repeated handler failure) | Routed to dead-letter queue, no projection effect | not applicable |
| FS-015 | Projection rebuild interrupted mid-batch | Prior committed batches remain, rebuild resumes from last cursor, no partial-batch state exposed as final | not applicable |

### Dependencies

- PL-000: skeleton, `libs/backend/common` (errors, logger, correlation, outbox, inbox, health, service identity interface), `libs/contracts` (envelopes, private-data guard, event schemas), Docker Compose PostgreSQL/PostGIS and RabbitMQ, baseline migration, `database/matching/bootstrap.sql`.
- PL-003: `EligibilitySnapshot`, bulk snapshot endpoint, `OrganizationVerified`, `OrganizationSuspended`, `NgoCapabilitiesChanged`, `OrganizationServiceAreaChanged` event contracts and payload shapes.
- A Donation Service spec (PL-004 or PL-005, not yet written): `DonationSnapshot`, bulk snapshot endpoint, `DonationPublished`, `DonationUpdated`, `DonationPaused`, `DonationCancelled`, `DonationExpired`, `DonationReserved`, `DonationCompleted` event contracts and payload shapes, and the food/handling/storage category catalogs it owns. PL-006 tasks that need the concrete contract are blocked until that spec fixes it; this document assumes only the field names implied by `business-rules.md` and the PL-000 event table (A-14).
- A Reservation Service spec (not yet written): the consumer of `eligibility/evaluate`, confirming the exact request/response contract this document proposes.
- ADR-0003, ADR-0005, ADR-0006, ADR-0007 (all Proposed).
- `docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md` for header names, pagination and error codes.
- PostGIS extension in the local PostgreSQL container for geographic filtering SQL.

### Assumptions

- A-01. The marketplace is read-only for NGOs: no write path in this spec changes a donation or organization record. Every write in this spec is confined to Matching's own schema (projections, policy versions).
- A-02. `Reservable` as used in filtering means the Donation_Projection's own copy of listing status and deadline; it is explicitly a display convenience, not the authorization Reservation performs (DO-003, critical invariant 2 of `architecture.md`).
- A-03. The free-text search field, if implemented, matches only on food name and category already present in the projection, with no new field introduced. Its ranking algorithm and whether it is offered at all is OD-10.
- A-04. Geographic filtering accepts either an explicit center/radius or "within my Service_Areas," both evaluated with PostGIS; exact distance/service-area rules (precision, maximum radius, how a polygon Service_Area is tested) are not invented here and are OD-02.
- A-05. Policy_Version is created and activated only by a Platform_Admin through the public API in Phase 1; no self-service NGO or donor configuration exists.
- A-06. A Recommendation computed from stale projections is still returned (fail open on staleness, fail closed on missing data), with `Refresh_Lag` surfaced so the caller can judge currency; Reservation never relies on this path.
- A-07. The six Eligibility_Checks' specific pass/fail thresholds (for example, how "collection readiness" is determined, or what counts as a capacity match) are supplied by the Policy_Config_Catalog per check; this document fixes the six checks and their order and reason codes, not their internal thresholds (OD-03 to OD-06).
- A-08. Tie-breaker fields (for example distance ascending, then NGO capacity descending) are configured per Policy_Version, not hardcoded; the specific tie-breaker fields are OD-07.
- A-09. The scoring weight model (which factors, how combined, whether linear or otherwise) is OD-08; this document fixes only the 0-100 range, determinism, versioning and visible-reason requirements.
- A-10. `eligibility/evaluate`'s request/response contract shape in this document (snapshot-in, result-out) is a proposal pending confirmation by the Donation and Reservation specs; field names inside each snapshot are illustrative pending those specs (A-14, OD-11).
- A-11. No caching layer (Redis) is required for correctness in Phase 1; Matching's own PostgreSQL projection tables are the sole read source. Redis use for rate limiting is covered by the Gateway spec, not duplicated here.
- A-12. Projection rebuild is triggered by an internal/admin action in Phase 1, not on a fixed schedule; whether a scheduled rebuild is needed is OD-12.
- A-13. Donation and NGO snapshot payload field names referenced in this document (category, quantity and unit, collection deadline, pickup window, handling/storage tags, Service_Areas, Capability_Set) are taken from `business-rules.md` and the PL-000 event table and are subject to change once the Donation Service spec is written; this document does not fix a Prisma column list for those upstream fields beyond what Matching itself stores.
- A-14. The Donation Service spec does not exist yet. Tasks that implement the concrete Donation event/snapshot consumer are marked blocked in `tasks.md` until that spec is approved; this spec's `eligibility/evaluate` function, scoring function and policy model are designed so that only the adapter mapping an upstream payload to Matching's internal snapshot type needs to change when that spec lands.

### Open decisions for Product Owner

Each item names the assumption used meanwhile and the tasks that stay blocked until it is decided. None of these values is set in this document. Items OD-01 to OD-09 are the Policy_Config_Catalog this spec explicitly does not invent, per `business-rules.md`'s "Not decided yet" list and this task's instructions.

- OD-01. Food category catalog (codes, hierarchy, synonyms) and which donor/NGO declarations populate category acceptance. Assumption: well-formed codes only until the catalog exists; the category-acceptance check fails closed with `POLICY_NOT_CONFIGURED` for any code outside a configured allowlist.
- OD-02. Service-area and distance rules: how a radius or polygon Service_Area is tested against a donation's approximate location, maximum search radius, precision/coarsening applied before the PostGIS test. Assumption: `ST_DWithin`/`ST_Contains`-style tested SQL exists in the design but the actual radius and precision values are unset and fail closed.
- OD-03. Quantity and capacity compatibility rule: units, conversion, NGO capacity declaration source and comparison rule (exact, minimum, range). Assumption: comparison is unit-exact pending catalog; mismatched units fail the check rather than attempting conversion.
- OD-04. Handling and storage compatibility rule: which NGO capability codes satisfy which donation handling/storage tags. Assumption: exact tag-set superset match (FR-015's filter rule) pending the capability-to-tag mapping catalog.
- OD-05. Collection readiness model: what signal (standing capability flag, real-time availability, staffing) determines this check. Assumption: the NGO's Capability_Set carries a readiness flag once the catalog defines one; until then the check fails closed.
- OD-06. Collection deadline suitability rule: how much lead time an NGO needs relative to the donation's collection deadline. Assumption: no lead-time buffer is applied beyond "deadline is in the future" pending a configured minimum lead time.
- OD-07. Tie-breaker field sequence and its tiebreak directions (ascending/descending) per field. Assumption: `organizationId` ascending only, until a richer sequence is approved.
- OD-08. Scoring weight model per factor (distance, capacity match quality, historical reliability if any, responsiveness) and their relative weights. Assumption: no Policy_Version can be created or activated until at least one complete weight set is supplied; `POLICY_NOT_CONFIGURED` blocks every scored read until then.
- OD-09. Whether a "historical reliability" or "no-show history" factor is part of scoring at all, given `business-rules.md`'s rule that repeated no-show patterns trigger admin review, not automatic exclusion. Assumption: no such factor exists until approved, to avoid an undecided penalty mechanism.
- OD-10. Whether free-text search is offered, and if so, its matching/ranking algorithm (exact substring, fuzzy, weighted). Assumption: not offered in the first version; structured filters only.
- OD-11. The exact `DonationSnapshot`, `OrganizationEligibilitySnapshot` and `eligibility/evaluate` request/response field names and types, to be fixed jointly with the Donation and Reservation specs. Assumption: the illustrative shapes in this document's design are placeholders subject to that joint confirmation.
- OD-12. Whether a scheduled (cron-style) full projection rebuild is needed in addition to admin-triggered rebuild, and its cadence. Assumption: admin-triggered only in Phase 1.
- OD-13. Whether non-admin users (donors, NGOs) may read Policy_Version metadata (weights visibility) or only the resulting Match_Explanation. Assumption: Policy_Version detail is Platform_Admin-only; all other actors see only Match_Explanation text, not raw weights.
- OD-14. Rate-limit thresholds for marketplace search and `eligibility/evaluate` (values, not the mechanism). Assumption: Gateway's existing `general`/`sensitive` classes apply; exact numeric thresholds are an engineering value, not re-litigated here.
- OD-15. Retention of superseded Policy_Versions and of stale projection rows for donations long completed/expired. Assumption: nothing is deleted in Phase 1.

### Acceptance criteria

- AC-001. WHEN an NGO user of a `VERIFIED` organization requests the marketplace with no filter, THE Matching_Service SHALL return only `Reservable` Marketplace_Listing rows with Approximate_Location and no private field (FR-010, FR-017).
- AC-002. WHEN an NGO user of a non-`VERIFIED` organization requests the marketplace, THE Matching_Service SHALL respond 403 `NGO_NOT_VERIFIED` (FR-018).
- AC-003. WHEN a category filter, a geographic filter, a pickup-window filter, a quantity-range filter and a storage/handling filter are all supplied together, THE Matching_Service SHALL return only listings satisfying every filter (logical AND) (FR-016).
- AC-004. WHEN a geographic filter with a center point and radius is supplied, THE Matching_Service SHALL return only donations whose projected approximate location falls within that radius, verified by a PostGIS distance query with a test asserting correct inclusion and exclusion at the radius boundary (FR-012).
- AC-005. WHEN `eligibility/evaluate` is called with snapshots that fail the service-area check, THE Matching_Service SHALL return `INELIGIBLE` with the service-area Eligibility_Reason_Code and no other check's reason code evaluated beyond what FR-021's fixed order and FR-023 require, and SHALL compute no Match_Score (FR-023, FR-021).
- AC-006. WHEN `eligibility/evaluate` is called with snapshots that pass every one of the six Eligibility_Checks, THE Matching_Service SHALL return `ELIGIBLE` with an empty failed-check list and, when scoring is requested, a Match_Score in 0 to 100 inclusive with a non-empty Match_Explanation (FR-024, FR-030, FR-034).
- AC-007. WHEN the organization snapshot's Verification_Status is not `VERIFIED`, THE Matching_Service SHALL return `INELIGIBLE` with the precondition reason code without evaluating the six Eligibility_Checks (FR-022).
- AC-008. WHEN two eligible NGOs for the same donation receive the same Match_Score, THE Matching_Service SHALL order them by the Active_Policy_Version's tie-breaker sequence, falling back to `organizationId` ascending (FR-033).
- AC-009. WHEN no Active_Policy_Version is configured, THE Matching_Service SHALL respond 503 `POLICY_NOT_CONFIGURED` to every marketplace, recommendation and `eligibility/evaluate` request (FR-054).
- AC-010. WHEN a Platform_Admin activates a Policy_Version, THE Matching_Service SHALL use it for the very next evaluation with no restart, and a prior score SHALL remain explainable under the Policy_Version that produced it (FR-052, FR-056).
- AC-011. WHEN a `DonationPublished` event with `aggregateVersion` 3 is applied and then a `DonationUpdated` event with `aggregateVersion` 2 for the same donation is consumed, THE Matching_Service SHALL discard the stale event and leave the projection at `aggregateVersion` 3 (FR-003).
- AC-012. WHEN the same event is delivered twice with the same `eventId`, THE Matching_Service SHALL apply its projection effect exactly once (FR-005).
- AC-013. WHEN an event fails schema validation, THE Matching_Service SHALL route it to the dead-letter queue and SHALL leave every projection unchanged (FR-006).
- AC-014. WHEN a Recommendation for an NGO is requested, THE Matching_Service SHALL return only eligible donations, each with a Match_Score and Match_Explanation, labeled as a recommendation (FR-040, FR-043).
- AC-015. WHEN any marketplace, recommendation or eligibility response is inspected, THE Matching_Service SHALL contain no exact address, exact coordinates, donor private contact or NGO private contact field (PRV-001).
- AC-016. WHEN a projection rebuild from the Donation or Organization bulk snapshot API is interrupted partway, THE Matching_Service SHALL leave previously committed batches intact and SHALL resume from the last successful cursor on retry, with no reader observing a mixed old/new state as final (FR-007).
- AC-017. WHEN the internal `eligibility/evaluate` endpoint is called with a valid Service_Token of the required scope, THE Matching_Service SHALL evaluate the supplied snapshots without reading Matching's own projection tables (FR-025).
- AC-018. WHEN the internal `eligibility/evaluate` endpoint is called with only a user token, or a Service_Token missing the required scope, THE Matching_Service SHALL respond 403 `FORBIDDEN` (SEC-003, FS-010).
- AC-019. WHEN a Policy_Version creation request omits a required scoring weight, THE Matching_Service SHALL respond 422 `POLICY_VERSION_INCOMPLETE` and SHALL create no row (FR-055).
- AC-020. WHEN the same donation is evaluated twice with identical snapshots and the same Policy_Version, THE Matching_Service SHALL return the identical Eligibility_Result and, if eligible, the identical Match_Score (FR-020, FR-031).

## Correctness properties groundwork note

Property-based testing applies to this feature: `eligibility/evaluate` and the scoring function are pure functions over a large structured input space (snapshots, policy parameters), with universal properties (range bounds, determinism, idempotence, ordering invariants) that are the appropriate target for property-based tests per `testing.md`'s "Property-based" layer. The design document's Correctness Properties section follows the prework analysis of these acceptance criteria.
