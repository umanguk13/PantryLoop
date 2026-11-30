# Implementation Plan: PL-012 Cross-Service Integration and Reliability

## Overview

Status: Proposed, waiting for Product Owner approval of `requirements.md`, `design.md` and this file, and specifically of OD-01 (Findings register resolutions), OD-02 (engineering values) and OD-19 (the `libs/backend/common` Inbox/Outbox signature change). Implementation language is TypeScript (Node 24), matching every existing Node workspace project; the new library `libs/backend/integration` and the modified `libs/backend/common` files follow the same stack, so no language selection is needed.

This plan builds the canonical Integration_Catalog, regenerates the RabbitMQ topology from it, fixes the Inbox/Outbox atomicity gap in `libs/backend/common` (F-07), and implements the saga models, reconciliation runner and DLQ replay tool as a new shared library. It also updates the Internal_API scope register and the OpenAPI shared-components file. It does **not** implement any domain service's business logic: where a task would otherwise require a domain service's Prisma schema, repository or route handler (for example, actually wiring Reservation's reserve use case to the new `InternalApiClient`), the task is marked `BLOCKED` on that service's own spec, because `architecture.md` and `structure.md` make each service's implementation the responsibility of its own spec, not this one. PL-012 ships the contract and the shared mechanism; each domain spec's own tasks.md adopts it.

No task in this plan installs a new runtime dependency beyond what is already in the workspace (`amqplib`, `ajv`, `yaml`, `zod`, `fast-check`, `prisma` — NFR-007), runs a migration against anything but the local Docker Compose containers, or provisions a cloud resource. This spec does not create or reference any PL-015 artifact.

### Task type legend

- **REQUIRED**: must be done for PL-012 to be complete, including every test `testing.md` makes mandatory for this spec's scope (messaging, contract, concurrency re-verification).
- **OPTIONAL**: marked `*`. Property-based tests that add confidence but do not gate completion. A skipped optional task is recorded in the final report.
- **BLOCKED**: cannot be finished until a named domain spec delivers the dependency (a real, non-stub service implementation to integrate against, or a Product Owner decision this plan cannot make itself).
- **PO-APPROVAL**: needs an explicit Product Owner decision (OD identifier) before the work starts.

## Tasks

- [ ] 1. Integration_Catalog data model and validator
  - [ ] 1.1 [REQUIRED] Define the catalog JSON Schema and TypeScript types
    - Depends on: none
    - Create `libs/contracts/events/catalog.schema.json` (strict, `additionalProperties: false`) and `libs/contracts/src/catalog-types.ts` exporting the `Catalog`, `CatalogEntry`, `InternalApiEntry` and `FindingStatus` interfaces from the design's "The Integration_Catalog" section
    - Files: `libs/contracts/events/catalog.schema.json`, `libs/contracts/src/catalog-types.ts`
    - _Requirements: FR-001, FR-006, FR-007_
  - [ ] 1.2 [REQUIRED] Author `catalog.json` with the canonical event table
    - Depends on: 1.1
    - Encode the full "Catalog content: the canonical event list" table from the design as `libs/contracts/events/catalog.json`: every row's `eventType`, `producer`, `aggregateType`, `orderingCategory`, `consumers`, `expectedUnroutable` and `findingIds`. Set `schemaVersion: 1` and the `schemaPath`/`fixturePath` conventions for every entry, including the ones whose schema file does not exist yet (task 2 creates those; this task only references the paths)
    - Files: `libs/contracts/events/catalog.json`
    - _Requirements: FR-001 to FR-008, EVT-001 to EVT-006_
  - [ ] 1.3 [REQUIRED] Author the Internal_API register and the Findings register entries
    - Depends on: 1.1
    - Encode the "Internal API register and timeouts" table (every `InternalApiEntry`) and the Findings register's `FindingStatus[]` (every finding id from `requirements.md`, status `OPEN`, `changeRequestIds` from the design's resolution column) into `catalog.json`'s `internalApis` and `findings` arrays
    - Files: `libs/contracts/events/catalog.json`
    - _Requirements: FR-013, FR-060, FR-061_
  - [ ] 1.4 [REQUIRED] Implement the catalog loader and validator
    - Depends on: 1.1, 1.2, 1.3
    - Create `libs/backend/integration/src/catalog-loader.ts` (parse and type-check `catalog.json` against the JSON Schema) and `libs/backend/integration/src/catalog-validator.ts` implementing Property 1: one producer per event, schema/fixture path existence, consumer-set equality against generated bindings (stub the binding comparison until task 2 exists; call the real generator once task 2 lands), Finding cross-reference
    - Files: `libs/backend/integration/src/{catalog-loader,catalog-validator}.ts`
    - _Requirements: FR-001, FR-002, FR-004, FR-005, FR-014, FR-027_
  - [ ]* 1.5 [OPTIONAL] Write property test for catalog validation
    - Depends on: 1.4
    - **Property 1: Catalog validation accepts only a fully-resolved catalog**
    - **Validates: Requirements FR-001, FR-002, FR-004, FR-005, FR-014, FR-027, AC-001**

- [ ] 2. Topology generation
  - [ ] 2.1 [REQUIRED] Implement the pure topology generator
    - Depends on: 1.4
    - Create `libs/backend/integration/src/topology-generator.ts`: pure function `generateTopology(catalog: Catalog): RabbitMqDefinitions` producing the exchange, per-consumer queue, DLQ, binding, alternate-exchange and unroutable-queue structures from "Topology generation" in the design
    - Files: `libs/backend/integration/src/topology-generator.ts`
    - _Requirements: FR-020 to FR-024_
  - [ ] 2.2 [REQUIRED] Rewrite `generate-definitions.mjs` to consume the catalog
    - Depends on: 2.1, 1.2
    - Replace the inline `EVENTS` map in `tools/scripts/rabbitmq/generate-definitions.mjs` with a call into `topology-generator.ts` (via a small Node/TS interop shim if needed, matching the existing script's module style), applying the resolved catalog (Matching's four removed bindings per F-04, the added bindings per F-11's table). Keep the `--check` flag's existing semantics (compare generated output to the committed file, exit non-zero on mismatch)
    - Files: `tools/scripts/rabbitmq/generate-definitions.mjs`
    - _Requirements: FR-020, AC-002_
  - [ ] 2.3 [REQUIRED] Regenerate and commit `infrastructure/rabbitmq/definitions.json`
    - Depends on: 2.2
    - Run the rewritten generator and commit the new `definitions.json`, reviewing the diff against the "Topology versus spec consumers" table to confirm every added and removed binding matches the design
    - Files: `infrastructure/rabbitmq/definitions.json`
    - _Requirements: FR-020, FR-021, FR-022, FR-024_
  - [ ] 2.4 [REQUIRED] Extend `topology.test.ts` with catalog-completeness assertions
    - Depends on: 2.3, 1.4
    - Add to the existing `libs/backend/common/src/topology.test.ts` (or a new `libs/backend/integration/src/topology-completeness.test.ts` if the existing file is scoped to something narrower — inspect it first and extend in place if it already tests `definitions.json` shape): every catalog entry's `consumers` has a binding, every binding has a catalog entry, `--check` passes against the committed file
    - Files: `libs/backend/common/src/topology.test.ts` or `libs/backend/integration/src/topology-completeness.test.ts`
    - _Requirements: FR-027, AC-002_
  - [ ]* 2.5 [OPTIONAL] Write property test for topology generation
    - Depends on: 2.1
    - **Property 2: Topology generation is deterministic and catalog-complete**
    - **Validates: Requirements FR-020, FR-021, FR-024, FR-026, AC-002, AC-003**

- [ ] 3. Shared library fix: transactional Inbox and Outbox-bound emit (closes F-07)
  - [ ] 3.1 [PO-APPROVAL] Confirm the `libs/backend/common` signature change under OD-19
    - Depends on: none (Product Owner approval of OD-19 before merge; implementation may proceed and the task report states the pending approval)
    - Record in the task report the exact interface diff from "Shared library changes" in the design (`InboxStore.tryRecord(tx, ...)`, `Inbox.process` taking a `UnitOfWork` and a `work` callback returning `DraftEvent[]`, removal of `HandlerContext.emit` from the public handler signature)
    - _Requirements: OD-19_
  - [ ] 3.2 [REQUIRED] Revise `InboxStore` and `Inbox.process`
    - Depends on: 3.1
    - Edit `libs/backend/common/src/inbox.ts`: `InboxStore.tryRecord` takes a `Transaction` first argument; `Inbox.process` takes `(event, work, uow)` where `work: (event, tx) => Promise<DraftEvent[]>`, runs everything inside `uow.run`, writes each returned draft to the Outbox via the same `tx` inside the same `uow.run` call, and removes the old `forget()`-on-failure path (rollback now does that job)
    - Files: `libs/backend/common/src/inbox.ts`
    - _Requirements: FR-040, FR-041, FR-042_
  - [ ] 3.3 [REQUIRED] Update `AmqpConsumer` to the revised `Inbox.process` and remove `HandlerContext.emit`
    - Depends on: 3.2
    - Edit `libs/backend/common/src/messaging-amqp.ts`: `handleMessage` calls the new `Inbox.process` overload with a `work` function built from `options.handler`; `options.handler`'s return type changes from `Promise<void>` to `Promise<readonly DraftEvent[]>`; delete `HandlerContext` and the `emit` closure (the retry/backoff/classification loop body is otherwise unchanged)
    - Files: `libs/backend/common/src/messaging-amqp.ts`
    - _Requirements: FR-041, FR-047, FR-048_
  - [ ] 3.4 [REQUIRED] Update the in-memory doubles for backward compatibility
    - Depends on: 3.2
    - Edit `libs/backend/common/src/messaging-memory.ts`: `InMemoryInboxStore.tryRecord` accepts a no-op `Transaction` parameter so existing and future tests keep compiling without a real database (NFR-006)
    - Files: `libs/backend/common/src/messaging-memory.ts`
    - _Requirements: NFR-006_
  - [ ] 3.5 [REQUIRED] Update existing unit tests for the new signatures
    - Depends on: 3.2, 3.3, 3.4
    - Fix `libs/backend/common/src/messaging.test.ts` and any other test file referencing the old `Inbox.process(event, handler)` two-argument form or `HandlerContext.emit`
    - Files: `libs/backend/common/src/messaging.test.ts`
    - _Requirements: FR-040, FR-041_
  - [ ]* 3.6 [OPTIONAL] Write property test for Inbox atomicity
    - Depends on: 3.2, 3.3
    - **Property 3: Inbox processing is atomic and exactly-once-effective**
    - **Validates: Requirements FR-040, FR-041, FR-042, AC-006, AC-007**
  - [ ]* 3.7 [OPTIONAL] Write property test for retry classification and backoff
    - Depends on: 3.3
    - **Property 4: Retry classification and backoff are deterministic**
    - **Validates: Requirements FR-043, FR-044, FR-045, AC-008**
  - [ ] 3.8 [REQUIRED] Write integration tests for Inbox atomicity against real PostgreSQL and RabbitMQ
    - Depends on: 3.2, 3.3, 3.4
    - Against the Docker Compose containers: a handler that throws after its effect but before the transaction would commit leaves no Inbox row and no effect on redelivery reapplies cleanly; a handler that succeeds and whose process is killed before ack causes exactly-once-effective reapplication on redelivery; a permanent (schema-invalid) failure dead-letters at once with no Inbox row; a transient failure retries and then dead-letters after `CONSUMER_MAX_RETRIES`
    - Files: `libs/backend/common/src/messaging-amqp.integration.test.ts` (extend) or a new `libs/backend/integration/src/inbox-atomicity.integration.test.ts`
    - _Requirements: FR-040 to FR-045, `testing.md` Messaging tests_

- [ ] 4. Correlation propagation verification
  - [ ] 4.1 [REQUIRED] Extend correlation tests to cover the Outbox-bound emit path
    - Depends on: 3.3
    - Add a test confirming that a `DraftEvent` returned from a handler and written through the revised `Inbox.process` carries the handler's own `correlationId` (from the consumed event) and `causationId` equal to the consumed event's `eventId`, once published
    - Files: `libs/backend/common/src/correlation.test.ts` (new, or extend an existing correlation test file)
    - _Requirements: FR-047, FR-048_
  - [ ]* 4.2 [OPTIONAL] Write property test for correlation ID propagation
    - Depends on: 4.1
    - **Property 7: Correlation ID is preserved end-to-end**
    - **Validates: Requirements FR-047, FR-048, AC-010**

- [ ] 5. Checkpoint — shared library and catalog foundation
  - Ensure all tests pass, ask the user if questions arise.

- [ ] 6. Ordering guards and Terminal_Marker pattern
  - [ ] 6.1 [REQUIRED] Implement the three ordering-category guard functions
    - Depends on: 1.4
    - Create `libs/backend/integration/src/ordering-guard.ts`: `ownerVersionGuard(storedVersion, incomingVersion)`, `crossAggregateGuard(markerStore, referencedId, targetState)`, `additiveRecordGuard()` (a documented no-op delegating to Inbox dedup), each a pure function except `crossAggregateGuard`'s port call
    - Files: `libs/backend/integration/src/ordering-guard.ts`
    - _Requirements: FR-050, FR-051, FR-052, FR-056_
  - [ ] 6.2 [REQUIRED] Implement the `TerminalMarkerStore` port and in-memory double
    - Depends on: none
    - Create `libs/backend/integration/src/terminal-marker.ts`: `TerminalMarkerStore` interface (`recordTerminal(tx, referencedId, outcome)`, `hasTerminal(referencedId): Promise<Outcome | null>`) and `InMemoryTerminalMarkerStore`
    - Files: `libs/backend/integration/src/terminal-marker.ts`
    - _Requirements: FR-053_
  - [ ]* 6.3 [OPTIONAL] Write property test for Terminal_Marker ordering
    - Depends on: 6.1, 6.2
    - **Property 5: Terminal-before-creation ordering never produces an inconsistent target state**
    - **Validates: Requirements FR-052, FR-053, AC-013, AC-014**
  - [ ] 6.4 [REQUIRED] Write unit tests for the guard functions
    - Depends on: 6.1, 6.2
    - Every branch of each guard: equal version, older version, newer version; marker absent then present; additive guard always defers to the caller
    - Files: `libs/backend/integration/src/ordering-guard.test.ts`
    - _Requirements: FR-050, FR-051, FR-052, FR-053_

- [ ] 7. Internal_API client and scope register
  - [ ] 7.1 [REQUIRED] Implement the fail-closed `InternalApiClient`
    - Depends on: none
    - Create `libs/backend/integration/src/internal-client.ts`: wraps `fetch`, applies the FAST (2000 ms)/STANDARD (5000 ms) timeout classes from the Internal_API register, maps a timeout to `UpstreamTimeoutError` and a connection failure or 5xx to `UpstreamUnavailableError`, attaches `x-correlation-id` and the `Authorization: Bearer <serviceToken>` header, never retries internally
    - Files: `libs/backend/integration/src/internal-client.ts`
    - _Requirements: FR-062, FR-063, FR-066_
  - [ ]* 7.2 [OPTIONAL] Write property test for fail-closed behavior
    - Depends on: 7.1
    - **Property 12: Reserve fails closed and is retry-safe across a dependency outage**
    - **Validates: Requirements FR-063, FR-064, AC-019**
  - [ ] 7.3 [REQUIRED] Write unit tests for the client's timeout and error mapping
    - Depends on: 7.1
    - A response within the class timeout returns the typed body; a response after the timeout throws `UpstreamTimeoutError`; a connection error throws `UpstreamUnavailableError`; no retry occurs inside a single `call()`
    - Files: `libs/backend/integration/src/internal-client.test.ts`
    - _Requirements: FR-063_
  - [ ] 7.4 [BLOCKED] Wire the canonical snapshot shapes into PL-007's `DonationServiceClient`/`OrganizationServiceClient`/`MatchingServiceClient`
    - Depends on: 7.1 (blocked until PL-007, PL-004, PL-003 and PL-006 are implemented as real services, not stubs; the canonical `ReservabilitySnapshot`/`EligibilitySnapshot` shapes from the design are ready to adopt once those services exist)
    - Replace each service's `Stub*Client`-backed port with an `InternalApiClient`-backed `Http*Client` matching the canonical shapes in "Internal API register and timeouts"
    - _Requirements: FR-064, FR-065, F-08_

- [ ] 8. Saga models
  - [ ] 8.1 [REQUIRED] Implement the Reserve/Cancel/Expire/Complete saga state machines
    - Depends on: 6.1, 6.2
    - Create `libs/backend/integration/src/saga-models.ts`: pure predicate functions matching the design's saga tables — `canApplyDonationReserved(donation, event)`, `shouldExcludeFromExpirySweep(reservation, now)` (Property 9's guard: `custodyStartedAt` set, or status `COMPLETED`), `reservationExcludedFromActiveCount(status)` (Property 8's guard), `fulfillmentCompletionReducer(events)` returning the Impact-side `recipientConfirmedQuantity`/`verifiedCompletedQuantity` state (Property 10's guard)
    - Files: `libs/backend/integration/src/saga-models.ts`
    - _Requirements: FR-070 to FR-078, FR-085 to FR-087_
  - [ ]* 8.2 [OPTIONAL] Write property test for the rejection-path exclusion
    - Depends on: 8.1
    - **Property 8: The Reserve Saga's rejection path excludes the donation from every active count**
    - **Validates: Requirements FR-071, FR-072, AC-012**
  - [ ]* 8.3 [OPTIONAL] Write property test for completed-reservation expiry exclusion
    - Depends on: 8.1
    - **Property 9: A completed Reservation is permanently excluded from expiry**
    - **Validates: Requirements FR-075, FR-076, FR-077, AC-016**
  - [ ]* 8.4 [OPTIONAL] Write property test for delivery-without-receipt
    - Depends on: 8.1
    - **Property 10: Completion requires both delivery and receipt, never delivery alone**
    - **Validates: Requirements FR-078, FR-086, FR-087, AC-017**
  - [ ]* 8.5 [OPTIONAL] Write property test for idempotent lifecycle replay
    - Depends on: 8.1
    - **Property 11: Lifecycle event processing is idempotent under arbitrary duplication**
    - **Validates: Requirements FR-040, FR-046, FR-078, AC-018**
  - [ ] 8.6 [REQUIRED] Write unit tests for every saga table row
    - Depends on: 8.1
    - One test per row of the Reserve/Cancel/Expire/Complete saga tables in the design, confirming the named event, owner and terminal state
    - Files: `libs/backend/integration/src/saga-models.test.ts`
    - _Requirements: FR-080_
  - [ ] 8.7 [BLOCKED] Adopt the saga guard predicates in Reservation's status machine and expiry sweep
    - Depends on: 8.1 (blocked until PL-007 is implemented)
    - Import `shouldExcludeFromExpirySweep` and `reservationExcludedFromActiveCount` into PL-007's `nextReservationStatus`/expiry-sweep implementation instead of a locally reimplemented predicate
    - _Requirements: FR-075, FR-076, FR-077_
  - [ ] 8.8 [BLOCKED] Adopt `fulfillmentCompletionReducer` in Impact's funnel projection
    - Depends on: 8.1 (blocked until PL-008 and PL-010 are implemented)
    - Wire the shared reducer into PL-010's `DonationImpactState` event handlers for `FulfillmentDelivered`/`RecipientReceiptConfirmed`/`DonationCompleted`
    - _Requirements: FR-078, FR-086, FR-087_

- [ ] 9. Checkpoint — saga models and Internal_API client
  - Ensure all tests pass, ask the user if questions arise.

- [ ] 10. Reconciliation runner and DLQ replay tool
  - [ ] 10.1 [REQUIRED] Implement the generic `ReconciliationJob` runner
    - Depends on: none
    - Create `libs/backend/integration/src/reconciliation-runner.ts`: `ReconciliationJob<TDrift>` interface with `detect(): Promise<TDrift[]>` and `repair(drift: TDrift): Promise<RepairAction>`, where `RepairAction` is the closed union `{kind: "republish", eventId: string} | {kind: "rebuild", aggregateId: string} | {kind: "report-only"}`; a `runOnce(job)` driver that calls `detect`, applies `repair` for each drift, increments the `ReconciliationRunRow` counters and writes `AuditEventRecorded` for anything requiring a status change that a `RepairAction` cannot express (FR-092)
    - Files: `libs/backend/integration/src/reconciliation-runner.ts`
    - _Requirements: FR-090, FR-091, FR-092_
  - [ ]* 10.2 [OPTIONAL] Write property test for reconciliation repair safety
    - Depends on: 10.1
    - **Property 13: Reconciliation repair is limited to republish and rebuild, never a status mutation**
    - **Validates: Requirements FR-090, FR-091, FR-092, AC-020**
  - [ ] 10.3 [REQUIRED] Implement the DLQ replay tool
    - Depends on: none
    - Create `libs/backend/integration/src/dlq-replay.ts`: `DlqReplayTool.listDeadLettered(queue)` (reads via the RabbitMQ management HTTP API), `replay(messageId, {dryRun})` republishing with the original `eventId`/`correlationId`, an incremented `x-replay-count` header, backed by a `ReplayCounterRow` store, refusing when the stored count is at or above the configured maximum (OD-02)
    - Files: `libs/backend/integration/src/dlq-replay.ts`
    - _Requirements: FR-093, FR-094, SEC-003_
  - [ ]* 10.4 [OPTIONAL] Write property test for DLQ replay identity and ceiling
    - Depends on: 10.3
    - **Property 6: DLQ replay preserves identity and respects the replay ceiling**
    - **Validates: Requirements FR-093, AC-009**
  - [ ] 10.5 [REQUIRED] Write unit tests for the reconciliation runner and replay tool
    - Depends on: 10.1, 10.3
    - A `RepairAction` cannot be constructed with a status field (compile-time check via a type-level test plus a runtime assertion test); the replay tool's dry-run mode never calls the publisher; an audit record is written for every `runOnce` invocation and every replay invocation
    - Files: `libs/backend/integration/src/{reconciliation-runner,dlq-replay}.test.ts`
    - _Requirements: FR-091, FR-094, SEC-003_
  - [ ] 10.6 [REQUIRED] Write integration tests for DLQ replay against a real RabbitMQ container
    - Depends on: 10.3
    - Dead-letter a message deliberately (publish a schema-invalid event), list it, replay it in dry-run (no state change), replay it for real (message reappears on the original queue with the same `eventId`), replay it past the configured maximum (refused)
    - Files: `libs/backend/integration/src/dlq-replay.integration.test.ts`
    - _Requirements: FR-093, FR-094, `testing.md` Messaging tests_

- [ ] 11. Readiness and metrics additions
  - [ ] 11.1 [REQUIRED] Implement the Outbox lag readiness check and threshold function
    - Depends on: none
    - Create `libs/backend/integration/src/outbox-readiness.ts`: pure `isOutboxLagDegraded(oldestUnpublishedAgeMs, thresholdMs): boolean` and a `DependencyCheck` factory (`outboxLagCheck(store, thresholdMs)`) usable with the existing `libs/backend/common/src/health.ts` `HealthRouterOptions.checks`
    - Files: `libs/backend/integration/src/outbox-readiness.ts`
    - _Requirements: FR-101_
  - [ ]* 11.2 [OPTIONAL] Write property test for the readiness threshold
    - Depends on: 11.1
    - **Property 14: Outbox backlog readiness threshold is a pure function of age and limit**
    - **Validates: Requirements FR-101, AC-022**
  - [ ] 11.3 [REQUIRED] Implement the consumer-connectivity readiness check
    - Depends on: none
    - Create a `consumersCheck(registry)` `DependencyCheck` factory reporting `degraded` when a registered consumer's `AmqpConsumer` is not started
    - Files: `libs/backend/integration/src/consumer-readiness.ts`
    - _Requirements: FR-102_
  - [ ] 11.4 [REQUIRED] Add the metrics defined in FR-103 and FR-104 to the shared metrics module
    - Depends on: none
    - Extend `libs/backend/common/src/metrics.ts` with factory helpers for `outbox_unpublished_total`, `outbox_oldest_unpublished_age_seconds`, `outbox_publish_total{result}`, `consumer_events_total{queue,event_type,result}`, `consumer_retry_total`, `consumer_dead_letter_total`, `reconciliation_drift_total{job}`, `internal_call_duration_seconds{provider,operation,outcome}`, keeping the existing exported metrics unchanged
    - Files: `libs/backend/common/src/metrics.ts`
    - _Requirements: FR-103, FR-104_
  - [ ] 11.5 [REQUIRED] Write unit tests for the new readiness checks and metrics
    - Depends on: 11.1, 11.3, 11.4
    - Threshold boundary (exactly at, just under, just over), consumer registry with zero/one/all consumers connected, every new metric name is registered exactly once
    - Files: `libs/backend/integration/src/{outbox-readiness,consumer-readiness}.test.ts`, `libs/backend/common/src/metrics.test.ts` (extend)
    - _Requirements: FR-101, FR-102, FR-103, FR-104_

- [ ] 12. Checkpoint — observability and reconciliation
  - Ensure all tests pass, ask the user if questions arise.

- [ ] 13. Event schemas, fixtures and the private-data contract gate
  - [ ] 13.1 [PO-APPROVAL] Confirm the canonical event shapes under OD-01
    - Depends on: none (Product Owner acceptance of the Findings register's recommended resolutions before the schemas below are treated as final; schemas may be authored against the recommended shapes in the meantime per A-09)
    - Record which Findings' resolutions are accepted, rejected or still open in the task report, cross-referencing the catalog's `findings` array (task 1.3)
    - _Requirements: OD-01_
  - [ ] 13.2 [REQUIRED] Author JSON Schemas for every catalog event not yet schematized
    - Depends on: 1.2, 13.1
    - Create `libs/contracts/events/<EventType>.v1.schema.json` (strict, `additionalProperties: false`) for all 34 events plus `AuditEventRecorded`, using the canonical payload fields from the design's catalog table, including the new fields added by F-02, F-05, F-08 to F-10 and F-16/F-17
    - Files: `libs/contracts/events/*.v1.schema.json`
    - _Requirements: FR-005, FR-009, FR-010, EVT-002 to EVT-006_
  - [ ] 13.3 [REQUIRED] Author one valid fixture per event
    - Depends on: 13.2
    - Create `libs/contracts/events/fixtures/<EventType>.v1.json`, one realistic, schema-valid sample per event, with synthetic identifiers only
    - Files: `libs/contracts/events/fixtures/*.v1.json`
    - _Requirements: FR-005_
  - [ ] 13.4 [REQUIRED] Extend `validate-contracts.ts` to run the private-data guard over every schema and fixture
    - Depends on: 13.2, 13.3
    - Add a check to `libs/contracts/scripts/validate-contracts.ts`: run `findPrivateData` over every schema's property names and every fixture's values; fail the script if any finding is reported
    - Files: `libs/contracts/scripts/validate-contracts.ts`
    - _Requirements: FR-009, PRV-001, PRV-002_
  - [ ] 13.5 [REQUIRED] Write the contract test suite for catalog-schema-fixture-topology consistency
    - Depends on: 13.2, 13.3, 2.3
    - One test asserting: every catalog entry's `schemaPath` and `fixturePath` exist and parse, every fixture validates against its schema, every schema compiles under strict Ajv, `generate-definitions.mjs --check` passes, zero `findPrivateData` findings across all fixtures
    - Files: `libs/contracts/src/catalog-contract.test.ts`
    - _Requirements: FR-005, FR-009, FR-010, FR-014, AC-023_

- [ ] 14. OpenAPI consistency rules
  - [ ] 14.1 [REQUIRED] Author the shared OpenAPI components file
    - Depends on: none
    - Create `libs/contracts/api/shared/components.yaml` with `ErrorEnvelope`, pagination parameters/response, `IdempotencyKeyHeader`, `CorrelationIdHeader` and `NoStoreCacheControl`, matching the existing `error-envelope.schema.json` and the pagination convention of `docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md` section 18
    - Files: `libs/contracts/api/shared/components.yaml`
    - _Requirements: API-001_
  - [ ] 14.2 [REQUIRED] Implement the cross-document OpenAPI consistency checker
    - Depends on: 14.1
    - Extend `tools/scripts/openapi/openapi-validation.mjs` (or add a sibling module) with: unique `operationId` across all service documents, every `/internal/v1` operation carries tag `Internal`, `x-required-scopes` and `x-timeout-class` and is absent from the Gateway document, no two documents define the same path under the same prefix, every path prefix maps to exactly one service in the Gateway route table (including `/api/v1/admin` and `/api/v1/audit`, F-19)
    - Files: `tools/scripts/openapi/openapi-validation.mjs`
    - _Requirements: API-002 to API-007, SEC-002_
  - [ ]* 14.3 [OPTIONAL] Write property test for the OpenAPI consistency rules over synthetic documents
    - Depends on: 14.2
    - A property-based test generating synthetic OpenAPI-document-like structures (path sets, operationIds, tags) and asserting the checker accepts exactly the structurally valid ones and rejects every structurally invalid one (duplicate operationId, internal op missing a required field, overlapping prefix). Not one of the fourteen design properties (those are PL-012's named properties); this is an implementation-detail test of the checker itself and is written at the implementer's discretion
    - Files: `tools/scripts/openapi/openapi-validation.test.ts` (extend)
    - _Requirements: API-002 to API-006_
  - [ ] 14.4 [REQUIRED] Run the checker against the existing real OpenAPI documents
    - Depends on: 14.2
    - Validate `apps/api-gateway/openapi.yaml` and every skeleton service's `openapi.yaml` that already exists; report any violation found today (expected: the skeletons are minimal and likely pass trivially) and fix only PL-012-owned files if a violation is found in one
    - Files: none changed unless a defect is found in a file this spec owns
    - _Requirements: API-006, AC-024_
  - [ ] 14.5 [REQUIRED] Add the two missing Gateway route prefixes to the route table reference
    - Depends on: 14.2
    - `/api/v1/admin` and `/api/v1/audit` are missing from PL-002's R1 route list (F-19). Record this as Change_Request CR-002-A in the catalog's `findings` entry for F-19; do not edit PL-002's `requirements.md` directly (change control, OD-01)
    - Files: `libs/contracts/events/catalog.json` (findings array update only)
    - _Requirements: API-007, F-19_

- [ ] 15. Checkpoint — contracts and OpenAPI
  - Ensure all tests pass, ask the user if questions arise.

- [ ] 16. Concurrency and lifecycle integration tests (mandatory suites)
  - [ ] 16.1 [REQUIRED] Write the two-simultaneous-reservations concurrency test
    - Depends on: none (uses a minimal standalone schema/fixture against the real PostgreSQL container; does not require a full Reservation service implementation)
    - Create a focused integration test that creates the partial unique index pattern from ADR-0006 against a throwaway table, fires two concurrent inserts for the same donation id, and asserts exactly one succeeds and the other fails with a unique-violation mapped to `DONATION_ALREADY_RESERVED`-equivalent handling
    - Files: `libs/backend/integration/src/concurrency.integration.test.ts`
    - _Requirements: FR-112, `testing.md` Concurrency tests_
  - [ ] 16.2 [REQUIRED] Write the model-based saga property test under duplication and reordering
    - Depends on: 8.1, 8.6
    - Generate arbitrary valid event sequences for the lifecycle table (task 1.2's catalog) plus arbitrary duplicate insertions and bounded reorderings within the tolerated disorder (same-aggregate events keep relative order per FR-050's exception for owner-version events; cross-aggregate events may reorder), apply them through the saga-model reducers, and assert the final state equals the canonical in-order, deduplicated result
    - Files: `libs/backend/integration/src/saga-model-based.test.ts`
    - _Requirements: FR-113, AC-028_
  - [ ]* 16.3 [OPTIONAL] Tag 16.2 as the design's named property
    - Depends on: 16.2
    - This is an additional note, not a separate test: confirm `saga-model-based.test.ts` carries the tag comment for the property it exercises most directly among Properties 5, 9, 10 and 11 (several of PL-012's properties are facets of this same model-based suite; tag each `it()` block individually per the property it targets rather than tagging the file once)
    - _Requirements: AC-028_

- [ ] 17. End-to-end lifecycle tests (blocked on domain services)
  - [ ] 17.1 [BLOCKED] Write the self-pickup lifecycle end-to-end test
    - Depends on: none (blocked until PL-003, PL-004, PL-006, PL-007, PL-008, PL-009, PL-010 are implemented as real, non-stub services)
    - Through the Gateway: publish, reserve, donor-approve, pickup-confirm, handover, receipt, completion; assert `DonationCompleted` fires once, Reservation reaches `COMPLETED`, Donation reaches `COMPLETED`, and Impact's verified-completed quantity equals the recipient-confirmed quantity
    - Files: `apps/frontend/e2e/src/pl-012-lifecycle-self-pickup.spec.ts` or a backend-only API E2E location if the frontend E2E harness is not the right fit (decide at implementation time based on what harness exists then)
    - _Requirements: FR-114, AC-026_
  - [ ] 17.2 [BLOCKED] Write the delivery-partner lifecycle end-to-end test
    - Depends on: none (same blocking dependencies as 17.1, plus a Delivery_Partner organization and operator)
    - Through the Gateway: publish, reserve, accept, assign, operator-accept, pickup, deliver, receipt, completion; assert the same end state as 17.1 and that `FulfillmentDelivered` alone added nothing to impact before the receipt event
    - Files: same location as 17.1
    - _Requirements: FR-114, AC-027_
  - [ ] 17.3 [BLOCKED] Write end-to-end tests for the documented failure paths
    - Depends on: same blocking dependencies as 17.1
    - Reservation conflict (two NGOs reserve the same donation), a dependency made unavailable mid-reserve (fail closed, retry succeeds), cancel before custody leaves the donor, cancel after custody (Incident opened, Hold set)
    - Files: same location as 17.1
    - _Requirements: FR-114, FS-012 to FS-015_

- [ ] 18. Final checkpoint — full suite
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked `*` are optional. Property tests use `fast-check`, at least 100 iterations, and a tag comment `// Feature: pl-012-cross-service-integration-reliability, Property N: <title>`.
- Mandatory suites required by `testing.md` (messaging, concurrency, contract, lifecycle) are REQUIRED even though they are tests.
- Tasks 7.4, 8.7, 8.8 and all of section 17 are BLOCKED on domain services that do not exist as real implementations yet. They are included so the dependency is visible and so each domain spec's own tasks.md can reference them, not because PL-012 can complete them itself.
- The Findings register (`requirements.md`) is the authoritative list of proposed Change_Requests. No task in this plan edits another spec's `requirements.md` or `design.md` file directly; task 14.5 shows the pattern (record the CR in the catalog, let the owning spec's own revision apply it after Product Owner acceptance).
- Reference documents: `docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md` for headers, pagination and error codes; ADR-0003, ADR-0006, ADR-0007 (all Proposed).

## Acceptance criteria traceability

| Criterion | Verified by |
|---|---|
| AC-001 | 1.4, 1.5 |
| AC-002 | 2.2, 2.3, 2.4, 2.5 |
| AC-003 | 2.1, 2.4, 2.5 |
| AC-006, AC-007 | 3.2, 3.3, 3.6, 3.8 |
| AC-008 | 3.3, 3.7, 3.8 |
| AC-009 | 10.3, 10.4, 10.6 |
| AC-010 | 4.1, 4.2 |
| AC-012 | 8.1, 8.2, 8.6 |
| AC-013, AC-014 | 6.1, 6.2, 6.3, 6.4 |
| AC-016 | 8.1, 8.3, 8.6 |
| AC-017 | 8.1, 8.4, 8.6 |
| AC-018 | 8.1, 8.5, 8.6, 16.2 |
| AC-019 | 7.1, 7.2, 7.3 |
| AC-020 | 10.1, 10.2, 10.5 |
| AC-022 | 11.1, 11.2, 11.5 |
| AC-023 | 13.4, 13.5 |
| AC-024 | 14.2, 14.3, 14.4 |
| AC-025 | 7.4 (blocked) |
| AC-026 | 17.1 (blocked) |
| AC-027 | 17.2 (blocked) |
| AC-028 | 16.2, 16.3 |
| AC-029 | 1.3, 13.1 |

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "6.2", "7.1", "10.1", "10.3", "11.1", "11.3", "11.4", "14.1", "16.1"] },
    { "id": 1, "tasks": ["1.2", "6.1", "7.3", "10.5", "11.2"] },
    { "id": 2, "tasks": ["1.3"] },
    { "id": 3, "tasks": ["1.4"] },
    { "id": 4, "tasks": ["1.5", "2.1"] },
    { "id": 5, "tasks": ["2.2"] },
    { "id": 6, "tasks": ["2.3"] },
    { "id": 7, "tasks": ["2.4", "2.5"] },
    { "id": 8, "tasks": ["3.1"] },
    { "id": 9, "tasks": ["3.2"] },
    { "id": 10, "tasks": ["3.3", "3.4"] },
    { "id": 11, "tasks": ["3.5", "4.1"] },
    { "id": 12, "tasks": ["3.6", "3.7", "3.8", "4.2"] },
    { "id": 13, "tasks": ["5"] },
    { "id": 14, "tasks": ["6.3", "6.4", "7.2", "8.1"] },
    { "id": 15, "tasks": ["7.4", "8.2", "8.3", "8.4", "8.5", "8.6", "8.7", "8.8", "10.2", "10.4", "11.5"] },
    { "id": 16, "tasks": ["9"] },
    { "id": 17, "tasks": ["10.6", "13.1"] },
    { "id": 18, "tasks": ["13.2"] },
    { "id": 19, "tasks": ["13.3"] },
    { "id": 20, "tasks": ["13.4"] },
    { "id": 21, "tasks": ["13.5", "14.2"] },
    { "id": 22, "tasks": ["14.3", "14.4", "14.5"] },
    { "id": 23, "tasks": ["12", "15"] },
    { "id": 24, "tasks": ["16.2"] },
    { "id": 25, "tasks": ["16.3"] },
    { "id": 26, "tasks": ["17.1", "17.2", "17.3"] },
    { "id": 27, "tasks": ["18"] }
  ]
}
```
