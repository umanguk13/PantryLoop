# Implementation Plan: PL-006 Marketplace and Matching

## Overview

Status: The Product Owner approved the current documented OD-01 to OD-15 assumptions and proposals on 2026-12-02. Task completion remains unverified; tasks 6.1, 7.2 and the Donation-facing half of 8.1 retain their named cross-spec dependencies. Implementation language is TypeScript (Node 24, Express, Zod, Prisma), matching `apps/services/matching-service` and the design, so no language selection is needed.

The plan extends the PL-000 `matching-service` skeleton (health, readiness, metrics, correlation, error envelope, baseline `outbox`, `inbox` and `audit_event`) without changing accepted PL-000 decisions. It consumes event and snapshot contracts owned by PL-003 (available) and by a Donation Service spec and a Reservation Service spec that do not exist yet. Tasks that need the concrete Donation/Reservation contract are marked BLOCKED and use a locally defined adapter interface and fixture payloads (A-13, A-14, OD-11) so the pure domain logic, the projection-merge logic and the internal endpoint can be built and tested now, with only the upstream mapping left to change once those specs land.

Convert the feature design into a series of prompts for a code-generation LLM that will implement each step with incremental progress. Each task builds on earlier tasks, and phase 11 wires everything into `src/app.ts` so no code is left orphaned. This spec does not create PL-015, install a new package, run a migration against a real environment or provision a cloud resource. All database work runs against the local Docker Compose PostgreSQL/PostGIS container.

### Task type legend

Every sub-task starts with one of these tags. A task has exactly one primary tag. A task may also name a gate.

- **REQUIRED**: must be done for PL-006 to be complete. Includes every test that `testing.md` makes mandatory (domain, database, concurrency, contract, privacy, messaging, property-based).
- **OPTIONAL**: marked with `*` after the checkbox. Property-based tests and extra examples that add confidence but do not gate completion. These must not be skipped silently. A skipped optional task is recorded in the checkpoint report.
- **BLOCKED**: cannot be finished until a named dependency exists (another spec's task or an Accepted ADR, or a spec that has not been written yet). Work that does not need the dependency may proceed with a local fixture/adapter, and the task names which part is blocked.
- **PO-APPROVAL**: needs an explicit Product Owner decision before the work starts (new dependency, new contract, policy value, LOCKED-decision change). The task names the OD identifier.

Gates use the identifiers of `requirements.md` (for example `OD-01`). A gate on a policy value never means "invent a default." The code fails closed with `POLICY_NOT_CONFIGURED` or `POLICY_VERSION_INCOMPLETE` until the Product Owner supplies the value.

## Tasks

- [x] 1. Configuration, snapshot types and error factories
  - [x] 1.1 [REQUIRED] Extend service configuration and add the technical policy port
    - Depends on: none
    - Extend `src/config/config.ts` with technical settings: service-identity public keys (for verifying inbound Service_Tokens), RabbitMQ queue/exchange bindings for `organization.events` and `donation.events`, list pagination bounds, `geoSearchMaxRadiusMeters` ceiling. Technical values are validated at startup and the service refuses to start on invalid values (NFR-010)
    - Create `src/modules/matching/infrastructure/policy/policy-catalog-port.ts` exposing `MatchingPolicyCatalogConfig` from the design, where `geoSearchMaxRadiusMeters` has no default and `listDefaultLimit`/`listMaxLimit` may carry engineering defaults (A-08 pattern)
    - Add placeholders only to `.env.example`. Add any new secret names to the logger redaction list in `libs/backend/common/src/redaction.ts` only if not already matched
    - Files: `apps/services/matching-service/src/config/config.ts`, `.../infrastructure/policy/policy-catalog-port.ts`, `.env.example`
    - Tests: unit tests for startup validation (invalid technical value refuses start, unset `geoSearchMaxRadiusMeters` starts but fails the dependent query)
    - _Requirements: NFR-010, A-08, FR-054_
  - [x] 1.2 [REQUIRED] Define snapshot and eligibility types
    - Depends on: none
    - Create `src/modules/matching/domain/snapshot-types.ts` with `DonationSnapshot`, `OrganizationSnapshot`, `ServiceAreaSummary` and the `EligibilityReasonCode` union exactly as in the design, marked with a comment that field names are placeholders pending the Donation/Reservation specs (A-10, A-13, OD-11)
    - Files: `.../domain/snapshot-types.ts`
    - _Requirements: FR-020, A-10, A-13_
  - [x] 1.3 [REQUIRED] Add PL-006 error factories and response helpers
    - Depends on: none
    - Create `src/modules/matching/presentation/errors.ts` with factories `ngoNotVerified`, `policyVersionNotFound`, `policyNotConfigured`, `policyVersionIncomplete`, `projectionNotFound`, built on `AppError` from `libs/backend/common`, with the exact codes and HTTP statuses of the failure-scenario table
    - Create `src/modules/matching/presentation/no-store.ts`, a helper that sets `Cache-Control: no-store` on the internal `eligibility/evaluate` response (SEC-008)
    - Files: `.../presentation/errors.ts`, `.../presentation/no-store.ts`
    - Tests: one unit test per factory asserting code, status and a body with no submitted-value echo
    - _Requirements: API-003, NFR-003, FS-001 to FS-015, SEC-008_
  - [x]* 1.4 [OPTIONAL] Write unit tests for configuration fail-closed behavior
    - Depends on: 1.1, 1.3
    - Cover boundary cases: `geoSearchMaxRadiusMeters` unset, envelope contains `correlationId`
    - _Requirements: NFR-010_

- [x] 2. Domain layer: eligibility, scoring, ranking, projection merge (pure, no framework or ORM imports)
  - [x] 2.1 [REQUIRED] Implement the PolicyVersion type and completeness validation
    - Depends on: 1.2
    - Create `domain/policy-version.ts` with the `PolicyVersion` interface of the design and `validatePolicyVersionCompleteness`, returning the list of missing field paths for a candidate payload (FR-055)
    - Files: `.../domain/policy-version.ts`
    - _Requirements: FR-050, FR-055_
  - [x] 2.2 [REQUIRED] Implement `evaluateEligibility`
    - Depends on: 1.2, 2.1
    - Create `domain/eligibility.ts`: the precondition check (FR-022), then the six checks in fixed order (FR-021) reading their thresholds only from the supplied `PolicyVersion.eligibilityParameters`, returning `EligibilityResult` with `failedChecks` in fixed order (FR-023, FR-024). No hardcoded threshold; a missing `eligibilityParameters` field makes the check throw a typed `PolicyIncompleteError` that the caller maps to `POLICY_NOT_CONFIGURED`/`POLICY_VERSION_INCOMPLETE`
    - Files: `.../domain/eligibility.ts`
    - _Requirements: FR-020 to FR-026_
  - [x] 2.3 [REQUIRED] Implement `scoreMatch` and `rankMatches`
    - Depends on: 2.2
    - Create `domain/scoring.ts`: `scoreMatch` computes an integer 0-100 score and non-empty `MatchExplanation` only when `evaluateEligibility` is `ELIGIBLE`, deterministic for identical inputs (FR-030 to FR-032, FR-034); `rankMatches` orders by score descending, then the policy's tie-breaker sequence, then `organizationId` ascending (FR-033)
    - Files: `.../domain/scoring.ts`
    - _Requirements: FR-030 to FR-035_
  - [x] 2.4 [REQUIRED] Implement projection-merge helper
    - Depends on: none
    - Create `domain/projection-merge.ts`: generic `mergeIfNewer<T extends VersionedProjection>` that returns the incoming value only if its `aggregateVersion` is strictly greater than the stored value's (FR-003, FR-004)
    - Files: `.../domain/projection-merge.ts`
    - _Requirements: FR-003, FR-004_
  - [x] 2.5 [REQUIRED] Write domain unit tests
    - Depends on: 2.1, 2.2, 2.3, 2.4
    - One representative pass case and one fail case per eligibility check; precondition-failure case; policy-incomplete case for each policy field; tie-breaker direction fixtures (ASC/DESC); `mergeIfNewer` with newer, older and equal versions, and with no stored value
    - Files: `apps/services/matching-service/tests/domain/*.test.ts`
    - _Requirements: FR-021, FR-033, FR-055, NFR-002_
  - [x]* 2.6 [OPTIONAL] Write property tests for eligibility and preconditions
    - Depends on: 2.2
    - **Property 1: Eligibility result exactly reflects the six checks, in fixed order**
    - **Property 2: Precondition failure dominates the six checks**
    - **Validates: Requirements FR-021, FR-022, FR-023, FR-024**
  - [x]* 2.7 [OPTIONAL] Write property tests for scoring and ranking
    - Depends on: 2.3
    - **Property 3: Match score is in range and deterministic**
    - **Property 4: Ranking respects score order, tie-breakers, then organization id**
    - **Validates: Requirements FR-030, FR-031, FR-032, FR-033, FR-034**
  - [x]* 2.8 [OPTIONAL] Write property test for projection merge
    - Depends on: 2.4
    - **Property 5: Projection merge is monotonic in aggregate version**
    - **Validates: Requirements FR-003, FR-004**
  - [x]* 2.9 [OPTIONAL] Write property test for policy version completeness
    - Depends on: 2.1
    - **Property 14: Policy version creation rejects any missing required field**
    - **Validates: Requirements FR-055**

- [x] 3. Database schema, migration and roles
  - [x] 3.1 [REQUIRED] Add the Prisma schema delta
    - Depends on: none
    - Extend `prisma/schema.prisma` (schema `matching`) with `DonationProjection`, `NgoProjection`, `NgoProjectionServiceArea` and `PolicyVersion` from the design's "Prisma schema additions." Keep the PL-000 `outbox`, `inbox` and `audit_event` unchanged
    - Files: `apps/services/matching-service/prisma/schema.prisma`
    - Acceptance: `prisma validate` passes
    - _Requirements: DO-001, FR-001, FR-002, FR-050_
  - [x] 3.2 [REQUIRED] Author the migration, including raw SQL
    - Depends on: 3.1
    - Create one reviewed migration under `prisma/migrations/` containing the generated DDL plus hand-written SQL for: the `geography(Point,4326)` column and GiST index on `donation_projection.approx_location`, the mirrored polygon/radius geometry columns and GiST index for `ngo_projection_service_area`, and the partial unique index enforcing at most one `PolicyVersion` with `is_active = true`
    - Do not run the migration against anything except the local Compose container, with `matching_mig`
    - Files: `apps/services/matching-service/prisma/migrations/<timestamp>_matching_domain/migration.sql`
    - Acceptance: migration applies cleanly on an empty schema and on top of the baseline
    - _Requirements: FR-012, FR-050, FR-052, DO-002_
  - [x] 3.3 [REQUIRED] Review and extend bootstrap SQL for `matching_rt` grants
    - Depends on: 3.2
    - Confirm `matching_rt` has DML on every new table and only INSERT/SELECT on `audit_event`, and no rights on another schema, following the existing bootstrap pattern
    - Files: `database/matching/bootstrap.sql` (or the shared script it includes, review only)
    - _Requirements: SEC-006, SEC-007, DO-002_
  - [x] 3.4 [REQUIRED] Write database integration tests against the real PostGIS container
    - Depends on: 3.3
    - Runtime role cannot run DDL, cannot read another service's schema, cannot UPDATE or DELETE `audit_event`. Migration role cannot read another service's schema. Two concurrent `PolicyVersion` activations: exactly one ends with `is_active = true` for the newly activated row and the previously active row flips to `false`. A `ST_DWithin` query against seeded points at, inside and outside a radius returns the exactly-expected set
    - Files: `apps/services/matching-service/tests/integration/database-roles.test.ts`, `.../tests/integration/geo-query.test.ts`, `.../tests/concurrency/policy-activation.test.ts`
    - _Requirements: SEC-006, SEC-007, FR-012, FR-052, `testing.md` Database tests_

- [x] 4. Infrastructure: persistence, inbox, outbox, audit
  - [x] 4.1 [REQUIRED] Implement the database client and unit of work
    - Depends on: 3.1
    - Create `infrastructure/prisma/client.ts` and `infrastructure/prisma/unit-of-work.ts`: one transaction wrapper giving use cases the repositories, the inbox check, the audit writer and the outbox writer, with bounded retry on serialization failure, using the runtime role connection only
    - Files: `.../infrastructure/prisma/{client,unit-of-work}.ts`
    - _Requirements: EVT-001 (audit only), DO-002, NFR-006_
  - [x] 4.2 [REQUIRED] Implement projection repositories
    - Depends on: 4.1
    - `infrastructure/prisma/donation-projection.repository.ts` and `.../ngo-projection.repository.ts`: read-by-id, upsert-if-newer (delegating the version check to `mergeIfNewer`), and the parameterized filter/geo query of `infrastructure/prisma/geo-query.ts` matching the design's SQL exactly (no string concatenation of caller input)
    - Files: `.../infrastructure/prisma/{donation-projection,ngo-projection}.repository.ts`, `.../infrastructure/prisma/geo-query.ts`
    - _Requirements: FR-003, FR-004, FR-010 to FR-016_
  - [x] 4.3 [REQUIRED] Implement the PolicyVersion repository
    - Depends on: 4.1, 2.1
    - Create, read, list, and activate-with-single-active-row (the partial unique index plus a transaction that flips the previously active row), read-active (returns `undefined` when none is active, never a guessed default)
    - Files: `.../infrastructure/prisma/policy-version.repository.ts`
    - _Requirements: FR-050 to FR-056_
  - [x] 4.4 [REQUIRED] Implement the inbox check and audit writer
    - Depends on: 4.1
    - `infrastructure/inbox/inbox-checker.ts`: given `(eventId, consumer)`, reports whether the event was already processed, and records it inside the same transaction as the projection write (FR-005). `infrastructure/audit/audit-writer.ts` reuses the PL-000 pattern to append `audit_event` rows and emit `AuditEventRecorded` through the existing outbox writer in `libs/backend/common`, with a payload allowlist that carries no forbidden field
    - Files: `.../infrastructure/inbox/inbox-checker.ts`, `.../infrastructure/audit/audit-writer.ts`
    - _Requirements: FR-005, EVT-004, EVT-006, PRV-003_
  - [x] 4.5 [REQUIRED] Write repository, inbox and audit integration tests
    - Depends on: 4.2, 4.3, 4.4, 3.4
    - Real PostGIS container. Upserting an older-versioned payload leaves the stored row unchanged. Re-processing the same `(eventId, consumer)` leaves the projection unchanged and does not insert a duplicate inbox row. Audit rows carry no forbidden field
    - Files: `apps/services/matching-service/tests/integration/{projection-repositories,inbox,audit}.test.ts`
    - _Requirements: FR-003, FR-004, FR-005, PRV-003_

- [x] 5. Checkpoint: domain, database and infrastructure
  - Ensure all tests pass, ask the user if questions arise. Run format, lint, strict typecheck and the service tests. Report the actual output and list any skipped optional task.

- [x] 6. Internal service-token authentication
  - [x] 6.1 [BLOCKED] Wire internal service-token verification
    - Depends on: 1.3. Blocked on PL-002's real `JwtServiceIdentityVerifier`. Development proceeds with `InMemoryServiceIdentityVerifier` from `libs/backend/common/src/service-identity.ts`
    - Create `presentation/middleware/internal-auth.middleware.ts` requiring audience `matching-service` and the route's required scope (`matching:evaluate` or `matching:read-policy`), rejecting a user-token-only request
    - Files: `.../presentation/middleware/internal-auth.middleware.ts`
    - _Requirements: SEC-003, FS-010, FS-011_
  - [x] 6.2 [REQUIRED] Wire user-token verification and verified-NGO gate
    - Depends on: 1.3. Uses the shared `AuthProvider`/user-token middleware (PL-002 task 3.2) or its in-memory test double until that task is finished
    - Create `presentation/middleware/require-verified-ngo.middleware.ts` that reads the caller's own `NgoProjection` row and rejects with `NGO_NOT_VERIFIED` when the caller is not a member of a `VERIFIED` NGO (FR-018), and `require-platform-admin.middleware.ts` for policy-management routes
    - Files: `.../presentation/middleware/{require-verified-ngo,require-platform-admin}.middleware.ts`
    - _Requirements: SEC-001, SEC-002, FR-018, FS-001 to FS-004_
  - [x] 6.3 [REQUIRED] Write middleware tests
    - Depends on: 6.1, 6.2
    - Missing/expired/wrong-role user token, non-VERIFIED NGO caller returns `NGO_NOT_VERIFIED`, user token on an internal route is rejected, wrong audience and missing scope are rejected on the internal routes
    - Files: `apps/services/matching-service/tests/middleware/*.test.ts`
    - Acceptance: AC-002, AC-018
    - _Requirements: SEC-001, SEC-002, SEC-003, FS-001 to FS-004, FS-010, FS-011_

- [x] 7. Event consumption and projection maintenance
  - [x] 7.1 [REQUIRED] Implement the Organization-events consumer
    - Depends on: 4.2, 4.4
    - `messaging/consumers/organization-events.consumer.ts`: subscribes to `OrganizationVerified`, `OrganizationSuspended`, `NgoCapabilitiesChanged`, `OrganizationServiceAreaChanged`; validates each against its registered JSON Schema before applying; on validation failure routes to the dead-letter queue without touching any projection (FR-006); on success runs the inbox check, maps the event payload to the `NgoProjection` shape, applies `mergeIfNewer`, and persists inside one transaction with the inbox row (FR-005)
    - Files: `.../src/messaging/consumers/organization-events.consumer.ts`, `.../application/consume-organization-event.ts`
    - _Requirements: EVT-001, EVT-002, EVT-003, FR-004, FR-005, FR-006_
  - [x] 7.2 [BLOCKED] Implement the Donation-events consumer
    - Depends on: 4.2, 4.4. Blocked on the Donation Service spec fixing the concrete `DonationPublished`/`DonationUpdated`/etc. payload shape (A-14). Proceeds now against a locally defined fixture schema derived from `business-rules.md` and the PL-000 event table, isolated behind one mapping function so only that function changes once the real spec lands
    - `messaging/consumers/donation-events.consumer.ts`: subscribes to `DonationPublished`, `DonationUpdated`, `DonationPaused`, `DonationCancelled`, `DonationExpired`, `DonationReserved`, `DonationCompleted`; same validate/dead-letter/inbox/merge pattern as 7.1, targeting `DonationProjection`
    - Files: `.../src/messaging/consumers/donation-events.consumer.ts`, `.../application/consume-donation-event.ts`, `.../infrastructure/adapters/donation-event-mapper.ts` (the isolated, swappable mapping function)
    - _Requirements: EVT-001, EVT-002, EVT-003, FR-003, FR-005, FR-006_
  - [x] 7.3 [REQUIRED] Implement bounded retry and dead-letter routing
    - Depends on: 7.1, 7.2
    - Shared consumer wrapper applying bounded backoff retry on handler exceptions and routing to the dead-letter queue after the configured retry limit, reused by both consumers
    - Files: `.../src/messaging/consumer-retry.ts`
    - _Requirements: EVT-005, FS-014_
  - [x] 7.4 [REQUIRED] Write event-consumption unit and integration tests
    - Depends on: 7.1, 7.2, 7.3
    - Real RabbitMQ and PostgreSQL containers. Malformed payload per event type is dead-lettered and leaves every projection unchanged. Redelivered event (same `eventId`) has no additional effect. Out-of-order `aggregateVersion` delivery leaves the projection at the higher version regardless of delivery order. Poison message (handler that always throws) reaches the dead-letter queue after the retry limit. Correlation ID from the AMQP header appears in the audit record written while processing an event
    - Files: `apps/services/matching-service/tests/messaging/*.test.ts`
    - Acceptance: AC-011, AC-012, AC-013
    - _Requirements: FR-003 to FR-006, EVT-005, EVT-006, `testing.md` Messaging tests_
  - [x]* 7.5 [OPTIONAL] Write property tests for event consumption
    - Depends on: 7.4
    - **Property 6: Duplicate event delivery has no additional effect**
    - **Property 7: Schema-invalid events never mutate a projection**
    - **Validates: Requirements FR-005, FR-006**

- [x] 8. Projection rebuild job
  - [x] 8.1 [BLOCKED] Implement snapshot-API clients
    - Depends on: none. Blocked on PL-003's bulk-snapshot endpoint being reachable in a running environment (contract already defined by PL-003; this task can be written and unit-tested now against a stubbed HTTP layer) and on the Donation Service spec for its bulk-snapshot shape (A-14)
    - `infrastructure/snapshot-clients/organization-service-client.ts` (paged `GET /internal/v1/organizations/snapshots`) and `.../donation-service-client.ts` (paged bulk snapshot, shape TBD, isolated behind one interface so only the client implementation changes once that spec lands), both using a Service_Token
    - Files: `.../infrastructure/snapshot-clients/{organization-service-client,donation-service-client}.ts`
    - _Requirements: FR-007_
  - [x] 8.2 [REQUIRED] Implement the rebuild use case
    - Depends on: 8.1, 4.2
    - `application/rebuild-projection.ts`: pages through a snapshot client by cursor, replaces affected rows transactionally in batches, persists the last successful cursor so an interrupted rebuild resumes rather than restarts, and never exposes a partial-batch state as the authoritative current state to a concurrent reader (FR-007)
    - Files: `.../application/rebuild-projection.ts`
    - _Requirements: FR-007_
  - [x] 8.3 [REQUIRED] Expose the admin-triggered rebuild endpoint
    - Depends on: 8.2, 6.2
    - `POST /api/v1/match-policies/rebuild-projections?target=donation|organization`, Platform_Admin only (route lives under `match-policies` per the API route inventory's admin surface, since no separate admin prefix is defined)
    - Files: `.../presentation/routes/match-policies.router.ts` (rebuild handler only; full router completed in task 10)
    - _Requirements: FR-007_
  - [x] 8.4 [REQUIRED] Write rebuild integration tests
    - Depends on: 8.2, 8.3
    - Real PostgreSQL container with a stubbed snapshot client. Interrupting the rebuild after the first batch and resuming leaves the first batch's rows correct and completes the remainder from the persisted cursor, with no reader observing a mixed old/new state as final
    - Files: `apps/services/matching-service/tests/integration/rebuild-projection.test.ts`
    - Acceptance: AC-016
    - _Requirements: FR-007_

- [x] 9. Checkpoint: projections current
  - Ensure all tests pass, ask the user if questions arise. Run format, lint, strict typecheck and the service tests, report actual output, and list every task still BLOCKED or waiting for a Product Owner decision.

- [x] 10. Public API: marketplace, recommendations, policy management
  - [x] 10.1 [REQUIRED] Implement marketplace search and listing detail
    - Depends on: 6.2, 4.2, 2.2
    - `application/query-marketplace.ts` and `presentation/routes/marketplace.router.ts`: `GET /api/v1/marketplace` (filters, cursor pagination, AND-combination, PostGIS geo filter) and `GET /api/v1/marketplace/{donationId}` (listing plus the caller NGO's own `eligibility/evaluate` result and score if eligible, using the caller's own `NgoProjection` row and the named donation's `DonationProjection` row, reading the Active_Policy_Version). Response never includes a field outside the `MarketplaceListing` shape (FR-017, PRV-001, PRV-002)
    - Files: `.../application/query-marketplace.ts`, `.../presentation/routes/marketplace.router.ts`, `.../presentation/schemas/marketplace.schema.ts`
    - Acceptance: AC-001, AC-003, AC-004
    - _Requirements: FR-010 to FR-018_
  - [x] 10.2 [REQUIRED] Implement recommendation reads
    - Depends on: 10.1
    - `application/query-recommendations-for-ngo.ts`, `.../query-recommendations-for-donation.ts`, and `presentation/routes/matches.router.ts`: `GET /api/v1/matches/for-ngo` and `GET /api/v1/matches/for-donation/{donationId}`, both filtering to `ELIGIBLE` only, ranked via `rankMatches`, labeled as recommendations, carrying `Refresh_Lag` (FR-040 to FR-043)
    - Files: `.../application/query-recommendations-for-{ngo,donation}.ts`, `.../presentation/routes/matches.router.ts`
    - Acceptance: AC-014
    - _Requirements: FR-040 to FR-043_
  - [x] 10.3 [REQUIRED] Implement policy version management routes
    - Depends on: 4.3, 2.1, 6.2
    - `application/manage-policy-versions.ts` and the remainder of `presentation/routes/match-policies.router.ts`: `GET /api/v1/match-policies`, `GET .../{id}`, `POST /api/v1/match-policies` (validated by `validatePolicyVersionCompleteness`, rejecting with `POLICY_VERSION_INCOMPLETE`), `POST .../{id}/activate` (Platform_Admin only, idempotent activation)
    - Files: `.../application/manage-policy-versions.ts`, `.../presentation/routes/match-policies.router.ts`
    - Acceptance: AC-009, AC-010, AC-019
    - _Requirements: FR-050 to FR-056_
  - [x] 10.4 [REQUIRED] Implement the internal `eligibility/evaluate` and `match-policies/active` endpoints
    - Depends on: 6.1, 2.2, 2.3, 4.3
    - `application/evaluate-eligibility.ts` and `presentation/routes/internal.router.ts`: `POST /internal/v1/eligibility/evaluate` loads only the named or Active_Policy_Version from `policy_version` and calls `evaluateEligibility`/`scoreMatch` directly on the request body's snapshots, with no query against `donation_projection` or `ngo_projection` (FR-025, AC-017); `GET /internal/v1/match-policies/active` returns the active policy's id only. Both set `Cache-Control: no-store` (SEC-008)
    - Files: `.../application/evaluate-eligibility.ts`, `.../presentation/routes/internal.router.ts`
    - Acceptance: AC-005, AC-006, AC-007, AC-017
    - _Requirements: FR-020 to FR-026, FR-051, SEC-003, SEC-008_
  - [x] 10.5 [REQUIRED] Write public and internal API tests
    - Depends on: 10.1, 10.2, 10.3, 10.4
    - Example and integration tests for every acceptance criterion in the marketplace, recommendation, policy and internal-evaluate areas, including the no-active-policy 503 case and the policy-incomplete 422 case
    - Files: `apps/services/matching-service/tests/{marketplace,matches,match-policies,internal-api}.test.ts`
    - Acceptance: AC-001 to AC-010, AC-014, AC-017 to AC-019
    - _Requirements: FR-010 to FR-056_
  - [x]* 10.6 [OPTIONAL] Write property tests for marketplace filters, recommendations and policy state
    - Depends on: 10.5
    - **Property 8: Marketplace filters are a strict conjunction**
    - **Property 9: Geographic filtering matches exactly within the radius**
    - **Property 12: Recommendations contain only eligible entries**
    - **Property 13: Unconfigured policy state fails every dependent request closed**
    - **Validates: Requirements FR-012, FR-016, FR-040, FR-041, FR-054**

- [x] 11. Wiring, OpenAPI and contract validation
  - [x] 11.1 [REQUIRED] Wire routers, middleware and use cases into the application
    - Depends on: 10.5, 8.3, 7.4
    - Extend `src/app.ts` and `src/server.ts` to mount the public and internal routers in the order defined by the design, construct dependencies (repositories, event consumers, outbox relay), start the two consumers on process start, and keep PL-000 health, readiness and metrics unchanged
    - Files: `apps/services/matching-service/src/app.ts`, `.../src/server.ts`
    - Acceptance: service starts under Docker Compose with all routes reachable and both consumers subscribed
    - _Requirements: API-001, API-002_
  - [x] 11.2 [REQUIRED] Update `openapi.yaml`
    - Depends on: 11.1
    - Document every route of the public and internal inventories, filter query parameters, pagination, error codes, the `no-store` header on `eligibility/evaluate`. Internal routes under a distinct tag
    - Files: `apps/services/matching-service/openapi.yaml`
    - _Requirements: API-001 to API-006_
  - [x] 11.3 [REQUIRED] Write contract tests
    - Depends on: 11.2
    - Every route response validates against OpenAPI, no route exists that is not documented, every consumed event schema validation path is exercised with one valid and one invalid fixture
    - Files: `apps/services/matching-service/tests/contract/{openapi,events}.test.ts`
    - _Requirements: API-004, API-005, EVT-002_
  - [x] 11.4 [PO-APPROVAL] Add the Gateway compatibility fixture and record the PL-002 change request
    - Depends on: 11.2. Needs the route-policy entries for `/marketplace`, `/matches`, `/match-policies` to be added to PL-002 artifacts (a change request, not a rewrite of this spec)
    - A test fixture of the Gateway route-policy entries this spec requires, and a rate-limit class recommendation for `/api/v1/marketplace` search and `/internal/v1/eligibility/evaluate` (OD-14). Applying the entries to `apps/api-gateway` is a separate PL-002 task, started only after approval
    - Files: `apps/services/matching-service/tests/contract/gateway-route-policy.fixture.ts`
    - _Requirements: API-001, OD-14_

- [x] 12. Cross-cutting mandatory suites and hardening
  - [x] 12.1 [REQUIRED] Write the privacy suite
    - Depends on: 11.1
    - Every marketplace, recommendation and internal-evaluate response, every log line and every audit record produced across the whole suite contains no exact address, exact coordinates, donor contact or NGO contact; the PostGIS-backed geo filter never returns a finer-than-source coordinate; the internal `eligibility/evaluate` response carries `Cache-Control: no-store`
    - Files: `apps/services/matching-service/tests/privacy/*.test.ts`
    - Acceptance: AC-015, `testing.md` Privacy tests
    - _Requirements: PRV-001 to PRV-004, SEC-004, SEC-008, NFR-004_
  - [x]* 12.2 [OPTIONAL] Write property tests for the privacy suite
    - Depends on: 12.1
    - **Property 10: No private field ever appears in a public-facing shape**
    - **Property 11: Approximate location is a pass-through, never a refinement**
    - **Validates: Requirements PRV-001, PRV-002**
  - [x] 12.3 [REQUIRED] Write the database and metrics readiness suite
    - Depends on: 11.1
    - Readiness reports RabbitMQ non-critical/degraded and PostgreSQL critical, consistent with the existing `DependencyCheck` interface; the projection-staleness metric (FR-008) is exposed through `createMetricsRegistry` with no identifying labels and never gates a request
    - Files: `apps/services/matching-service/tests/observability/*.test.ts`
    - _Requirements: FR-008, NFR-004_
  - [x] 12.4 [REQUIRED] Add a local Docker Compose smoke script
    - Depends on: 11.1
    - A script under `tools/scripts/` that runs migration with `matching_mig` against the Compose PostGIS container, starts the service with the runtime role, and checks `/health`, `/ready` and one authenticated marketplace round trip with test tokens and a seeded `PolicyVersion`. Local only, no cloud call
    - Files: `tools/scripts/matching-service-smoke.ts`
    - _Requirements: SEC-006, DO-002_

- [x] 13. Final checkpoint: completion gate
  - Ensure all tests pass, ask the user if questions arise. Run format, lint, strict typecheck, unit, integration, concurrency, contract, privacy and messaging suites, OpenAPI and event contract validation, migration validation and the Nx build for `matching-service`. Report the actual output. Do not merge with failing privacy or messaging tests.

## Completion criteria

PL-006 is complete only when all of the following hold. This file marks no task complete. The implementing agent marks tasks as work lands.

1. Every REQUIRED task is done and its tests pass with output reported (never assumed).
2. Every acceptance criterion AC-001 to AC-020 maps to at least one passing test (see the traceability table).
3. Every PO-APPROVAL task has a recorded Product Owner decision, or the dependent endpoint demonstrably fails closed with `POLICY_NOT_CONFIGURED`/`POLICY_VERSION_INCOMPLETE` and the open decision is listed in the final report.
4. Every BLOCKED task either is unblocked and done, or is listed in the final report with its blocking dependency. Tasks 7.2 and the Donation-facing half of 8.1 stay blocked until the Donation Service spec fixes its event/snapshot contract; task 6.1 stays blocked until PL-002's real service-identity verifier lands (development proceeds on its in-memory double).
5. The mandatory suites (privacy, concurrency, contract, messaging, database roles) pass.
6. No cloud resource was provisioned, no real secret is in git, and no undecided value from `business-rules.md` (matching weights, distance/service-area rules, category catalogs) was invented; every such value is read from a `PolicyVersion` row or fails closed.
7. Optional tasks left undone are listed in the final report.

## Notes

- Tasks marked `*` are optional. Property tests use `fast-check` (already a workspace dependency), at least 100 iterations, and a tag comment of the form `// Feature: pl-006-marketplace-matching, Property N: <title>`.
- Mandatory suites required by `testing.md` are REQUIRED even though they are tests.
- This spec adds no new third-party dependency; `pg`, `prisma` and `fast-check` are already workspace dependencies.
- Gateway changes belong to PL-002 and happen only through approved change requests (task 11.4).
- The Donation Service and Reservation Service specs do not exist yet. Every task that depends on their concrete contract isolates that dependency behind one mapping function or client interface (task 7.2's `donation-event-mapper.ts`, task 8.1's `donation-service-client.ts`) so that landing those specs changes only that one file, not the domain layer, the projection-merge logic, or the internal `eligibility/evaluate` endpoint.
- Reference documents: `docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md` for headers, pagination and error codes, and ADR-0003, ADR-0005, ADR-0006, ADR-0007 (all Proposed).

## Acceptance criteria traceability

| Criterion | Verified by |
|---|---|
| AC-001 | 10.1, 10.5 |
| AC-002 | 6.3 |
| AC-003 | 10.1, 10.5, 10.6 |
| AC-004 | 10.1, 10.5, 3.4, 10.6 |
| AC-005 | 10.4, 10.5, 2.6 |
| AC-006 | 10.4, 10.5, 2.6, 2.7 |
| AC-007 | 10.4, 10.5, 2.6 |
| AC-008 | 2.7, 10.5 |
| AC-009 | 10.3, 10.5, 10.6 |
| AC-010 | 10.3, 10.5 |
| AC-011 | 7.4 |
| AC-012 | 7.4, 7.5 |
| AC-013 | 7.4, 7.5 |
| AC-014 | 10.2, 10.5, 10.6 |
| AC-015 | 12.1, 12.2 |
| AC-016 | 8.4 |
| AC-017 | 10.4, 10.5 |
| AC-018 | 6.3, 10.4 |
| AC-019 | 10.3, 10.5 |
| AC-020 | 2.7 |

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2", "1.3", "2.4", "3.1", "6.1"] },
    { "id": 1, "tasks": ["1.4", "2.1", "2.8", "3.2", "8.1"] },
    { "id": 2, "tasks": ["2.2", "3.3"] },
    { "id": 3, "tasks": ["2.3", "2.5", "2.9", "3.4"] },
    { "id": 4, "tasks": ["2.6", "2.7", "4.1"] },
    { "id": 5, "tasks": ["4.2", "4.3", "4.4"] },
    { "id": 6, "tasks": ["4.5"] },
    { "id": 7, "tasks": ["5"] },
    { "id": 8, "tasks": ["6.2"] },
    { "id": 9, "tasks": ["6.3", "7.1", "7.2", "8.2"] },
    { "id": 10, "tasks": ["7.3", "8.3"] },
    { "id": 11, "tasks": ["7.4", "8.4"] },
    { "id": 12, "tasks": ["7.5"] },
    { "id": 13, "tasks": ["9"] },
    { "id": 14, "tasks": ["10.1", "10.3", "10.4"] },
    { "id": 15, "tasks": ["10.2"] },
    { "id": 16, "tasks": ["10.5"] },
    { "id": 17, "tasks": ["10.6", "11.1"] },
    { "id": 18, "tasks": ["11.2"] },
    { "id": 19, "tasks": ["11.3", "11.4", "12.1", "12.3", "12.4"] },
    { "id": 20, "tasks": ["12.2"] },
    { "id": 21, "tasks": ["13"] }
  ]
}
```
