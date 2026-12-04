# Implementation Plan: PL-010 Impact Dashboards

## Overview

Status: Proposed, waiting for Product Owner approval of `requirements.md`, `design.md` and this file, and specifically of the open decisions OD-01 to OD-11 in `requirements.md`. Implementation of the foundation waves was authorized and started on 2026-12-03. Implementation language is TypeScript (Node 24, Express, Zod, Prisma), matching `apps/services/impact-service` and the design, so no language selection is needed.

### Implementation progress (2026-12-03)

- Implemented configuration with fail-closed OD-06 report-range policy values,
  the policy port, error factories and `no-store` helper (tasks 1.1-1.3), the
  complete pure domain layer — funnel state machine with per-event-type version
  watermarks, Asia/Kolkata time buckets, geography buckets, fulfillment-mode
  partition, shared report filter and exact-decimal Estimate computation
  (tasks 2.1-2.15, all optional properties included) — the Prisma schema delta,
  verified migration `20261203120000_impact_dashboards` (applies cleanly,
  repeatable, no drift), scope-mandatory repositories, append-only discrepancy
  history, assumption lookup, daily rollup with read-time week/month summing,
  and the transactional Inbox guard (tasks 4.1-4.5, 5.1-5.2).
- Verification: 50/50 Node 24 tests passed, including repository and inbox
  integration suites against disposable PostgreSQL; typecheck and lint clean;
  workspace migration validation passed for all seven services with the new
  impact table inventory. `quantity_discrepancy_adjustment` is registered
  append-only in `database/impact/bootstrap.sql` and the runtime role's
  UPDATE/DELETE are proven rejected. No shared database was touched.
- Contract findings superseding assumption A-02: PL-008's event schemas now
  exist under `libs/contracts/events`. `DonationCompleted` is fully correlated
  (donationId, reservationId, fulfillmentId) and carries `verifiedQuantity`;
  the domain transition uses it. `RecipientReceiptConfirmed` carries
  `reservationId` (correlatable through this service's own DonationReserved
  projection). However `FulfillmentPickedUp`, `FulfillmentDelivered` and
  `QuantityDiscrepancyReported` identify only `fulfillmentId` with no
  donationId/reservationId; `DeliveryTaskCreated` maps fulfillmentId to
  donationId for the delivery-partner path only, leaving self-pickup
  uncorrelatable. Tasks 5.4/5.5 therefore stay BLOCKED on an upstream
  correlation field (donationId or reservationId on those payloads), not on
  missing schemas. `DonationPublished` carries no public-location field, so
  geography buckets resolve to "UNKNOWN" until PL-004 publishes one.
- Pending: consumers and messaging tests (5.3-5.9), role-scope middleware and
  report-range validation (7.x, 8.x), dashboard/report/audit routes (10, 11,
  13), privacy and architecture checks (14), OpenAPI and contract suites (15),
  wiring (16) and the completion gate (17).

The plan extends the PL-000 `impact-service` skeleton (health, readiness, metrics, correlation, error envelope, baseline `outbox`, `inbox` and `audit_event`) without changing accepted PL-000 decisions. It uses PL-002 pieces (user-token middleware, service-identity verifier, route policy) that are not finished yet, and PL-003 pieces (real Membership_Snapshot/Eligibility_Snapshot internal routes) that are themselves only Proposed. Tasks that need them are marked BLOCKED and use the existing in-memory test doubles for development until the real pieces land, following the PL-003 precedent. It also depends on the Fulfillment Service's event payload shapes (planned PL-008, not yet specced); every consumer task that parses a Fulfillment-originated event is marked BLOCKED on OD-02 and is built against the assumed minimal schema of `requirements.md` A-02 behind a dedicated Zod parsing boundary, so a later contract change only touches that boundary.

Convert the feature design into a series of prompts for a code-generation LLM that will implement each step with incremental progress. Each task builds on earlier tasks, and the final wiring phase assembles everything into `src/app.ts` so no code is left orphaned. This spec does not create PL-015, install a package, run a migration against a real environment or provision a cloud resource. All database work runs against the local Docker Compose PostgreSQL/PostGIS container.

### Task type legend

Every sub-task starts with one of these tags. A task has exactly one primary tag. A task may also name a gate.

- **REQUIRED**: must be done for PL-010 to be complete. Includes every test that `testing.md` makes mandatory (unit, integration, contract, privacy, messaging).
- **OPTIONAL**: marked with `*` after the checkbox. Property-based tests and extra examples that add confidence but do not gate completion. These must not be skipped silently. A skipped optional task is recorded in the checkpoint report.
- **BLOCKED**: cannot be finished until a named dependency exists (another spec's task, an Accepted ADR, or PL-008's event contract). Work that does not need the dependency may proceed with a test double, and the task names which part is blocked.
- **PO-APPROVAL**: needs an explicit Product Owner decision before the work starts (new contract, policy value, widening of this service's audit-hosting scope). The task names the OD identifier.

Gates use the identifiers of `requirements.md` (for example `OD-01`). A gate on a policy value never means "invent a default". The code fails closed with `POLICY_NOT_CONFIGURED`, or omits the dependent field, until the Product Owner supplies the value.

## Tasks

- [x] 1. Configuration, policy port and error factories
  - [x] 1.1 [REQUIRED] Extend service configuration and add the policy port
    - Depends on: none
    - Extend `src/config/config.ts` with the technical settings the service needs: JWKS URL, issuer, audience, service-identity public keys, list pagination bounds. Technical values are validated at startup and the service refuses to start on invalid values (NFR-006)
    - Create `src/modules/impact/infrastructure/policy/policy-config.ts` exposing `ImpactPolicyConfig` from the design, where `maxReportRangeDays` and `defaultReportRangeDays` are optional with no default (OD-06). Only pagination defaults may carry engineering defaults
    - Add placeholders only to `.env.example`. No value and no default for any policy field
    - Files: `apps/services/impact-service/src/config/config.ts`, `.../infrastructure/policy/policy-config.ts`, `.env.example`
    - Tests: unit tests for startup validation (invalid technical value refuses start, unset policy value starts), and a test that `.env.example` holds no value for any policy variable
    - Acceptance: AC-009 groundwork, NFR-006
    - _Requirements: NFR-006, A-06, FS-010_
  - [x] 1.2 [REQUIRED] Add PL-010 error factories and response helpers
    - Depends on: none
    - Create `src/modules/impact/presentation/errors.ts` with factories named in the design (`validationFailed`, `forbidden`, `notFound`, `policyNotConfigured`, `upstreamUnavailable`) built on `AppError` from `libs/backend/common`, with the exact codes and HTTP statuses of FS-001 to FS-011
    - Create `src/modules/impact/presentation/no-store.ts`, a helper that sets `Cache-Control: no-store` for the audit-history route (SEC-005)
    - Files: `.../presentation/errors.ts`, `.../presentation/no-store.ts`
    - Tests: one unit test per factory asserting code, status and a body that contains no stack trace or submitted value
    - Acceptance: every stable code of the failure-scenario table is produced by exactly one factory
    - _Requirements: NFR-003, FS-001 to FS-011, SEC-005_
  - [x]* 1.3 [OPTIONAL] Add unit tests for configuration fail-closed behavior and error-envelope shape
    - Depends on: 1.1, 1.2
    - Cover boundary cases beyond 1.1 and 1.2: every policy field unset one at a time, envelope contains `correlationId`
    - _Requirements: NFR-006, NFR-003_

- [x] 2. Domain layer: funnel state machine (pure, no framework or ORM imports)
  - [x] 2.1 [REQUIRED] Define the DonationFunnelState type and SourceEventType union
    - Depends on: none
    - Create `src/modules/impact/domain/funnel-state.ts` with the `DonationFunnelState`, `Quantity`, `FulfillmentModeCode`, `SourceEventType` and `CompletionOutcome` types from the design
    - Files: `apps/services/impact-service/src/modules/impact/domain/funnel-state.ts`
    - _Requirements: FR-003_
  - [x] 2.2 [REQUIRED] Implement `applyFunnelEvent` for the published/reserved/pickup/delivery/receipt transitions
    - Depends on: 2.1
    - Implement the pure transition rules for `DonationPublished`, `DonationReserved`, `FulfillmentPickedUp` (routing to `handedOverQuantity` or `partnerCollectedQuantity` by `fulfillmentMode`, per assumption A-02) and `FulfillmentDelivered`, each writing only its own field and leaving every other tracked quantity untouched. Return `"STALE_IGNORED"` when the event's version watermark is not newer than the stored one (FR-012)
    - Files: `.../domain/funnel-state.ts`
    - Acceptance: AC-001, AC-002
    - _Requirements: FR-003, FR-004, FR-012_
  - [x]* 2.3 [OPTIONAL] Write property test for quantity separation through the early funnel
    - Depends on: 2.2
    - **Property 2: Tracked quantities remain separate and independently correct through the funnel**
    - **Validates: Requirements FR-003, FR-004, FR-005, AC-001, AC-002**
  - [x] 2.4 [REQUIRED] Implement `applyFunnelEvent` for receipt confirmation and completion (including unreconciled completion)
    - Depends on: 2.2
    - Implement `RecipientReceiptConfirmed` (sets `recipientConfirmedQuantity` only) and `DonationCompleted` (sets `verifiedCompletedQuantity` from `recipientConfirmedQuantity` when set, else marks `completionOutcome = "UNRECONCILED"` and signals `auditSignal: "UNRECONCILED_COMPLETION"`)
    - Files: `.../domain/funnel-state.ts`
    - Acceptance: AC-003
    - _Requirements: FR-005, FR-006, FR-007_
  - [x]* 2.5 [OPTIONAL] Write property test for completion-after-receipt vs. completion-before-receipt
    - Depends on: 2.4
    - **Property 3: Completion after confirmed receipt sets verified impact; completion before it does not**
    - **Validates: Requirements FR-006, FR-007, AC-003**
  - [x] 2.6 [REQUIRED] Implement `applyFunnelEvent` for discrepancy adjustment and non-completion endings
    - Depends on: 2.4
    - Implement `QuantityDiscrepancyReported` (applies immediately with `auditSignal: "DISCREPANCY_ADJUSTMENT"` if `verifiedCompletedQuantity` is already set, else stores `pendingDiscrepancy` for later application at `DonationCompleted`) and `ReservationCancelled`/`ReservationExpired`/`DonationCancelled`/`DonationExpired` (marks `completionOutcome = "ENDED_WITHOUT_COMPLETION"` unless already `COMPLETED`)
    - Update the `DonationCompleted` branch of 2.4 to apply any stored `pendingDiscrepancy` in the same transition
    - Files: `.../domain/funnel-state.ts`
    - Acceptance: AC-004, AC-014
    - _Requirements: FR-008, FR-009, FR-010_
  - [x]* 2.7 [OPTIONAL] Write property test for discrepancy adjustment round-tripping through either event order
    - Depends on: 2.6
    - **Property 4: Discrepancy adjustment round-trips through history, in either event order**
    - **Validates: Requirements FR-008, FR-009, FR-060, AC-004**
  - [x]* 2.8 [OPTIONAL] Write property test for non-completion exclusion
    - Depends on: 2.6
    - **Property 5: A donation that never completes contributes nothing to completed counts or impact**
    - **Validates: Requirements FR-010, AC-014**
  - [x]* 2.9 [OPTIONAL] Write property test for stale/out-of-order event handling
    - Depends on: 2.2, 2.4, 2.6
    - **Property 6: Stale or out-of-order events never overwrite newer state**
    - **Validates: Requirements FR-012**
  - [x] 2.10 [REQUIRED] Implement bucketing, partitioning and filter predicate functions
    - Depends on: 2.1
    - Implement `bucketByTime` (UTC to Asia/Kolkata day/week/month, per assumption A-04), `bucketByGeography` (already-public locality/grid fields, `"UNKNOWN"` when absent), `partitionByFulfillmentMode` and `matchesFilter` (`ReportFilter` predicate where an omitted field always matches) from the design
    - Files: `src/modules/impact/domain/time-bucket.ts`, `.../geographic-bucket.ts`, `.../fulfillment-mode-partition.ts`, `.../report-filter.ts`
    - Tests: unit tests for midnight/week/month boundary cases in Asia/Kolkata
    - Acceptance: AC-008
    - _Requirements: FR-030, FR-031, FR-033, FR-034, FR-025_
  - [x]* 2.11 [OPTIONAL] Write property test for time-bucket partitioning
    - Depends on: 2.10
    - **Property 9: Time-bucket aggregation partitions events by their Asia/Kolkata-aligned bucket**
    - **Validates: Requirements FR-030, AC-008**
  - [x]* 2.12 [OPTIONAL] Write property test for fulfillment-mode partitioning
    - Depends on: 2.10
    - **Property 10: Fulfillment-mode partition is exhaustive and non-overlapping**
    - **Validates: Requirements FR-033, AC-008**
  - [x]* 2.13 [OPTIONAL] Write property test for combined filter correctness
    - Depends on: 2.10
    - **Property 11: Combined filters return exactly the matching rows, with an omitted filter unrestricted**
    - **Validates: Requirements FR-025, FR-034, AC-008**
  - [x] 2.14 [REQUIRED] Implement the Estimate computation function
    - Depends on: 2.1
    - Implement `computeEstimate(quantity, assumption)` from the design: returns a labelled `{ value, estimateType, assumptionId, assumptionVersion, isEstimate: true }` only when `assumption` is supplied and its effective date range covers the request; otherwise returns `undefined` (never a guessed value) (FR-040, FR-041, FR-042)
    - Files: `src/modules/impact/domain/estimate.ts`
    - Acceptance: AC-010, AC-011
    - _Requirements: FR-040, FR-041, FR-042_
  - [x]* 2.15 [OPTIONAL] Write property test for Estimate presence and labelling
    - Depends on: 2.14
    - **Property 13: An Estimate is present if and only if an Estimation_Assumption is configured, and is always labelled**
    - **Validates: Requirements FR-040, FR-041, FR-042, AC-010, AC-011**

- [x] 3. Checkpoint: domain layer tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 4. Prisma schema, migration and repositories
  - [x] 4.1 [REQUIRED] Add the Prisma schema delta for `DonationImpactState`, `QuantityDiscrepancyAdjustment`, `DashboardAggregateDaily` and `EstimationAssumption`
    - Depends on: none
    - Add the models from the design's "Data Models" section to `prisma/schema.prisma` (schema `impact`), generate the migration under `prisma/migrations/`, and verify it runs cleanly through `impact_mig` against the local Docker Compose PostgreSQL container
    - Verify and, if needed, extend the PL-000 append-only trigger so `impact_rt` has only SELECT and INSERT on `audit_event` and on the new `quantity_discrepancy_adjustment` table
    - Files: `apps/services/impact-service/prisma/schema.prisma`, `prisma/migrations/<timestamp>_impact_dashboards/migration.sql`
    - Tests: migration applies cleanly on an empty database and is idempotent on re-run; `impact_rt` cannot UPDATE or DELETE `audit_event` or `quantity_discrepancy_adjustment`; `impact_mig` cannot run DDL outside schema `impact`
    - Acceptance: AC-013
    - _Requirements: DO-001, DO-002, SEC-004, AC-013_
  - [x] 4.2 [REQUIRED] Implement the `DonationImpactStateRepository`
    - Depends on: 4.1
    - Implement `upsertFromEvent`, `findByDonationId`, and `aggregateForOrganizations(scope, filter)` using Prisma, with `RoleScope` (or `isPlatformAdmin`) as a mandatory argument on every aggregate read, mirroring PL-003's `TenantScope`-mandatory-argument pattern
    - Files: `src/modules/impact/infrastructure/prisma/donation-impact-state.repository.ts`
    - Tests: integration tests against the real PostgreSQL container for upsert idempotency at the row level and for scope-filtered aggregation
    - _Requirements: DO-001, FR-020 to FR-023, FR-032_
  - [x] 4.3 [REQUIRED] Implement the `QuantityDiscrepancyAdjustmentRepository` and `EstimationAssumptionRepository`
    - Depends on: 4.1
    - Implement append-only insert for discrepancy adjustments and a read-only lookup by `(estimateType, effective date)` for Estimation_Assumptions, returning `undefined` when none matches (never defaulting)
    - Files: `src/modules/impact/infrastructure/prisma/{quantity-discrepancy-adjustment,estimation-assumption}.repository.ts`
    - _Requirements: FR-008, FR-040, FR-041_
  - [x] 4.4 [REQUIRED] Implement the `DashboardAggregateDailyRepository`
    - Depends on: 4.1
    - Implement `upsertRollupDelta(organizationId, timeBucket, fulfillmentMode, localityLabel, categoryCode, deltas)` and `queryRollups(scope, filter, granularity)`, summing daily rows into week/month buckets at read time using `bucketByTime` from task 2.10
    - Files: `src/modules/impact/infrastructure/prisma/dashboard-aggregate-daily.repository.ts`
    - _Requirements: FR-006, FR-030_
  - [x]* 4.5 [OPTIONAL] Write integration tests for repository-level transactional atomicity
    - Depends on: 4.2, 4.3, 4.4
    - Simulate a mid-transaction failure and assert no partial row is left in `donation_impact_state`, `quantity_discrepancy_adjustment` or `dashboard_aggregate_daily`
    - _Requirements: NFR-005_

- [ ] 5. Inbox guard and event consumers
  - [x] 5.1 [REQUIRED] Implement the shared Inbox guard
    - Depends on: 4.1
    - Implement `withInboxGuard(eventId, consumer, work)` from the design: checks and writes the `(eventId, consumer)` Inbox row in the same transaction as `work`, returning `"ALREADY_PROCESSED"` without calling `work` again on redelivery
    - Files: `src/modules/impact/infrastructure/messaging/inbox-guard.ts`
    - Acceptance: AC-005
    - _Requirements: EVT-001, FR-001, FR-002_
  - [x]* 5.2 [OPTIONAL] Write property test for event-processing idempotency
    - Depends on: 5.1, 2.2, 2.4, 2.6
    - **Property 1: Event processing is idempotent by eventId**
    - **Validates: Requirements FR-001, FR-002, EVT-001, AC-005**
  - [ ] 5.3 [REQUIRED] Implement the `DonationPublished` and `DonationReserved` consumers
    - Depends on: 5.1, 2.2, 4.2
    - Parse the event against its referenced JSON Schema, apply `applyFunnelEvent`, and persist via the repository inside `withInboxGuard`. Route a schema-invalid message to the dead-letter queue (EVT-005)
    - Files: `src/modules/impact/application/consumers/{donation-published,donation-reserved}.consumer.ts`
    - Tests: integration test with the real RabbitMQ container per `testing.md`; a malformed payload reaches the dead-letter queue
    - _Requirements: EVT-002, FS-012_
  - [ ] 5.4 [BLOCKED — OD-02] Implement the `FulfillmentPickedUp` and `FulfillmentDelivered` consumers
    - Depends on: 5.1, 2.2, 4.2
    - Blocked on: PL-008 (Fulfillment Service) not yet specced. Build against the assumed minimal schema of `requirements.md` A-02 behind a dedicated Zod parsing boundary in this consumer only, so a later contract correction is a localized change
    - Files: `src/modules/impact/application/consumers/{fulfillment-picked-up,fulfillment-delivered}.consumer.ts`
    - Tests: unit tests using the assumed schema; integration test marked to be re-run once PL-008's real schema exists
    - _Requirements: EVT-002, A-02_
  - [ ] 5.5 [BLOCKED — OD-02] Implement the `RecipientReceiptConfirmed`, `QuantityDiscrepancyReported` and `DonationCompleted` consumers
    - Depends on: 5.1, 2.4, 2.6, 4.2, 4.3
    - Blocked on: PL-008, same as 5.4. On `DonationCompleted` with `auditSignal: "UNRECONCILED_COMPLETION"`, write an Audit_Event (FR-060); on `QuantityDiscrepancyReported`'s `auditSignal: "DISCREPANCY_ADJUSTMENT"`, write the `QuantityDiscrepancyAdjustment` row and an Audit_Event in the same transaction
    - Files: `src/modules/impact/application/consumers/{recipient-receipt-confirmed,quantity-discrepancy-reported,donation-completed}.consumer.ts`
    - Acceptance: AC-003, AC-004
    - _Requirements: EVT-002, FR-060, A-02_
  - [ ] 5.6 [REQUIRED] Implement the `ReservationCancelled`/`ReservationExpired`/`DonationCancelled`/`DonationExpired` consumer
    - Depends on: 5.1, 2.6, 4.2
    - Files: `src/modules/impact/application/consumers/reservation-or-donation-ended.consumer.ts`
    - Acceptance: AC-014
    - _Requirements: FR-010_
  - [ ] 5.7 [REQUIRED] Implement the `OrganizationSuspended`/`OrganizationReactivated` consumer (Inbox-only acknowledgement)
    - Depends on: 5.1
    - Files: `src/modules/impact/application/consumers/organization-status.consumer.ts`
    - _Requirements: EVT-002_
  - [ ] 5.8 [REQUIRED] Wire the `DashboardAggregateDaily` rollup update into every consumer that changes a tracked quantity
    - Depends on: 5.3, 5.6, 4.4, and 5.4/5.5 once unblocked
    - Each consumer that changes `DonationImpactState` also calls `upsertRollupDelta` in the same transaction, so the daily rollup never drifts from the per-donation state
    - Files: the consumer files of 5.3 to 5.7
    - _Requirements: FR-006_
  - [ ]* 5.9 [OPTIONAL] Write messaging tests for the dead-letter queue and poison-message handling
    - Depends on: 5.3, 5.6, 5.7
    - A schema-invalid message and a message whose bounded retries are exhausted both reach the dead-letter queue with no projection change
    - _Requirements: EVT-005, FS-012, FS-013_

- [ ] 6. Checkpoint: event consumption tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [ ] 7. Role scoping and authentication middleware
  - [ ] 7.1 [BLOCKED — PL-002, PL-003] Wire the shared `AuthProvider` and resolve `RoleScope`
    - Depends on: 1.1, 1.2
    - Blocked on: PL-002's real user-token middleware and PL-003's real Membership_Snapshot internal route are both only partially implemented. Use the existing in-memory test doubles (`StubAuthProvider`, `StubOrganizationServiceClient`-equivalent) for development until the real pieces land, following the PL-003 precedent
    - Implement `resolveRoleScope(userId, membershipFacts)` from the design and the Express middleware that attaches `RoleScope` to the request, rejecting with `FORBIDDEN` before any handler runs when the account is disabled
    - Files: `src/modules/impact/presentation/role-scope.ts`
    - Acceptance: AC-006, AC-007
    - _Requirements: SEC-001, SEC-002, FR-050, FS-001, FS-002, FS-003_
  - [ ]* 7.2 [OPTIONAL] Write property test for Role_Scope-bounded aggregation
    - Depends on: 7.1, 4.2
    - **Property 7: Dashboard and report aggregates are exactly the sum over the caller's Role_Scope**
    - **Validates: Requirements FR-020, FR-021, FR-022, FR-023, FR-032, FR-050, AC-006**
  - [ ]* 7.3 [OPTIONAL] Write property test for uniform out-of-scope denial
    - Depends on: 7.1
    - **Property 8: Out-of-scope access is denied uniformly regardless of whether data exists**
    - **Validates: Requirements FR-051, FR-052, AC-006, AC-007**
  - [ ] 7.4 [REQUIRED] Write unit/integration examples for the `PLATFORM_ADMIN`-only role gate
    - Depends on: 7.1
    - Example tests: a non-admin caller is rejected on every platform-only route named in the route inventory
    - Acceptance: AC-007
    - _Requirements: FR-052, SEC-003_

- [ ] 8. Report-range validation
  - [ ] 8.1 [REQUIRED] Implement the time-range validator against `maxReportRangeDays`
    - Depends on: 1.1, 2.10
    - Rejects a request whose range exceeds the configured maximum with `VALIDATION_FAILED` before any query runs; returns `POLICY_NOT_CONFIGURED` when the limit itself is unset and the route requires a default (FR-035, FS-008, FS-010)
    - Files: `src/modules/impact/presentation/report-range-validator.ts`
    - Acceptance: AC-009
    - _Requirements: FR-035, FS-008, FS-010_
  - [ ]* 8.2 [OPTIONAL] Write property test for the report-range boundary
    - Depends on: 8.1
    - **Property 12: A report range beyond the configured maximum is rejected with no partial result**
    - **Validates: Requirements FR-035, AC-009**

- [ ] 9. Checkpoint: authorization and validation tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [ ] 10. Dashboard use cases and routes
  - [ ] 10.1 [REQUIRED] Implement the donor, NGO and delivery dashboard use cases and routes
    - Depends on: 7.1, 4.2, 4.4, 2.14, 8.1
    - Each use case resolves `RoleScope`, validates filters via 8.1, calls the repository with `(scope, filter)`, and shapes the response per the route inventory (FR-020, FR-021, FR-022)
    - Files: `src/modules/impact/application/dashboards/{donor,ngo,delivery}-dashboard.use-case.ts`, `src/modules/impact/presentation/routes/dashboards.router.ts`
    - Tests: contract tests against `openapi.yaml`
    - Acceptance: AC-006
    - _Requirements: FR-020, FR-021, FR-022, FR-025_
  - [ ] 10.2 [REQUIRED] Implement the platform dashboard use case and route, including Estimate fields
    - Depends on: 10.1
    - Includes cross-organization totals, the unreconciled-completion count, and labelled `Estimate` fields using `computeEstimate` (FR-023, FR-024); writes an Audit_Event for the cross-organization read (FR-060)
    - Files: `src/modules/impact/application/dashboards/platform-dashboard.use-case.ts`
    - Acceptance: AC-007
    - _Requirements: FR-023, FR-024, FR-052, FR-060_
  - [ ]* 10.3 [OPTIONAL] Write contract tests for every dashboard route against `openapi.yaml`
    - Depends on: 10.1, 10.2
    - _Requirements: API-004_

- [ ] 11. Report routes
  - [ ] 11.1 [REQUIRED] Implement the impact-summary, time-series and geography report use cases and routes
    - Depends on: 7.1, 4.2, 4.4, 2.10, 8.1
    - Apply every filter dimension via `matchesFilter`; Platform_Admin requests are unrestricted by organization (FR-032, FR-034)
    - Files: `src/modules/impact/application/reports/{impact-summary,impact-time-series,impact-geography}.use-case.ts`, `src/modules/impact/presentation/routes/impact.router.ts`
    - Acceptance: AC-008
    - _Requirements: FR-025, FR-030, FR-031, FR-032, FR-033, FR-034_
  - [ ] 11.2 [REQUIRED] Implement the completed-donations and exceptions report use cases and routes
    - Depends on: 11.1
    - `completed-donations` uses cursor pagination (API-006); `exceptions` is Platform_Admin-only and lists donations with `completionOutcome = "UNRECONCILED"`
    - Files: `src/modules/impact/application/reports/{completed-donations,exceptions}.use-case.ts`
    - Acceptance: AC-003
    - _Requirements: FR-007, FR-052, API-006_
  - [ ]* 11.3 [OPTIONAL] Write contract tests for every report route against `openapi.yaml`
    - Depends on: 11.1, 11.2
    - _Requirements: API-004_

- [ ] 12. Checkpoint: dashboard and report route tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [ ] 13. Audit history route and audit writer
  - [ ] 13.1 [REQUIRED] Implement the audit writer used by the consumers and use cases of tasks 5 and 10
    - Depends on: 4.1
    - A single `writeAuditEvent(tx, {actor, action, resource, outcome, correlationId})` helper used by every call site named in FR-060, emitting `AuditEventRecorded` through the Outbox in the same transaction
    - Files: `src/modules/impact/infrastructure/prisma/audit.repository.ts`
    - _Requirements: FR-060, EVT-003, EVT-004_
  - [ ] 13.2 [REQUIRED] Implement the audit-history route, Platform_Admin-only, cursor-paginated, `no-store`
    - Depends on: 13.1, 7.1
    - Files: `src/modules/impact/application/reports/audit-history.use-case.ts`, `src/modules/impact/presentation/routes/audit.router.ts`
    - Acceptance: AC-007
    - _Requirements: FR-061, SEC-005, API-002, API-006_
  - [ ]* 13.3 [OPTIONAL] Write property test for the discrepancy/unreconciled/cross-organization audit triggers
    - Depends on: 13.1, 5.5, 10.2
    - A dedicated property over random sequences of trigger-causing actions asserting exactly one Audit_Event per occurrence, with no duplicate on replay
    - **Validates: Requirements FR-060, AC-004**

- [ ] 14. Privacy guard and cross-cutting checks
  - [ ] 14.1 [REQUIRED] Wire `findPrivateData` (`libs/contracts/src/private-data-guard.ts`) into a shared test helper
    - Depends on: none
    - A reusable assertion used by every test file that inspects a dashboard/report response, an `Audit_Event`, an emitted event payload or a log line
    - Files: `apps/services/impact-service/tests/support/assert-no-private-data.ts`
    - _Requirements: NFR-004, PRV-001_
  - [ ]* 14.2 [OPTIONAL] Write the privacy property test across all response/event/log fixtures produced by the full suite
    - Depends on: 14.1, 10.1, 10.2, 11.1, 11.2, 13.2
    - **Property 14: No private data ever appears in a stored or emitted Impact_Service artifact**
    - **Validates: Requirements PRV-001, NFR-004, AC-012**
  - [ ] 14.3 [REQUIRED] Write the architecture check that dashboard/report use cases make no outbound synchronous call to Donation, Reservation or Fulfillment
    - Depends on: 10.1, 10.2, 11.1, 11.2
    - A test double fails the test if any outbound HTTP client other than the Organization_Service role/membership lookup is invoked during a report or dashboard request
    - _Requirements: FR-011_

- [ ] 15. OpenAPI, event schema references and database-role contract tests
  - [ ] 15.1 [REQUIRED] Write the complete `openapi.yaml` for every route in the route inventory
    - Depends on: 10.1, 10.2, 11.1, 11.2, 13.2
    - Response shapes separate `Estimate` as a distinct labelled object per the design's API contract rules
    - Files: `apps/services/impact-service/openapi.yaml`
    - Acceptance: AC-015
    - _Requirements: API-001, API-002, API-003, API-005_
  - [ ] 15.2 [REQUIRED] Reference the producing services' event JSON Schemas for every consumed event
    - Depends on: 5.3, 5.6, 5.7
    - Add schema references at `libs/contracts/events/<EventType>.v1.schema.json` for the PL-004/PL-007/PL-003-owned events; add a locally-owned assumed schema for the PL-008 events pending OD-02, clearly marked provisional
    - Acceptance: AC-015
    - _Requirements: EVT-002_
  - [ ]* 15.3 [OPTIONAL] Write contract validation tests for every route response and every consumed event payload
    - Depends on: 15.1, 15.2
    - _Requirements: API-004, AC-015_
  - [ ] 15.4 [REQUIRED] Write database-role contract tests
    - Depends on: 4.1
    - `impact_rt` cannot UPDATE/DELETE `audit_event` or `quantity_discrepancy_adjustment`, cannot run DDL, and cannot read another service's schema; `impact_mig` can run DDL only on schema `impact`
    - Acceptance: AC-013
    - _Requirements: SEC-004, AC-013_

- [ ] 16. Wiring and final assembly
  - [ ] 16.1 [REQUIRED] Mount every router and consumer into `src/app.ts` and the messaging bootstrap
    - Depends on: 10.1, 10.2, 11.1, 11.2, 13.2, 5.3, 5.6, 5.7, and 5.4/5.5 once unblocked
    - Wires the dashboards router, impact router, audit router, the Inbox-guarded consumers onto the RabbitMQ bootstrap, and the dependency checks for database, Redis and RabbitMQ into `/ready`
    - Files: `apps/services/impact-service/src/app.ts`, `src/server.ts`, `src/observability/dependency-checks.ts`
    - _Requirements: API-001, API-002, EVT-001_
  - [ ]* 16.2 [OPTIONAL] Write an end-to-end wiring smoke test
    - Depends on: 16.1
    - Boots the app, publishes one event through a test RabbitMQ container, and asserts the dashboard route reflects it
    - _Requirements: NFR-006_

- [ ] 17. Final checkpoint: completion gate
  - Ensure all tests pass, ask the user if questions arise. Run format, lint, strict typecheck, unit, integration, contract, privacy and messaging suites, OpenAPI and event contract validation, migration validation and the Nx build for `impact-service`. Report the actual output. Do not merge with failing privacy tests.

## Completion criteria

PL-010 is complete only when all of the following hold. This file marks no task complete. The implementing agent marks tasks as work lands.

1. Every REQUIRED task is done and its tests pass with output reported (never assumed).
2. Every acceptance criterion AC-001 to AC-016 maps to at least one passing test (see the traceability table).
3. Every PO-APPROVAL task has a recorded Product Owner decision, or the dependent field/route demonstrably omits the field or fails closed with `POLICY_NOT_CONFIGURED`, and the open decision is listed in the final report.
4. Every BLOCKED task either is unblocked and done, or is listed in the final report with its blocking dependency. Tasks 5.4, 5.5 and 7.1 stay blocked until PL-008 is specced and PL-002/PL-003 real pieces land, respectively.
5. The mandatory suites (unit, integration, contract, privacy, messaging) pass.
6. No cloud resource was provisioned, no real secret is in git, no undecided value from `business-rules.md` was invented, and no Estimation_Assumption was defaulted.
7. Optional tasks left undone are listed in the final report.

## Notes

- Tasks marked `*` are optional. Property tests use `fast-check` (already a workspace dependency), at least 100 iterations, and a tag comment of the form `// Feature: pl-010-impact-dashboards, Property N: <title>`.
- Mandatory suites required by `testing.md` are REQUIRED even though they are tests.
- Tasks 5.4 and 5.5 depend on PL-008 (Fulfillment Service), not yet specced; they proceed against the assumed schema of A-02 behind an isolated parsing boundary so the later contract correction is localized.
- Task 7.1 depends on PL-002 and PL-003 pieces that are themselves only partially implemented; it uses the same in-memory test-double precedent PL-003 established for its own PL-002 dependency.
- Reference documents: `docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md` for headers, pagination and error codes, and ADR-0003 (Proposed) for projection-consistency rules.

## Acceptance criteria traceability

| Criterion | Verified by |
|---|---|
| AC-001, AC-002 | 2.2, 2.3 |
| AC-003 | 2.4, 2.5, 11.2 |
| AC-004 | 2.6, 2.7, 13.3 |
| AC-005 | 5.1, 5.2 |
| AC-006 | 7.1, 7.2, 10.1 |
| AC-007 | 7.1, 7.3, 7.4, 10.2, 13.2 |
| AC-008 | 2.10 to 2.13, 11.1 |
| AC-009 | 8.1, 8.2 |
| AC-010, AC-011 | 2.14, 2.15 |
| AC-012 | 14.1, 14.2 |
| AC-013 | 4.1, 15.4 |
| AC-014 | 2.6, 2.8, 5.6 |
| AC-015 | 15.1, 15.2, 15.3 |
| AC-016 | 17 |

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2", "2.1", "4.1", "14.1"] },
    { "id": 1, "tasks": ["1.3", "2.2", "2.10", "2.14", "4.2", "4.3", "4.4", "5.1"] },
    { "id": 2, "tasks": ["2.3", "2.4", "2.11", "2.12", "2.13", "2.15", "4.5", "5.2"] },
    { "id": 3, "tasks": ["2.5", "2.6", "5.3", "5.6", "5.7"] },
    { "id": 4, "tasks": ["2.7", "2.8", "2.9", "5.4", "5.8", "5.9"] },
    { "id": 5, "tasks": ["5.5"] },
    { "id": 6, "tasks": ["3"] },
    { "id": 7, "tasks": ["7.1", "8.1"] },
    { "id": 8, "tasks": ["7.2", "7.3", "7.4", "8.2", "13.1"] },
    { "id": 9, "tasks": ["6", "9", "10.1", "11.1", "13.2"] },
    { "id": 10, "tasks": ["10.2", "11.2"] },
    { "id": 11, "tasks": ["10.3", "11.3", "12", "13.3"] },
    { "id": 12, "tasks": ["14.3", "15.1", "15.2"] },
    { "id": 13, "tasks": ["14.2", "15.3", "15.4"] },
    { "id": 14, "tasks": ["16.1"] },
    { "id": 15, "tasks": ["16.2"] },
    { "id": 16, "tasks": ["17"] }
  ]
}
```
