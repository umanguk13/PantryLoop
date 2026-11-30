# Implementation Plan: PL-009 Notification and Activity

## Overview

Status: Proposed, waiting for Product Owner approval of `requirements.md`, `design.md` and this file, and specifically of the open decisions OD-01 to OD-11 in `requirements.md`. No task is complete. Implementation language is TypeScript (Node 24, Express, Zod, Prisma), matching `apps/services/notification-service` and the design, so no language selection is needed.

The plan extends the PL-000 `notification-service` skeleton (health, readiness, metrics, correlation, error envelope, baseline `outbox`, `inbox` and `audit_event`) without changing accepted PL-000 decisions. It uses PL-002 pieces (user-token middleware, route policy) that are not finished yet. Tasks that need them are marked BLOCKED and use the existing in-memory test doubles for development until the real PL-002 pieces land. It also consumes event schemas owned by `pl-003`, `pl-004`, `pl-006` and `pl-007`, each itself Proposed/DRAFT; tasks that need a specific event schema are marked BLOCKED on that spec's own event-schema task where the schema does not exist yet.

Convert the feature design into a series of prompts for a code-generation LLM that will implement each step with incremental progress. Each task builds on earlier tasks, and phase 10 wires everything into `src/app.ts` so no code is left orphaned. This spec does not create PL-015, install a new package, implement an `EMAIL`/`WHATSAPP`/`PUSH`/`SMS` channel, run a migration against a real environment or provision a cloud resource. All database work runs against the local Docker Compose PostgreSQL container.

### Task type legend

Every sub-task starts with one of these tags. A task has exactly one primary tag. A task may also name a gate.

- **REQUIRED**: must be done for PL-009 to be complete. Includes every test that `testing.md` makes mandatory (domain, database, concurrency, contract, privacy, messaging, lifecycle).
- **OPTIONAL**: marked with `*` after the checkbox. Property-based tests and extra examples that add confidence but do not gate completion. These must not be skipped silently. A skipped optional task is recorded in the checkpoint report.
- **BLOCKED**: cannot be finished until a named dependency exists (another spec's task, an unpublished event schema, or an Accepted ADR). Work that does not need the dependency may proceed with a test double or a fixture schema, and the task names which part is blocked.
- **PO-APPROVAL**: needs an explicit Product Owner decision before the work starts (new dependency, new contract, policy value, LOCKED-decision change). The task names the OD identifier.

Gates use the identifiers of `requirements.md` (for example `OD-01`). A gate on a policy value never means "invent a default". The code fails closed with `POLICY_NOT_CONFIGURED` until the Product Owner supplies the value.

## Tasks

- [ ] 1. Configuration, policy port and error factories
  - [ ] 1.1 [REQUIRED] Extend service configuration and add the policy port
    - Depends on: none
    - Extend `src/config/config.ts` with technical settings: JWKS URL, issuer, audience (same variables as other services), pagination bounds, consumer retry/backoff values. Technical values are validated at startup and the service refuses to start on invalid values (NFR-010)
    - Create `src/modules/notification/infrastructure/policy/policy-config.ts` exposing `NotificationPolicyConfig` from the design, where `defaultChannelEnabled` and `fallbackLocale` are optional and have no default (OD-03, OD-04). Only `listDefaultLimit`, `listMaxLimit`, `consumerMaxRetries` and `consumerBackoffMs` may carry engineering defaults (A-09)
    - Add placeholders only to `.env.example`. Add any new variable name to the logger redaction list in `libs/backend/common/src/redaction.ts` only if not already matched
    - Files: `apps/services/notification-service/src/config/config.ts`, `.../infrastructure/policy/policy-config.ts`, `.env.example`
    - Tests: unit tests for startup validation (invalid technical value refuses start, unset policy value starts), and a test that `.env.example` holds no value for any policy variable
    - Acceptance: AC-015 groundwork, NFR-010
    - _Requirements: NFR-010, A-09, FR-042, FR-023_
  - [ ] 1.2 [REQUIRED] Add PL-009 error factories
    - Depends on: none
    - Create `src/modules/notification/presentation/errors.ts` with `policyNotConfigured`, `templateValidationFailed`, `deepLinkRejected`, built on `AppError` from `libs/backend/common`, with the exact codes and HTTP statuses of the failure-scenario table
    - Files: `.../presentation/errors.ts`
    - Tests: one unit test per factory asserting code, status and a body with no stack trace or submitted value
    - Acceptance: every stable code of the failure-scenario table that maps to an HTTP response is produced by exactly one factory
    - _Requirements: API-003, FS-005, FS-006, FS-007, FS-008_

- [ ] 2. Domain layer (pure, no framework or ORM imports)
  - [ ] 2.1 [REQUIRED] Implement the notification-type catalog and role targeting
    - Depends on: none
    - Create `domain/notification-type-catalog.ts` with one `NotificationTypeDefinition` entry per Notification_Type in the requirements' event consumption inventory (category, Role_Target per assumption A-04, Deep_Link pattern, allowed Placeholder_Fields). Create `domain/role-target.ts` with `isRoleTargeted`
    - Files: `apps/services/notification-service/src/modules/notification/domain/{notification-type-catalog,role-target}.ts`
    - Acceptance: AC-005
    - _Requirements: FR-007, A-04_
  - [ ] 2.2 [REQUIRED] Implement preference resolution
    - Depends on: none
    - Create `domain/preference-resolution.ts` with `resolveChannelEnabled`, taking configured defaults as an argument (never read from environment inside the domain function)
    - Files: `.../domain/preference-resolution.ts`
    - _Requirements: FR-041, FR-042, FR-044_
  - [ ] 2.3 [REQUIRED] Implement template rendering and deep-link construction
    - Depends on: 2.1
    - Create `domain/template-rendering.ts` (`renderTemplate`) and `domain/deep-link.ts` (`buildDeepLink`, rejecting a placeholder outside the allow-list or a free-text value in a path segment)
    - Files: `.../domain/{template-rendering,deep-link}.ts`
    - _Requirements: FR-020, FR-022, FR-024_
  - [ ] 2.4 [REQUIRED] Implement template validation combining allow-list and private-data-guard checks
    - Depends on: 2.1, 2.3
    - Create `domain/validate-template.ts` (`validateTemplate`), importing `findPrivateData` from `libs/contracts/src/private-data-guard.ts` and running it over a rendered example built from placeholder-shaped dummy values, plus the allow-list check from FR-021
    - Files: `.../domain/validate-template.ts`
    - _Requirements: FR-021, FR-024, PRV-002_
  - [ ] 2.5 [REQUIRED] Write domain unit tests
    - Depends on: 2.1, 2.2, 2.3, 2.4
    - Every Notification_Type against every Platform_Role; every preference-resolution input combination; rendering known-value pairs; deep-link construction with valid and forbidden placeholder maps; template validation catching a forbidden-field fixture
    - Files: `apps/services/notification-service/tests/domain/*.test.ts`
    - Acceptance: coverage of every row of the notification-type catalog
    - _Requirements: FR-007, FR-021, FR-024, NFR-002_
  - [ ]* 2.6 [OPTIONAL] Write property tests for role targeting and preference suppression
    - Depends on: 2.1, 2.2
    - **Property 2: Role targeting is exactly the declared set**
    - **Property 3: Preference suppression creates no Notification**
    - **Validates: Requirements FR-004, FR-006, FR-007**
  - [ ]* 2.7 [OPTIONAL] Write property tests for template rendering and deep links
    - Depends on: 2.3, 2.4
    - **Property 4: Template rendering is deterministic and allow-list-bound**
    - **Property 5: Deep links never carry a forbidden field**
    - **Validates: Requirements FR-020, FR-021, FR-022, FR-024, PRV-001, PRV-002**
  - [ ]* 2.8 [OPTIONAL] Write property test for stored-content privacy
    - Depends on: 2.4
    - **Property 9: Stored content never carries private data**
    - **Validates: Requirements PRV-001, PRV-002**

- [ ] 3. Database schema, migration and roles
  - [ ] 3.1 [REQUIRED] Add the Prisma schema delta
    - Depends on: none
    - Extend `prisma/schema.prisma` (schema `notification`) with `Template`, `Preference`, `Notification`, `DeliveryAttempt` from the design's "Prisma schema additions". Keep the PL-000 `Outbox`, `Inbox` and `AuditEvent` unchanged
    - Files: `apps/services/notification-service/prisma/schema.prisma`
    - Acceptance: `prisma validate` passes
    - _Requirements: DO-001, FR-020, FR-040, FR-050_
  - [ ] 3.2 [REQUIRED] Author the migration
    - Depends on: 3.1
    - Create one reviewed migration under `prisma/migrations/` with the generated DDL plus hand-written indexes for `(userId, organizationId, createdAt)` and `(userId, organizationId, category, readState)` on `notification`, and a unique constraint on `(notificationType, locale, version)` on `template`
    - Run only against the local Compose container, with `notification_mig`
    - Files: `apps/services/notification-service/prisma/migrations/<timestamp>_notification_domain/migration.sql`
    - Acceptance: migration applies cleanly on an empty schema and on top of the baseline
    - _Requirements: DO-002_
  - [ ] 3.3 [REQUIRED] Write database integration tests against the real PostgreSQL container
    - Depends on: 3.2
    - `notification_rt` cannot run DDL, cannot read another service's schema, cannot UPDATE or DELETE `audit_event`. `notification_mig` cannot read another service's schema. Concurrent Inbox inserts for the same `(eventId, consumer)`: exactly one succeeds
    - Files: `apps/services/notification-service/tests/integration/database-roles.test.ts`
    - Acceptance: AC-019
    - _Requirements: SEC-006, SEC-007, `testing.md` Database tests_

- [ ] 4. Infrastructure: persistence, channels, audit, outbox
  - [ ] 4.1 [BLOCKED] Implement the database client and unit of work
    - Depends on: 3.1. Blocked on PL-002's `AuthProvider` only for the authenticated-route tasks later; this task itself is not blocked
    - Create `infrastructure/prisma/client.ts` and `infrastructure/prisma/unit-of-work.ts`, reusing the PL-000 transaction wrapper pattern, using the runtime role connection only
    - Files: `.../infrastructure/prisma/{client,unit-of-work}.ts`
    - _Requirements: DO-002, NFR-006_
  - [ ] 4.2 [REQUIRED] Implement Notification, Preference, Template and DeliveryAttempt repositories
    - Depends on: 4.1
    - One repository per model in `infrastructure/prisma/*.repository.ts`. Every Notification and Preference method takes the caller's own `(userId, organizationId)` as a mandatory filter; no method fetches a Notification by id alone on a user-initiated path (mirrors the tenant-scope pattern of `pl-003`)
    - Files: `.../infrastructure/prisma/*.repository.ts`
    - _Requirements: SEC-003, SEC-004, FR-031_
  - [ ] 4.3 [REQUIRED] Implement the ChannelSender port, registry and InAppChannelSender
    - Depends on: 4.1
    - Create `infrastructure/channels/channel-sender.ts` (`ChannelSender` interface, `ChannelSenderRegistry` type), `infrastructure/channels/in-app-channel-sender.ts` and `infrastructure/channels/not-implemented-channel-sender.ts`. Build the registry with `IN_APP` mapped to `InAppChannelSender` and `EMAIL`/`WHATSAPP`/`PUSH`/`SMS` mapped to `NotImplementedChannelSender` instances
    - Files: `.../infrastructure/channels/*.ts`
    - _Requirements: FR-044, FR-050, FR-051, FR-052_
  - [ ] 4.4 [REQUIRED] Implement the audit writer and outbox writer for AuditEventRecorded
    - Depends on: 4.1
    - `infrastructure/audit/audit-writer.ts` builds `metadata` from a per-action allowlist (Preference change, Template change, Dead_Letter routing) and emits `AuditEventRecorded` through `infrastructure/outbox/outbox-writer.ts`, which wraps the PL-000 outbox from `libs/backend/common`, validates the payload against its JSON Schema before insert and stamps `correlationId`
    - Files: `.../infrastructure/{audit,outbox}/*.ts`
    - _Requirements: FR-060, FR-061, EVT-001 (pl-000 baseline envelope reused)_
  - [ ]* 4.5 [OPTIONAL] Write repository and channel-sender integration tests
    - Depends on: 4.2, 4.3, 3.3
    - Real PostgreSQL container. A Notification created for one Recipient is invisible to a repository call scoped to a different Recipient; `InAppChannelSender.send` returns `DELIVERED`; `NotImplementedChannelSender.send` returns `NOT_IMPLEMENTED` for each of the four stub channels
    - Files: `apps/services/notification-service/tests/integration/{repositories,channels}.test.ts`
    - _Requirements: SEC-004, FR-050, FR-051_

- [ ] 5. Checkpoint: domain, database and infrastructure
  - Ensure all tests pass, ask the user if questions arise. Run format, lint, strict typecheck and the service tests. Report the actual output and list any skipped optional task.

- [ ] 6. Authentication
  - [ ] 6.1 [BLOCKED] Wire user-token verification and recipient-scope resolution
    - Depends on: 1.2, 4.2. Blocked on PL-002 task 3.2 (`user-token-middleware`) and PL-002 task 2.2 (`AuthProvider`). Development proceeds with the in-memory `TestAuthProvider` test double until the real PL-002 pieces land
    - Create `presentation/middleware/recipient-scope.middleware.ts` that derives the caller's own `(userId, organizationId)` from the validated token and the `X-Active-Organization-Id` header convention (per the integration contract), and `presentation/middleware/require-admin-role.middleware.ts` for organization-level Preference writes
    - Files: `.../presentation/middleware/*.ts`
    - _Requirements: SEC-001, SEC-002, SEC-003_
  - [ ] 6.2 [REQUIRED] Write middleware tests
    - Depends on: 6.1
    - Missing, expired, wrong-role token; non-Admin_Role organization Preference write rejected; recipient scope correctly derived for a user with no active organization
    - Files: `apps/services/notification-service/tests/middleware/*.test.ts`
    - Acceptance: AC-014
    - _Requirements: SEC-001, SEC-002, FS-001, FS-002, FS-004_

- [ ] 7. Event consumers and notification creation
  - [ ] 7.1 [REQUIRED] Implement the shared source-event handler
    - Depends on: 4.2, 4.3, 4.4, 2.1, 2.2, 2.3, 2.4
    - Create `application/handle-source-event.ts`: Inbox check (discard on duplicate), recipient resolution via the per-event `RecipientResolver`, preference check, template lookup with fallback-locale retry, render, persist Notification plus one DeliveryAttempt per configured Channel, write Audit_Event only where the design requires one. Discard with `TEMPLATE_MISSING` DeliveryAttempt when no Template exists in the resolved or fallback Locale
    - Files: `apps/services/notification-service/src/modules/notification/application/handle-source-event.ts`
    - Acceptance: AC-001, AC-002, AC-003, AC-004, AC-020
    - _Requirements: FR-001, FR-002, FR-004, FR-005, FR-006, FR-009, FR-023, FR-050, FR-051_
  - [ ] 7.2 [BLOCKED] Implement the organization-events consumer
    - Depends on: 7.1. Blocked on `pl-003`'s own event-schema task publishing `libs/contracts/events/{OrganizationVerified,OrganizationRejected,OrganizationSuspended,OrganizationReactivated,MembershipChanged}.v1.schema.json`. Development proceeds against a fixture copy of each schema checked into this task's test directory until the real file exists, and the task report names which schemas are still fixtures
    - Create `messaging/consumers/organization-events.consumer.ts` with one `RecipientResolver` per event type, validating the envelope against the schema before calling `handleSourceEvent`, and letting a handler exception propagate to the shared `AmqpConsumer` retry mechanism
    - Files: `apps/services/notification-service/src/messaging/consumers/organization-events.consumer.ts`
    - _Requirements: FR-003, FR-008, FR-053, FR-054_
  - [ ] 7.3 [BLOCKED] Implement the donation-events consumer
    - Depends on: 7.1. Blocked the same way as 7.2 on `pl-004`'s event schemas for `DonationPublished`, `DonationPaused`, `DonationCancelled`, `ReservationRejectedByDonation`
    - Create `messaging/consumers/donation-events.consumer.ts` with one `RecipientResolver` per event type. `DonationPublished`'s resolver notifies only the publishing Donor Organization's own members per assumption A-05/OD-05, not matched NGOs
    - Files: `apps/services/notification-service/src/messaging/consumers/donation-events.consumer.ts`
    - _Requirements: FR-003, FR-004, A-05_
  - [ ] 7.4 [BLOCKED] Implement the reservation-events consumer
    - Depends on: 7.1. Blocked the same way as 7.2 on `pl-007`'s event schemas for `DonationReserved`, `ReservationAccepted`, `ReservationExpired`, `ReservationCancelled`, `PickupDetailsAuthorized`
    - Create `messaging/consumers/reservation-events.consumer.ts` with one `RecipientResolver` per event type. Confirm the `PickupDetailsAuthorized` payload carries no address field before building its Notification_Type's Deep_Link, per ADR-0002
    - Files: `apps/services/notification-service/src/messaging/consumers/reservation-events.consumer.ts`
    - _Requirements: FR-003, FR-004, PRV-001_
  - [ ]* 7.5 [OPTIONAL] Write property tests for event consumption
    - Depends on: 7.1
    - **Property 1: Duplicate event delivery has no additional effect**
    - **Property 10: Missing template produces no partial notification**
    - **Property 11: Channel delivery-attempt accounting is exhaustive and exclusive**
    - **Validates: Requirements FR-001, FR-002, FR-009, FR-023, FR-050, FR-051, FR-052**
  - [ ] 7.6 [REQUIRED] Write messaging integration and concurrency tests
    - Depends on: 7.2, 7.3, 7.4
    - Two concurrent deliveries of the same event create one effect; a deliberately malformed payload per registered event type is dead-lettered without retry; a handler exception is retried with bounded backoff and dead-lettered after the configured limit
    - Files: `apps/services/notification-service/tests/integration/messaging.test.ts`
    - Acceptance: AC-002, AC-003, AC-013
    - _Requirements: FR-003, FR-008, FR-053, FR-054, `testing.md` Messaging tests_

- [ ] 8. Checkpoint: event-driven notification creation
  - Ensure all tests pass, ask the user if questions arise. Run format, lint, strict typecheck and the service tests, report actual output, and list every task still BLOCKED on an upstream event schema.

- [ ] 9. Public API: activity, notifications, preferences
  - [ ] 9.1 [REQUIRED] Implement activity feed and notification listing
    - Depends on: 6.1, 4.2
    - Create `application/list-activity.ts`, `application/list-notifications.ts`, `application/get-notification.ts` and `presentation/routes/{activity,notifications}.router.ts` with Zod schemas, cursor pagination per the integration contract's section 18, and recipient-scoped queries only
    - Files: `.../application/{list-activity,list-notifications,get-notification}.ts`, `.../presentation/routes/{activity,notifications}.router.ts`, `.../presentation/schemas/*.schema.ts`
    - Acceptance: AC-006, AC-007
    - _Requirements: FR-030, FR-031, FR-036, SEC-003, SEC-004_
  - [ ]* 9.2 [OPTIONAL] Write property test for recipient isolation
    - Depends on: 9.1
    - **Property 8: Recipient isolation holds for every read**
    - **Validates: Requirements FR-031, SEC-003, SEC-004**
  - [ ] 9.3 [REQUIRED] Implement mark-read, mark-all-read and unread count
    - Depends on: 9.1
    - Create `application/mark-read.ts`, `application/mark-all-read.ts`, `application/get-unread-count.ts` and the corresponding router handlers in `notifications.router.ts`. Mark-read on an already-read Notification succeeds without changing `readAt`
    - Files: `.../application/{mark-read,mark-all-read,get-unread-count}.ts`
    - Acceptance: AC-008, AC-009
    - _Requirements: FR-032, FR-033, FR-034, FR-035, NFR-006_
  - [ ]* 9.4 [OPTIONAL] Write property tests for read-state operations
    - Depends on: 9.3
    - **Property 6: Mark-read is idempotent**
    - **Property 7: Mark-all-read affects exactly the matching unread set**
    - **Validates: Requirements FR-032, FR-033, FR-034, NFR-006**
  - [ ] 9.5 [REQUIRED] Write concurrency test for mark-all-read
    - Depends on: 9.3
    - Two simultaneous mark-all-read requests for the same Recipient and category leave the Read_State set consistent with exactly one logical application
    - Files: `apps/services/notification-service/tests/integration/mark-all-read-concurrency.test.ts`
    - Acceptance: `testing.md` Concurrency tests pattern
    - _Requirements: FR-033, NFR-006_
  - [ ] 9.6 [PO-APPROVAL] Implement preferences
    - Depends on: 6.1, 4.2. Needs OD-02 (final category taxonomy) and OD-03 (default channel enablement). Proceeds on the documented assumption of A-01/A-02; unset defaults return `POLICY_NOT_CONFIGURED`
    - Create `application/manage-preferences.ts` and `presentation/routes/preferences.router.ts` for `GET, PUT /api/v1/preferences/me` and `GET, PUT /api/v1/preferences/organizations/{organizationId}`, enforcing Admin_Role for the organization-level route and writing an Audit_Event on every write
    - Files: `.../application/manage-preferences.ts`, `.../presentation/routes/preferences.router.ts`
    - Acceptance: AC-014, AC-015, AC-018
    - _Requirements: FR-040, FR-041, FR-042, FR-043, FR-044, FR-045, FR-060, FR-061_
  - [ ] 9.7 [REQUIRED] Write unit and integration tests for preferences
    - Depends on: 9.6
    - Non-Admin_Role organization write rejected; user-level and organization-level rows resolve correctly; unset default fails closed
    - Files: `apps/services/notification-service/tests/integration/preferences.test.ts`
    - _Requirements: FR-042, FR-045_
  - [ ] 9.8 [REQUIRED] Implement template management
    - Depends on: 2.4, 4.2
    - Create `application/manage-templates.ts` running `validateTemplate` before activation and writing an Audit_Event on every create/update; no public route is defined for this in PL-009 (administrative seeding only, through a script or a future admin route, named as an open item rather than built as a public endpoint, since no actor for a Template-authoring UI is specified in this document)
    - Files: `.../application/manage-templates.ts`
    - Acceptance: AC-010
    - _Requirements: FR-020, FR-021, FR-022, FR-024, FR-060, FR-061_

- [ ] 10. Wiring, OpenAPI and contract validation
  - [ ] 10.1 [REQUIRED] Wire routers, middleware and consumers into the application
    - Depends on: 9.1, 9.3, 9.6, 9.8, 7.2, 7.3, 7.4
    - Mount `activity.router.ts`, `notifications.router.ts` and `preferences.router.ts` behind `recipient-scope.middleware.ts` in `src/app.ts`. Start the three event consumers in `src/server.ts` alongside the existing health/ready/metrics wiring, following the startup sequence already used by `pl-006-marketplace-matching`'s consumers
    - Files: `apps/services/notification-service/src/{app,server}.ts`
    - _Requirements: API-001, API-002_
  - [ ] 10.2 [REQUIRED] Write and validate `openapi.yaml`
    - Depends on: 10.1
    - Extend `apps/services/notification-service/openapi.yaml` with the full route inventory of the requirements document, the Safe_Error_Envelope and every stable code from the failure-scenario table that maps to an HTTP status
    - Files: `apps/services/notification-service/openapi.yaml`
    - Tests: runtime response of every route validates against the OpenAPI schema
    - _Requirements: API-001, API-004, API-005_
  - [ ] 10.3 [PO-APPROVAL] Propose Gateway route-policy entries
    - Depends on: 10.2. Needs OD-10 (Product Owner / PL-002 change request acceptance)
    - Draft the route-policy entries for `/api/v1/notifications`, `/api/v1/activity` and `/api/v1/preferences` as a change-request document; do not modify PL-002 files directly
    - Files: a note in this spec's directory, for example `.kiro/specs/pl-009-notification-activity/pl-002-change-request.md`
    - _Requirements: OD-10_

- [ ] 11. Cross-cutting mandatory suites and hardening
  - [ ] 11.1 [REQUIRED] Write the privacy suite
    - Depends on: 10.1, 7.1
    - Run `findPrivateData` over every fixture Notification, Template and Deep_Link produced by the consumers and the template-management use case; confirm zero findings; confirm user A cannot read, mark-read or see in unread-count any Notification addressed to user B
    - Files: `apps/services/notification-service/tests/privacy/*.test.ts`
    - Acceptance: AC-011, AC-012
    - _Requirements: PRV-001, PRV-002, PRV-004, PRV-005, `testing.md` Privacy tests_
  - [ ] 11.2 [REQUIRED] Write the audit integration test
    - Depends on: 9.6, 9.8
    - A Preference write and a Template write each produce an `audit_event` row in the same transaction and an `AuditEventRecorded` outbox row with no private data; `notification_rt` cannot UPDATE or DELETE `audit_event`
    - Files: `apps/services/notification-service/tests/integration/audit.test.ts`
    - Acceptance: AC-018, AC-019
    - _Requirements: FR-060, FR-061, SEC-007_
  - [ ] 11.3 [REQUIRED] Write the OpenAPI and event-contract validation suite
    - Depends on: 10.2, 7.2, 7.3, 7.4
    - Confirm every route response matches `openapi.yaml`; confirm every consumer's schema reference resolves to a real file (fixture or real) and that a schema-invalid fixture per event type is dead-lettered
    - Files: `apps/services/notification-service/tests/contract/*.test.ts`
    - _Requirements: API-004, FR-003_

- [ ] 12. Final checkpoint: completion gate
  - Ensure all tests pass, ask the user if questions arise. Run format, lint, strict typecheck, unit, integration, concurrency, contract, privacy and messaging suites, OpenAPI and event contract validation, migration validation and the Nx build for `notification-service`. Report the actual output. Do not merge with failing privacy, concurrency or messaging tests. List every task still BLOCKED on an upstream event schema (OD-06) or a Product Owner decision (OD-01, OD-02, OD-03, OD-04, OD-05, OD-10).

## Completion criteria

PL-009 is complete only when all of the following hold. This file marks no task complete. The implementing agent marks tasks as work lands.

1. Every REQUIRED task is done and its tests pass with output reported (never assumed).
2. Every acceptance criterion AC-001 to AC-020 maps to at least one passing test (see the traceability table).
3. Every PO-APPROVAL task has a recorded Product Owner decision, or the dependent endpoint or event handler demonstrably fails closed with `POLICY_NOT_CONFIGURED` and the open decision is listed in the final report.
4. Every BLOCKED task either is unblocked and done, or is listed in the final report with its blocking dependency (an upstream spec's event-schema task, or a PL-002 piece).
5. The mandatory suites (privacy, concurrency, messaging, database roles, contract) pass.
6. No cloud resource was provisioned, no real secret is in git, no `EMAIL`/`WHATSAPP`/`PUSH`/`SMS` provider was integrated, and no undecided value from `business-rules.md` was invented.
7. Optional tasks left undone are listed in the final report.

## Notes

- Tasks marked `*` are optional. Property tests use `fast-check` (already a workspace dependency), at least 100 iterations, and a tag comment of the form `// Feature: pl-009-notification-activity, Property N: <title>`.
- Mandatory suites required by `testing.md` are REQUIRED even though they are tests.
- Tasks 7.2, 7.3 and 7.4 may proceed against fixture copies of event schemas not yet published by their owning spec; the final report names every schema still a fixture, and no such consumer is reported as unconditionally complete until the real schema file is confirmed to match.
- Gateway changes belong to PL-002 and happen only through the change-request document of task 10.3.
- Reference documents: `docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md` for headers, pagination and error codes; `pl-000-foundation/design.md` for the REST ownership and event producer/consumer tables.

## Acceptance criteria traceability

| Criterion | Verified by |
|---|---|
| AC-001 | 7.1, 7.6 |
| AC-002 | 7.1, 7.5, 7.6 |
| AC-003 | 7.2, 7.3, 7.4, 7.6, 11.3 |
| AC-004 | 7.1, 2.6 |
| AC-005 | 2.1, 2.5, 2.6 |
| AC-006 | 9.1, 9.2 |
| AC-007 | 9.1, 9.2 |
| AC-008 | 9.3, 9.4 |
| AC-009 | 9.3, 9.4, 9.5 |
| AC-010 | 2.4, 9.8 |
| AC-011 | 2.3, 2.7, 11.1 |
| AC-012 | 2.4, 2.8, 11.1 |
| AC-013 | 7.6 |
| AC-014 | 6.2, 9.6, 9.7 |
| AC-015 | 1.1, 9.6, 9.7 |
| AC-016 | 4.3, 7.5 |
| AC-017 | 4.3, 7.5 |
| AC-018 | 9.6, 9.8, 11.2 |
| AC-019 | 3.3, 11.2 |
| AC-020 | 7.1, 7.5 |

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2", "2.1", "2.2", "3.1"] },
    { "id": 1, "tasks": ["2.3", "3.2"] },
    { "id": 2, "tasks": ["2.4", "3.3", "4.1"] },
    { "id": 3, "tasks": ["2.5", "2.6", "2.7", "2.8", "4.2", "4.3", "4.4"] },
    { "id": 4, "tasks": ["4.5"] },
    { "id": 5, "tasks": ["5"] },
    { "id": 6, "tasks": ["6.1"] },
    { "id": 7, "tasks": ["6.2", "7.1"] },
    { "id": 8, "tasks": ["7.2", "7.3", "7.4", "7.5"] },
    { "id": 9, "tasks": ["7.6"] },
    { "id": 10, "tasks": ["8"] },
    { "id": 11, "tasks": ["9.1", "9.6", "9.8"] },
    { "id": 12, "tasks": ["9.2", "9.3", "9.7"] },
    { "id": 13, "tasks": ["9.4", "9.5"] },
    { "id": 14, "tasks": ["10.1"] },
    { "id": 15, "tasks": ["10.2"] },
    { "id": 16, "tasks": ["10.3", "11.1", "11.2", "11.3"] },
    { "id": 17, "tasks": ["12"] }
  ]
}
```
