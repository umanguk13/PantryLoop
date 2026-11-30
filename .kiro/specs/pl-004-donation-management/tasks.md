# Implementation Plan: PL-004 Donation Management

## Overview

Status: Proposed, waiting for Product Owner approval of `requirements.md`, `design.md` and this file, and specifically of the open decisions OD-01 to OD-24 in `requirements.md`. No task is complete. Implementation language is TypeScript (Node 24, Express, Zod, Prisma), matching `apps/services/donation-service` and the design, so no language selection is needed.

The plan extends the PL-000 `donation-service` skeleton (health, readiness, metrics, correlation, error envelope, baseline `outbox`, `inbox` and `audit_event`) without changing accepted PL-000 decisions. It uses PL-002 pieces (user-token middleware, service-identity verifier, route policy, `X-Active-Organization-Id` forwarding) and PL-003 pieces (`/internal/v1/organizations/{id}/memberships/{userId}`, membership snapshot, `OrganizationSuspended`/`OrganizationReactivated` events) that are not finished yet. Tasks that need them are marked BLOCKED and use in-memory test doubles for development until the real pieces land.

Convert the feature design into a series of prompts for a code-generation LLM that will implement each step with incremental progress. Each task builds on earlier tasks, and phase 14 wires everything into `src/app.ts` so no code is left orphaned. This spec does not create PL-015, install a package, run a migration against a real environment or provision a cloud resource. All database work runs against the local Docker Compose PostgreSQL container.

### Task type legend

Every sub-task starts with one of these tags. A task has exactly one primary tag. A task may also name a gate.

- **REQUIRED**: must be done for PL-004 to be complete. Includes every test that `testing.md` makes mandatory (domain, database, concurrency, contract, privacy, messaging, lifecycle).
- **OPTIONAL**: marked with `*` after the checkbox. Property-based tests and extra examples that add confidence but do not gate completion. These must not be skipped silently. A skipped optional task is recorded in the checkpoint report.
- **BLOCKED**: cannot be finished until a named dependency exists (another spec's task or an Accepted ADR). Work that does not need the dependency may proceed with a test double, and the task names which part is blocked.
- **PO-APPROVAL**: needs an explicit Product Owner decision before the work starts (new dependency, new contract, policy value, LOCKED-decision change). The task names the OD identifier.

Gates use the identifiers of `requirements.md` (for example `OD-01`). A gate on a policy value never means "invent a default". The code fails closed with `POLICY_NOT_CONFIGURED` until the Product Owner supplies the value.

## Tasks

- [ ] 1. Configuration, policy port and error factories
  - [ ] 1.1 [REQUIRED] Extend service configuration and add the policy port
    - Depends on: none
    - Extend `src/config/config.ts` with technical settings: JWKS URL, issuer, audience, service-identity public keys, Organization Service base URL, Supabase Storage URL and bucket name, list pagination bounds, expiration sweep interval. Technical values are validated at startup and the service refuses to start on invalid values (NFR-010)
    - Create `src/modules/donation/infrastructure/policy/policy-config.ts` exposing `DonationPolicyConfig` from the design, where every policy field is optional and has no default (OD-01 to OD-07). Only `listDefaultLimit`, `listMaxLimit` and `expirationSweepIntervalSeconds` may carry engineering defaults (A-10)
    - Add placeholders only to `.env.example`. Add new secret names to the logger redaction list in `libs/backend/common/src/redaction.ts` only if not already matched
    - Files: `apps/services/donation-service/src/config/config.ts`, `.../infrastructure/policy/policy-config.ts`, `.env.example`
    - Tests: unit tests for startup validation (invalid technical value refuses start, unset policy value starts), and a test that `.env.example` holds no value for any policy variable
    - Acceptance: AC-032 groundwork, NFR-010
    - _Requirements: NFR-010, A-10, FR-022, FR-042, FR-052, FR-054, FR-063_
  - [ ] 1.2 [REQUIRED] Add PL-004 error factories and response helpers
    - Depends on: none
    - Create `src/modules/donation/presentation/errors.ts` with the factories named in the design (`versionConflict`, `invalidStateTransition`, `editLockedByReservation`, `donationNotEditable`, `donationIncomplete`, `publicLabelContainsPrivateData`, `imageRejected`, `organizationNotVerified`, `organizationSuspended`, `organizationTypeNotAllowed`, `policyNotConfigured`, `idempotencyKeyRequired`, `idempotencyKeyReused`, `storageUnavailable`, `upstreamUnavailable`) built on `AppError` from `libs/backend/common`, with the exact codes and HTTP statuses of FS-001 to FS-029
    - Create `src/modules/donation/presentation/no-store.ts`, a helper that sets `Cache-Control: no-store` for private shapes (SEC-011)
    - Files: `.../presentation/errors.ts`, `.../presentation/no-store.ts`
    - Tests: one unit test per factory asserting code, status and a body that contains no stack trace or submitted value
    - Acceptance: every stable code of the failure-scenario table is produced by exactly one factory
    - _Requirements: API-005, NFR-003, FS-001 to FS-029, SEC-011_
  - [ ]* 1.3 [OPTIONAL] Add unit tests for configuration fail-closed behavior and error-envelope shape
    - Depends on: 1.1, 1.2
    - Cover boundary cases beyond 1.1 and 1.2: every policy field unset one at a time, envelope contains `correlationId`
    - _Requirements: NFR-010, API-005_

- [ ] 2. Domain layer (pure, no framework or ORM imports)
  - [ ] 2.1 [REQUIRED] Implement the Listing_Status machine and Reservable evaluator
    - Depends on: none
    - Create `domain/listing-status.ts` (`nextListingStatus`, the "Listing_Status transitions" table of FR-067, returning a typed `InvalidTransition` value instead of throwing) and `domain/hold.ts` (Hold kinds, `evaluateReservable` computing `reservable` and every failing reason code from Listing_Status, Availability_Status, active Holds, deadline and quantity)
    - Files: `apps/services/donation-service/src/modules/donation/domain/{listing-status,hold}.ts`
    - Acceptance: AC-016, AC-024
    - _Requirements: FR-067 to FR-071, FR-088, FR-090, NFR-002_
  - [ ] 2.2 [REQUIRED] Implement edit lock and publication completeness
    - Depends on: none
    - Create `domain/edit-lock.ts` (`canEditContentFields`, pure predicate over Listing_Status and Availability_Status, FR-013/FR-014) and `domain/publication-completeness.ts` (`checkPublicationCompleteness`, taking already-resolved catalog sets as arguments so the domain holds no policy value, FR-061)
    - Files: `.../domain/{edit-lock,publication-completeness}.ts`
    - Acceptance: AC-007, AC-019
    - _Requirements: FR-013, FR-014, FR-061, NFR-002_
  - [ ] 2.3 [REQUIRED] Implement quantity, date and allergen validators
    - Depends on: none
    - Create `domain/quantity-rules.ts` (positive-finite-with-unit check, Original_Quantity immutability helper), `domain/date-rules.ts` (preparation/use-by/deadline/window ordering) and fold the allergen mode/code-list consistency check into `domain/quantity-rules.ts` or a small `domain/allergen-rules.ts`, whichever keeps each file single-purpose
    - Files: `.../domain/{quantity-rules,date-rules,allergen-rules}.ts`
    - Acceptance: AC-009, AC-010
    - _Requirements: FR-023 to FR-028, FR-030, NFR-002_
  - [ ] 2.4 [REQUIRED] Implement coordinate approximation, public-label guard and tenant scope
    - Depends on: none
    - Create `domain/location-approximation.ts` (pure function of exact coordinates and a precision in meters, deterministic, never finer than the precision; non-positive or non-finite precision rejected at the boundary, not clamped), `domain/public-label-guard.ts` (rejects a label containing the normalized address line or postal code verbatim) and `domain/tenant-scope.ts` (`TenantScope` value type, constructed only by the tenant resolver)
    - Files: `.../domain/{location-approximation,public-label-guard,tenant-scope}.ts`
    - _Requirements: FR-041, FR-043, FR-047, FR-106_
  - [ ] 2.5 [REQUIRED] Implement the reservation saga decision function
    - Depends on: 2.1
    - Create `domain/reservation-saga.ts`: a pure function taking the current authoritative Donation state and a `DonationReserved` payload, returning `{ outcome: "ACCEPTED" }` or `{ outcome: "REJECTED", reasonCode }` per FR-080, using `evaluateReservable` and a version-match check
    - Files: `.../domain/reservation-saga.ts`
    - Acceptance: AC-020
    - _Requirements: FR-080, NFR-002_
  - [ ] 2.6 [REQUIRED] Write domain unit tests
    - Depends on: 2.1, 2.2, 2.3, 2.4, 2.5
    - Every legal and illegal Listing_Status transition, every Hold/deadline/quantity combination for `evaluateReservable`, every edit-lock state pair, every publication-completeness missing-field case, quantity/date/allergen boundary values, approximation known-value pairs and invalid precision, label containing/not containing the address, saga decision for all four reservable/version combinations
    - Files: `apps/services/donation-service/tests/domain/*.test.ts`
    - Acceptance: coverage of every row of the "Listing_Status transitions" table
    - _Requirements: FR-067, FR-088, FR-061, NFR-002_
  - [ ]* 2.7 [OPTIONAL] Write property tests for status, hold and edit-lock
    - Depends on: 2.1, 2.2
    - **Property 5: Content fields are locked in every non-editable state**
    - **Property 20: Listing_Status transitions are exactly the declared set**
    - **Validates: Requirements FR-013, FR-014, FR-067**
  - [ ]* 2.8 [OPTIONAL] Write property tests for field validators
    - Depends on: 2.3
    - **Property 8: Quantity acceptance is exactly positive-finite-with-unit**
    - **Property 10: Allergen declaration mode and code list are always consistent**
    - **Property 11: Declared dates are always chronologically consistent**
    - **Validates: Requirements FR-023, FR-027, FR-028, FR-030**
  - [ ]* 2.9 [OPTIONAL] Write property tests for location helpers
    - Depends on: 2.4
    - **Property 12: Coordinate approximation is deterministic and never finer than configured precision**
    - **Property 13: The public-label guard rejects every label that leaks the private address**
    - **Property 14: Out-of-range or non-finite coordinates are always rejected**
    - **Validates: Requirements FR-041, FR-043, FR-047**
  - [ ]* 2.10 [OPTIONAL] Write property test for the reservation saga
    - Depends on: 2.5
    - **Property 23: The reservation saga decision is exactly reservable-and-version-matched**
    - **Validates: Requirements FR-080**

- [ ] 3. Database schema, migration and roles
  - [ ] 3.1 [REQUIRED] Add the Prisma schema delta
    - Depends on: none
    - Extend `prisma/schema.prisma` (schema `donation`) with the models of the design's "Prisma schema additions": donations, public and private location tables, images, holds, status history, quantity history, revisions, donor declarations, field provenance, idempotency records. Keep the PL-000 `outbox`, `inbox` and `audit_event` unchanged
    - Files: `apps/services/donation-service/prisma/schema.prisma`
    - Acceptance: `prisma validate` passes
    - _Requirements: DO-001, FR-040, FR-085, FR-120_
  - [ ] 3.2 [REQUIRED] Author the migration, including raw SQL
    - Depends on: 3.1
    - Create one reviewed migration under `prisma/migrations/` containing the generated DDL plus hand-written SQL for: the partial unique index on `donation_hold (donation_id, kind) WHERE released_at IS NULL`, and check constraints for enumerations and non-negative quantity
    - Do not run the migration against anything except the local Compose container, with `donation_mig`
    - Files: `apps/services/donation-service/prisma/migrations/<timestamp>_donation_domain/migration.sql`
    - Acceptance: migration applies cleanly on an empty schema and on top of the baseline
    - _Requirements: FR-085, DO-002_
  - [ ] 3.3 [REQUIRED] Review and extend bootstrap SQL for append-only tables
    - Depends on: 3.2
    - Inspect how the PL-000 event trigger trims `donation_rt` on `audit_event` and extend the same mechanism, using the same style, to `donation_status_history`, `donation_quantity_history`, `donation_revision` and `donor_declaration`. Confirm default privileges give `donation_rt` DML on the mutable tables and nothing on other schemas
    - Files: `database/donation/bootstrap.sql` (and the PL-000 script that owns the trigger, if the trigger lives elsewhere)
    - Acceptance: AC-031 groundwork
    - _Requirements: SEC-008, SEC-009, DO-002_
  - [ ] 3.4 [REQUIRED] Write database integration tests against the real PostgreSQL container
    - Depends on: 3.3
    - Runtime role cannot run DDL, cannot read another service's schema, cannot UPDATE or DELETE the four append-only tables. Migration role cannot read another service's schema. Two concurrent inserts of the same active Hold kind for one Donation: exactly one succeeds
    - Files: `apps/services/donation-service/tests/integration/database-roles.test.ts`, `.../tests/integration/constraints.test.ts`
    - Acceptance: AC-031
    - _Requirements: SEC-008, SEC-009, `testing.md` Database tests_
  - [ ] 3.5 [PO-APPROVAL] Approve and add the Prisma runtime client and driver adapter
    - Depends on: none (Product Owner approval of OD-17)
    - After approval, add the runtime Prisma client and the PostgreSQL driver adapter named in the approval to `package.json` and the lockfile and generate the client. State the exact package names and versions in the task report. Do not add the multipart parser or image re-encoder here (see 8.1)
    - Files: `package.json`, `pnpm-lock.yaml`
    - Acceptance: client generates, workspace builds, no other dependency changed
    - _Requirements: A-16, OD-17_

- [ ] 4. Infrastructure: persistence, idempotency, audit, outbox, events
  - [ ] 4.1 [BLOCKED] Implement the database client and unit of work
    - Depends on: 3.1, 3.5 (blocked until OD-17 is approved)
    - Create `infrastructure/prisma/client.ts` and `infrastructure/prisma/unit-of-work.ts`: one transaction wrapper that gives use cases the repositories, the audit writer and the outbox writer, with bounded retry on serialization failure, using the runtime role connection only, and a `withRowLock` helper for `SELECT ... FOR UPDATE`
    - Files: `.../infrastructure/prisma/{client,unit-of-work}.ts`
    - _Requirements: EVT-001, DO-002, NFR-006, NFR-011_
  - [ ] 4.2 [BLOCKED] Implement tenant-scoped repositories
    - Depends on: 4.1, 2.4
    - One repository per aggregate in `infrastructure/prisma/*.repository.ts`. Every donor-owned method takes `TenantScope` first. Only the published public-view read and the explicitly internal reads take a donation identifier alone, and they are named `...ForPublic` or `...ForInternal`
    - Files: `.../infrastructure/prisma/*.repository.ts`
    - _Requirements: SEC-003, SEC-004, FR-100, FR-103_
  - [ ] 4.3 [BLOCKED] Implement idempotency store, audit writer and outbox writer
    - Depends on: 4.1, 1.1
    - `infrastructure/idempotency/idempotency-store.ts` keyed by `(donorOrganizationId, key)` with a normalized SHA-256 payload hash. `infrastructure/audit/audit-writer.ts` builds `metadata` from a per-action allowlist and emits `AuditEventRecorded` through the outbox writer. `infrastructure/outbox/outbox-writer.ts` wraps the PL-000 outbox from `libs/backend/common`, validates the payload against its JSON Schema before insert and stamps `correlationId`
    - Files: `.../infrastructure/{idempotency,audit,outbox}/*.ts`
    - _Requirements: FR-003, FR-004, FR-120, FR-121, EVT-001, EVT-004, EVT-006, NFR-006_
  - [ ] 4.4 [PO-APPROVAL] Author event JSON Schemas and payload builders
    - Depends on: none (Product Owner acceptance of OD-15 for the new event contracts before merge)
    - Create one schema per produced event in `libs/contracts/events/<EventType>.v1.schema.json` (`DonationPublished`, `DonationUpdated`, `DonationPaused`, `DonationCancelled`, `DonationExpired`, `ReservationRejectedByDonation`) using the payload fields in the design, plus fixtures for the consumed events (`DonationReserved`, `ReservationCancelled`, `ReservationExpired`, `DonationCompleted`, `OrganizationSuspended`, `OrganizationReactivated`, `IncidentOpened`, `IncidentResolved`) used only for test input validation. Create `src/messaging/events.ts` with typed builders. Register the produced schemas with the existing contract validation script. Payload field names must not match the forbidden names of `private-data-guard.ts`
    - Files: `libs/contracts/events/*.v1.schema.json`, `libs/contracts/scripts/validate-contracts.ts` (registration only), `apps/services/donation-service/src/messaging/events.ts`
    - Tests: every builder output validates against its schema and yields zero `findPrivateData` findings
    - _Requirements: EVT-002, EVT-003, EVT-004, EVT-005, PRV-006_
  - [ ] 4.5 [REQUIRED] Implement the image storage port and in-memory double
    - Depends on: 1.1
    - Create `infrastructure/storage/image-storage.ts` (`ImageStoragePort`), `InMemoryImageStorage` (used by every automated test) and an `HttpSupabaseStorage` shell. The HTTP adapter uses the server-side service-role key from environment only and is exercised only in a separately gated suite that is off by default. No bucket is created by this task
    - Files: `.../infrastructure/storage/{image-storage,in-memory-storage,http-supabase-storage}.ts`
    - _Requirements: DO-003, SEC-007, PRV-005, FR-054, FS-020_
  - [ ] 4.6 [REQUIRED] Implement the `OrganizationContextClient` port and stub
    - Depends on: 1.1
    - Create `infrastructure/organization-context/organization-context-client.ts` (`OrganizationContextClient`), `StubOrganizationContextClient` (in-memory fixtures, used by every automated test until PL-003's real endpoint is reachable) and an `HttpOrganizationContextClient` shell that calls `/internal/v1/organizations/{id}/memberships/{userId}` with a Service_Token
    - Files: `.../infrastructure/organization-context/*.ts`
    - _Requirements: FR-106, FR-112, FR-113, SEC-006_
  - [ ] 4.7 [REQUIRED] Add the repository tenant-scope contract test
    - Depends on: 4.2
    - A test that scans `infrastructure/prisma/*.repository.ts` and fails when a donor-owned method lacks a `TenantScope` first parameter and is not named `...ForPublic` or `...ForInternal`
    - Files: `apps/services/donation-service/tests/contract/tenant-scope-lint.test.ts`
    - _Requirements: SEC-003_
  - [ ] 4.8 [REQUIRED] Write repository, idempotency, audit and outbox integration tests
    - Depends on: 4.2, 4.3, 3.4
    - Real PostgreSQL container. Event row exists after commit and not after rollback, replayed idempotency key creates no second row, audit rows carry no private data, a repository call with another tenant's identifier returns nothing, row lock serializes two concurrent writers
    - Files: `apps/services/donation-service/tests/integration/{repositories,outbox-audit,idempotency}.test.ts`
    - Acceptance: AC-005, AC-028
    - _Requirements: EVT-001, EVT-008, SEC-004, NFR-006, NFR-011_

- [ ] 5. Checkpoint: domain, database and infrastructure
  - Ensure all tests pass, ask the user if questions arise. Run format, lint, strict typecheck and the service tests. Report the actual output and list any skipped optional task.

- [ ] 6. Authentication and tenant resolution
  - [ ] 6.1 [BLOCKED] Wire user-token verification, account status and tenant resolution
    - Depends on: 1.2, 4.2, 4.6. Blocked on PL-002 task 3.2 (`user-token-middleware`) and PL-002 task 2.2 (`AuthProvider`). Development proceeds with the in-memory `TestAuthProvider` test double when it exists, otherwise a local double implementing the same interface
    - Create `presentation/middleware/tenant-scope.middleware.ts` (reads `X-Active-Organization-Id`, calls `OrganizationContextClient`, 404 and `DENIED` audit on mismatch, `UPSTREAM_UNAVAILABLE` on dependency failure), `require-donor-role.middleware.ts`, `require-platform-admin.middleware.ts` and `account-status.middleware.ts`
    - Files: `.../presentation/middleware/*.ts`
    - _Requirements: SEC-001, SEC-002, SEC-004, FR-106, FR-112, FR-113_
  - [ ] 6.2 [BLOCKED] Wire internal service-token verification
    - Depends on: 1.2. Blocked on PL-002 task 13.1 for the real verifier. Development proceeds with `InMemoryServiceIdentityVerifier` from `libs/backend/common/src/service-identity.ts`
    - Create `presentation/middleware/internal-auth.middleware.ts` that requires audience and scope per route and rejects a user token on `/internal/v1`
    - Files: `.../presentation/middleware/internal-auth.middleware.ts`
    - _Requirements: SEC-005, FS-023, FS-024_
  - [ ] 6.3 [REQUIRED] Write middleware tests
    - Depends on: 6.1, 6.2
    - Missing, expired, wrong-role token, disabled account, cross-tenant id returns 404 plus `DENIED` audit, non-donor role on a donor-only route returns 403, user token on an internal route is rejected, wrong audience and missing scope are rejected, Organization_Service failure returns `UPSTREAM_UNAVAILABLE`
    - Files: `apps/services/donation-service/tests/middleware/*.test.ts`
    - Acceptance: AC-004 (middleware part), AC-005, AC-026
    - _Requirements: SEC-001, SEC-002, SEC-004, SEC-005, FS-001 to FS-005_

- [ ] 7. Creation, editing and field rules
  - [ ] 7.1 [REQUIRED] Implement creation
    - Depends on: 6.1, 4.3, 4.4, 2.1
    - `application/create-donation.ts` and `presentation/routers/donations.router.ts` (`POST /api/v1/donations`). One transaction creates the Donation (DRAFT, AVAILABLE, version 1), idempotency record and audit event, with no Outbox event
    - Files: `.../application/create-donation.ts`, `.../presentation/routers/donations.router.ts`, `.../presentation/schemas/donation.schema.ts`
    - Tests: unit and integration tests for AC-001 to AC-003, disabled account, non-donor organization, suspended/rejected organization
    - _Requirements: FR-001 to FR-009, API-003_
  - [ ] 7.2 [REQUIRED] Implement editing and field validation wiring
    - Depends on: 7.1, 2.2, 2.3
    - `application/edit-donation.ts` (`PATCH /api/v1/donations/{id}`) wiring `canEditContentFields`, the quantity/date/allergen validators and `FieldProvenance` recording (donor value always overrides a stored AI suggestion). No-op edits do not increment the version or emit an event. Edits to a `PUBLISHED` Donation require a declaration confirmation and re-check completeness
    - Files: `.../application/edit-donation.ts`
    - Acceptance: AC-006, AC-007, AC-008, AC-019, AC-033
    - _Requirements: FR-010 to FR-017, FR-031, PRV-003_
  - [ ] 7.3 [REQUIRED] Implement Original_Quantity capture and Quantity_History
    - Depends on: 7.2
    - Record the `ORIGINAL_DECLARED` row at first publication (wired here, applied in task 9.1) and a `CHANGED` row on every later quantity edit, in the same transaction as the edit
    - Files: `.../application/edit-donation.ts` (quantity-history append), `.../application/quantity-history.ts`
    - Acceptance: AC-009
    - _Requirements: FR-024, FR-025_
  - [ ] 7.4 [REQUIRED] Implement reference data read
    - Depends on: 1.1
    - `GET /api/v1/donations/reference-data` returning each configured catalog with its version, and `configured: false` with no values for an unconfigured catalog
    - Files: `.../application/get-reference-data.ts`, `.../presentation/routers/donations.router.ts`
    - Acceptance: AC-035
    - _Requirements: FR-105_
  - [ ] 7.5 [REQUIRED] Write creation and editing tests
    - Depends on: 7.1, 7.2, 7.3, 7.4
    - Example and integration tests for every acceptance criterion above
    - Files: `apps/services/donation-service/tests/{creation,editing}.test.ts`
    - _Requirements: FR-001 to FR-031, AC-001 to AC-010_
  - [ ]* 7.6 [OPTIONAL] Write property tests
    - Depends on: 7.5
    - **Property 1: Creation is idempotent by key**
    - **Property 2: Organization type, status and account gates are enforced uniformly**
    - **Property 3: Optimistic concurrency is exact**
    - **Property 4: A donor-submitted value always overrides a pending AI suggestion**
    - **Property 6: Editing a published Donation always re-declares and never breaks completeness**
    - **Property 7: Catalog-gated fields accept exactly the configured catalog**
    - **Property 9: The Original_Quantity is immutable and the Quantity_History is append-only and accurate**
    - **Validates: Requirements FR-001, FR-005, FR-010, FR-012, FR-015, FR-022, FR-024**

- [ ] 8. Pickup location
  - [ ] 8.1 [PO-APPROVAL] Implement pickup location write and private read
    - Depends on: 7.2, 2.4. Needs OD-04 (coordinate precision). Unset precision returns `POLICY_NOT_CONFIGURED`
    - `PUT /api/v1/donations/{id}/pickup-location` writing both tables in one transaction, deriving the public coordinates, rejecting a leaking label. `GET /api/v1/donations/{id}/pickup-location` returns the private shape to the owning Donor_Role only, `no-store`, audited; every other caller gets 404
    - Files: `.../application/set-pickup-location.ts`, `.../application/get-private-location.ts`, `.../presentation/routers/donations.router.ts`
    - Acceptance: AC-012, AC-013
    - _Requirements: FR-040 to FR-048_
  - [ ] 8.2 [REQUIRED] Write pickup location tests
    - Depends on: 8.1
    - Private/public table separation, approximation determinism, label-guard rejection and acceptance, out-of-range and non-finite coordinate rejection, access restricted to the owning Donor_Role, edit-lock while RESERVED
    - Files: `apps/services/donation-service/tests/pickup-location.test.ts`
    - _Requirements: FR-040 to FR-048, AC-012, AC-013_
  - [ ]* 8.3 [OPTIONAL] Write property tests
    - Depends on: 8.2
    - **Property 15: Private-location access is granted only to the owning donor role**
    - **Validates: Requirements FR-044, FR-045**

- [ ] 9. Publication, pause, resume, cancel
  - [ ] 9.1 [PO-APPROVAL] Implement publish, pause, resume and cancel
    - Depends on: 7.2, 7.3, 8.1, 2.1, 2.2. Needs OD-05 (declaration policy version). Unset version returns `POLICY_NOT_CONFIGURED`
    - `application/publish-donation.ts`, `pause-donation.ts`, `resume-donation.ts`, `cancel-donation.ts` and the lifecycle routes. Publish runs `checkPublicationCompleteness`, records the Original_Quantity and the Donor_Declaration, and emits `DonationPublished`. Cancel emits `DonationCancelled` only if the Donation was ever published
    - Files: `.../application/{publish-donation,pause-donation,resume-donation,cancel-donation}.ts`, `.../presentation/routers/donations.router.ts`
    - Acceptance: AC-007, AC-008, AC-016, AC-017
    - _Requirements: FR-060 to FR-067, PRV-003_
  - [ ] 9.2 [REQUIRED] Implement the expiration sweeper
    - Depends on: 9.1
    - `infrastructure/jobs/expiration-sweeper.ts`: an in-process scheduled job that locks and expires every eligible Donation past its deadline exactly once, using the configured interval, and emits `DonationExpired`
    - Files: `.../infrastructure/jobs/expiration-sweeper.ts`
    - Acceptance: AC-018
    - _Requirements: FR-068 to FR-070_
  - [ ] 9.3 [REQUIRED] Write lifecycle tests
    - Depends on: 9.1, 9.2
    - Every Listing_Status transition in the declared table and every illegal pair, deadline-passed immediate non-reservability before the sweeper runs, two concurrent sweeper runs expire once, draft-cancel emits no event and published-then-cancel emits one
    - Files: `apps/services/donation-service/tests/{lifecycle,expiration}.test.ts`
    - Acceptance: AC-016, AC-017, AC-018
    - _Requirements: FR-060 to FR-071, `testing.md` Lifecycle tests_
  - [ ]* 9.4 [OPTIONAL] Write property tests
    - Depends on: 9.3
    - **Property 19: Publication succeeds exactly when the Donation is complete and the organization is eligible**
    - **Property 21: Expiration is exactly-once under concurrency and immediate in snapshots**
    - **Property 22: Cancellation emits an event only for a Donation that was ever published**
    - **Validates: Requirements FR-061, FR-068, FR-070, FR-066**

- [ ] 10. Checkpoint: core listing lifecycle
  - Ensure all tests pass, ask the user if questions arise. Run format, lint, strict typecheck and the service tests. Report the actual output and list any skipped optional task.

- [ ] 11. Images
  - [ ] 11.1 [PO-APPROVAL] Implement image upload, list, delete and access
    - Depends on: 7.2, 4.5, 3.5. Needs OD-06 (allowed types, max size, max count) and OD-07 (signed-URL expiry), and OD-17 (multipart parser, image re-encoder). The in-memory storage and a test re-encoder double allow the use case and tests to be written first; adding the real packages waits for approval and the task report names them
    - `application/manage-images.ts`: upload (type, size and magic-byte validation before any byte is stored, EXIF/GPS stripping, private bucket, metadata only in the database, compensating delete if commit fails), list, delete (editable Donations only), access (Signed_URL per the FR-056 caller set)
    - Files: `.../application/manage-images.ts`, `.../infrastructure/storage/image-re-encoder.ts`, `.../presentation/routers/donations.router.ts`
    - Acceptance: AC-014, AC-015
    - _Requirements: FR-050 to FR-058, PRV-004, FS-017, FS-027_
  - [ ] 11.2 [REQUIRED] Write image tests
    - Depends on: 11.1
    - Disallowed type, mismatched magic bytes, oversize all reject and store nothing; JPEG with GPS stored without GPS; access granted exactly to the declared caller set (owner Donor_Role, Platform_Admin, NGO member of a VERIFIED org when PUBLISHED) and denied otherwise; edit-lock while RESERVED; unset policy returns 503 with no partial write; orphan cleanup after failed commit
    - Files: `apps/services/donation-service/tests/images.test.ts`
    - _Requirements: FR-050 to FR-058, AC-014, AC-015_
  - [ ]* 11.3 [OPTIONAL] Write property tests
    - Depends on: 11.2
    - **Property 16: Image validation rejects before any byte is stored**
    - **Property 17: Image metadata stripping is total**
    - **Property 18: Image access is granted exactly to the declared caller set**
    - **Validates: Requirements FR-050, FR-053, FR-056**

- [ ] 12. Event consumption: reservation interplay, holds and moderation
  - [ ] 12.1 [REQUIRED] Implement the `DonationReserved`/`ReservationCancelled`/`ReservationExpired`/`DonationCompleted` consumers
    - Depends on: 9.1, 2.5, 4.3
    - `application/consume-donation-reserved.ts` (row lock, applies the saga decision, emits `ReservationRejectedByDonation` on rejection), `consume-reservation-released.ts` (handles both cancelled and expired, identifier match required), `consume-donation-completed.ts` (terminal). Each records the event in the Inbox exactly once per consumer and ignores an unknown, already-processed or stale-version event
    - Files: `.../application/consume-{donation-reserved,reservation-released,donation-completed}.ts`, `.../src/messaging/consumers.ts`
    - Acceptance: AC-020, AC-021
    - _Requirements: FR-080 to FR-082, FR-089, EVT-007_
  - [ ] 12.2 [REQUIRED] Implement Hold placement and release (organization suspension, incidents, moderation)
    - Depends on: 12.1
    - `application/consume-organization-suspended.ts`, `consume-organization-reactivated.ts`, `consume-incident-opened.ts`, `consume-incident-resolved.ts` (records resolution in history only, never auto-releases), `place-hold.ts` and `release-hold.ts` for the Platform_Admin moderation routes. Release is Platform_Admin only
    - Files: `.../application/{consume-organization-suspended,consume-organization-reactivated,consume-incident-opened,consume-incident-resolved,place-hold,release-hold}.ts`, `.../presentation/routers/donations.router.ts`
    - Acceptance: AC-022, AC-023
    - _Requirements: FR-083 to FR-088, FS-025_
  - [ ] 12.3 [REQUIRED] Write event consumption and hold tests
    - Depends on: 12.1, 12.2
    - Reservable-and-matching-version accepts; every other combination rejects with the correct reason code; cancelled/expired with matching id returns to AVAILABLE with byte-identical content fields; mismatched id is ignored; completed is terminal; organization suspension holds every published/paused donation and reactivation releases only that hold kind; incident-opened holds, incident-resolved does not release; non-admin release attempt is forbidden; replayed and out-of-order events cause no duplicate effect
    - Files: `apps/services/donation-service/tests/{reservation-consumers,holds}.test.ts`
    - Acceptance: AC-020 to AC-023, AC-030
    - _Requirements: FR-080 to FR-089, `testing.md` Lifecycle tests_
  - [ ]* 12.4 [OPTIONAL] Write property tests
    - Depends on: 12.3
    - **Property 24: Reservation release returns a Donation to its exact prior content**
    - **Property 25: Completion is terminal**
    - **Property 26: Hold release authority is exactly as declared**
    - **Property 27: Event consumption is idempotent and monotonic**
    - **Validates: Requirements FR-081, FR-082, FR-087, FR-089**

- [ ] 13. Checkpoint: event-driven behavior
  - Ensure all tests pass, ask the user if questions arise. Run format, lint, strict typecheck and the service tests. Report the actual output and list any skipped optional task.

- [ ] 14. Reads, history and audit
  - [ ] 14.1 [REQUIRED] Implement list, read, public view and history
    - Depends on: 4.2, 6.1
    - `GET /api/v1/donations` (tenant-scoped, status filters), `GET /api/v1/donations/{id}` (owner/admin shape), `GET /api/v1/donations/{id}/public` (PUBLISHED-only, public shape, NGO-eligible), `GET /api/v1/donations/{id}/history` (status/quantity/revision rows, cursor-paginated)
    - Files: `.../application/{list-donations,read-donation,get-public-view,get-history}.ts`, `.../presentation/routers/donations.router.ts`
    - Acceptance: AC-005, AC-011
    - _Requirements: FR-100 to FR-104_
  - [ ] 14.2 [REQUIRED] Implement audit history reads
    - Depends on: 4.3
    - `GET /api/v1/donations/{id}/audit-events` for `DONOR_ADMIN` and Platform_Admin, cursor pagination, no private data
    - Files: `.../application/audit-history.ts`, `.../presentation/routers/donations.router.ts`
    - _Requirements: FR-122, FR-123_
  - [ ] 14.3 [REQUIRED] Write read, history and audit tests
    - Depends on: 14.1, 14.2
    - Tenant isolation across every read route, public view gated to PUBLISHED only, history ordering and pagination, audit visibility restricted to `DONOR_ADMIN` and Platform_Admin
    - Files: `apps/services/donation-service/tests/{reads,history,audit-history}.test.ts`
    - Acceptance: AC-005, AC-011, AC-034
    - _Requirements: FR-100 to FR-104, FR-122_
  - [ ]* 14.4 [OPTIONAL] Write property test for tenant isolation
    - Depends on: 14.3
    - **Property 30: Tenant isolation holds for every Donor_Organization-owned resource**
    - **Validates: Requirements SEC-003, SEC-004, FR-103**

- [ ] 15. Internal API: reservability, snapshots and private-location read
  - [ ] 15.1 [REQUIRED] Implement reservability snapshot and donation snapshot
    - Depends on: 13, 4.2, 2.1, 6.2
    - Routes under `/internal/v1` per the internal route inventory. `get-reservability-snapshot.ts` reuses `evaluateReservable` against the authoritative row under the same read path as the public read (Property 28). `get-donation-snapshot.ts` returns no private field. Both return `UPSTREAM_UNAVAILABLE` on a dependency failure rather than a cached answer
    - Files: `.../application/{get-reservability-snapshot,get-donation-snapshot}.ts`, `.../presentation/routers/internal.router.ts`
    - Acceptance: AC-024
    - _Requirements: FR-090, FR-091, FR-094, SEC-005_
  - [ ] 15.2 [REQUIRED] Implement bulk snapshots
    - Depends on: 15.1
    - `get-bulk-snapshots.ts` with stable ordering and an opaque cursor so a consumer can rebuild a projection without gaps or duplicates
    - Files: `.../application/get-bulk-snapshots.ts`, `.../presentation/routers/internal.router.ts`
    - Acceptance: AC-025
    - _Requirements: FR-092_
  - [ ] 15.3 [BLOCKED] Implement the owner-side private-location read
    - Depends on: 15.1. Blocked until ADR-0002 is Accepted (OD-14) and Fulfillment's grant design exists
    - Route `GET /internal/v1/donations/{id}/private-location?purposeRef=` with scope `location:read-private`, `no-store`, audit without address. Until unblocked, the route is not mounted
    - Files: `.../application/get-private-location-internal.ts`, `.../presentation/routers/internal.router.ts`
    - _Requirements: FR-093, PRV-002_
  - [ ] 15.4 [REQUIRED] Write internal API tests
    - Depends on: 15.1, 15.2
    - Snapshot `reservable` matches `evaluateReservable` computed independently in the test from the same fixture, user token only is rejected, missing scope rejected, donation snapshot contains no private fields, bulk pagination is stable and duplicate-free under inserts between pages
    - Files: `apps/services/donation-service/tests/internal-api.test.ts`
    - Acceptance: AC-024, AC-025, AC-026
    - _Requirements: FR-090 to FR-094, SEC-005_
  - [ ]* 15.5 [OPTIONAL] Write property tests for internal API
    - Depends on: 15.4
    - **Property 28: The reservability snapshot never disagrees with the Reservable evaluation it is built from**
    - **Property 29: Bulk snapshot pagination is complete and duplicate-free**
    - **Property 33: The Internal_API requires a valid, correctly scoped service token**
    - **Validates: Requirements FR-090, FR-092, SEC-005**

- [ ] 16. Wiring, OpenAPI and contract validation
  - [ ] 16.1 [REQUIRED] Wire routers, middleware, use cases and the sweeper into the application
    - Depends on: 15.1, 7.5, 8.2, 9.3, 11.2, 12.3, 14.3
    - Extend `src/app.ts` and `src/server.ts` to mount public and internal routers in the order the design defines, construct dependencies (repositories, storage, policy, outbox relay, inbox consumers, the expiration sweeper), and keep PL-000 health, readiness and metrics unchanged
    - Files: `apps/services/donation-service/src/app.ts`, `.../src/server.ts`
    - Acceptance: service starts under Docker Compose with all routes reachable
    - _Requirements: API-001, API-002, API-007_
  - [ ] 16.2 [REQUIRED] Update `openapi.yaml`
    - Depends on: 16.1
    - Document every route of the public and internal inventories, public and private response schemas, `Idempotency-Key`, `expectedVersion`, pagination, error codes, `no-store` headers. Internal routes under a distinct tag
    - Files: `apps/services/donation-service/openapi.yaml`, `libs/contracts/api/donation-service/README.md` (pointer only)
    - _Requirements: API-001 to API-009_
  - [ ] 16.3 [REQUIRED] Write contract tests
    - Depends on: 16.2, 4.4
    - Every route response validates against OpenAPI, no route exists that is not documented, every produced event validates against its schema and passes `findPrivateData`
    - Files: `apps/services/donation-service/tests/contract/{openapi,events}.test.ts`
    - Acceptance: AC-029
    - _Requirements: API-006, API-007, EVT-004, EVT-005_
  - [ ] 16.4 [PO-APPROVAL] Add the Gateway compatibility fixtures and record the PL-002 change requests
    - Depends on: 16.2. Needs OD-16. Does not edit PL-002 files
    - A test fixture of the Gateway route-policy entries, body-size override for image upload and `sensitive` rate-limit entries that PL-004 requires, plus a test that forwarding of `X-Active-Organization-Id` is assumed correctly. Applying the entries to `apps/api-gateway` is a separate PL-002 task, started only after approval
    - Files: `apps/services/donation-service/tests/contract/gateway-route-policy.fixture.ts`
    - _Requirements: API-001, OD-16_

- [ ] 17. Cross-cutting mandatory suites and hardening
  - [ ] 17.1 [REQUIRED] Write the privacy suite
    - Depends on: 16.1, 15.1
    - Marketplace-style public view returns no exact address; Donor_Organization A cannot read B's donations, images, locations or history on every route; unassigned caller cannot read private location or image access; removed member loses access on the next request; cancelled or completed donations expose nothing beyond declared fields; disclosure responses are `no-store`; log, audit, event and error capture across the whole suite contains no phone, email, address, exact coordinate or signed URL
    - Files: `apps/services/donation-service/tests/privacy/*.test.ts`
    - Acceptance: AC-011, AC-029, `testing.md` Privacy tests
    - _Requirements: PRV-001 to PRV-010, SEC-004, SEC-011, NFR-004_
  - [ ] 17.2 [REQUIRED] Write the messaging suite
    - Depends on: 16.1
    - Correlation ID from the request header appears in service logs, in the Outbox row, in the AMQP header and in the event envelope; correlation ID from a consumed event propagates to an emitted compensating event; replayed publish creates no duplicate effect for a consumer using the inbox; poison message reaches the dead-letter queue (using the RabbitMQ container and the PL-000 relay)
    - Files: `apps/services/donation-service/tests/messaging/*.test.ts`
    - Acceptance: AC-028
    - _Requirements: EVT-001, EVT-006, EVT-008, `testing.md` Messaging tests_
  - [ ] 17.3 [REQUIRED] Write the lifecycle and idempotency suite
    - Depends on: 16.1
    - Replayed creation, repeated publish, repeated pause/resume and repeated event consumption create no duplicate donation, event or audit row. Invalid actor, state and deadline transitions fail with stable errors
    - Files: `apps/services/donation-service/tests/lifecycle/*.test.ts`
    - Acceptance: AC-002, AC-016, AC-030
    - _Requirements: NFR-006, EVT-008, FR-003, FR-089_
  - [ ] 17.4 [REQUIRED] Add metrics and readiness dependency for Storage and the Organization Service
    - Depends on: 16.1
    - Register the proposed metrics through `createMetricsRegistry` with no identifying labels and add Storage and the Organization Service as dependency checks in `src/observability/dependency-checks.ts`
    - Files: `.../src/observability/{observability,dependency-checks}.ts`, `.../src/app.ts` (readiness registration only)
    - Tests: metric names and label sets, readiness `degraded` when a non-critical dependency is down and `fail` only when the database is down
    - _Requirements: NFR-004, FS-020, FS-021, FS-026_
  - [ ] 17.5 [REQUIRED] Add a local Docker Compose smoke script
    - Depends on: 16.1
    - A script under `tools/scripts/` that runs migration with `donation_mig` against the Compose PostgreSQL container, starts the service with the runtime role and checks `/health`, `/ready` and one authenticated round trip with test fixtures
    - Files: `tools/scripts/donation-service-smoke.ps1` (or `.mjs`, matching the workspace's existing script style)
    - _Requirements: NFR-010, A-16_
  - [ ] 17.6 [REQUIRED] Extend the secret and provisioning scan
    - Depends on: none
    - Extend or reuse the existing secret scan (`apps/frontend/e2e/guard/scan.mjs` pattern) so CI fails on a real secret or cloud provisioning artifact under the service, its migrations and its tests
    - Files: `tools/scripts/` (new check script, or an extension of the existing one) and its CI registration in `.github/workflows/ci.yml` (job entry only)
    - Acceptance: AC-036
    - _Requirements: `tech.md`, `security.md` Secrets_

- [ ] 18. Final checkpoint: completion gate
  - Ensure all tests pass, ask the user if questions arise. Run format, lint, strict typecheck, unit, integration, concurrency, contract, privacy, messaging, lifecycle and database suites, OpenAPI and event contract validation, migration validation and the Nx build for `donation-service`. Report the actual output. Do not merge with failing reservation, privacy or lifecycle tests.

## Completion criteria

PL-004 is complete only when all of the following hold. This file marks no task complete. The implementing agent marks tasks as work lands.

1. Every REQUIRED task is done and its tests pass with output reported (never assumed).
2. Every acceptance criterion AC-001 to AC-036 maps to at least one passing test (see the traceability table).
3. Every PO-APPROVAL task has a recorded Product Owner decision, or the dependent endpoint demonstrably fails closed with `POLICY_NOT_CONFIGURED` and the open decision is listed in the final report.
4. Every BLOCKED task either is unblocked and done, or is listed in the final report with its blocking dependency. Task 15.3 stays blocked until ADR-0002 is Accepted.
5. The mandatory suites (privacy, concurrency, lifecycle, messaging, database roles, contract) pass.
6. No cloud resource was provisioned, no real secret is in git, and no undecided value from `business-rules.md` was invented.
7. Optional tasks left undone are listed in the final report.

## Notes

- Tasks marked `*` are optional. Property tests use `fast-check` (already a workspace dependency), at least 100 iterations, and a tag comment of the form `// Feature: pl-004-donation-management, Property N: <title>`.
- Mandatory suites required by `testing.md` are REQUIRED even though they are tests.
- New dependencies (Prisma runtime client and adapter, multipart parser, image re-encoder) need approval under OD-17. No task installs anything before that approval.
- Gateway changes belong to PL-002 and happen only through approved change requests (task 16.4).
- The `DonationReserved`, `ReservationCancelled`, `ReservationExpired` and `DonationCompleted` consumed-event shapes are this spec's stated expectation of a later Reservation/Fulfillment spec's contract, not an implementation of the producer side; a mismatch discovered at integration time is a documented cross-spec contract issue (OD-15).
- Reference documents: `docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md` for headers, pagination and error codes, and ADR-0002, ADR-0003, ADR-0005, ADR-0006 and ADR-0007 (all Proposed).

## Acceptance criteria traceability

| Criterion | Verified by |
|---|---|
| AC-001, AC-002, AC-003 | 7.1, 7.5, 17.3 |
| AC-004 | 6.3, 7.5 |
| AC-005 | 6.3, 14.3, 4.8 |
| AC-006 | 7.5, 4.8 |
| AC-007 | 7.5, 9.3 |
| AC-008 | 7.5, 9.3 |
| AC-009 | 7.5 (via 7.3) |
| AC-010 | 7.5 |
| AC-011 | 14.3, 17.1 |
| AC-012 | 8.2 |
| AC-013 | 8.2 |
| AC-014 | 11.2 |
| AC-015 | 11.2 |
| AC-016 | 9.3 |
| AC-017 | 9.3 |
| AC-018 | 9.3 |
| AC-019 | 7.5, 8.2, 11.2 |
| AC-020 | 12.3 |
| AC-021 | 12.3 |
| AC-022 | 12.3 |
| AC-023 | 12.3 |
| AC-024 | 15.4 |
| AC-025 | 15.4 |
| AC-026 | 6.3, 15.4 |
| AC-027 | 15.3 (when unblocked) |
| AC-028 | 4.8, 17.2 |
| AC-029 | 16.3, 17.1 |
| AC-030 | 12.3, 17.3 |
| AC-031 | 3.4 |
| AC-032 | 1.1, 1.3 |
| AC-033 | 7.5 |
| AC-034 | 14.3 |
| AC-035 | 7.4 |
| AC-036 | 17.6 |

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2", "2.1", "2.2", "2.3", "2.4", "3.1", "3.5", "4.5", "4.6"] },
    { "id": 1, "tasks": ["1.3", "2.5", "2.6", "3.2", "4.1"] },
    { "id": 2, "tasks": ["2.7", "2.8", "2.9", "2.10", "3.3", "4.2", "4.3"] },
    { "id": 3, "tasks": ["3.4", "4.7"] },
    { "id": 4, "tasks": ["4.4", "4.8"] },
    { "id": 5, "tasks": ["5"] },
    { "id": 6, "tasks": ["6.1", "6.2"] },
    { "id": 7, "tasks": ["6.3", "7.1"] },
    { "id": 8, "tasks": ["7.2", "7.4"] },
    { "id": 9, "tasks": ["7.3", "8.1"] },
    { "id": 10, "tasks": ["7.5", "8.2"] },
    { "id": 11, "tasks": ["7.6", "8.3", "9.1"] },
    { "id": 12, "tasks": ["9.2"] },
    { "id": 13, "tasks": ["9.3"] },
    { "id": 14, "tasks": ["9.4", "10"] },
    { "id": 15, "tasks": ["11.1", "12.1", "14.1"] },
    { "id": 16, "tasks": ["11.2", "12.2", "14.2"] },
    { "id": 17, "tasks": ["11.3", "12.3", "14.3"] },
    { "id": 18, "tasks": ["12.4", "14.4", "13"] },
    { "id": 19, "tasks": ["15.1"] },
    { "id": 20, "tasks": ["15.2", "15.3"] },
    { "id": 21, "tasks": ["15.4"] },
    { "id": 22, "tasks": ["15.5", "16.1"] },
    { "id": 23, "tasks": ["16.2"] },
    { "id": 24, "tasks": ["16.3", "16.4"] },
    { "id": 25, "tasks": ["17.1", "17.2", "17.3", "17.4", "17.5", "17.6"] },
    { "id": 26, "tasks": ["18"] }
  ]
}
```
