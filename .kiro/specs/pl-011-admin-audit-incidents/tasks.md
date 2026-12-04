# Implementation Plan: PL-011 Platform Administration, Consolidated Audit and Incident Oversight

## Overview

Status: Proposed, waiting for Product Owner approval of `requirements.md`, `design.md` and this file, and specifically of open decisions OD-01 to OD-25 in `requirements.md`, starting with OD-01 (D9: whether the Impact Service hosts the consolidated audit and admin read models). No task is complete. Implementation language is TypeScript throughout: Node 24/Express/Zod/Prisma for the backend module inside `apps/services/impact-service`, and Angular/TypeScript for `libs/frontend/features/admin`, matching the existing skeletons, so no language selection is needed.

This plan extends the PL-000 `impact-service` skeleton with a new, additive `admin-read-models` module and adds a new Angular feature library. It changes no accepted PL-000, PL-003, PL-004, PL-006 or PL-007 decision and writes to no other service's schema. Owner services referenced by change requests (CR-ORG-1 to CR-FE-1 in `requirements.md`) are not edited by this plan; tasks that need them are marked BLOCKED and proceed against contract-test doubles until the named spec delivers the real route or event. PL-008, PL-009, PL-010 and PL-012 do not exist yet; tasks that need them are marked BLOCKED and use stub clients. This spec creates no cloud resource, installs no new package, and runs no migration against a real environment; all database work targets the local Docker Compose PostgreSQL/PostGIS container.

Convert the feature design into a series of prompts for a code-generation LLM that will implement each step with incremental progress. Each task builds on earlier tasks, and the wiring phase connects every router, consumer and screen into `apps/services/impact-service/src/app.ts` and the Angular app shell, so no code is left orphaned.

### Task type legend

Every sub-task starts with one of these tags. A task has exactly one primary tag. A task may also name a gate.

- **REQUIRED**: must be done for PL-011 to be complete, including every mandatory test from `testing.md` that applies to a read-only, event-consuming module (concurrency/idempotency on ingestion, contract, privacy, messaging, database-role tests). There is no reservation-concurrency test in this spec because PL-011 creates no reservation.
- **OPTIONAL**: marked with `*` after the checkbox. Property-based tests and extra examples that add confidence but do not gate completion. A skipped optional task is recorded in the checkpoint report.
- **BLOCKED**: cannot be finished until a named dependency exists (another spec's task, an approved change request CR-*, or an Accepted/approved open decision). Work that does not need the dependency proceeds with a contract-test double, and the task names which part is blocked.
- **PO-APPROVAL**: needs an explicit Product Owner decision before the work starts (OD-01 for the whole module; other OD/CR identifiers for narrower scope).

Gates use the identifiers of `requirements.md` (for example `OD-01`, `CR-FUL-1`). A gate on a policy value never means "invent a default": code fails soft (`configured: false`) or closed (`POLICY_NOT_CONFIGURED`) until the Product Owner supplies the value.

## Tasks

- [ ] 1. Decide the audit host and scaffold the module (gate: OD-01)
  - [ ] 1.1 [PO-APPROVAL] Record the D9/OD-01 decision and scaffold `admin-read-models`
    - Depends on: none. Needs OD-01 (Impact_Service as host vs. Mode B)
    - Create the directory skeleton under `apps/services/impact-service/src/modules/admin-read-models/{domain,application,infrastructure,presentation}` with placeholder `index.ts` barrels and no logic yet
    - Add the module's configuration surface to `src/config/config.ts`: `ADMIN_CASE_AGE_BUCKETS_MINUTES`, `ADMIN_STALE_FRESHNESS_THRESHOLD_SECONDS`, `ADMIN_AUDIT_SEARCH_RATE_LIMIT_PER_MINUTE`, `ADMIN_BACKFILL_RATE_LIMIT_PER_HOUR` as optional fields with no default, and `listDefaultLimit`/`listMaxLimit` with engineering defaults (A-08)
    - Add placeholders only to `.env.example`
    - If OD-01 is decided as Mode B instead, this task is replaced by a note in the final report and tasks 3 to 11 of this plan do not proceed; tasks 2 and 12 (frontend owner-route screens) proceed unchanged
    - Files: `apps/services/impact-service/src/modules/admin-read-models/**`, `src/config/config.ts`, `.env.example`
    - Tests: a startup test asserting the service still boots with every new config field unset
    - _Requirements: OD-01, NFR-010, A-08_

- [ ] 2. Frontend scaffold, guard and owner registry
  - [ ] 2.1 [REQUIRED] Create the admin feature library and route guard
    - Depends on: none
    - Create `libs/frontend/features/admin` (Nx library, `scope:admin`, `type:lib`) with a lazy-loaded route entry
    - Add a `PLATFORM_ADMIN` route guard to `libs/frontend/core/permissions` (or extend the existing guard) that reads the current `/api/v1/me` response and blocks navigation when `PLATFORM_ADMIN` is absent; this is presentation only, never relied on for backend authorization (FR-007)
    - Files: `libs/frontend/features/admin/**`, `libs/frontend/core/permissions/src/**`
    - Tests: unit test that the guard blocks a non-admin snapshot and allows an admin snapshot
    - _Requirements: FR-004, FR-005, FR-007, NFR-011_
  - [ ] 2.2 [REQUIRED] Implement the owner registry and action flow
    - Depends on: 2.1
    - Create `owner-registry.ts` with the `OwnerRoute` entries of the design's "owner registry" table (verification, suspend/reactivate, account disable/enable, member list/removal, donation holds, reservation/no-show, fulfillment/incident routes, policy versions), each with a `delivered` flag matching whether its owning spec/change-request has shipped
    - Create the pure `action-flow.ts` state machine (`confirm`, `submit`, `retry`) exactly as specified in the design, with no HTTP call inside the pure module
    - Files: `libs/frontend/features/admin/src/lib/owner-registry/**`, `.../action-flow/**`
    - Tests: unit tests for `delivered: false` disabling a route, and for `retry` reusing the same `idempotencyKey` as the original `submit`
    - _Requirements: FR-011, FR-024, FR-061, FR-062, FR-065, FS-014_
  - [ ]* 2.3 [OPTIONAL] Write property test for the action flow's idempotency-key stability
    - Depends on: 2.2
    - **Property (frontend-only, not in design.md's backend property list): for any sequence of `submit` failures followed by `retry` calls, every HTTP call carries the same `idempotencyKey` as the first `submit` of that confirmed action**
    - **Validates: Requirements FR-062**
  - [ ] 2.4 [REQUIRED] Implement the data-access layer over `libs/frontend/core/api`
    - Depends on: 2.2
    - One typed client function per `OwnerRoute`, using the existing Angular `HttpClient` wrapper, forwarding `Idempotency-Key` and never caching a disclosure-shaped or admin-shaped response (NFR-011, SEC-007)
    - Files: `libs/frontend/features/admin/src/lib/data-access/**`
    - Tests: unit test that a `delivered: false` route's client function throws without issuing an HTTP call
    - _Requirements: NFR-011, SEC-006, SEC-007_

- [ ] 3. Backend domain layer: case and restriction projections (pure, no framework or ORM imports)
  - [ ] 3.1 [REQUIRED] Implement case key and case projection fold
    - Depends on: 1.1
    - Create `domain/case-key.ts` (`caseKeyToString`) and `domain/case-projection.ts` (`applyCaseSourceEvent`) exactly per the design's interfaces, with the per-`sourceType` open/closed classification expressed as a small exported map reviewed per owning spec
    - Files: `apps/services/impact-service/src/modules/admin-read-models/domain/{case-key,case-projection}.ts`
    - _Requirements: FR-040, FR-041, FR-042, FR-043, NFR-002_
  - [ ] 3.2 [REQUIRED] Implement restriction projection fold
    - Depends on: 1.1
    - Create `domain/restriction-projection.ts` (`applyRestrictionEvent`)
    - Files: `.../domain/restriction-projection.ts`
    - _Requirements: FR-090, FR-093, FR-094, NFR-002_
  - [ ] 3.3 [REQUIRED] Implement the audit filter predicate and cursor codec
    - Depends on: 1.1
    - Create `domain/audit-filter.ts` (pure predicate over `AuditSearchFilter` and a stored row) and `domain/cursor.ts` (opaque cursor encode/decode per the integration-contract pagination convention)
    - Files: `.../domain/{audit-filter,cursor}.ts`
    - _Requirements: FR-054, NFR-007_
  - [ ] 3.4 [REQUIRED] Write domain unit tests
    - Depends on: 3.1, 3.2, 3.3
    - Cover version ordering (lower, equal, higher, first-ever) for both folds, key construction for every `sourceType`, and the filter predicate for representative single- and multi-field combinations
    - Files: `apps/services/impact-service/tests/domain/*.test.ts`
    - _Requirements: FR-041, FR-042, FR-090, FR-054, NFR-002_
  - [ ]* 3.5 [OPTIONAL] Write property tests for the projection folds
    - Depends on: 3.1, 3.2
    - **Property 4: Case projection reflects the highest version seen**
    - **Property 5: Restriction view reflects the highest version seen**
    - **Validates: Requirements FR-041, FR-042, FR-043, FR-090**
  - [ ]* 3.6 [OPTIONAL] Write property test for the audit filter predicate
    - Depends on: 3.3
    - **Property 3: Audit search filters are conjunctive and complete**
    - **Validates: Requirements FR-054**

- [ ] 4. Database schema, migration and roles
  - [ ] 4.1 [REQUIRED] Add the Prisma schema delta for `impact`
    - Depends on: none
    - Add `AdminAuditEvent`, `AdminCaseView`, `AdminRestrictionView`, `AdminProjectionState`, `AdminBackfillRun` models exactly per the design's Data Models section, additive to whatever models PL-010 defines in the same schema
    - Files: `apps/services/impact-service/prisma/schema.prisma`
    - _Requirements: DO-001, DO-002_
  - [ ] 4.2 [REQUIRED] Write the migration and the per-table privilege trim
    - Depends on: 4.1
    - Generate the Prisma migration; extend `database/impact/bootstrap.sql` so `impact_rt` has INSERT/SELECT only on `admin_audit_event` (matching the existing `audit_event` trim) and ordinary DML on the other `admin_*` tables; `impact_mig` keeps DDL on schema `impact` only
    - Files: `apps/services/impact-service/prisma/migrations/**`, `database/impact/bootstrap.sql`
    - Tests: a database test that `impact_rt` cannot UPDATE or DELETE `admin_audit_event`, cannot run DDL, and cannot read another service's schema
    - _Requirements: SEC-004, AC-007_
  - [ ]* 4.3 [OPTIONAL] Write additional database constraint tests
    - Depends on: 4.2
    - Unique-constraint violation behavior on `(sourceService, sourceAuditEventId)` and `(kind, subjectId)`/`(sourceService, sourceType, sourceId)` primary keys under concurrent insert
    - _Requirements: FR-050, FR-090_

- [ ] 5. Checkpoint: domain and database
  - Ensure all tests pass, ask the user if questions arise. Run format, lint, strict typecheck and the service tests for `impact-service`. Report the actual output and list any skipped optional task.

- [ ] 6. Infrastructure: repositories, inbox, audit writer, contracts
  - [ ] 6.1 [REQUIRED] Implement repositories for the five `admin_*` tables
    - Depends on: 4.2
    - `infrastructure/prisma/*.repository.ts`: `AdminAuditEventRepository` (insert-or-duplicate on unique violation, search by `AuditSearchFilter` with cursor), `AdminCaseViewRepository` (upsert keyed by the three-part key, applying `applyCaseSourceEvent` inside the transaction), `AdminRestrictionViewRepository` (same shape for the two-part key), `AdminProjectionStateRepository` (Freshness upsert), `AdminBackfillRunRepository`
    - Files: `apps/services/impact-service/src/modules/admin-read-models/infrastructure/prisma/*.repository.ts`
    - _Requirements: FR-050, FR-051, FR-041, FR-090, FR-058, NFR-006_
  - [ ] 6.2 [REQUIRED] Add the canonical `AuditEventRecorded` event schema and the private-data guard wiring
    - Depends on: none. This is a contract addition shared by every future producer (CR-CON-1)
    - Create `libs/contracts/events/AuditEventRecorded.v1.schema.json` per the design's `IncomingAuditEvent` shape
    - Add a reusable guard-invocation helper in this module's `infrastructure` that calls the existing `libs/contracts/src/private-data-guard.ts` `findPrivateData` over an incoming payload before any write
    - Files: `libs/contracts/events/AuditEventRecorded.v1.schema.json`, `apps/services/impact-service/src/modules/admin-read-models/infrastructure/audit-guard.ts`
    - Tests: schema validation unit tests (valid payload passes, payload missing a required field fails); guard tests with an injected address-shaped and an injected email-shaped value, both rejected
    - _Requirements: FR-050, PRV-002, PRV-003, EVT-004_
  - [ ] 6.3 [REQUIRED] Implement the inbox-wrapped consumer registry
    - Depends on: 6.1, 6.2
    - `infrastructure/consumers/consumer-registry.ts`: binds an event type to its schema ref and a handler, wraps every handler in the shared PL-000 inbox pattern (`(eventId, consumer)` dedup in the same transaction as the write), and routes a schema-invalid or guard-failing message to the dead-letter queue without acknowledging normal processing, incrementing `admin_audit_rejected_total{source}`
    - Files: `.../infrastructure/consumers/consumer-registry.ts`
    - Tests: duplicate delivery inserts nothing twice; malformed payload reaches dead-letter without a partial write
    - _Requirements: FR-041, FR-042, FR-050, FR-051, FR-052, EVT-003, EVT-004, NFR-006_
  - [ ] 6.4 [REQUIRED] Implement the audit writer for this module's own actions
    - Depends on: 6.1
    - `application`-layer helper that writes `AUDIT_SEARCHED` and `READ_MODEL_BACKFILL_REQUESTED` rows to this service's own `audit_event` table (not `admin_audit_event`) in the same transaction as the triggering read/command, with the actor taken only from the verified token `sub`, and emits `AuditEventRecorded` through the existing PL-000 outbox
    - Files: `apps/services/impact-service/src/modules/admin-read-models/application/record-admin-audit.ts`
    - _Requirements: FR-006, FR-056, SEC-010, EVT-001_
  - [ ]* 6.5 [OPTIONAL] Write property test for audit ingestion idempotency
    - Depends on: 6.1, 6.3
    - **Property 1: Audit ingestion is idempotent on source reference**
    - **Validates: Requirements FR-050, FR-051**
  - [ ]* 6.6 [OPTIONAL] Write property test that private data never reaches storage
    - Depends on: 6.2, 6.3
    - **Property 2: Private data never reaches storage**
    - **Validates: Requirements FR-052, PRV-002**

- [ ] 7. Authentication and admin authorization
  - [ ] 7.1 [BLOCKED] Wire user-token verification and the Membership_Snapshot re-check
    - Depends on: 6.1. Blocked on PL-002's shared user-token middleware/`AuthProvider` reaching a non-stub state (tracked the same way PL-003 task 6.1 tracks it); development proceeds against the existing `TestAuthProvider`/stub `OrganizationServiceClient` double
    - `application/authorize-admin.ts` implements `AdminAuthorizer`: verifies the user token, calls `OrganizationContextClient.getMembershipSnapshot` with a fresh Service_Token of scope `organization:read-membership` (no cache), and requires `accountStatus === 'ACTIVE'` and `'PLATFORM_ADMIN' in platformRoles`
    - On an unavailable or indeterminate Organization_Service response, reject with `upstreamUnavailable` (503) rather than falling back to any cached role
    - Files: `apps/services/impact-service/src/modules/admin-read-models/application/authorize-admin.ts`, `infrastructure/clients/organization-context.client.ts`
    - Tests: non-admin snapshot denied; admin snapshot allowed; disabled account denied; Organization_Service failure denied closed, not open
    - _Requirements: FR-001, FR-002, FR-003, FR-008, SEC-001, SEC-002, FS-001 to FS-003, FS-010_
  - [ ]* 7.2 [OPTIONAL] Write property test for admin authorization
    - Depends on: 7.1
    - **Property 8: Admin authorization is exact and re-checked**
    - **Validates: Requirements FR-001, FR-002, FR-003**
  - [ ] 7.3 [REQUIRED] Implement the `DENIED` audit path for unauthorized access
    - Depends on: 7.1, 6.4
    - On a 403 from `authorize-admin.ts`, write a `DENIED` Audit_Event through the same path as task 6.4, carrying no private data
    - Files: `.../application/authorize-admin.ts` (extended)
    - _Requirements: FR-002_

- [ ] 8. Checkpoint: authentication and infrastructure
  - Ensure all tests pass, ask the user if questions arise. Run format, lint, strict typecheck and the service tests. Report actual output and list every task still BLOCKED or waiting for a Product Owner decision.

- [ ] 9. Adapters for consumed owner events
  - [ ] 9.1 [REQUIRED] Implement the Organization adapter
    - Depends on: 3.1, 3.2, 6.3
    - `infrastructure/adapters/organization.adapter.ts`: `OrganizationVerified`/`OrganizationRejected`/`VerificationSubmitted` to a `VERIFICATION` case event; `OrganizationSuspended`/`OrganizationReactivated` to an `ORGANIZATION_SUSPENDED` restriction event. These three event types are already delivered by PL-003, so this half of the task is not blocked
    - Files: `.../infrastructure/adapters/organization.adapter.ts`
    - Tests: fixture-based mapping tests using PL-003's actual event payload shapes
    - _Requirements: FR-040, FR-090, EVT-001, EVT-006_
  - [ ] 9.2 [BLOCKED] Implement the Organization account-status adapter
    - Depends on: 9.1. Blocked on CR-ORG-3 (`AccountStatusChanged` event)
    - `AccountStatusChanged` to an `ACCOUNT_DISABLED` restriction event. Until CR-ORG-3 ships, register the adapter against a contract-test fixture double only; do not bind a real exchange subscription for an event type that does not exist yet
    - Files: `.../infrastructure/adapters/organization.adapter.ts` (extended)
    - _Requirements: FR-090, CR-ORG-3_
  - [ ] 9.3 [BLOCKED] Implement the Donation adapter
    - Depends on: 3.1, 3.2, 6.3. Blocked on CR-DON-1 (confirmed `holdKind`/`holdType`/`reservable` fields) though `DonationPaused`/`DonationUpdated` already exist from PL-004
    - `infrastructure/adapters/donation.adapter.ts`: maps to a `DONATION_HOLD` restriction event and, when the pause kind is `HOLD`, additionally to a `FOOD_SAFETY_HOLD` or `ADMIN_HOLD` case event depending on hold reason
    - Files: `.../infrastructure/adapters/donation.adapter.ts`
    - Tests: fixture-based mapping tests against PL-004's current payload shape, with a documented TODO fixture for the CR-DON-1 field confirmation
    - _Requirements: FR-040, FR-090, CR-DON-1_
  - [ ] 9.4 [BLOCKED] Implement the Reservation adapter
    - Depends on: 3.1, 6.3. Blocked on CR-RES-1 (`NoShowAppealSubmitted`/`NoShowAppealResolved` events do not exist in PL-007 yet)
    - `infrastructure/adapters/reservation.adapter.ts` mapping to a `NO_SHOW_APPEAL` case event, built and unit-tested against a contract-test double matching the proposed CR-RES-1 shape
    - Files: `.../infrastructure/adapters/reservation.adapter.ts`
    - _Requirements: FR-040, CR-RES-1_
  - [ ] 9.5 [BLOCKED] Implement the Fulfillment adapter
    - Depends on: 3.1, 6.3. Blocked on PL-008 and CR-FUL-1 (no Fulfillment spec exists yet)
    - `infrastructure/adapters/fulfillment.adapter.ts` mapping `IncidentOpened`/`IncidentResolved`/`QuantityDiscrepancyReported` to `INCIDENT`/`QUANTITY_DISCREPANCY` case events, built and unit-tested against a contract-test double matching the design's proposed shape; `severity` is populated only when the double supplies it
    - Files: `.../infrastructure/adapters/fulfillment.adapter.ts`
    - _Requirements: FR-040, FR-043, OD-02, CR-FUL-1_
  - [ ] 9.6 [REQUIRED] Register delivered adapters in the consumer registry and bind exchange subscriptions only for existing event types
    - Depends on: 9.1, 6.3
    - Wire `organization.adapter.ts`'s delivered half (task 9.1) into `consumer-registry.ts` with a real RabbitMQ binding; leave every BLOCKED adapter registered for unit tests only, with no real binding, so there is no silently-failing subscription to an event that is never published
    - Files: `.../infrastructure/consumers/consumer-registry.ts`
    - _Requirements: EVT-001, EVT-003_

- [ ] 10. Application layer: search, list, dashboard, Backfill
  - [ ] 10.1 [REQUIRED] Implement audit search
    - Depends on: 6.1, 3.3, 7.1
    - `application/search-audit.ts`: validates the `AuditSearchFilter` with Zod, calls the repository, returns results with per-source Freshness, sets `Cache-Control: no-store`, and calls the audit writer (task 6.4) to record `AUDIT_SEARCHED` with filter names and result count only
    - Files: `apps/services/impact-service/src/modules/admin-read-models/application/search-audit.ts`
    - _Requirements: FR-054, FR-055, FR-056, FR-059, SEC-006_
  - [ ] 10.2 [REQUIRED] Implement case and restriction listing and single-case read
    - Depends on: 6.1, 7.1
    - `application/list-cases.ts`, `application/list-restrictions.ts`: filtered, paginated reads with Freshness; single-case read returns the stored `CaseViewRow` plus a flag telling the console to fetch the live owner record (the actual live fetch is a frontend concern, task 12.x)
    - Files: `.../application/{list-cases,list-restrictions}.ts`
    - _Requirements: FR-044, FR-047, FR-091, FR-092_
  - [ ] 10.3 [REQUIRED] Implement the dashboard summary
    - Depends on: 6.1, 7.1
    - `application/dashboard-summary.ts` per the design's `DashboardSummary` shape; `ageBucketsConfigured` is `false` and `ageBuckets` is absent when `ADMIN_CASE_AGE_BUCKETS_MINUTES` is unset; the stale-freshness notice flag is computed the same way for `ADMIN_STALE_FRESHNESS_THRESHOLD_SECONDS`
    - Files: `.../application/dashboard-summary.ts`
    - _Requirements: FR-070, FR-071, FR-072, FR-073, FR-076_
  - [ ]* 10.4 [OPTIONAL] Write property test for the dashboard partition
    - Depends on: 10.3
    - **Property 7: Dashboard counts partition the case set**
    - **Validates: Requirements FR-070**
  - [ ] 10.5 [BLOCKED] Implement Backfill
    - Depends on: 6.1, 6.2. Blocked on CR-ALL-1 (no service yet exposes `/internal/v1/audit-events`); development proceeds against an in-memory `AuditBulkClient` double
    - `application/backfill.ts` and `infrastructure/clients/audit-bulk.client.ts`: pages the owner's bulk route with a Service_Token of scope `audit:read-bulk`, inserts missing rows via the ingestion path (task 6.1/6.3), records the run in `admin_backfill_run` keyed by `(sourceService, idempotencyKey)`, and returns `read`/`inserted`/`skipped` counts; rejects with `IDEMPOTENCY_KEY_REQUIRED`/`IDEMPOTENCY_KEY_REUSED`/`SOURCE_NOT_AVAILABLE` as specified
    - Files: `.../application/backfill.ts`, `.../infrastructure/clients/audit-bulk.client.ts`
    - _Requirements: FR-058, FS-006 to FS-008, CR-ALL-1_
  - [ ]* 10.6 [OPTIONAL] Write property test for Backfill idempotency
    - Depends on: 10.5
    - **Property 6: Backfill is idempotent**
    - **Validates: Requirements FR-058, NFR-006**

- [ ] 11. Presentation: routers, OpenAPI, wiring
  - [ ] 11.1 [REQUIRED] Implement the routers and error factories
    - Depends on: 10.1, 10.2, 10.3, 10.5, 7.1
    - `presentation/routes/{audit,cases,restrictions,dashboard,backfill}.router.ts`, `presentation/errors.ts` (`upstreamUnavailable`, `sourceNotAvailable`, `idempotencyKeyRequired`, `idempotencyKeyReused`, `policyNotConfigured`), `presentation/schemas/*.ts` (Zod request schemas)
    - Every router response sets `Cache-Control: no-store`
    - Files: `apps/services/impact-service/src/modules/admin-read-models/presentation/**`
    - _Requirements: API-001 to API-006, SEC-006_
  - [ ] 11.2 [REQUIRED] Wire the module into `app.ts` and the OpenAPI document
    - Depends on: 11.1
    - Mount the routers under `/api/v1/audit` and `/api/v1/admin` inside `apps/services/impact-service/src/app.ts`, alongside whatever PL-010 mounts, with no route overlap
    - Extend `apps/services/impact-service/openapi.yaml` with the `admin` and `audit` tags and every route of the inventory
    - Files: `apps/services/impact-service/src/app.ts`, `apps/services/impact-service/openapi.yaml`
    - Tests: contract tests validating every route's runtime response against the OpenAPI schema
    - _Requirements: API-001, API-005, API-006, AC-022_
  - [ ] 11.3 [PO-APPROVAL] Record the Gateway change request fixture
    - Depends on: 11.2. Needs CR-GW-1. Does not edit `apps/api-gateway` files
    - A test fixture of the Gateway route-policy entries for `/api/v1/audit` and `/api/v1/admin` (Platform_Admin only) and the `sensitive` rate-limit class addition that PL-011 requires; applying the entries to `apps/api-gateway` is a separate PL-002 task, started only after approval
    - Files: `apps/services/impact-service/tests/contract/gateway-route-policy.fixture.ts`
    - _Requirements: API-007, CR-GW-1_

- [ ] 12. Admin Console screens
  - [ ] 12.1 [REQUIRED] Implement verification, organization status and account screens
    - Depends on: 2.2, 2.4
    - Screens call PL-003 routes only (verification queue, start-review/approve/reject, suspend/reactivate, account disable/enable), each gated by the `ActionFlow` confirm-reason-submit sequence, with document/`private-contacts` access rendered in-view only and never cached (FR-015)
    - Files: `libs/frontend/features/admin/src/lib/screens/{verification,organizations,accounts}/**`
    - _Requirements: FR-010 to FR-016_
  - [ ] 12.2 [BLOCKED] Implement member administration screens
    - Depends on: 12.1. Blocked on CR-ORG-1 and CR-ORG-2; while they are undelivered, the screen renders the `FEATURE_NOT_AVAILABLE` state per `OwnerRoute.delivered = false` and sends no request
    - Files: `libs/frontend/features/admin/src/lib/screens/members/**`
    - _Requirements: FR-020 to FR-024_
  - [ ] 12.3 [REQUIRED] Implement donation, reservation and fulfillment monitors
    - Depends on: 2.2, 2.4
    - Donation and reservation monitors call delivered PL-004/PL-007 routes now; the fulfillment monitor is built against the CR-FUL-1 contract double and marked `delivered: false` until PL-008 ships (task is REQUIRED for the donation/reservation half, the fulfillment half tracks CR-FUL-1's delivery state through the registry, not a separate blocked task)
    - Quantity fields are rendered as separate values per FR-034, never summed
    - Files: `libs/frontend/features/admin/src/lib/screens/monitors/**`
    - _Requirements: FR-030 to FR-035_
  - [ ] 12.4 [BLOCKED] Implement the case list and case detail screens
    - Depends on: 11.2, 2.4. Blocked on task 1.1's OD-01 outcome; if Mode B applies, this screen is replaced per task 1.1's note
    - Case list calls `GET /api/v1/admin/cases`; case detail fetches the live owner record through the appropriate owner route from the registry and shows a "read model behind" notice when the live status differs from the Case_View (FR-045)
    - Resolve actions (incident, discrepancy, appeal) call the owner's resolve route only; the screen never writes to the Case_View directly
    - Files: `libs/frontend/features/admin/src/lib/screens/cases/**`
    - _Requirements: FR-040, FR-044 to FR-048_
  - [ ] 12.5 [BLOCKED] Implement the audit search screen
    - Depends on: 11.2, 2.4. Blocked on task 1.1's OD-01 outcome; if Mode B applies, this screen is replaced by task 12.6
    - Calls `GET /api/v1/audit/events` with the full filter set, shows per-source Freshness and a derived-data notice, never caches a result
    - Files: `libs/frontend/features/admin/src/lib/screens/audit/**`
    - _Requirements: FR-054 to FR-059_
  - [ ] 12.6 [REQUIRED] Implement the Mode B per-service audit fallback screen
    - Depends on: 2.4
    - A source-service selector that calls each delivered owner's own Platform_Admin audit route (PL-003 `GET /api/v1/organizations/{id}/audit-events`, others as delivered) one service at a time; always built, regardless of the OD-01 outcome, so a demo has at least one audit view even if D9 is rejected or delayed
    - Files: `libs/frontend/features/admin/src/lib/screens/audit-fallback/**`
    - _Requirements: A-02_
  - [ ] 12.7 [BLOCKED] Implement the restriction register and dashboard screens
    - Depends on: 11.2, 2.4. Blocked on task 1.1's OD-01 outcome
    - Restriction register calls `GET /api/v1/admin/restrictions`; dashboard calls `GET /api/v1/admin/dashboard/summary` and the PL-010 impact route for the impact tile, showing `configured: false` states without inventing a number
    - Files: `libs/frontend/features/admin/src/lib/screens/{restrictions,dashboard}/**`
    - _Requirements: FR-070 to FR-076, FR-090 to FR-094_
  - [ ] 12.8 [REQUIRED] Implement the policy registry screen
    - Depends on: 2.2, 2.4
    - Lists each policy domain, its Owning_Service, owner read/change routes and `configured`/`not configured` state, with no value stored in this library
    - Files: `libs/frontend/features/admin/src/lib/screens/policy-registry/**`
    - _Requirements: FR-080 to FR-084_

- [ ] 13. Checkpoint: console and read-model integration
  - Ensure all tests pass, ask the user if questions arise. Run format, lint, strict typecheck, unit and component tests for the admin library, and the service tests for `impact-service`. Report actual output and list every task still BLOCKED or waiting for a Product Owner decision.

- [ ] 14. Cross-cutting mandatory suites and hardening
  - [ ] 14.1 [REQUIRED] Write the privacy suite
    - Depends on: 11.2, 12.1, 12.3, 12.6, 12.8
    - Assert, across every PL-011 response, log fixture, stored row and emitted event: no exact address, exact coordinate, private contact, route detail, OTP, Invitation_Code or signed URL (`findPrivateData` over every response fixture); `Cache-Control: no-store` on every `/api/v1/audit` and `/api/v1/admin` response; `AUDIT_SEARCHED` is written on every search; no consent record is required or fabricated because this module discloses no address
    - Files: `apps/services/impact-service/tests/privacy/*.test.ts`, a Playwright test asserting no rendered admin screen contains an address-shaped or contact-shaped string
    - _Requirements: PRV-001 to PRV-007, AC-015, AC-016, AC-021_
  - [ ] 14.2 [REQUIRED] Write the messaging suite
    - Depends on: 6.3, 9.6
    - Correlation ID from a consumed message header appears in this module's logs and in `AuditEventRecorded` it emits; a replayed event creates no duplicate row; a schema-invalid or guard-failing message reaches the dead-letter queue
    - Files: `apps/services/impact-service/tests/messaging/*.test.ts`
    - _Requirements: EVT-004, EVT-005, AC-024_
  - [ ] 14.3 [REQUIRED] Write the lifecycle suite
    - Depends on: 9.1, 10.2
    - Invalid actor/role calls every route with a stable `FORBIDDEN`/`UNAUTHENTICATED`; a resolved incident's Case_View changes only after the owner's event is consumed, never from the console's own request
    - Files: `apps/services/impact-service/tests/lifecycle/*.test.ts`
    - _Requirements: AC-001 to AC-004, AC-013_
  - [ ] 14.4 [REQUIRED] Write contract and OpenAPI validation tests
    - Depends on: 11.2
    - Every route of `openapi.yaml` validated in contract tests; every consumed and emitted event validated against its JSON Schema, including the canonical `AuditEventRecorded.v1.schema.json`
    - Files: `apps/services/impact-service/tests/contract/*.test.ts`
    - _Requirements: API-005, EVT-004, AC-022_
  - [ ] 14.5 [REQUIRED] Write database role and migration validation tests
    - Depends on: 4.2
    - Confirm `impact_rt` cannot UPDATE/DELETE `admin_audit_event`, cannot run DDL and cannot read another service's schema; confirm `impact_mig` is DDL-only on schema `impact`
    - Files: `apps/services/impact-service/tests/database/*.test.ts`
    - _Requirements: SEC-004, AC-007_
  - [ ] 14.6 [REQUIRED] Confirm no cloud resource, no secret and no impersonation path
    - Depends on: 11.2, 12.8
    - Reuse the workspace's existing secret-scan guard (`apps/frontend/e2e/guard`) pattern against this spec's new files; grep the admin library and the module for any actor/user-switch parameter accepted from a request body
    - Files: none created; verification only, reporting actual command output
    - _Requirements: `tech.md`, `security.md`, AC-026_

- [ ] 15. Final checkpoint: completion gate
  - Ensure all tests pass, ask the user if questions arise. Run format, lint, strict typecheck, unit, integration, contract, privacy, messaging and lifecycle suites, OpenAPI and event contract validation, migration validation, and the Nx build for `impact-service` and the `admin` frontend library. Report the actual output. Do not merge with failing privacy or lifecycle tests. List every BLOCKED task and its blocking dependency, and the OD-01 (D9) outcome, in the final report.

## Completion criteria

PL-011 is complete only when all of the following hold. This file marks no task complete. The implementing agent marks tasks as work lands.

1. Every REQUIRED task is done and its tests pass with output reported (never assumed).
2. Every acceptance criterion AC-001 to AC-026 maps to at least one passing test.
3. Every PO-APPROVAL task has a recorded Product Owner decision (OD-01 first of all), or the dependent screen/endpoint demonstrably shows `FEATURE_NOT_AVAILABLE`/`configured: false`/`POLICY_NOT_CONFIGURED`, and the open decision is listed in the final report.
4. Every BLOCKED task either is unblocked and done, or is listed in the final report with its blocking change request or dependency spec.
5. The mandatory suites (privacy, contract, messaging, lifecycle, database roles) pass.
6. No cloud resource was provisioned, no real secret is in git, no impersonation code path exists, and no undecided value from `business-rules.md` was invented.
7. No ownership was duplicated: PL-011 created no write route and no status machine for any aggregate listed in the "Ownership boundary" table of `requirements.md`.
8. Optional tasks left undone are listed in the final report.

## Notes

- Tasks marked `*` are optional. Property tests use `fast-check` (existing workspace dependency), at least 100 iterations, and a tag comment of the form `// Feature: pl-011-admin-audit-incidents, Property N: <title>`.
- Mandatory suites required by `testing.md` are REQUIRED even though they are tests.
- This spec adds no new third-party backend dependency. Any new frontend table/chart component library needs approval under OD-19 before it is installed; no task in this plan installs one.
- Gateway changes belong to PL-002 and happen only through the approved CR-GW-1 change request (task 11.3).
- Owner-side change requests (CR-ORG-1 to CR-FUL-1, CR-ALL-1, CR-CON-1, CR-FE-1) are proposals this spec records; they are implemented, if approved, as tasks in their own owning specs, not in this plan.
- Reference documents: `docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md` for headers, pagination and error codes; ADR-0002, ADR-0003, ADR-0005 and ADR-0007 (all Proposed); `architecture.md`'s service ownership matrix.

## Acceptance criteria traceability

| Criterion | Verified by |
|---|---|
| AC-001, AC-002 | 7.1, 7.2, 14.3 |
| AC-003 | 7.1 |
| AC-004 | 6.4, 14.3 |
| AC-005 | 6.1, 6.5, 14.2 |
| AC-006 | 6.2, 6.6, 14.1 |
| AC-007 | 4.2, 14.5 |
| AC-008 | 3.6, 10.1 |
| AC-009 | 10.1 |
| AC-010 | 10.5, 10.6 |
| AC-011 | 3.5, 9.1 to 9.5 |
| AC-012 | 12.4 |
| AC-013 | 12.4, 14.3 |
| AC-014 | 2.2, 12.1 |
| AC-015 | 14.1 |
| AC-016 | 14.1 |
| AC-017 | 10.3, 10.4 |
| AC-018 | 10.3 |
| AC-019 | 12.8 |
| AC-020 | 3.5, 10.2 |
| AC-021 | 11.1, 14.1 |
| AC-022 | 11.2, 14.4 |
| AC-023 | 11.3 |
| AC-024 | 14.2 |
| AC-025 | 2.2, 12.2 |
| AC-026 | 14.6 |

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "2.1", "3.1", "3.2", "3.3", "4.1", "6.2"] },
    { "id": 1, "tasks": ["2.2", "2.4", "3.4", "3.5", "3.6", "4.2"] },
    { "id": 2, "tasks": ["2.3", "4.3", "6.1"] },
    { "id": 3, "tasks": ["5"] },
    { "id": 4, "tasks": ["6.3", "6.4", "7.1"] },
    { "id": 5, "tasks": ["6.5", "6.6", "7.2", "7.3"] },
    { "id": 6, "tasks": ["8"] },
    { "id": 7, "tasks": ["9.1", "9.3", "9.4", "9.5", "10.1", "10.2", "10.3", "10.5"] },
    { "id": 8, "tasks": ["9.2", "9.6", "10.4", "10.6"] },
    { "id": 9, "tasks": ["11.1"] },
    { "id": 10, "tasks": ["11.2"] },
    { "id": 11, "tasks": ["11.3", "12.1", "12.3", "12.6", "12.8"] },
    { "id": 12, "tasks": ["12.2", "12.4", "12.5", "12.7"] },
    { "id": 13, "tasks": ["13"] },
    { "id": 14, "tasks": ["14.1", "14.2", "14.3", "14.4", "14.5", "14.6"] },
    { "id": 15, "tasks": ["15"] }
  ]
}
```
