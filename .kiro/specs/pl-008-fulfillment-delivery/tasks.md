# Implementation Plan: PL-008 Fulfillment and Delivery

## Overview

Status: Complete under the documented safe implementation path authorized by the Product Owner on 2026-12-02, including the accepted proposed contracts. All required implementation and all 15 optional tasks are verified; all 92 checkboxes are complete. Policy values remain unset; this is not approval of numeric policies or acceptance of ADR-0002. Real owner-side address disclosure remains gated, with contract doubles used for authorized-disclosure acceptance tests. Implementation language is TypeScript (Node 24 target, Express, Zod, Prisma).

The implementation extends the PL-000 `fulfillment-service` skeleton without changing its accepted decisions. It reuses PL-002 authentication, service identities, Gateway routing and rate classes, PL-003 live memberships, and delivered PL-004/PL-007 snapshots and events. Historical BLOCKED tags describe the original dependency gates: real authentication and snapshot adapters now exist; private-location acceptance uses owner doubles under the authorized safe path. No PL-015 or cloud resource is created. Database changes and verification use local PostgreSQL/PostGIS and isolated disposable containers only.

Convert the feature design into a series of prompts for a code-generation LLM that will implement each step with incremental progress. Each task builds on earlier tasks, and the final phase wires everything into `src/app.ts` so no code is left orphaned.

### Task type legend

Every sub-task starts with one of these tags. A task has exactly one primary tag. A task may also name a gate.

- **REQUIRED**: must be done for PL-008 to be complete. Includes every test that `testing.md` makes mandatory (unit, concurrency, contract, privacy, impact acceptance, messaging, lifecycle, database, AI-independence).
- **OPTIONAL**: marked with `*` after the checkbox. Property-based tests and extra examples that add confidence but do not gate completion. A skipped optional task is recorded in the checkpoint report.
- **BLOCKED**: cannot be finished until a named dependency exists (another spec's task or an Accepted ADR). Work that does not need the dependency may proceed with a test double, and the task names which part is blocked.
- **PO-APPROVAL**: needs an explicit Product Owner decision before the work starts (new dependency, new contract, policy value, LOCKED-decision change). The task names the OD identifier.

Gates use the identifiers of `requirements.md` (for example `OD-01`). A gate on a policy value never means "invent a default." The code fails closed with `POLICY_NOT_CONFIGURED` until the Product Owner supplies the value, except the evidence capability (OD-06), which stays disabled rather than guessing a rule.

## Tasks

- [x] 1. Configuration, policy port and error factories
  - [x] 1.1 [REQUIRED] Extend service configuration and add the policy port
    - Depends on: none
    - Extend `src/config/config.ts` with technical settings: JWKS URL, issuer, audience, service-identity signing/verification material, Donation/Organization/Reservation base URLs and outbound service-token audience names, OTP HMAC secret name, Storage bucket name, list pagination bounds. Technical values are validated at startup; the service refuses to start on invalid values (NFR-009)
    - Create `src/modules/fulfillment/infrastructure/policy/policy-config.ts` exposing `FulfillmentPolicyConfig` from the design, where every policy field except `listDefaultLimit`/`listMaxLimit` is optional with no default (OD-01, OD-02, OD-05, OD-06, OD-09)
    - Add placeholders only to `.env.example`. Add the OTP HMAC secret name to the logger redaction list in `libs/backend/common/src/redaction.ts` only if not already matched
    - Files: `apps/services/fulfillment-service/src/config/config.ts`, `.../infrastructure/policy/policy-config.ts`, `.env.example`
    - Tests: unit tests for startup validation (invalid technical value refuses start, unset policy value starts), and a test that `.env.example` holds no value for any policy variable
    - _Requirements: NFR-009, A-08, FR-041, FR-072, FR-092_
  - [x] 1.2 [REQUIRED] Add PL-008 error factories and response helpers
    - Depends on: none
    - Create `src/modules/fulfillment/presentation/errors.ts` with the factories named in the design (`pickupNotAuthorized`, `assignmentConflict`, `discrepancyReasonRequired`, `otpInvalid`, `otpExpired`, `otpAttemptsExceeded`, `accessGrantInvalid`, `fulfillmentOnHold`, `quantityOutOfRange`, `invalidStateTransition`, `policyNotConfigured`, `upstreamUnavailable`, `idempotencyKeyRequired`, `idempotencyKeyReused`) built on `AppError`, with exact codes and HTTP statuses of FS-001 to FS-020
    - Create `src/modules/fulfillment/presentation/no-store.ts`, a helper that sets `Cache-Control: no-store` for Disclosure, OTP issuance, evidence and any free-text-reason-bearing response (PRV-003)
    - Files: `.../presentation/errors.ts`, `.../presentation/no-store.ts`
    - Tests: one unit test per factory asserting code, status and a body with no stack trace or submitted secret
    - _Requirements: API-004, NFR-003, FS-001 to FS-020_
  - [x]* 1.3 [OPTIONAL] Write unit tests for configuration fail-closed behavior and error-envelope shape
    - Depends on: 1.1, 1.2
    - Cover every policy field unset one at a time, including the evidence-disabled case, and assert the envelope contains `correlationId`
    - _Requirements: NFR-009, API-004_

- [x] 2. Domain layer (pure, no framework or ORM imports)
  - [x] 2.1 [REQUIRED] Implement the fulfillment status machine and hold derivation
    - Depends on: none
    - Create `domain/fulfillment-status.ts` exposing `nextFulfillmentStatus(current, action, mode)` and `domain/hold.ts` exposing `isHeld`/`recalculateHold`, exactly as specified in the design, covering every row of the Lifecycle table. Return a typed `InvalidTransition` value, never throw
    - Files: `apps/services/fulfillment-service/src/modules/fulfillment/domain/fulfillment-status.ts`, `.../domain/hold.ts`
    - _Requirements: FR-005 to FR-008, FR-010, FR-025, FR-026, FR-028, FR-050 to FR-054, FR-061, FR-081, FR-082, FR-084_
  - [x] 2.2 [REQUIRED] Implement the quantity ledger and reconciliation rules
    - Depends on: none
    - Create `domain/quantity-ledger.ts` exposing `checkQuantityBound` and `requiresReconciliationReason` exactly as specified in the design, operating on an injected `Decimal` type with no ORM import
    - Files: `.../domain/quantity-ledger.ts`
    - _Requirements: FR-051 to FR-054, FR-057, FR-058, FR-059_
  - [x] 2.3 [REQUIRED] Implement the OTP domain module
    - Depends on: none
    - Create `domain/otp.ts` exposing `verifyOtp(record, submittedCode, now, hmacCompare)` with an injected clock and an injected constant-time comparator, returning `VERIFIED` / `OTP_INVALID` / `OTP_EXPIRED` / `OTP_ATTEMPTS_EXCEEDED`. The plaintext code never appears in this module's return type
    - Files: `.../domain/otp.ts`
    - _Requirements: FR-040, FR-042, FR-043, FR-045_
  - [x] 2.4 [REQUIRED] Implement the disclosure decision function
    - Depends on: none
    - Create `domain/grant-decision.ts` exposing `decideDisclosure(ctx: DisclosureContext)` exactly as specified in the design, as a total pure function over every condition FR-093/FR-098/FR-100/FR-101 list, with no I/O
    - Files: `.../domain/grant-decision.ts`
    - _Requirements: FR-093, FR-098, FR-100, FR-101_
  - [x] 2.5 [REQUIRED] Implement idempotency payload hashing and the tenant-scope value type
    - Depends on: none
    - Create `domain/idempotency.ts` (normalize-then-SHA-256 payload hash, matching the PL-003/PL-007 pattern) and `domain/tenant-scope.ts` (a `FulfillmentTenantScope` value type carrying `partyRole: "RECIPIENT_NGO" | "DONOR" | "DELIVERY_PARTNER" | "PLATFORM_ADMIN"`)
    - Files: `.../domain/idempotency.ts`, `.../domain/tenant-scope.ts`
    - _Requirements: FR-056, SEC-002_
  - [x] 2.6 [REQUIRED] Write domain unit tests
    - Depends on: 2.1, 2.2, 2.3, 2.4, 2.5
    - Every legal and illegal `(status, action, mode)` triple; quantity bound and reconciliation boundary values; one example per `verifyOtp` outcome; one example per `decideDisclosure` condition flipped in isolation; idempotency hash equality/inequality fixtures
    - Files: `apps/services/fulfillment-service/tests/domain/*.test.ts`
    - Acceptance: coverage of every row of the Lifecycle table
    - _Requirements: FR-005 to FR-008, FR-010, FR-025, FR-026, FR-028, FR-040, FR-042, FR-043, FR-050 to FR-054, FR-057, FR-058, FR-061, FR-081, FR-082, FR-084, FR-093, FR-098, FR-100, FR-101_
  - [x]* 2.7 [OPTIONAL] Write property tests for the status machine, quantity ledger, OTP and disclosure decision
    - Depends on: 2.1, 2.2, 2.3, 2.4
    - **Property 2: Fulfillment and no-show-equivalent lifecycle transitions are exactly the declared table**
    - **Validates: Requirements FR-005 to FR-008, FR-010, FR-025, FR-026, FR-028, FR-050 to FR-054, FR-081, FR-082, FR-084**
    - **Property 4: OTP verification succeeds only for the correct, unexpired, unconsumed code within the attempt limit**
    - **Validates: Requirements FR-040, FR-042, FR-043**
    - **Property 6: Declared quantities are always within bounds and separately tracked**
    - **Validates: Requirements FR-051 to FR-054, FR-057**
    - **Property 7: A reconciliation reason is required exactly when quantities differ**
    - **Validates: Requirements FR-058, FR-059**
    - **Property 10: Disclosure is allowed if and only if every revalidated condition holds**
    - **Validates: Requirements FR-093, FR-098, FR-100, FR-101**
    - **Property 15: Hold is derived exactly from open incidents and the paused flag, and blocks every forward transition and disclosure**
    - **Validates: Requirements FR-006, FR-008, FR-061, FR-082**

- [x] 3. Database schema, migration and roles
  - [x] 3.1 [REQUIRED] Add the Prisma schema delta
    - Depends on: none
    - Add every model from the design's "Prisma schema additions" to `apps/services/fulfillment-service/prisma/schema.prisma`: `Fulfillment`, `PickupAuthorization`, `DeliveryTask`, `Assignment`, `ConsentRecord`, `LocationAccessGrant`, `Otp`, `EvidenceItem`, `Incident`, `QuantityAdjustment`, `FulfillmentStatusHistory`, `IdempotencyRecord`
    - Files: `apps/services/fulfillment-service/prisma/schema.prisma`
    - _Requirements: DO-001_
  - [x] 3.2 [REQUIRED] Write the migration, including the raw-SQL partial unique index
    - Depends on: 3.1
    - Generate the migration and add raw SQL for the partial unique index on `assignment (delivery_task_id) WHERE ended_at IS NULL` (Prisma has no native attribute for it, same technique PL-007 uses for its active-reservation index), plus the unique constraint on `fulfillment.reservation_id` and on a `donation_completed_emitted_at`-guarding unique pattern for `DonationCompleted`-exactly-once (FR-002, FR-063)
    - Files: `apps/services/fulfillment-service/prisma/migrations/<timestamp>_pl008_baseline/migration.sql`
    - _Requirements: FR-002, FR-024, FR-063_
  - [x] 3.3 [REQUIRED] Update `database/fulfillment/bootstrap.sql` for role privilege trim
    - Depends on: 3.2
    - Restrict `fulfillment_rt` to INSERT/SELECT on `audit_event`, `fulfillment_status_history`, `consent_record`, `quantity_adjustment`; leave `incident` with ordinary UPDATE rights for its resolution columns only; confirm `fulfillment_mig` has DDL only on schema `fulfillment`
    - Files: `database/fulfillment/bootstrap.sql`
    - Tests: integration tests asserting `fulfillment_rt` cannot UPDATE/DELETE the four append-only tables, cannot run DDL, cannot read another service's schema; `fulfillment_mig` cannot read another service's schema
    - _Requirements: SEC-004, SEC-005, `testing.md` Database tests_
  - [x]* 3.4 [OPTIONAL] Write property test for quantity-adjustment append-only behavior
    - Depends on: 3.3
    - **Property 20: Quantity corrections are append-only and auditable**
    - **Validates: Requirements FR-059A**

- [x] 4. Infrastructure: persistence, idempotency, audit, outbox, events, downstream clients, storage, OTP hashing
  - [x] 4.1 [REQUIRED] Implement the database client and unit of work
    - Depends on: 3.2. Unblocked: the Prisma client and PostgreSQL driver adapter are already workspace dependencies from prior service implementations.
    - Create `infrastructure/prisma/{client,unit-of-work}.ts`: one transaction wrapper giving use cases the repositories, audit writer and outbox writer, with bounded retry on serialization failure, using the runtime role connection only
    - Files: `.../infrastructure/prisma/{client,unit-of-work}.ts`
    - _Requirements: NFR-010_
  - [x] 4.2 [REQUIRED] Implement repositories for Fulfillment, DeliveryTask, Assignment, Otp, LocationAccessGrant, ConsentRecord, Incident, EvidenceItem, QuantityAdjustment
    - Depends on: 4.1
    - Every repository method is scoped by `FulfillmentTenantScope` or requires an explicit Platform_Admin bypass; no method fetches a row by identifier alone on a user-initiated path otherwise (SEC-002)
    - Files: `.../infrastructure/prisma/*.repository.ts`
    - _Requirements: SEC-002, DO-001_
  - [x] 4.3 [REQUIRED] Implement the idempotency store and the audit writer
    - Depends on: 4.1
    - `infrastructure/idempotency/idempotency-store.ts` ((userId, key, payloadHash) replay/reuse semantics identical to PL-003/PL-007) and `infrastructure/audit/audit-writer.ts` (appends `audit_event` in the same transaction as the state change)
    - Files: `.../infrastructure/idempotency/idempotency-store.ts`, `.../infrastructure/audit/audit-writer.ts`
    - _Requirements: FR-056, NFR-010_
  - [x] 4.4 [PO-APPROVAL] Author event JSON Schemas and payload builders
    - Depends on: none (Product Owner acceptance of OD-14 for `DeliveryTaskCreated` and `VerifiedQuantityCorrected` before merge; the other event types are already PL-000-design proposals)
    - Create one schema per event in `libs/contracts/events/<EventType>.v1.schema.json` for `DeliveryTaskCreated`, `DeliveryTaskAssigned`, `DeliveryTaskReassigned`, `FulfillmentPickedUp`, `FulfillmentDelivered`, `RecipientReceiptConfirmed`, `DonationCompleted`, `QuantityDiscrepancyReported`, `VerifiedQuantityCorrected`, `IncidentOpened`, `IncidentResolved`, `PickupDetailsRevoked`, using the payload fields in the design, and `src/messaging/events.ts` with typed builders built from a fixed field allowlist (not by copying an input object). Register the schemas with the contract validation script. Payload field names must not match `private-data-guard.ts`'s forbidden names
    - Files: `libs/contracts/events/*.v1.schema.json`, `libs/contracts/scripts/validate-contracts.ts` (registration only), `apps/services/fulfillment-service/src/messaging/events.ts`
    - Tests: `findPrivateData` reports zero findings for every event fixture
    - _Requirements: EVT-002, EVT-003, EVT-005, EVT-006_
  - [x] 4.5 [BLOCKED] Implement the Donation, Organization and Reservation client ports and stub doubles
    - Depends on: none. Blocked on PL-004's real snapshot/private-location routes and PL-007's real snapshot route, and on ADR-0002 Accepted for the private-location routes; development proceeds with `StubDonationServiceClient`, `StubOrganizationServiceClient` (reusing PL-003's real route where it already exists), `StubReservationServiceClient`
    - Create `infrastructure/clients/{donation-service-client, organization-service-client, reservation-service-client}.ts` with the interfaces from the design (donation snapshot, organization membership check and private-location read, reservation snapshot) and both an `Http*Client` (signs its own outbound Service_Token) and a deterministic `Stub*Client` for each
    - Files: `.../infrastructure/clients/*.ts`
    - _Requirements: FR-001, FR-013, FR-027, FR-093, FR-094, FR-099_
  - [x] 4.6 [REQUIRED] Implement the outbox writer and the inbox-guarded consumed-event handlers
    - Depends on: 4.1, 4.3, 4.4
    - `infrastructure/messaging/outbox-writer.ts` and one consumer-handler module per consumed event (`ReservationAccepted`, `PickupDetailsAuthorized`, `ReservationCancelled`, `ReservationExpired`, `OrganizationSuspended`, `MembershipChanged`, `DonationPaused`, `DonationCancelled`), each recording the `eventId` in the Inbox in the same transaction as its effect, discarding events whose aggregate version is not newer than the last applied version
    - Files: `.../infrastructure/messaging/outbox-writer.ts`, `.../application/*.consumer-handler.ts`
    - _Requirements: FR-004 to FR-009, EVT-001, EVT-004, EVT-007_
  - [x] 4.7 [REQUIRED] Implement the OTP hasher
    - Depends on: 1.1, 2.3
    - `infrastructure/otp/hmac-otp-hasher.ts`: HMAC-SHA256 with the server-side secret, `crypto.timingSafeEqual` comparison over the digest, never the plaintext. Returns `POLICY_NOT_CONFIGURED` behavior to the caller when the OTP policy is unset (delegated to the application layer, this module only implements the primitive)
    - Files: `.../infrastructure/otp/hmac-otp-hasher.ts`
    - _Requirements: SEC-006, FR-040, FR-042, FR-045_
  - [x] 4.8 [REQUIRED] Implement the evidence storage adapter
    - Depends on: 1.1
    - `infrastructure/storage/supabase-storage.ts` (real, service-role key server-side only) and `infrastructure/storage/in-memory-storage.ts` (test double), both implementing `EvidenceStorage`: validate content-type/size/magic-bytes, strip EXIF/GPS, store in a private bucket under an opaque key, issue short-lived signed URLs
    - Files: `.../infrastructure/storage/*.ts`
    - _Requirements: FR-070, FR-071, SEC-007_
  - [x]* 4.9 [OPTIONAL] Write property tests for outbox transactionality, inbox idempotence and stale-event rejection
    - Depends on: 4.6
    - **Property 1: Fulfillment creation is exactly-once per reservation**
    - **Validates: Requirements FR-001, FR-002, FR-009**
    - **Property 9: Consumed events are idempotent through the inbox and ignore stale aggregate versions**
    - **Validates: Requirements FR-009, EVT-004, EVT-007**
  - [x]* 4.10 [OPTIONAL] Write property tests for evidence validation and metadata stripping
    - Depends on: 4.8
    - **Property 13: Evidence validation rejects before any byte is stored**
    - **Validates: Requirements FR-070, FR-072**
    - **Property 14: Evidence metadata stripping is total**
    - **Validates: Requirements FR-070**

- [x] 5. Checkpoint: domain, database and infrastructure
  - Ensure all tests pass, ask the user if questions arise. Run format, lint, strict typecheck and the service tests. Report the actual output and list any skipped optional task.

- [x] 6. Authentication and tenant resolution
  - [x] 6.1 [BLOCKED] Wire user-token verification and account status checks
    - Depends on: 1.2, 4.2. Blocked on PL-002's real user-token middleware and `AuthProvider`; development proceeds with the in-memory `TestAuthProvider` test double where the real piece does not yet exist
    - Mount the shared middleware on every `/api/v1` router; reject disabled accounts before any domain check
    - Files: `apps/services/fulfillment-service/src/middleware/*.ts` (wiring only, no new middleware implementation)
    - _Requirements: SEC-001, NFR-008_
  - [x] 6.2 [REQUIRED] Implement the party/tenant scope resolver
    - Depends on: 6.1, 4.5
    - `application/resolve-fulfillment-scope.ts`: given a caller and a Fulfillment, determines `partyRole` (RECIPIENT_NGO, DONOR, DELIVERY_PARTNER, PLATFORM_ADMIN) using a live Organization_Service membership check; a caller who is none of these for a given Fulfillment is treated as absent (maps to `NOT_FOUND` one level up, FR-098)
    - Files: `.../application/resolve-fulfillment-scope.ts`
    - _Requirements: SEC-001, SEC-002, FR-098, FR-110_
  - [x] 6.3 [REQUIRED] Implement the Service_Token outbound signer and inbound verifier wiring for `/internal/v1`
    - Depends on: 1.1
    - Reuse `ServiceIdentityVerifier` from `libs/backend/common`; mount it on the internal router; implement the outbound signer used by the clients from task 4.5
    - Files: `.../presentation/routers/internal.router.ts`, `.../infrastructure/service-token/*.ts`
    - _Requirements: SEC-003_
  - [x]* 6.4 [OPTIONAL] Write property tests for tenant isolation and internal-token enforcement
    - Depends on: 6.2, 6.3
    - **Property 17: Reads are scoped to the caller's own party relationship**
    - **Validates: Requirements FR-110**

- [x] 7. Reservation-accepted creation and consumed-event effects
  - [x] 7.1 [REQUIRED] Wire the `ReservationAccepted` consumer into creation
    - Depends on: 4.6, 4.5, 2.1
    - Wire `onReservationAccepted` (design) into the messaging consumer entry point: fetch the Donation snapshot, create the Fulfillment (`CREATED` or `TASK_OPEN` plus a `DeliveryTask` row), write Status_History, Audit_Event, and `DeliveryTaskCreated` where applicable, under the `reservation_id` unique constraint
    - Files: `.../messaging/consumers/reservation-accepted.consumer.ts`, `.../application/reserve-accepted.consumer-handler.ts`
    - Tests: unit and integration tests for AC-001
    - _Requirements: FR-001, FR-002, FR-003_
  - [x] 7.2 [REQUIRED] Wire the `PickupDetailsAuthorized` consumer
    - Depends on: 7.1
    - Store the `PickupAuthorization` row keyed by reservation, independent of arrival order relative to `ReservationAccepted`
    - Files: `.../messaging/consumers/pickup-details-authorized.consumer.ts`, `.../application/pickup-details-authorized.consumer-handler.ts`
    - Acceptance: a designation request succeeds whether this event or `ReservationAccepted` arrives first
    - _Requirements: FR-004_
  - [x] 7.3 [REQUIRED] Wire the cancellation, expiry, suspension, membership-removal and donation-paused consumers
    - Depends on: 7.1, 2.1
    - Implement the five remaining consumer-handler modules exactly per FR-005 to FR-008: cancel before custody, hold-and-incident after custody, grant/OTP revocation, assignment/collector rollback, and the `DonationPaused` hold
    - Files: `.../messaging/consumers/{reservation-cancelled-expired, organization-event, donation-event}.consumer.ts`, matching `.../application/*.consumer-handler.ts`
    - Tests: unit and integration tests for AC-P07, AC-P08
    - _Requirements: FR-005, FR-006, FR-007, FR-008_
  - [x] 7.4 [REQUIRED] Write concurrency test for Fulfillment creation
    - Depends on: 7.1, 3.2
    - Consume the same `ReservationAccepted` event (or two logically equivalent duplicate deliveries) concurrently; exactly one Fulfillment row results
    - Files: `apps/services/fulfillment-service/tests/concurrency/fulfillment-creation.test.ts`
    - Acceptance: AC-001
    - _Requirements: FR-002_

- [x] 8. Checkpoint: creation and event handling
  - Ensure all tests pass, ask the user if questions arise. Run format, lint, strict typecheck, unit, integration and the concurrency test for creation. Report the actual output. Do not proceed with a failing creation or concurrency test.

- [x] 9. NGO self-collection: collector and consent
  - [x] 9.1 [REQUIRED] Implement Collector designation and replacement
    - Depends on: 8, 6.2, 4.5
    - `application/designate-collector.ts`: requires the Pickup_Authorization (FR-011), a live ACTIVE-membership check (FR-013), creates the `SELF_PICKUP_ADDRESS` grant and its Consent_Record, revokes a previous Collector's grant and OTPs on replacement (FR-012)
    - Files: `.../application/designate-collector.ts`, `.../presentation/routers/fulfillments.router.ts` (collector route), `.../presentation/schemas/collector.schema.ts`
    - Tests: unit and integration tests for AC-002
    - _Requirements: FR-010, FR-011, FR-012, FR-013_
  - [x] 9.2 [REQUIRED] Implement consent recording for delivery
    - Depends on: 8
    - `application/record-consent.ts`: `DONOR_PICKUP_CONSENT` from a Donor_Admin/Staff, `NGO_DROPOFF_CONSENT` from an NGO_Admin/Staff of the Recipient_Organization
    - Files: `.../application/record-consent.ts`, consent route in `fulfillments.router.ts`
    - _Requirements: FR-030_
  - [x]* 9.3 [OPTIONAL] Write property test for grant-requires-consent
    - Depends on: 9.1, 9.2
    - **Property 12: No LocationAccessGrant exists without a Consent_Record**
    - **Validates: Requirements FR-031, FR-032**

- [x] 10. Delivery task, assignment and reassignment
  - [x] 10.1 [REQUIRED] Implement task creation visibility and claim
    - Depends on: 7.1, 6.2
    - The public-safe open-task view (FR-020); `application/claim-task.ts` gated by `deliverySelfAssignmentEnabled` (FR-023), returning `POLICY_NOT_CONFIGURED` when unset and `FORBIDDEN` when false
    - Files: `.../application/claim-task.ts`, `.../presentation/routers/delivery-tasks.router.ts`
    - _Requirements: FR-020, FR-023_
  - [x] 10.2 [REQUIRED] Implement assign, admin-assisted assignment and self-assignment-then-assign
    - Depends on: 10.1, 4.5
    - `application/assign-task.ts` implementing the design's `assignOrClaim`: live membership check (FR-027), the partial unique index as the final safeguard, mapping a unique-violation to `409 ASSIGNMENT_CONFLICT` (FR-024), covering both `ADMIN_ASSIGNED` (FR-021) and `SELF_ASSIGNED`-then-assign (FR-022)
    - Files: `.../application/assign-task.ts`
    - Tests: unit and integration tests for AC-003 (assignment half)
    - _Requirements: FR-021, FR-022, FR-024, FR-027_
  - [x] 10.3 [REQUIRED] Implement operator accept, decline and reopen
    - Depends on: 10.2
    - `application/accept-task.ts` (sets `OPERATOR_ACCEPTED`, creates `DELIVERY_PICKUP_ADDRESS` grant when `DONOR_PICKUP_CONSENT` exists, FR-025), `application/decline-task.ts` (ends Assignment, back to `TASK_OPEN`, FR-025), `application/reopen-task.ts` (Platform_Admin only, FR-084)
    - Files: `.../application/{accept-task,decline-task,reopen-task}.ts`
    - _Requirements: FR-025, FR-084_
  - [x] 10.4 [REQUIRED] Implement reassignment with grant and OTP revocation
    - Depends on: 10.2, 10.3
    - `application/reassign-task.ts`: one transaction ending the current Assignment, revoking every grant and outstanding OTP of the previous operator, creating the new Assignment, emitting `DeliveryTaskReassigned` and `PickupDetailsRevoked`; rejects a reassignment at `PICKUP_CONFIRMED` or later with `INVALID_STATE_TRANSITION` (FR-028)
    - Files: `.../application/reassign-task.ts`
    - Tests: unit and integration tests for AC-004
    - _Requirements: FR-026, FR-028_
  - [x] 10.5 [REQUIRED] Write concurrency test for assignment
    - Depends on: 10.2, 3.2
    - Two concurrent assign/claim/reassign requests for the same Delivery_Task; exactly one succeeds, the other receives `409 ASSIGNMENT_CONFLICT`, and the database holds exactly one current Assignment afterward
    - Files: `apps/services/fulfillment-service/tests/concurrency/assignment.test.ts`
    - Acceptance: AC-003
    - _Requirements: FR-024_
  - [x]* 10.6 [OPTIONAL] Write property test for the single-current-assignment invariant
    - Depends on: 10.2, 10.4
    - **Property 3: At most one current Assignment per Delivery_Task under concurrency**
    - **Validates: Requirements FR-024**

- [x] 11. Checkpoint: self-collection and delivery assignment
  - Ensure all tests pass, ask the user if questions arise. Run format, lint, strict typecheck, unit, integration and the mandatory concurrency tests for creation and assignment. Report the actual output and list any skipped optional task.

- [x] 12. OTP issuance and verification
  - [x] 12.1 [REQUIRED] Implement OTP issuance
    - Depends on: 11, 4.7
    - `application/issue-otp.ts`: policy-gated (FR-041), issues a `PICKUP` OTP to the Collector or assigned operator and a `DROPOFF` OTP to an ACTIVE Recipient_Organization member, stores only the hash, returns the plaintext once with `no-store` (FR-040), invalidates prior outstanding OTPs of the same purpose on reissue (FR-044)
    - Files: `.../application/issue-otp.ts`, OTP route in `fulfillments.router.ts`
    - Tests: unit and integration tests for AC-007
    - _Requirements: FR-040, FR-041, FR-044, FR-045_
  - [x] 12.2 [REQUIRED] Implement OTP verification wiring
    - Depends on: 12.1, 2.3
    - `application/verify-otp.ts`: calls the domain `verifyOtp`, increments attempts atomically, consumes on success, maps outcomes to `OTP_INVALID`/`OTP_EXPIRED`/`OTP_ATTEMPTS_EXCEEDED` without revealing which condition beyond the mapped code (FR-043)
    - Files: `.../application/verify-otp.ts`
    - Tests: unit and integration tests for AC-005, AC-006
    - _Requirements: FR-042, FR-043, FR-045_
  - [x]* 12.3 [OPTIONAL] Write property test confirming no OTP material leaks into logs or events
    - Depends on: 12.1, 12.2
    - **Property 5: OTP material never appears outside its own hash comparison**
    - **Validates: Requirements FR-045, NFR-004**

- [x] 13. Custody confirmations: pickup, handover, partner pickup, drop-off
  - [x] 13.1 [REQUIRED] Implement pickup confirmation and donor Handover
    - Depends on: 12.2, 2.2
    - `application/confirm-pickup.ts` (verifies `PICKUP` OTP, sets `PICKUP_CONFIRMED`, FR-050) and `application/confirm-handover.ts` (quantity bound check, reconciliation check against `reservedQuantity`, sets `HANDED_OVER`, revokes the pickup-address grant, emits `FulfillmentPickedUp` with `DONOR_HANDOVER`, FR-051)
    - Files: `.../application/{confirm-pickup,confirm-handover}.ts`, routes in `fulfillments.router.ts`
    - _Requirements: FR-050, FR-051, FR-055, FR-056, FR-057, FR-058, FR-059_
  - [x] 13.2 [REQUIRED] Implement Partner_Pickup and Drop_Off
    - Depends on: 13.1
    - `application/confirm-partner-pickup.ts` (reconciliation against `handedOverQuantity`, sets `PICKED_UP`, creates `DELIVERY_DROPOFF_ADDRESS` grant if consent exists, revokes `DELIVERY_PICKUP_ADDRESS`, emits `FulfillmentPickedUp` with `PARTNER_PICKUP`, FR-052) and `application/confirm-dropoff.ts` (verifies `DROPOFF` OTP, reconciliation against `partnerCollectedQuantity`, sets `DELIVERED`, revokes the drop-off grant, emits `FulfillmentDelivered`, explicitly emits no `DonationCompleted`, FR-053)
    - Files: `.../application/{confirm-partner-pickup,confirm-dropoff}.ts`, routes in `delivery-tasks.router.ts`
    - _Requirements: FR-052, FR-053, FR-055, FR-056, FR-057, FR-058, FR-059_
  - [x]* 13.3 [OPTIONAL] Write property tests for quantity bounds and reconciliation across all custody steps
    - Depends on: 13.1, 13.2
    - **Property 6: Declared quantities are always within bounds and separately tracked**
    - **Validates: Requirements FR-051 to FR-054, FR-057**
    - **Property 7: A reconciliation reason is required exactly when quantities differ**
    - **Validates: Requirements FR-058, FR-059**

- [x] 14. Recipient receipt and completion
  - [x] 14.1 [REQUIRED] Implement Receipt confirmation with folded completion
    - Depends on: 13.1, 13.2, 2.1, 2.2
    - `application/confirm-receipt.ts` implementing the design's `confirmReceipt`: party and status checks (FR-054, FR-055), idempotency (FR-056), quantity bound and reconciliation (FR-057, FR-058, FR-059), setting `RECEIPT_CONFIRMED` and `verifiedCompletedQuantity`, emitting `RecipientReceiptConfirmed`, and — in the same transaction, when `isHeld()` is false — setting `COMPLETED` and writing the `DonationCompleted` outbox row exactly once via the shared `tryComplete(fulfillmentId)` function (FR-060, FR-062, FR-063)
    - Files: `.../application/confirm-receipt.ts`, `.../application/try-complete.ts`, receipt route in `fulfillments.router.ts`
    - Tests: unit and integration tests for AC-008, AC-009, AC-010, AC-011
    - _Requirements: FR-054 to FR-063_
  - [x] 14.2 [REQUIRED] Implement Hold-clear completion from Incident resolution
    - Depends on: 14.1, 16.1 (resolve-incident)
    - Wire `tryComplete` as the shared completion path called from `resolve-incident.ts` when outcome is `RESUME` and status is `RECEIPT_CONFIRMED` (FR-061)
    - Files: `.../application/resolve-incident.ts` (completion call only, implemented in task 16)
    - _Requirements: FR-061_
  - [x] 14.3 [REQUIRED] Write concurrency test for completion
    - Depends on: 14.1, 3.2
    - Two concurrent Receipt-path completion attempts for the same Fulfillment (including a replayed Idempotency_Key); `DonationCompleted` is written exactly once in the database
    - Files: `apps/services/fulfillment-service/tests/concurrency/completion.test.ts`
    - Acceptance: AC-013
    - _Requirements: FR-063_
  - [x]* 14.4 [OPTIONAL] Write property test for completion exactly-once and never-from-delivery-alone
    - Depends on: 14.1
    - **Property 8: DonationCompleted is emitted at most once, only after a recorded Receipt, and never from delivery alone**
    - **Validates: Requirements FR-056, FR-060, FR-061, FR-062, FR-063**

- [x] 15. Checkpoint: custody, reconciliation and completion
  - Ensure all tests pass, ask the user if questions arise. Run format, lint, strict typecheck, unit, integration and the mandatory concurrency and impact-acceptance suites named in `testing.md`. Report the actual output. Do not proceed with a failing completion or impact-acceptance test.

- [x] 16. Incidents, failure reporting and quantity correction
  - [x] 16.1 [REQUIRED] Implement incident open and resolve
    - Depends on: 11, 2.1
    - `application/open-incident.ts` (any party, sets Hold via `recalculateHold`, emits `IncidentOpened`) and `application/resolve-incident.ts` (Platform_Admin only, `RESUME` or `TERMINATE`, emits `IncidentResolved`, calls `tryComplete` on `RESUME` per task 14.2)
    - Files: `.../application/{open-incident,resolve-incident}.ts`, incident routes in `fulfillments.router.ts`
    - Tests: unit and integration tests for AC-018
    - _Requirements: FR-080, FR-082_
  - [x] 16.2 [REQUIRED] Implement failed pickup, failed delivery and material-discrepancy auto-incident
    - Depends on: 16.1, 13.1, 13.2
    - `application/report-failure.ts` (FR-081) and the `materialDiscrepancyThreshold`-gated automatic `QUANTITY_DISCREPANCY` incident inside the reconciliation path from task 13 (FR-083)
    - Files: `.../application/report-failure.ts`
    - _Requirements: FR-081, FR-083, FR-085, FR-086_
  - [x] 16.3 [REQUIRED] Implement Platform_Admin quantity correction
    - Depends on: 14.1
    - `application/correct-quantity.ts`: writes a `QuantityAdjustment` row, updates `verifiedCompletedQuantity`, emits `VerifiedQuantityCorrected`, never deletes or overwrites a prior row
    - Files: `.../application/correct-quantity.ts`, correction route in `fulfillments.router.ts`
    - Tests: unit and integration tests for AC-011 (correction half)
    - _Requirements: FR-059A_
  - [x]* 16.4 [OPTIONAL] Write property tests for Hold-resolution authority and quantity-correction append-only behavior
    - Depends on: 16.1, 16.3
    - **Property 16: Only Platform_Admin resolves an Incident**
    - **Validates: Requirements FR-082**
    - **Property 20: Quantity corrections are append-only and auditable**
    - **Validates: Requirements FR-059A**

- [x] 17. Evidence upload and read
  - [x] 17.1 [REQUIRED] Implement evidence upload and read endpoints
    - Depends on: 4.8, 6.2
    - `application/upload-evidence.ts` and `application/read-evidence.ts`, both returning `POLICY_NOT_CONFIGURED` when the evidence policy is unset (FR-072), scoped to parties and Platform_Admin (FR-071), with no transition anywhere in the service gated on an Evidence_Item's existence
    - Files: `.../application/{upload-evidence,read-evidence}.ts`, evidence routes in `fulfillments.router.ts`
    - Tests: unit and integration tests for AC-017
    - _Requirements: FR-070, FR-071, FR-072, FR-073_
  - [x] 17.2 [REQUIRED] Write a static check that no AI Intelligence Service client is imported
    - Depends on: 17.1
    - A test scanning `apps/services/fulfillment-service/src` for any import of an AI-service client or schema package
    - Files: `apps/services/fulfillment-service/tests/boundary/no-ai-dependency.test.ts`
    - _Requirements: FR-073_

- [x] 18. Location access grants and the two Disclosure routes
  - [x] 18.1 [REQUIRED] Implement the disclosure context assembly and route handlers
    - Depends on: 6.2, 6.3, 4.5, 2.4
    - `application/get-pickup-details.ts` and `application/get-route-details.ts`: assemble `DisclosureContext` from the Fulfillment row, the grant row, a live Reservation_Service snapshot call and a live Organization_Service membership call, treating any assembly failure as "not allowed" (never "assume true"), call `decideDisclosure`, and on `ALLOW` call the owner's `/internal/v1` private-location route with the grant identifier as the opaque purpose reference, returning the result with `no-store`
    - Files: `.../application/{get-pickup-details,get-route-details}.ts`, `.../presentation/routers/disclosure.router.ts`
    - Tests: unit and integration tests for AC-P02, AC-P03, AC-P06, AC-P07, AC-P13, AC-P14
    - _Requirements: FR-093, FR-094, FR-095, FR-098, FR-099, FR-100, FR-101, FR-102_
  - [x] 18.2 [REQUIRED] Wire grant audit writing and rate limiting
    - Depends on: 18.1
    - Audit every successful Disclosure (`DISCLOSED`) and every denied attempt from a party (`DENIED` with reason code), both with no address; apply the Gateway `sensitive` class plus an internal limit to the two Disclosure routes, OTP issuance/verification and evidence upload (SEC-008)
    - Files: `.../application/{get-pickup-details,get-route-details}.ts` (audit calls), `.../presentation/routers/disclosure.router.ts` (rate-limit wiring)
    - Tests: unit and integration tests for AC-P10
    - _Requirements: FR-096, FR-102, SEC-008_
  - [x] 18.3 [REQUIRED] Write the privacy test suite for grant revocation triggers
    - Depends on: 18.1, 7.3, 9.1, 10.4, 13.1, 16.1
    - One integration test per revocation trigger: reassignment, member removal, organization suspension, cancellation, failure, expiry, Hold, completion — each asserting the very next Disclosure request for the affected subject fails
    - Files: `apps/services/fulfillment-service/tests/privacy/grant-revocation.test.ts`
    - Acceptance: AC-P04, AC-P05, AC-P07, AC-P08
    - _Requirements: FR-097_
  - [x]* 18.4 [OPTIONAL] Write property tests for the disclosure decision and revocation invariants
    - Depends on: 18.1, 18.3
    - **Property 10: Disclosure is allowed if and only if every revalidated condition holds**
    - **Validates: Requirements FR-093, FR-098, FR-100, FR-101**
    - **Property 11: Ending a grant's validity makes the next disclosure fail with no delay**
    - **Validates: Requirements FR-097**
    - **Property 12: No LocationAccessGrant exists without a Consent_Record**
    - **Validates: Requirements FR-031, FR-032**

- [x] 19. Checkpoint: disclosure and privacy
  - Ensure all tests pass, ask the user if questions arise. Run the full privacy suite named in `testing.md` against everything implemented so far. Report the actual output and list any skipped optional task. Do not proceed with a failing privacy test.

- [x] 20. Reads, status history, tracking and the internal snapshot route
  - [x] 20.1 [REQUIRED] Implement list and read endpoints
    - Depends on: 6.2, 7.1
    - `application/list-fulfillments.ts` and `application/get-fulfillment.ts`, scoped by `partyRole`, cursor-paginated per integration-contract section 18
    - Files: `.../application/{list-fulfillments,get-fulfillment}.ts`, `.../presentation/routers/fulfillments.router.ts`
    - Tests: unit and integration tests for AC-P02 (read half)
    - _Requirements: FR-110, FR-113_
  - [x] 20.2 [REQUIRED] Implement Status_History and Tracking_View endpoints
    - Depends on: 20.1
    - `application/get-history.ts` (chronological, actor/from/to/reason/timestamp) and `application/get-tracking.ts` (milestones, current stage, Hold flag, the caller's visible slice of the Quantity_Ledger, no address, no live location)
    - Files: `.../application/{get-history,get-tracking}.ts`
    - _Requirements: FR-111, FR-112_
  - [x] 20.3 [REQUIRED] Implement the internal snapshot route
    - Depends on: 6.3, 20.1
    - `GET /internal/v1/fulfillments/by-reservation/{reservationId}` and `GET /internal/v1/fulfillments/snapshots?cursor=&limit=`, scope `fulfillment:read-snapshot`, no private data
    - Files: `.../presentation/routers/internal.router.ts`
    - _Requirements: FR-114_
  - [x]* 20.4 [OPTIONAL] Write property test for status history ordering and read scoping
    - Depends on: 20.1, 20.2
    - **Property 17: Reads are scoped to the caller's own party relationship**
    - **Validates: Requirements FR-110**
    - **Property 18: Status History is complete and chronologically ordered**
    - **Validates: Requirements FR-081, FR-111**

- [x] 21. Contract-wide privacy and event verification
  - [x] 21.1 [REQUIRED] Run the private-data guard across every response and event fixture
    - Depends on: 4.4, 7.1, 9.1, 10.2, 12.1, 13.1, 14.1, 17.1, 18.1, 20.1, 20.2
    - Run `findPrivateData` over every API response fixture (excluding the two Disclosure routes' success body, which is checked separately for the opposite property: that it DOES contain exactly the authorized address) and every emitted event payload fixture; zero findings required
    - Files: `apps/services/fulfillment-service/tests/contract/private-data-guard.test.ts`
    - Acceptance: AC-P01, AC-P09
    - _Requirements: PRV-001, PRV-002, EVT-006, NFR-004_
  - [x] 21.2 [REQUIRED] Validate runtime responses against `openapi.yaml` and run event-schema contract tests
    - Depends on: all presentation-layer tasks above
    - Author `apps/services/fulfillment-service/openapi.yaml` covering the full route inventory of `requirements.md`; add a contract test validating sample responses per route and per event schema
    - Files: `apps/services/fulfillment-service/openapi.yaml`, `apps/services/fulfillment-service/tests/contract/*.test.ts`
    - _Requirements: API-001 to API-005, EVT-005_
  - [x]* 21.3 [OPTIONAL] Write property test for the global private-data invariant
    - Depends on: 21.1
    - **Property 19: No private data ever appears outside an authorized shape**
    - **Validates: Requirements PRV-001, PRV-002, EVT-006, NFR-004**

- [x] 22. Wiring and final checkpoint
  - [x] 22.1 [REQUIRED] Wire everything into `src/app.ts` and `src/server.ts`
    - Depends on: all prior tasks
    - Mount every router (`fulfillments`, `delivery-tasks`, `disclosure`, `internal`) and middleware in `src/app.ts`/`src/server.ts`, alongside the existing PL-000 health/ready/metrics wiring. Register the eight messaging consumers. Confirm no route exists outside the documented inventory and that no background timer changes a Fulfillment (NFR-011); outbox polling and broker reconnect timers perform transport work only
    - Files: `apps/services/fulfillment-service/src/app.ts`, `.../src/server.ts`
    - _Requirements: API-005, NFR-011_
  - [x] 22.2 Final checkpoint
    - Ensure all tests pass, ask the user if questions arise. Run format, lint, strict typecheck, unit, integration, concurrency, contract, privacy, impact-acceptance, messaging, lifecycle and AI-independence suites, OpenAPI and event contract validation, migration validation and the Nx build for `fulfillment-service`. Report the actual output. Do not merge with failing reservation, privacy or lifecycle tests.

## Completion criteria

PL-008 is complete only when all of the following hold. The implementing agent marks tasks only after the corresponding work and verification land.

1. Every REQUIRED task is done and its tests pass against the real PostgreSQL/PostGIS container where named.
2. The mandatory concurrency tests (fulfillment creation, assignment, completion) pass against the real database.
3. The private-data guard finds zero findings across every response and event fixture, except the two Disclosure routes' authorized success body.
4. Every privacy test listed in `testing.md`'s "Privacy tests" section passes (AC-P01 to AC-P14).
5. Every impact acceptance test listed in `testing.md` passes: separate quantities, recipient-confirmed-only impact, delivery-alone-adds-nothing, discrepancy-with-reason adjustment, no double counting on replay.
6. OpenAPI and event-schema contract tests pass.
7. `database/fulfillment/bootstrap.sql` restricts `fulfillment_rt` to INSERT/SELECT on `audit_event`, `fulfillment_status_history`, `consent_record` and `quantity_adjustment`.
8. Every policy-dependent action fails closed with `POLICY_NOT_CONFIGURED` when its value is unset, except evidence, which stays disabled with no gated transition until OD-06 is decided.
9. No background timer changes a Fulfillment or performs automatic custody, Hold or policy transitions (NFR-011). Transport-only outbox/reconnect timers are not business schedulers.
10. Optional tasks left undone are listed in the final report.

## Notes

- Final acceptance: `pnpm nx test fulfillment-service --output-style=static` passed **161 tests, zero failures and zero skips**, including the real isolated RabbitMQ/PostGIS runtime, all mandatory command races, lifecycle, privacy, impact contracts and optional properties. The complete run took about 5 minutes 25 seconds. Strict TypeScript, service/Gateway scoped ESLint, Prettier, the Nx build and scoped `git diff --check` passed.
- All **15 optional tasks** are implemented; none is skipped. Pure properties run 1,000 cases; database, HTTP, image and event properties run at least 100. Every one of the 31 documented domain operations has a successful runtime response validated against OpenAPI. Shared validation passed all 34 event payload schemas and all nine OpenAPI specifications; 39 targeted Gateway routing, authorization and rate-limit regression tests passed.
- Fresh disposable PostGIS verified all five fulfillment migrations, repeated deployment, zero Prisma schema drift and runtime/append-only/cross-schema privileges. The built server passed isolated startup, health and unauthenticated domain-route checks. Test-owned servers and containers were stopped/removed; no shared-database outbox relay ran against the disposable broker.
- Real address readiness remains gated: ADR-0002 is Proposed, production pickup disclosure stays disabled, and real NGO drop-off disclosure also needs an authoritative location identifier contract. Policy-dependent operations remain fail-closed until approved values are configured; evidence is disabled when its policy is absent. No frontend business screen is delivered by PL-008.
- Workspace baseline-generator check reported existing organization schema drift (`apps/services/organization-service/prisma/schema.prisma`). No organization schema changes were made as part of this batch; the fulfillment baseline had no reported drift.
- Tasks marked `*` are optional. Property tests use `fast-check` (already a workspace dependency), at least 100 iterations, descriptive executable test names and the property-ID mapping in [testing.md](./testing.md), rather than duplicating feature-tag comments throughout the implementation.
- BLOCKED tasks proceed with the named in-memory/stub test double and are revisited once the named PL-002/PL-004/PL-007 piece ships or ADR-0002 is Accepted; this spec does not wait on those specs or that ADR to complete its own REQUIRED work.
- PO-APPROVAL tasks (4.4) need the Product Owner's acceptance of OD-14 (`DeliveryTaskCreated`, `VerifiedQuantityCorrected` as new events) before merge; the other nine event types are already PL-000-design proposals, so only these two new ones need fresh acceptance here.
- Reference documents: `docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md` for headers, pagination and error codes, and ADR-0002 (must be Accepted before tasks 4.5's real owner-side private-location calls and 18.1/18.2 are implemented against real routes), ADR-0003, ADR-0006 and ADR-0007 (all Proposed).

## Acceptance criteria traceability

| Criterion | Verified by |
|---|---|
| AC-001 | 7.1, 7.4 |
| AC-002 | 9.1 |
| AC-003 | 10.2, 10.5 |
| AC-004 | 10.4 |
| AC-005 | 12.2 |
| AC-006 | 12.2 |
| AC-007 | 12.1 |
| AC-008 | 13.2, 14.1 |
| AC-009 | 14.1 |
| AC-010 | 13.1, 13.2 |
| AC-011 | 13.1, 13.2, 16.3 |
| AC-012 | 20.2 |
| AC-013 | 14.3 |
| AC-014 | 14.1, 16.1 |
| AC-015 | 2.1, 2.6 |
| AC-016 | 13.1, 13.2 |
| AC-017 | 17.1 |
| AC-018 | 16.1 |
| AC-P01 | 21.1 |
| AC-P02 | 20.1, 18.1 |
| AC-P03 | 18.1 |
| AC-P04 | 18.3 |
| AC-P05 | 18.3 |
| AC-P06 | 18.1 |
| AC-P07 | 7.3, 18.3 |
| AC-P08 | 7.3, 18.3 |
| AC-P09 | 21.1 |
| AC-P10 | 18.2 |
| AC-P11 | 1.2, 12.1, 17.1, 18.1 |
| AC-P12 | 9.3, 18.4 |
| AC-P13 | 18.1 |
| AC-P14 | 18.1 |

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2", "2.1", "2.2", "2.3", "2.4", "2.5", "3.1"] },
    { "id": 1, "tasks": ["1.3", "2.6", "3.2"] },
    { "id": 2, "tasks": ["2.7", "3.3"] },
    { "id": 3, "tasks": ["3.4", "4.1"] },
    { "id": 4, "tasks": ["4.2", "4.3", "4.4", "4.5", "4.7", "4.8"] },
    { "id": 5, "tasks": ["4.6"] },
    { "id": 6, "tasks": ["4.9", "4.10"] },
    { "id": 7, "tasks": ["5"] },
    { "id": 8, "tasks": ["6.1"] },
    { "id": 9, "tasks": ["6.2", "6.3"] },
    { "id": 10, "tasks": ["6.4"] },
    { "id": 11, "tasks": ["7.1"] },
    { "id": 12, "tasks": ["7.2", "7.3"] },
    { "id": 13, "tasks": ["7.4"] },
    { "id": 14, "tasks": ["8"] },
    { "id": 15, "tasks": ["9.1", "9.2", "10.1"] },
    { "id": 16, "tasks": ["9.3", "10.2"] },
    { "id": 17, "tasks": ["10.3"] },
    { "id": 18, "tasks": ["10.4"] },
    { "id": 19, "tasks": ["10.5", "10.6"] },
    { "id": 20, "tasks": ["11"] },
    { "id": 21, "tasks": ["12.1"] },
    { "id": 22, "tasks": ["12.2"] },
    { "id": 23, "tasks": ["12.3", "13.1"] },
    { "id": 24, "tasks": ["13.2"] },
    { "id": 25, "tasks": ["13.3", "14.1"] },
    { "id": 26, "tasks": ["14.2", "14.3"] },
    { "id": 27, "tasks": ["14.4"] },
    { "id": 28, "tasks": ["15"] },
    { "id": 29, "tasks": ["16.1", "17.1"] },
    { "id": 30, "tasks": ["16.2", "16.3", "17.2"] },
    { "id": 31, "tasks": ["16.4"] },
    { "id": 32, "tasks": ["18.1"] },
    { "id": 33, "tasks": ["18.2"] },
    { "id": 34, "tasks": ["18.3"] },
    { "id": 35, "tasks": ["18.4"] },
    { "id": 36, "tasks": ["19"] },
    { "id": 37, "tasks": ["20.1"] },
    { "id": 38, "tasks": ["20.2", "20.3"] },
    { "id": 39, "tasks": ["20.4"] },
    { "id": 40, "tasks": ["21.1", "21.2"] },
    { "id": 41, "tasks": ["21.3"] },
    { "id": 42, "tasks": ["22.1"] },
    { "id": 43, "tasks": ["22.2"] }
  ]
}
```
