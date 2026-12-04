# Implementation Plan: PL-007 Reservation Management

## Overview

Status: Complete under the Product Owner-approved assumptions for OD-01 to OD-10. Required implementation and validation are done. The reservation-service suite now passes 409/409 tests (0 skipped), including the 13 optional property-test tasks; strict typecheck also passes. Policy values that the approved assumptions leave unset remain fail-closed. Implementation language is TypeScript (Node 24, Express, Zod, Prisma), matching `apps/services/reservation-service` and the design, so no language selection is needed.

The plan extends the PL-000 `reservation-service` skeleton (health, readiness, metrics, correlation, error envelope, baseline `outbox`, `inbox` and `audit_event`) without changing accepted PL-000 decisions. It uses PL-002 pieces (user-token middleware, service-identity verifier, route policy) and PL-005/PL-006 pieces (Donation reservability snapshot, Matching `eligibility/evaluate`) that are not finished yet. Tasks that need them are marked BLOCKED and use in-memory test doubles for development until the real pieces land.

Convert the feature design into a series of prompts for a code-generation LLM that will implement each step with incremental progress. Each task builds on earlier tasks, and the final phase wires everything into `src/app.ts` so no code is left orphaned. This spec does not create PL-015, install a package, run a migration against a real environment or provision a cloud resource. All database work runs against the local Docker Compose PostgreSQL/PostGIS container.

### Task type legend

Every sub-task starts with one of these tags. A task has exactly one primary tag. A task may also name a gate.

- **REQUIRED**: must be done for PL-007 to be complete. Includes every test that `testing.md` makes mandatory (unit, concurrency, contract, privacy, messaging, lifecycle).
- **OPTIONAL**: marked with `*` after the checkbox. Property-based tests and extra examples that add confidence but do not gate completion. These must not be skipped silently. A skipped optional task is recorded in the checkpoint report.
- **BLOCKED**: cannot be finished until a named dependency exists (another spec's task or an Accepted ADR). Work that does not need the dependency may proceed with a test double, and the task names which part is blocked.
- **PO-APPROVAL**: needs an explicit Product Owner decision before the work starts (new dependency, new contract, policy value, LOCKED-decision change). The task names the OD identifier.

Gates use the identifiers of `requirements.md` (for example `OD-01`). A gate on a policy value never means "invent a default." The code fails closed with `POLICY_NOT_CONFIGURED` until the Product Owner supplies the value.

## Tasks

- [x] 1. Configuration, policy port and error factories
  - [x] 1.1 [REQUIRED] Extend service configuration and add the policy port
    - Depends on: none
    - Extend `src/config/config.ts` with the technical settings the service needs: JWKS URL, issuer, audience, service-identity signing/verification material, Donation/Organization/Matching base URLs and outbound service-token audience names, list pagination bounds. Technical values are validated at startup and the service refuses to start on invalid values (NFR-010)
    - Create `src/modules/reservation/infrastructure/policy/policy-config.ts` exposing `ReservationPolicyConfig` from the design, where every policy field except `listDefaultLimit`/`listMaxLimit` is optional with no default (OD-01, OD-02, OD-03)
    - Add placeholders only to `.env.example`. Add any new secret names to the logger redaction list in `libs/backend/common/src/redaction.ts` only if not already matched by existing patterns
    - Files: `apps/services/reservation-service/src/config/config.ts`, `.../infrastructure/policy/policy-config.ts`, `.env.example`
    - Tests: unit tests for startup validation (invalid technical value refuses start, unset policy value starts), and a test that `.env.example` holds no value for any policy variable
    - _Requirements: NFR-010, A-08, FR-051, FR-064_
  - [x] 1.2 [REQUIRED] Add PL-007 error factories and response helpers
    - Depends on: none
    - Create `src/modules/reservation/presentation/errors.ts` with the factories named in the design (`donationAlreadyReserved`, `donationNotReservable`, `notEligible`, `invalidStateTransition`, `policyNotConfigured`, `upstreamUnavailable`, `idempotencyKeyRequired`, `idempotencyKeyReused`) built on `AppError` from `libs/backend/common`, with the exact codes and HTTP statuses of FS-001 to FS-019
    - Create `src/modules/reservation/presentation/no-store.ts`, a helper that sets `Cache-Control: no-store` for responses carrying a free-text reason, a no-show record or an appeal statement (PRV-004)
    - Files: `.../presentation/errors.ts`, `.../presentation/no-store.ts`
    - Tests: one unit test per factory asserting code, status and a body that contains no stack trace or submitted value
    - _Requirements: API-004, NFR-003, FS-001 to FS-019_
  - [x]* 1.3 [OPTIONAL] Write unit tests for configuration fail-closed behavior and error-envelope shape
    - Depends on: 1.1, 1.2
    - Cover boundary cases beyond 1.1 and 1.2: every policy field unset one at a time, envelope contains `correlationId`
    - _Requirements: NFR-010, API-004_

- [x] 2. Domain layer (pure, no framework or ORM imports)
  - [x] 2.1 [REQUIRED] Implement the reservation status machine
    - Depends on: none
    - Create `domain/reservation-status.ts` exposing `nextReservationStatus(current, action, fulfillmentMode)` exactly as specified in the design, covering every `(status, action, mode)` combination of the Lifecycle table. Return a typed `InvalidTransition` value, never throw, so callers map it to `INVALID_STATE_TRANSITION`
    - Files: `apps/services/reservation-service/src/modules/reservation/domain/reservation-status.ts`
    - _Requirements: FR-030, FR-031, FR-034, FR-040 to FR-042, FR-050, FR-060, NFR-002_
  - [x] 2.2 [REQUIRED] Implement the no-show appeal status machine and eligibility reason mapping
    - Depends on: none
    - Create `domain/no-show-appeal-status.ts` (`PENDING` → `APPEALED` → `UPHELD`/`OVERTURNED`) and `domain/eligibility-reason.ts` (`eligibilityReasonCode`, mapping an `EligibilityEvaluation` failure and the organization/membership pre-check to the stable reason codes of FR-006/FR-013)
    - Files: `.../domain/no-show-appeal-status.ts`, `.../domain/eligibility-reason.ts`
    - _Requirements: FR-006, FR-013, FR-062, FR-063_
  - [x] 2.3 [REQUIRED] Implement idempotency payload hashing and the tenant-scope value type
    - Depends on: none
    - Create `domain/idempotency.ts` (normalize-then-SHA-256 payload hash, matching the PL-003 pattern) and `domain/tenant-scope.ts` (`ReservationTenantScope` value type, constructed only by the scope resolver, carrying `actingAs: "NGO" | "DONOR" | "PLATFORM_ADMIN"`)
    - Files: `.../domain/idempotency.ts`, `.../domain/tenant-scope.ts`
    - _Requirements: FR-009, FR-010, SEC-003_
  - [x] 2.4 [REQUIRED] Write domain unit tests
    - Depends on: 2.1, 2.2, 2.3
    - Every legal and illegal `(status, action, mode)` triple for the reservation status machine, every appeal transition, every eligibility-evaluation failure code mapping, idempotency hash equality/inequality fixtures
    - Files: `apps/services/reservation-service/tests/domain/*.test.ts`
    - Acceptance: coverage of every row of the Lifecycle table
    - _Requirements: FR-030, FR-031, FR-040 to FR-042, FR-050, FR-060, FR-062, FR-063, NFR-002_
  - [x]* 2.5 [OPTIONAL] Write property tests for the status machines
    - Depends on: 2.1, 2.2
    - **Property 8: Reservation status transitions are exactly the declared lifecycle table**
    - **Validates: Requirements FR-030, FR-031, FR-034, FR-040, FR-041, FR-042, FR-050, FR-060**
  - [x]* 2.6 [OPTIONAL] Write property test for idempotency hashing
    - Depends on: 2.3
    - **Property 1: Reservation creation is transactional and exactly-once per key** (hash-equality part only; the transactional part is covered in task 7.5)
    - **Validates: Requirements FR-009, FR-010**

- [x] 3. Database schema, migration and roles
  - [x] 3.1 [REQUIRED] Add the Prisma schema delta
    - Depends on: none
    - Extend `prisma/schema.prisma` (schema `reservation`) with the models of the design's "Prisma schema additions": `Reservation`, `StatusHistory`, `NoShowRecord`, `ConsentRecord`, `IdempotencyRecord`, `DonationProjectionCheckpoint`. Keep the PL-000 `Outbox`, `Inbox` and `AuditEvent` unchanged
    - Files: `apps/services/reservation-service/prisma/schema.prisma`
    - Acceptance: `prisma validate` passes
    - _Requirements: DO-001, FR-002, FR-012_
  - [x] 3.2 [REQUIRED] Author the migration, including raw SQL
    - Depends on: 3.1
    - Create one reviewed migration under `prisma/migrations/` containing the generated DDL plus hand-written SQL for the partial unique index `ON reservation(donation_id) WHERE status IN ('RESERVED', 'ACCEPTED')` (ADR-0006 section 1), and check constraints for the status, fulfillment-mode and appeal-status enumerations. Run only against the local Compose container, with `reservation_mig`
    - Files: `apps/services/reservation-service/prisma/migrations/<timestamp>_reservation_domain/migration.sql`
    - Acceptance: migration applies cleanly on an empty schema and on top of the baseline
    - _Requirements: FR-002, DO-002_
  - [x] 3.3 [REQUIRED] Review and extend bootstrap SQL for append-only tables
    - Depends on: 3.2
    - Inspect how the PL-000 event trigger trims `reservation_rt` on `audit_event` and extend the same mechanism, using the same style, to `status_history` and `consent_record`. Confirm `reservation_rt` keeps ordinary DML on `no_show_record` (its appeal sub-state is intentionally mutable) and on `reservation` itself, and nothing on other schemas
    - Files: `database/reservation/bootstrap.sql` (and the PL-000 script that owns the trigger, if the trigger lives elsewhere)
    - _Requirements: SEC-007, SEC-008, DO-002_
  - [x] 3.4 [REQUIRED] Write database integration tests against the real PostGIS container
    - Depends on: 3.3
    - Runtime role cannot run DDL, cannot read another service's schema, cannot UPDATE or DELETE `audit_event` or `status_history` or `consent_record`. Migration role cannot read another service's schema. Two concurrent inserts of a `RESERVED`/`ACCEPTED` reservation for one donation: exactly one succeeds (the mandatory `testing.md` concurrency pattern)
    - Files: `apps/services/reservation-service/tests/integration/database-roles.test.ts`, `.../tests/integration/constraints.test.ts`
    - Acceptance: AC-002
    - _Requirements: SEC-007, SEC-008, FR-002, FR-003, `testing.md` Database tests_

- [x] 4. Infrastructure: persistence, idempotency, audit, outbox, events, downstream clients
  - [x] 4.1 [BLOCKED] Implement the database client and unit of work
    - Depends on: 3.1. Blocked on the Prisma client/driver-adapter approval if one is not already present from PL-003; if PL-003's approved client and adapter are already workspace dependencies, this is unblocked
    - Create `infrastructure/prisma/client.ts` and `infrastructure/prisma/unit-of-work.ts`: one transaction wrapper that gives use cases the repositories, the audit writer and the outbox writer, with bounded retry on serialization failure, using the runtime role connection only
    - Files: `.../infrastructure/prisma/{client,unit-of-work}.ts`
    - _Requirements: EVT-001, DO-002, NFR-011_
  - [x] 4.2 [REQUIRED] Implement tenant-scoped repositories
    - Depends on: 4.1, 2.3
    - One repository per aggregate in `infrastructure/prisma/*.repository.ts`: `reservation.repository.ts`, `status-history.repository.ts`, `no-show.repository.ts`, `idempotency.repository.ts`. Every reservation-owned method takes `ReservationTenantScope` or an explicit `Platform_Admin` bypass flag first; the mutating methods (accept, cancel, expire, no-show) issue the status-guard `WHERE status IN (...)` update and return the affected-row count
    - Files: `.../infrastructure/prisma/*.repository.ts`
    - _Requirements: SEC-003, SEC-004, FR-044_
  - [x] 4.3 [REQUIRED] Implement idempotency store, audit writer and outbox writer
    - Depends on: 4.1, 1.1
    - `infrastructure/idempotency/idempotency-store.ts` keyed by `(userId, key)` with a normalized SHA-256 payload hash. `infrastructure/audit/audit-writer.ts` builds `metadata` from a per-action allowlist and emits `AuditEventRecorded` through the outbox writer. `infrastructure/outbox/outbox-writer.ts` wraps the PL-000 outbox from `libs/backend/common`, validates the payload against its JSON Schema before insert and stamps `correlationId`
    - Files: `.../infrastructure/{idempotency,audit,outbox}/*.ts`
    - _Requirements: FR-009, FR-010, FR-012, EVT-001, EVT-005, EVT-006, NFR-006_
  - [x] 4.4 [PO-APPROVAL] Author event JSON Schemas and payload builders
    - Depends on: none (Product Owner acceptance of OD-10 for the new stable codes before merge; the five event types themselves are already PL-000-design proposals)
    - Create one schema per event in `libs/contracts/events/<EventType>.v1.schema.json` for `DonationReserved`, `ReservationAccepted`, `ReservationExpired`, `ReservationCancelled`, `PickupDetailsAuthorized`, using the payload fields in the design, and `src/messaging/events.ts` with typed builders built from a fixed field allowlist (not by copying an input object). Register the schemas with the existing contract validation script. Payload field names must not match the forbidden names of `private-data-guard.ts`
    - Files: `libs/contracts/events/*.v1.schema.json`, `libs/contracts/scripts/validate-contracts.ts` (registration only), `apps/services/reservation-service/src/messaging/events.ts`
    - Tests: every builder output validates against its schema and yields zero `findPrivateData` findings
    - _Requirements: EVT-002, EVT-003, EVT-005, EVT-006_
  - [x] 4.5 [BLOCKED] Implement the Donation, Organization and Matching client ports and stub doubles
    - Depends on: 1.1. Blocked on PL-005 and PL-006 shipping their real `/internal/v1` routes; development and all automated tests proceed against `StubDonationServiceClient`, `StubOrganizationServiceClient` (reusing PL-003's real route where it already exists) and `StubMatchingServiceClient`
    - Create `infrastructure/clients/{donation-service-client, organization-service-client, matching-service-client}.ts` with the interfaces of the design (`ReservabilitySnapshot`, `EligibilitySnapshot`, `EligibilityEvaluation`) and both an `Http*Client` (signs its own outbound Service_Token) and a deterministic `Stub*Client` for each
    - Files: `.../infrastructure/clients/*.ts`
    - _Requirements: FR-001, FR-005, SEC-006_
  - [x] 4.6 [REQUIRED] Implement the consumed-event handlers and projection checkpoint
    - Depends on: 4.1, 4.2
    - `application/consume-donation-rejected.ts` (compensation: `RESERVED` → `REJECTED`), `application/consume-donation-projection.ts` (`DonationUpdated`/`DonationCancelled`/`DonationExpired`, display-only, checked against `DonationProjectionCheckpoint`'s stored `aggregateVersion` before any write). Each records the consumed `eventId` in the Inbox in the same transaction as its effect
    - Files: `.../application/consume-donation-rejected.ts`, `.../application/consume-donation-projection.ts`
    - _Requirements: FR-021, FR-022, FR-023, FR-080, FR-081, EVT-004_
  - [x] 4.7 [REQUIRED] Add the repository tenant-scope contract test
    - Depends on: 4.2
    - A test that scans `infrastructure/prisma/*.repository.ts` and fails when a reservation-owned method lacks a `ReservationTenantScope`/bypass-flag first parameter, and a boundary-lint test that fails when any repository queries a table outside schema `reservation` (FR-045)
    - Files: `apps/services/reservation-service/tests/contract/{tenant-scope-lint,schema-boundary-lint}.test.ts`
    - _Requirements: SEC-003, FR-045_
  - [x] 4.8 [REQUIRED] Write repository, idempotency, audit, outbox and inbox integration tests
    - Depends on: 4.2, 4.3, 4.6, 3.4
    - Real PostGIS container. Event row exists after commit and not after rollback, replayed idempotency key creates no second row, replayed consumed `eventId` creates no second effect, a stale `aggregateVersion` projection event is discarded, audit rows carry no private data, a repository call outside the caller's tenant scope returns nothing
    - Files: `apps/services/reservation-service/tests/integration/{repositories,outbox-audit,idempotency,inbox}.test.ts`
    - _Requirements: EVT-001, FR-022, FR-023, NFR-006_
  - [x]* 4.9 [OPTIONAL] Write property tests for outbox transactionality and inbox idempotence
    - Depends on: 4.8
    - **Property 24: Outbox events are transactional with the state change**
    - **Property 11: Consumed events are idempotent through the inbox**
    - **Property 12: Stale projection events have no effect**
    - **Validates: Requirements EVT-001, EVT-002, FR-022, FR-023, FR-080, FR-081**

- [x] 5. Checkpoint: domain, database and infrastructure
  - Ensure all tests pass, ask the user if questions arise. Run format, lint, strict typecheck and the service tests. Report the actual output and list any skipped optional task.

- [x] 6. Authentication and tenant resolution
  - [x] 6.1 [BLOCKED] Wire user-token verification and account status checks
    - Depends on: 1.2, 4.2. Blocked on PL-002's real user-token middleware and `AuthProvider`. Development proceeds with the in-memory `TestAuthProvider` test double where the real piece does not yet exist
    - Create `presentation/middleware/account-status.middleware.ts` applying the ordered checks from `security.md` (authentication, active account) ahead of every other authorization step
    - Files: `.../presentation/middleware/account-status.middleware.ts`
    - _Requirements: SEC-001, FS-001, FS-002, FS-003_
  - [x] 6.2 [REQUIRED] Implement the reservation tenant-scope resolver
    - Depends on: 6.1, 4.2, 4.5
    - Create `presentation/middleware/reservation-scope.middleware.ts` implementing `resolveReservationScope()` from the design: loads the reservation, calls Organization_Service's membership-check route (or its stub) for the caller against both the reservation's NGO organization and its donation's donor organization, resolves `actingAs`, and responds `404 NOT_FOUND` with a `DENIED` audit on no match rather than `403`
    - Files: `.../presentation/middleware/reservation-scope.middleware.ts`
    - _Requirements: SEC-003, SEC-004, FR-070 to FR-072_
  - [x] 6.3 [BLOCKED] Wire internal service-token verification
    - Depends on: 1.2. Blocked on PL-002's real `JwtServiceIdentityVerifier`. Development proceeds with `InMemoryServiceIdentityVerifier` from `libs/backend/common/src/service-identity.ts`
    - Create `presentation/middleware/internal-auth.middleware.ts` that requires audience and scope per route and rejects a user token on `/internal/v1`
    - Files: `.../presentation/middleware/internal-auth.middleware.ts`
    - _Requirements: SEC-005, FS-015, FS-016_
  - [x] 6.4 [REQUIRED] Write middleware tests
    - Depends on: 6.1, 6.2, 6.3
    - Missing, expired, wrong-role token; disabled account; a caller whose organization is on neither side of the reservation returns 404 plus `DENIED` audit; a caller on the NGO side cannot act as the donor side and vice versa; user token on an internal route is rejected; wrong audience and missing scope are rejected
    - Files: `apps/services/reservation-service/tests/middleware/*.test.ts`
    - Acceptance: AC-017
    - _Requirements: SEC-001 to SEC-006, FS-001 to FS-005, FS-015, FS-016_
  - [x]* 6.5 [OPTIONAL] Write property tests for tenant isolation and internal-token enforcement
    - Depends on: 6.4
    - **Property 20: Reservation reads are scoped to the caller's own side of the reservation**
    - **Property 23: Internal API requires a valid, correctly scoped service token**
    - **Validates: Requirements FR-070, FR-071, FR-072, SEC-003, SEC-004, SEC-005, SEC-006**

- [x] 7. Reserve saga
  - [x] 7.1 [REQUIRED] Implement the reserve use case
    - Depends on: 6.1, 6.3, 4.2, 4.3, 4.4, 4.5, 2.1, 2.2, 2.3
    - `application/reserve.ts` and `presentation/reservations.router.ts` (`POST /api/v1/reservations`). Idempotency check first; on a new key, fetch the Reservability_Snapshot and Eligibility_Snapshot, run the organization/membership pre-check, call `eligibility/evaluate`, then in one transaction insert the reservation `RESERVED`, status-history "created", idempotency record, audit event and the `DonationReserved` outbox row. Map a unique-violation on commit to `409 DONATION_ALREADY_RESERVED`
    - Files: `.../application/reserve.ts`, `.../presentation/reservations.router.ts`, `.../presentation/schemas/reservation.schema.ts`
    - Tests: unit and integration tests for AC-001, AC-003, AC-004, AC-005, AC-006, AC-007 (reservability half)
    - _Requirements: FR-001 to FR-013, API-003_
  - [x] 7.2 [REQUIRED] Implement the reserve-saga compensation consumer
    - Depends on: 7.1, 4.6
    - Wire `application/consume-donation-rejected.ts` (already implemented in 4.6) into the messaging consumer entry point for `ReservationRejectedByDonation`
    - Files: `.../messaging/consumers/reservation-rejected.consumer.ts`
    - Acceptance: AC-011
    - _Requirements: FR-021_
  - [x] 7.3 [REQUIRED] Write reserve-saga concurrency tests against the real database
    - Depends on: 7.1, 3.4
    - Two concurrent `POST /api/v1/reservations` requests for the same donation (both passing eligibility against the stub clients): exactly one 201, one 409 `DONATION_ALREADY_RESERVED`, and the database holds exactly one active reservation for that donation afterward
    - Files: `apps/services/reservation-service/tests/concurrency/reserve.test.ts`
    - Acceptance: AC-002
    - _Requirements: FR-002, FR-003, `testing.md` Concurrency tests_
  - [x]* 7.4 [OPTIONAL] Write property tests for the reserve use case
    - Depends on: 7.1
    - **Property 1: Reservation creation is transactional and exactly-once per key**
    - **Property 3: Reservation claims the whole quantity**
    - **Property 4: Reserve fails closed on any dependency outage**
    - **Property 5: Ineligibility blocks reservation with the correct reason code**
    - **Property 6: Non-reservable donation status blocks reservation**
    - **Property 7: Invalid Fulfillment_Mode is always rejected**
    - **Validates: Requirements FR-001, FR-004 to FR-013**
  - [x]* 7.5 [OPTIONAL] Write property test for reserve-time concurrency against the in-memory double
    - Depends on: 7.1
    - **Property 2: At most one active reservation per donation under concurrency** (application-level retry/error-mapping part; the database-level guarantee is covered by task 7.3's integration test)
    - **Validates: Requirements FR-002, FR-003**

- [x] 8. Checkpoint: reservation creation
  - Ensure all tests pass, ask the user if questions arise. Run format, lint, strict typecheck, unit, integration and the mandatory concurrency test for reserve. Report the actual output. Do not proceed with a failing reservation-creation or concurrency test.

- [x] 9. Acceptance and donor approval
  - [x] 9.1 [REQUIRED] Implement acceptance for delivery-mode reservations
    - Depends on: 7.1, 2.1
    - `application/accept.ts` and `POST /api/v1/reservations/{id}/accept`. Legal only when `fulfillmentMode === "DELIVERY_PARTNER"` and status is `RESERVED`; transitions to `ACCEPTED`, records status history, writes audit, emits `ReservationAccepted`
    - Files: `.../application/accept.ts`
    - Acceptance: AC-007
    - _Requirements: FR-030, FR-034_
  - [x] 9.2 [REQUIRED] Implement donor approval for self-pickup reservations
    - Depends on: 7.1, 2.1
    - `application/donor-approval.ts` and `POST /api/v1/reservations/{id}/donor-approval`. Legal only when `fulfillmentMode === "NGO_SELF_PICKUP"` and status is `RESERVED`. Grant: transitions to `ACCEPTED`, writes one `ConsentRecord` of purpose `PICKUP_ADDRESS_DISCLOSURE_APPROVAL`, emits `ReservationAccepted` and `PickupDetailsAuthorized` from the fixed field allowlist. Deny: transitions to `CANCELLED` with reason `DONOR_APPROVAL_DENIED`, emits `ReservationCancelled`, writes no consent record
    - Files: `.../application/donor-approval.ts`
    - Acceptance: AC-008, AC-009, AC-010
    - _Requirements: FR-031 to FR-035, PRV-002_
  - [x] 9.3 [REQUIRED] Write acceptance and donor-approval tests
    - Depends on: 9.1, 9.2
    - Delivery-mode acceptance happy path; self-pickup acceptance attempted directly is rejected; donor grant transitions correctly with one consent record and two correct event payloads containing no address field; donor denial transitions to cancelled with the specific reason code; actions on a non-`RESERVED` reservation are rejected
    - Files: `apps/services/reservation-service/tests/{accept,donor-approval}.test.ts`
    - _Requirements: FR-030 to FR-035_
  - [x]* 9.4 [OPTIONAL] Write property test for donor approval
    - Depends on: 9.2
    - **Property 9: Donor approval grants or denies deterministically, with consent and no address**
    - **Validates: Requirements FR-032, FR-033, FR-035, PRV-002**

- [x] 10. Cancellation
  - [x] 10.1 [REQUIRED] Implement cancellation
    - Depends on: 7.1, 2.1
    - `application/cancel.ts` and `POST /api/v1/reservations/{id}/cancel`, callable by the reserving NGO or the donating organization. Legal only from `RESERVED` or `ACCEPTED`; the update uses the status-guard `WHERE status IN (...)` clause and checks the affected-row count, mapping zero rows to `409 INVALID_STATE_TRANSITION`. Records actor and reason, writes audit, emits `ReservationCancelled`
    - Files: `.../application/cancel.ts`
    - Acceptance: AC-012
    - _Requirements: FR-040 to FR-043_
  - [x] 10.2 [REQUIRED] Write cancellation concurrency tests against the real database
    - Depends on: 10.1, 3.4
    - Two concurrent cancellation requests for the same reservation: exactly one 200, one 409 `INVALID_STATE_TRANSITION`
    - Files: `apps/services/reservation-service/tests/concurrency/cancel.test.ts`
    - Acceptance: AC-013
    - _Requirements: FR-044, `testing.md` Concurrency tests_
  - [x]* 10.3 [OPTIONAL] Write property tests for cancellation and the release-reason invariant
    - Depends on: 10.1
    - **Property 13: Every release carries an actor and a reason**
    - **Property 14: Concurrent cancellations resolve to exactly one transition** (application-level part; task 10.2 covers the database-level guarantee)
    - **Validates: Requirements FR-040, FR-041, FR-043, FR-044**

- [x] 11. Expiry scheduler
  - [x] 11.1 [REQUIRED] Implement the expiry sweep
    - Depends on: 7.1, 2.1, 1.1
    - `application/expire-scheduler.ts` implementing `runExpirySweep`: when `expiryPollIntervalMs` is configured, selects `RESERVED`/`ACCEPTED` reservations past their stored `collectionDeadline` with `FOR UPDATE SKIP LOCKED`, transitions each independently with the status-guard update, records status history with actor `system:reservation-scheduler`, writes audit, emits `ReservationExpired`. When unset, the scheduler does not run and `/ready` reports it as a degraded optional dependency
    - Files: `.../application/expire-scheduler.ts`, wiring into `.../observability/dependency-checks.ts`
    - Acceptance: AC-014, AC-019 (scheduler half)
    - _Requirements: FR-050 to FR-053, FR-051_
  - [x] 11.2 [REQUIRED] Write expiry scheduler integration tests against the real database
    - Depends on: 11.1, 3.4
    - A mixed-deadline reservation set expires exactly the past-deadline ones; two concurrent scheduler ticks over an overlapping set apply `SKIP LOCKED` correctly and expire each reservation exactly once; running the sweep twice in succession produces no duplicate event or status-history row
    - Files: `apps/services/reservation-service/tests/integration/expiry-scheduler.test.ts`
    - Acceptance: AC-014
    - _Requirements: FR-052, FR-053_
  - [x]* 11.3 [OPTIONAL] Write property tests for the expiry sweep
    - Depends on: 11.1
    - **Property 15: Expiry sweep acts only on past-deadline reservations, independently per donation**
    - **Property 16: Expiry sweep is idempotent**
    - **Validates: Requirements FR-050, FR-052, FR-053**

- [x] 12. No-show and appeal
  - [x] 12.1 [REQUIRED] Implement no-show recording
    - Depends on: 7.1, 2.1, 1.1
    - `application/no-show.ts` and `POST /api/v1/reservations/{id}/no-show`. Legal only from `ACCEPTED`, once the configured pickup window has elapsed; creates one `NoShowRecord` with `appealStatus: "PENDING"`, transitions the reservation to `NO_SHOW`, writes audit, emits `ReservationCancelled` with `noShow: true`. Unset pickup window returns `POLICY_NOT_CONFIGURED`
    - Files: `.../application/no-show.ts`
    - Acceptance: AC-015
    - _Requirements: FR-060, FR-061, FR-064_
  - [x] 12.2 [REQUIRED] Implement no-show appeal submission and resolution
    - Depends on: 12.1, 2.2
    - `application/no-show-appeal.ts`, `POST /api/v1/reservations/{id}/no-show/appeal` (the recorded-against organization only, within the configured appeal window) and `POST .../no-show/resolve` (Platform_Admin only). Resolution never changes `reservation.status`. Unset appeal window returns `POLICY_NOT_CONFIGURED`
    - Files: `.../application/no-show-appeal.ts`
    - Acceptance: AC-016
    - _Requirements: FR-062 to FR-065_
  - [x] 12.3 [REQUIRED] Write no-show and appeal tests
    - Depends on: 12.1, 12.2
    - No-show creates exactly one record with no side effect on membership/verification/capability data; appeal within window recorded, outside window rejected; resolution leaves `reservation.status` at `NO_SHOW` regardless of outcome; unset policy values fail closed
    - Files: `apps/services/reservation-service/tests/{no-show,no-show-appeal}.test.ts`
    - Acceptance: AC-019 (no-show half)
    - _Requirements: FR-060 to FR-065_
  - [x]* 12.4 [OPTIONAL] Write property tests for no-show and appeal
    - Depends on: 12.1, 12.2
    - **Property 17: No-show recording creates a fact with no side effect on other aggregates**
    - **Property 18: No-show appeal resolution never changes the reservation's terminal status**
    - **Property 19: Policy-dependent operations fail closed when unconfigured**
    - **Validates: Requirements FR-060 to FR-065**

- [x] 13. Checkpoint: lifecycle completeness
  - Ensure all tests pass, ask the user if questions arise. Run the full lifecycle, concurrency and privacy suites named in `testing.md` against everything implemented so far. Report the actual output and list any skipped optional task.

- [x] 14. Reads, status history and the internal snapshot route
  - [x] 14.1 [REQUIRED] Implement list and read endpoints
    - Depends on: 6.2, 7.1
    - `application/list-reservations.ts`, `application/read-reservation.ts`, `GET /api/v1/reservations`, `GET /api/v1/reservations/{id}`, scoped by `ReservationTenantScope` (NGO sees its own as reserving organization, donor sees its own by donation ownership, Platform_Admin sees all). Cursor pagination per the integration-contract convention
    - Files: `.../application/{list-reservations,read-reservation}.ts`, wiring into `.../presentation/reservations.router.ts`
    - Acceptance: AC-017 (read half)
    - _Requirements: FR-070 to FR-072, FR-074_
  - [x] 14.2 [REQUIRED] Implement status history read
    - Depends on: 14.1
    - `application/read-status-history.ts`, `GET /api/v1/reservations/{id}/status-history`, chronologically ordered, `no-store` when it carries a free-text reason
    - Files: `.../application/read-status-history.ts`
    - _Requirements: FR-073, PRV-004_
  - [x] 14.3 [REQUIRED] Implement the internal active-reservation snapshot route
    - Depends on: 7.1, 6.3
    - `GET /internal/v1/reservations/{donationId}/active`, Service_Token scope `reservation:read-snapshot`, returning the current active reservation (if any) for Donation, Matching and Fulfillment to consume
    - Files: `.../presentation/internal.router.ts` (implemented under this name)
    - _Requirements: API-002, SEC-005_
  - [x] 14.4 [REQUIRED] Write read, history and internal-route tests
    - Depends on: 14.1, 14.2, 14.3
    - Cross-tenant read returns 404 plus `DENIED` audit; Platform_Admin sees everything; status history is complete and ordered for a generated transition sequence; internal route rejects a missing/wrong-scope/wrong-audience token
    - Files: `apps/services/reservation-service/tests/{reads,status-history,internal-routes}.test.ts`
    - Acceptance: AC-017
    - _Requirements: FR-070 to FR-074, SEC-003 to SEC-006_
  - [x]* 14.5 [OPTIONAL] Write property test for status history ordering
    - Depends on: 14.2
    - **Property 21: Status history is complete and chronologically ordered**
    - **Validates: Requirements FR-073**

- [x] 15. Privacy and contract-wide verification
  - [x] 15.1 [REQUIRED] Run the private-data guard across every response and event fixture
    - Depends on: 4.4, 7.1, 9.2, 10.1, 11.1, 12.1, 14.1, 14.2
    - A test suite that collects one fixture per route response shape and per emitted event payload produced by the earlier tasks, and runs `findPrivateData` over all of them, asserting zero findings
    - Files: `apps/services/reservation-service/tests/privacy/private-data-guard.test.ts` (implemented here instead of `tests/contract/`)
    - Acceptance: AC-020
    - _Requirements: PRV-001, PRV-003, EVT-006, NFR-004_
  - [x] 15.2 [REQUIRED] Validate OpenAPI and run contract tests
    - Depends on: all of section 14
    - Write `openapi.yaml` for every route in the API route inventory of `requirements.md`, including the internal route. Add contract tests that validate runtime responses against the document and that every emitted event payload validates against its `libs/contracts/events/<EventType>.v1.schema.json`
    - Files: `apps/services/reservation-service/openapi.yaml`, `.../tests/contract/openapi.test.ts`, `.../tests/contract/event-schemas.test.ts`
    - _Requirements: API-001 to API-007, EVT-005_
  - [x]* 15.3 [OPTIONAL] Write property test for the global private-data invariant
    - Depends on: 15.1
    - **Property 22: No private data ever appears outside an authorized shape**
    - **Validates: Requirements PRV-001, PRV-003, EVT-006, NFR-004**

- [x] 16. Wiring and final checkpoint
  - [x] 16.1 [REQUIRED] Wire everything into `src/app.ts` and `src/server.ts`
    - Depends on: all prior tasks
    - Mount every router, middleware and the expiry-scheduler loop (started only when `expiryPollIntervalMs` is configured) in `src/app.ts`/`src/server.ts`, alongside the existing PL-000 health/ready/metrics wiring. Register the messaging consumer for `ReservationRejectedByDonation`, `DonationUpdated`, `DonationCancelled` and `DonationExpired`. Confirm no route exists outside the documented inventory
    - Files: `apps/services/reservation-service/src/app.ts`, `.../src/server.ts`
    - _Requirements: API-006_
  - [x] 16.2 Final checkpoint
      - Validation completed: reservation tests (409 passed, 0 failed, 0 skipped) including real database integration/concurrency and the optional property tests, strict typecheck, lint (0 errors; 5 existing warnings), OpenAPI validation (9 specs), event-schema contract tests, and migration validation. The project has no Nx `build` target; Docker image validation was not run because the Docker daemon is unavailable.
      - The Product Owner approved the documented assumptions for OD-01 to OD-10. Unset policy values remain unset as approved: expiry scheduling, no-show and appeal windows, and donor-consent approval stay disabled/fail-closed until configured; no policy default was invented.
      - Optional property tests added: tasks 1.3, 2.5, 2.6, 4.9, 6.5, 7.4, 7.5, 9.4, 10.3, 11.3, 12.4, 14.5 and 15.3. `pnpm nx typecheck reservation-service` and `pnpm nx test reservation-service` passed.

## Completion criteria

PL-007 is complete only when all of the following hold. Task checkboxes reflect work landed so far. The implementing agent marks tasks as work lands.

1. Every REQUIRED task is done and its tests pass against the real PostgreSQL/PostGIS container where named.
2. The mandatory concurrency tests (two simultaneous reservations for one donation, two simultaneous cancellations, two concurrent expiry-sweep ticks) pass against the real database.
3. The private-data guard finds zero findings across every response and event fixture.
4. OpenAPI and event-schema contract tests pass.
5. `database/reservation/bootstrap.sql` restricts `reservation_rt` to INSERT/SELECT on `audit_event`, `status_history` and `consent_record`.
6. Every policy-dependent action fails closed with `POLICY_NOT_CONFIGURED` when its value is unset, with no invented default.
7. Optional tasks left undone are listed in the final report.

## Notes

- Tasks marked `*` are optional. Property tests use `fast-check` (already a workspace dependency), at least 100 iterations, and a tag comment of the form `// Feature: pl-007-reservation-management, Property N: <title>`.
- BLOCKED tasks proceed with the named in-memory/stub test double and are revisited once the named PL-002/PL-005/PL-006 piece ships; this spec does not wait on those specs to complete its own REQUIRED work.
- PO-APPROVAL tasks (4.4) need the Product Owner's acceptance of OD-10 (new events and codes as contract additions) before merge; the event types themselves are already PL-000-design proposals, so only the codes/scopes need fresh acceptance here.
- Reference documents: `docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md` for headers, pagination and error codes, and ADR-0002, ADR-0003, ADR-0006 and ADR-0007 (all Proposed).

## Implementation notes and open follow-ups

Recorded during implementation. None of these change a LOCKED decision.

- Routers are separate files, not one `reservations.router.ts`: `reservations.router.ts` (reserve), `accept.router.ts`, `donor-approval.router.ts`, `cancel.router.ts`, `no-show.router.ts`, `no-show-appeal.router.ts`, `read.router.ts` (list, get, no-show-patterns), `history.router.ts`, `internal.router.ts`. Task 16.1 must mount all of them. `GET /api/v1/reservations/no-show-patterns` (FR-065, Platform_Admin only, read-only) was added in task 14.1.
- Task 14.1 added `ReservationListScope` because `ReservationTenantScope` is bound to one reservation id. The list route takes `side` and `organizationId` query parameters and checks membership on every request.
- Task 16.1 now wires the repository factory, AMQP runtime, expiry poller lifecycle, and production `AccountContextProvider`. `consentPolicyVersion` has no default; donor approval grants fail closed until it is configured.
- Cross-spec contract gaps to raise as change requests: Donation's reservability snapshot must carry `donorOrganizationId` and match the design field names (PL-005). Matching's `eligibility/evaluate` body differs from what Reservation sends (PL-006). Organization must accept the `organization:read-membership` scope from `reservation-service`.
- Open Product Owner questions: no-show window anchor versus the expiry sweep (OD-01, OD-03), donor role check on donor approval, Idempotency-Key on donor approval and cancel, a caller who is a member of both sides (currently 404 `AMBIGUOUS_PARTY`), and OD-10 acceptance of the new stable codes.
- All 13 optional property-test tasks (1.3, 2.5, 2.6, 4.9, 6.5, 7.4, 7.5, 9.4, 10.3, 11.3, 12.4, 14.5, 15.3) are implemented and covered by the passing reservation-service typecheck and test runs.

## Acceptance criteria traceability

| Criterion | Verified by |
|---|---|
| AC-001 | 7.1 |
| AC-002 | 7.3 |
| AC-003 | 7.1 |
| AC-004 | 7.1 |
| AC-005 | 7.1 |
| AC-006 | 7.1 |
| AC-007 | 9.1 |
| AC-008 | 9.3 |
| AC-009 | 9.2 |
| AC-010 | 9.2 |
| AC-011 | 7.2 |
| AC-012 | 10.1 |
| AC-013 | 10.2 |
| AC-014 | 11.1, 11.2 |
| AC-015 | 12.1 |
| AC-016 | 12.2 |
| AC-017 | 6.4, 14.1, 14.4 |
| AC-018 | 2.4 |
| AC-019 | 1.1, 11.1, 12.3 |
| AC-020 | 15.1 |

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2", "2.1", "2.2", "2.3", "3.1"] },
    { "id": 1, "tasks": ["1.3", "2.4", "2.5", "2.6", "3.2"] },
    { "id": 2, "tasks": ["3.3"] },
    { "id": 3, "tasks": ["3.4", "4.1"] },
    { "id": 4, "tasks": ["4.2", "4.3", "4.4", "4.5"] },
    { "id": 5, "tasks": ["4.6", "4.7"] },
    { "id": 6, "tasks": ["4.8"] },
    { "id": 7, "tasks": ["4.9"] },
    { "id": 8, "tasks": ["5"] },
    { "id": 9, "tasks": ["6.1"] },
    { "id": 10, "tasks": ["6.2", "6.3"] },
    { "id": 11, "tasks": ["6.4"] },
    { "id": 12, "tasks": ["6.5"] },
    { "id": 13, "tasks": ["7.1"] },
    { "id": 14, "tasks": ["7.2", "7.4", "7.5"] },
    { "id": 15, "tasks": ["7.3"] },
    { "id": 16, "tasks": ["8"] },
    { "id": 17, "tasks": ["9.1", "9.2", "10.1", "11.1"] },
    { "id": 18, "tasks": ["9.3", "9.4", "10.3"] },
    { "id": 19, "tasks": ["10.2", "11.2", "12.1"] },
    { "id": 20, "tasks": ["11.3", "12.2"] },
    { "id": 21, "tasks": ["12.3"] },
    { "id": 22, "tasks": ["12.4"] },
    { "id": 23, "tasks": ["13"] },
    { "id": 24, "tasks": ["14.1"] },
    { "id": 25, "tasks": ["14.2", "14.3"] },
    { "id": 26, "tasks": ["14.4"] },
    { "id": 27, "tasks": ["14.5", "15.1"] },
    { "id": 28, "tasks": ["15.2"] },
    { "id": 29, "tasks": ["15.3"] },
    { "id": 30, "tasks": ["16.1"] },
    { "id": 31, "tasks": ["16.2"] }
  ]
}
```
