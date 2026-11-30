# Requirements Document

## Introduction

PL-012 consolidates the cross-service behavior that PL-000 and PL-003 to PL-011 each define from their own side. It does not add a business domain. It defines one canonical event catalog, one RabbitMQ topology derived from that catalog, the reliability rules (transactional outbox, inbox, retry, backoff, dead-letter, replay), the correlation-ID chain, ordering assumptions, the synchronous internal API contracts and their service-token scopes, the reserve, cancel, expire and complete sagas with compensation, failure recovery and reconciliation jobs, health and readiness signals, OpenAPI consistency rules, and the integration and end-to-end test suites. It also defines the full event lifecycle from a published donation to a verified recipient receipt for both fulfillment modes.

PL-012 is an integration spec. Reading PL-003 to PL-011 side by side exposed contradictions and gaps (name mismatches, missing producers and consumers, payload disagreements, a state that no service ever reaches). Each is recorded in the "Findings register" below with a proposed resolution. PL-012 does not edit the other specs. A finding becomes a change request to the owning spec only after the Product Owner accepts the resolution (OD-01).

PL-012 builds on the PL-000 shared library (`libs/backend/common` outbox, inbox, `AmqpConsumer`, correlation, health), on `infrastructure/rabbitmq/definitions.json` and its generator `tools/scripts/rabbitmq/generate-definitions.mjs`, on `libs/contracts` (event envelope schema, private-data guard, OpenAPI locations) and on the ADRs 0003, 0006 and 0007 (all Proposed). This spec is authoring only: it installs no package, runs no migration, provisions no cloud resource and references no PL-015 artifact.

Status: DRAFT, waiting for Product Owner review. Items that need a Product Owner decision proceed on a documented assumption (section "Assumptions") and are listed in "Open decisions for Product Owner". No undecided value from `business-rules.md` ("Not decided yet") is invented here. Retry counts, backoff and polling values are engineering values that ADR-0007 assigns to PL-012. They are proposals until accepted (OD-02) and carry no business policy.

ID namespaces in this document are local to PL-012: `FR` functional, `NFR` non-functional, `SEC` security, `PRV` privacy, `DO` data ownership, `API` API, `EVT` event, `FS` failure scenario, `A` assumption, `OD` open decision, `AC` acceptance criterion, `F` finding. IDs are stable and are never renumbered or reused.

## Glossary

- **Integration_Catalog**: The machine-readable file `libs/contracts/events/catalog.json` (name proposed) that lists every event with its producer, aggregate type, schema, consumers and flags. It is the single source of truth for event ownership and for the RabbitMQ bindings.
- **Event_Bus**: The RabbitMQ broker with exchange `pantryloop.events` (topic), dead-letter exchange `pantryloop.events.dlx` (direct), one durable quorum queue per consumer and one dead-letter queue per consumer queue.
- **Producer_Service**: The one service that owns an event type and writes it to its own Outbox.
- **Consumer_Service**: A service with a queue bound to an event type.
- **Outbox**: The per-service table written in the same transaction as the state change.
- **Outbox_Relay**: The per-service process that publishes unsent Outbox rows to the Event_Bus.
- **Inbox**: The per-service table keyed by `(eventId, consumer)` that records processed events.
- **Consumer_Runtime**: The shared consumer code (`AmqpConsumer` and its successors) that validates, deduplicates, retries and dead-letters.
- **Event_Envelope**: The object with `eventId`, `eventType`, `schemaVersion`, `occurredAt`, `correlationId`, `causationId`, `producer`, `aggregateId` and `payload`.
- **Aggregate_Version**: The integer version of the producer's own aggregate, carried as `aggregateVersion` in the payload.
- **Cross_Aggregate_Event**: An event that a consumer applies to state keyed by a different aggregate than the producer's (for example `DonationReserved` applied to a Donation).
- **Terminal_Marker**: A small consumer-owned record that a referenced aggregate already reached a terminal state, written so that a late creation event is ignored.
- **Saga**: A sequence of local transactions in several services coordinated by events, with compensating steps. No distributed transaction is used.
- **Reserve_Saga, Cancel_Saga, Expire_Saga, Complete_Saga**: The four sagas defined in this spec.
- **Reconciliation_Job**: A scheduled or on-demand check inside one service that compares its own state with an owner's internal snapshot or with its own Outbox, reports drift and performs only republish or re-projection repairs.
- **Dead_Letter_Queue (DLQ)**: The `<consumer>.events.dlq` queue that receives a message after retries are exhausted or after a permanent failure.
- **DLQ_Replay_Tool**: The operator tool that re-publishes selected DLQ messages to their original queue.
- **Service_Token**: A short-lived signed token (PL-002) carrying caller, audience and scopes.
- **Internal_API**: Routes under `/internal/v1`, reachable only on the private network and never routed by the Gateway.
- **Correlation_ID**: The identifier in HTTP header `x-correlation-id`, AMQP header `correlationId` and the envelope field of the same name.
- **Finding**: A contradiction or gap between two or more specs, recorded with an identifier `F-nn`, a severity and a proposed resolution.
- **Change_Request (CR)**: A proposed edit to another spec or to PL-000 code, raised from an accepted Finding.
- **Verified_Receipt**: A recipient confirmation of received quantity recorded by Fulfillment (`RecipientReceiptConfirmed`).
- **Platform_Admin, Product_Owner**: As defined in `product.md` and `architecture.md`.

## Requirements

### Objective

Make the eight Node services and the Python AI service cooperate through documented, tested contracts, so that a donation can move from publication to verified recipient receipt without lost, duplicated or contradictory state, and so that every failure mode has a defined, observable and recoverable outcome.

### Business context

PantryLoop's critical invariants cross service boundaries: one active reservation per donation, completion only after recipient receipt, impact only from recipient-confirmed quantity, no private address in any event, and backend ownership of every state transition (`architecture.md`). Each domain spec guarantees its own side. PL-012 guarantees the seams. The seams are where the side-by-side review found the most defects (see the Findings register), so this spec is the place where those defects are named and resolved before services are implemented.

### Scope

In PL-012:
- The canonical event catalog for all producers and consumers (PL-003, PL-004, PL-006 to PL-011) and the Findings register.
- RabbitMQ topology generation from the catalog, queue arguments, unroutable-message handling, dead-letter handling and replay.
- Outbox, relay, inbox and consumer-runtime reliability rules and the changes needed in `libs/backend/common` to meet ADR-0007.
- Retry, backoff, polling and delivery-limit values (proposed, OD-02).
- Event schema versioning and compatibility rules.
- Correlation-ID propagation across HTTP, Outbox, AMQP and logs.
- Ordering assumptions and the consumer patterns that tolerate disorder.
- Synchronous Internal_API contracts, scopes, timeouts and the call graph.
- OpenAPI consistency rules and consumer-driven contract tests.
- The Reserve, Cancel, Expire and Complete sagas, hold and incident handling, compensation and terminal states.
- The full donation-to-verified-receipt lifecycle for NGO_SELF_PICKUP and DELIVERY_PARTNER.
- Failure recovery, Reconciliation_Jobs, health and readiness, metrics and logs.
- Integration, concurrency, contract, property-based and end-to-end test suites and CI gates.

### Out of scope

- Business rules owned by PL-003 to PL-011. PL-012 states how their events and APIs fit together, not what the domain decides.
- Frontend work (PL-001 and the feature libraries).
- Production deployment, backup and restore rehearsal, alert routing infrastructure and cloud resources (PL-013 and ADR-0001).
- Kubernetes, service mesh, Kafka, event sourcing, distributed transactions and a central orchestrator service (`tech.md`, ADR-0003).
- New business policy values (timeouts, reminders, cancellation windows, no-show windows, retention). They stay open and fail closed in their owning specs.
- PL-015. This spec does not create or reference any PL-015 artifact.

### Actors

- **Operator**: A person who runs, monitors and repairs the platform (DLQ replay, republish).
- **Platform_Admin**: Resolves incidents and reads audit data through PL-011.
- **Service developer**: Implements a domain spec against these contracts.
- **Product Owner**: Decides the open decisions below.

### Functional requirements

#### Event catalog and contracts

- FR-001. THE Integration_Catalog SHALL list every event type with `eventType`, `producer`, `aggregateType`, `schemaVersion`, `schemaPath`, `consumers`, `routingKey`, `expectedUnroutable` and `introducedBy` in one JSON file validated by a schema.
- FR-002. THE Integration_Catalog SHALL name exactly one Producer_Service for every event type.
- FR-003. THE Integration_Catalog SHALL set the routing key of every event type equal to its `eventType`.
- FR-004. THE Integration_Catalog SHALL name, for every consumer of an event type, the consuming service and the queue that carries it.
- FR-005. THE Integration_Catalog SHALL reference one JSON Schema file `libs/contracts/events/<EventType>.v<schemaVersion>.schema.json` and one valid sample fixture for every event type.
- FR-006. THE Integration_Catalog SHALL record, per event type, the aggregate whose version is carried in `aggregateVersion`, and SHALL set the envelope `aggregateId` to the identifier of that aggregate.
- FR-007. THE Integration_Catalog SHALL require `aggregateVersion` (positive integer) in every event payload except `AuditEventRecorded`.
- FR-008. THE Integration_Catalog SHALL require every Reservation and Fulfillment event payload to carry `donationId`, `reservationId`, `donorOrganizationId` and `ngoOrganizationId`, and every Fulfillment event payload to carry `fulfillmentId` (F-09, F-02).
- FR-009. THE Integration_Catalog SHALL keep every field named by the private-data guard (`libs/contracts/src/private-data-guard.ts`) out of every schema and fixture.
- FR-010. THE Event_Bus producers SHALL validate every outgoing event against its strict schema (`additionalProperties: false`) before the Outbox write.
- FR-011. THE Consumer_Runtime SHALL validate every incoming event against the schema of the declared `schemaVersion` with unknown properties removed, so that an additive producer change does not break a consumer.
- FR-012. WHEN an event needs a breaking change, THE Producer_Service SHALL publish the new `schemaVersion` and the previous `schemaVersion` side by side for the deprecation window (OD-03), and every consumer SHALL declare the versions it accepts.
- FR-013. THE Integration_Catalog SHALL list a Finding status (`OPEN`, `ACCEPTED`, `APPLIED`, `REJECTED`) for every Finding that changes an event or API, so that a reviewer can see which catalog entries are canonical proposals and which are accepted.
- FR-014. IF a catalog entry, a generated binding, a schema file or a fixture disagree with each other, THEN THE contract validation SHALL fail with a message naming the event type and the disagreeing artifacts.

#### Topology

- FR-020. THE Event_Bus topology file `infrastructure/rabbitmq/definitions.json` SHALL be generated from the Integration_Catalog and SHALL be reproducible byte for byte by `generate-definitions.mjs --check`.
- FR-021. THE Event_Bus SHALL declare one durable quorum queue per consumer named `<consumer>.events`, bound to the exchange once per consumed `eventType` routing key.
- FR-022. THE Event_Bus SHALL dead-letter every consumer queue through `pantryloop.events.dlx` with routing key equal to the queue name into `<queue>.dlq`.
- FR-023. THE Event_Bus SHALL set a `x-delivery-limit` argument on every consumer queue so that a message redelivered after repeated consumer crashes is dead-lettered (value in OD-02).
- FR-024. THE Event_Bus SHALL declare an alternate exchange `pantryloop.events.unroutable` on the main exchange that routes an event with no binding into queue `unroutable.events`.
- FR-025. THE Outbox_Relay SHALL publish with publisher confirms, `persistent` delivery, `messageId` equal to `eventId`, `type` equal to `eventType` and the `correlationId` header.
- FR-026. WHEN a message reaches `unroutable.events` and its event type is not flagged `expectedUnroutable` in the Integration_Catalog, THE monitoring check SHALL report a defect.
- FR-027. THE Event_Bus topology test SHALL assert that every binding in `definitions.json` corresponds to a catalog consumer and every catalog consumer has a binding.

#### Outbox and relay

- FR-030. THE Producer_Service SHALL write the Outbox row in the same database transaction as the state change, and SHALL write nothing to the Event_Bus before commit.
- FR-031. THE Outbox SHALL order rows by a monotonically increasing sequence (`seq`) and SHALL store `aggregate_id`, `attempt_count` and `last_error_code` in addition to the PL-000 baseline columns (F-26).
- FR-032. THE Outbox_Relay SHALL publish rows in `seq` order and SHALL mark a row published only after the broker confirms it.
- FR-033. THE Outbox_Relay SHALL ensure that only one relay instance per service publishes at a time, using a database advisory lock held on its own connection.
- FR-034. WHEN the broker is unavailable, THE Outbox_Relay SHALL leave unsent rows in place, SHALL back off exponentially between polls up to a cap, and SHALL resume in `seq` order when the broker returns.
- FR-035. IF the relay crashes after the broker confirms a row and before the row is marked published, THEN THE Outbox_Relay SHALL publish the row again on restart, and consumers SHALL deduplicate it through the Inbox.
- FR-036. THE Outbox_Relay SHALL poll every `OUTBOX_POLL_INTERVAL_MS` and SHALL also wake after a local commit that wrote an Outbox row.
- FR-037. THE Producer_Service SHALL provide an internal operation that republishes one or more Outbox rows by `eventId` unchanged (same `eventId`, `occurredAt`, `correlationId`), for repair (OD-09).
- FR-038. WHERE `OUTBOX_PUBLISHED_RETENTION_DAYS` is unset, THE Producer_Service SHALL delete no published Outbox row.

#### Inbox and consumer runtime

- FR-040. THE Consumer_Service SHALL insert the Inbox row `(eventId, consumer)` in the same database transaction as the event's effect, so that a crash leaves either both or neither (F-07).
- FR-041. THE Consumer_Service SHALL write every event that a consumed event causes to its own Outbox in the same transaction as the effect, and SHALL NOT publish directly to the Event_Bus from a handler (F-07).
- FR-042. THE Consumer_Runtime SHALL acknowledge a message only after the handler transaction commits.
- FR-043. THE Consumer_Runtime SHALL classify a handler failure as `PERMANENT` (schema-invalid, forbidden field, unsupported schema version, programmer error) or `TRANSIENT` (database unavailable, upstream snapshot unavailable, precondition not yet visible).
- FR-044. WHEN a failure is `PERMANENT`, THE Consumer_Runtime SHALL dead-letter the message at once without retry and without writing an Inbox row.
- FR-045. WHEN a failure is `TRANSIENT`, THE Consumer_Runtime SHALL retry up to `CONSUMER_MAX_RETRIES` times with exponential backoff starting at `CONSUMER_BACKOFF_MS`, doubling per attempt, capped, with full jitter, and SHALL dead-letter the message when retries are exhausted.
- FR-046. WHEN an event is a duplicate or is older than the state it targets, THE Consumer_Runtime SHALL acknowledge it and record a `duplicate` or `stale` result without raising an error.
- FR-047. THE Consumer_Runtime SHALL read the AMQP header `correlationId` into its logging context, SHALL generate one and log a warning when the header is missing or malformed, and SHALL set the same value on every event the handler writes to the Outbox.
- FR-048. THE Consumer_Runtime SHALL set `causationId` of every event written by a handler to the `eventId` of the consumed event.
- FR-049. THE Consumer_Runtime SHALL expose consumer metrics per event type and result (`processed`, `duplicate`, `stale`, `retried`, `dead_lettered`).

#### Ordering and disorder tolerance

- FR-050. THE Consumer_Service SHALL NOT assume delivery order across event types, across aggregates or across redelivery of one queue.
- FR-051. WHEN a Consumer_Service projects an event of the owner's aggregate, THE Consumer_Service SHALL apply it only if `aggregateVersion` is strictly greater than the stored version for that aggregate, and SHALL ignore it otherwise.
- FR-052. WHEN a Consumer_Service applies a Cross_Aggregate_Event, THE Consumer_Service SHALL guard it by the referenced aggregate identifier and the target's current state, and SHALL NOT compare `aggregateVersion` with its own aggregate's version (F-04).
- FR-053. WHEN a Consumer_Service receives a release or terminal event (`ReservationCancelled`, `ReservationExpired`, `ReservationRejectedByDonation`) for a `reservationId` whose creation event it has not applied, THE Consumer_Service SHALL write a Terminal_Marker for that `reservationId`, and a later creation event for the same `reservationId` SHALL be recorded in the Inbox and have no effect (F-06).
- FR-054. THE Consumer_Service SHALL keep per-source watermarks keyed by `(sourceAggregateId, eventType)` and SHALL NOT key a watermark by `eventType` alone for events whose source aggregate can have several instances per consumer aggregate (F-14).
- FR-055. WHERE a queue carries order-sensitive handlers, THE Consumer_Runtime SHALL process messages of that queue one at a time (prefetch 1) until the Terminal_Marker pattern is implemented and tested in every affected consumer (OD-12).
- FR-056. THE Consumer_Service SHALL document, in its design, which of three ordering categories each consumed event belongs to: owner-version projection, Cross_Aggregate_Event with state guard, or additive record keyed by `eventId`.

#### Internal API contracts

- FR-060. THE Integration_Catalog SHALL include an Internal_API register listing every `/internal/v1` operation with its provider, caller services, required scope, request and response schema reference, timeout class and whether the response sets `Cache-Control: no-store`.
- FR-061. THE Internal_API register SHALL define every scope as `<provider>:<verb>-<noun>` and SHALL reject a scope not present in the register at validation time (F-22).
- FR-062. WHEN a service calls an Internal_API, THE calling service SHALL send a Service_Token with the provider as audience and exactly the scopes the operation requires, and SHALL forward `x-correlation-id`.
- FR-063. WHEN a synchronous dependency is unavailable or exceeds its timeout during a state-changing request, THE calling service SHALL fail closed with `UPSTREAM_UNAVAILABLE` (HTTP 503) or `UPSTREAM_TIMEOUT` (HTTP 504), SHALL write nothing, and SHALL NOT retry inside the request.
- FR-064. THE Reservation_Service SHALL obtain reservability from Donation, the eligibility snapshot from Organization and the evaluation from Matching, using the canonical shapes of the Internal_API register, never a projection (ADR-0006).
- FR-065. THE Internal_API register SHALL list one canonical response shape per snapshot operation, and every consumer fixture SHALL validate against the provider's OpenAPI response schema in a contract test (F-08).
- FR-066. WHILE a provider returns a snapshot for a decision, THE provider SHALL compute it from authoritative rows at request time and SHALL NOT serve it from a cache.

#### Sagas and compensation

- FR-070. THE Reserve_Saga SHALL follow the steps and compensation defined in the design, with the Reservation's `DonationReserved` event carrying `validatedDonationVersion` (F-02).
- FR-071. WHEN Donation cannot apply `DonationReserved` (version mismatch, not reservable, hold, deadline passed, Terminal_Marker present), THE Donation_Service SHALL leave the Donation unchanged and SHALL emit `ReservationRejectedByDonation` with a reason code through its Outbox in the same transaction as the Inbox row.
- FR-072. WHEN Reservation consumes `ReservationRejectedByDonation` for a Reservation in status `RESERVED`, THE Reservation_Service SHALL set `REJECTED`, which is not an active status and frees the active-reservation slot (F-03).
- FR-073. WHEN Donation changes `availabilityStatus` (to `RESERVED`, back to `AVAILABLE`, or to `COMPLETED`), THE Donation_Service SHALL emit `DonationUpdated` whose `changedFieldCodes` contains `AVAILABILITY_STATUS` and whose payload carries `availabilityStatus` and `reservable` (F-05).
- FR-074. THE Cancel_Saga SHALL release a Donation only after Reservation emits `ReservationCancelled`, `ReservationExpired` or the Reservation reaches `REJECTED`, and Donation SHALL release only when the `reservationId` equals the stored one.
- FR-075. THE Expire_Saga SHALL expire a Reservation only while it is in `RESERVED` or `ACCEPTED`, SHALL NOT expire a Reservation whose Fulfillment has taken custody or has completed, and SHALL expire the Donation only while its `availabilityStatus` is `AVAILABLE` (F-01).
- FR-076. WHEN Reservation consumes `DonationCompleted` for one of its Reservations in `ACCEPTED`, THE Reservation_Service SHALL set `COMPLETED`, a terminal status excluded from the active-reservation unique index and from the expiry sweep (F-01).
- FR-077. WHEN Reservation consumes `FulfillmentPickedUp` for one of its Reservations in `ACCEPTED`, THE Reservation_Service SHALL record `custodyStartedAt` and SHALL exclude that Reservation from the expiry sweep (F-01).
- FR-078. THE Complete_Saga SHALL emit `DonationCompleted` only from Fulfillment, only after `RecipientReceiptConfirmed` and reconciliation, and exactly once per Fulfillment through a unique constraint.
- FR-079. WHERE a saga rule releases or cancels a Reservation without a user action (on `DonationCancelled`, on `OrganizationSuspended` or on a terminal Fulfillment failure), THE Reservation_Service SHALL apply that rule only after the Product Owner defines it (OD-06).
- FR-080. THE saga definitions SHALL list for every step the owner service, the local transaction, the event written, the compensating step and the terminal states, and SHALL use no distributed transaction and no cross-service database access.

#### Lifecycle

- FR-085. THE design SHALL define the end-to-end event lifecycle from `DonationPublished` to Verified_Receipt and `DonationCompleted` for `NGO_SELF_PICKUP` and for `DELIVERY_PARTNER`, naming for each step the actor, the owning service, the state change, the events and every consumer effect.
- FR-086. THE lifecycle SHALL keep listed, reserved, handed-over, partner-collected, delivered, recipient-received and verified-completed quantities in separate fields in every consumer that stores them.
- FR-087. THE lifecycle SHALL treat `FulfillmentDelivered` alone as insufficient for completion and for impact.

#### Recovery and reconciliation

- FR-090. THE Reconciliation_Job register SHALL define the jobs RJ-01 to RJ-07 of the design, each with owner service, input, detection rule, allowed repair and metric.
- FR-091. THE Reconciliation_Job SHALL perform only these repairs: republish of an unchanged Outbox row, rebuild of a projection from the owner's snapshot API, and reporting. It SHALL NOT change a business status.
- FR-092. WHEN a Reconciliation_Job detects drift that only a business-status change can repair, THE Reconciliation_Job SHALL write `AuditEventRecorded` with a system actor and a metric increment, and SHALL leave the repair to a defined saga step or a Platform_Admin action.
- FR-093. THE DLQ_Replay_Tool SHALL re-publish selected DLQ messages to their original queue through the main exchange with `eventId` and `correlationId` unchanged, SHALL add the header `x-replay-count`, and SHALL refuse a message replayed more than the configured maximum.
- FR-094. THE DLQ_Replay_Tool SHALL support a dry-run mode that lists messages without moving them.
- FR-095. THE Consumer_Service SHALL rebuild a broken projection from the owner's paged snapshot API without serving partial state as authoritative (PL-006 FR-007).

#### Health and observability

- FR-100. THE service readiness endpoint SHALL report `degraded` and not `fail` when RabbitMQ is unreachable, and SHALL report `fail` when PostgreSQL is unreachable (PL-000).
- FR-101. THE service readiness endpoint SHALL add an `outbox` check that reports `degraded` when the age of the oldest unpublished row exceeds `OUTBOX_LAG_DEGRADED_MS`.
- FR-102. THE service readiness endpoint SHALL add a `consumers` check that reports `degraded` when a configured consumer is not connected.
- FR-103. THE service metrics endpoint SHALL expose `outbox_unpublished_total`, `outbox_oldest_unpublished_age_seconds`, `outbox_publish_total{result}`, `consumer_events_total{queue,event_type,result}`, `consumer_retry_total`, `consumer_dead_letter_total`, `reconciliation_drift_total{job}` and `internal_call_duration_seconds{provider,operation,outcome}`.
- FR-104. THE monitoring check SHALL expose `dlq_depth{queue}` and `unroutable_depth` from the RabbitMQ management API and SHALL treat a non-zero DLQ depth as a defect to investigate.
- FR-105. THE services SHALL write structured JSON logs with `correlationId`, `eventId` and `eventType` for every event published, received, retried, dead-lettered and replayed, and SHALL log no payload.

#### Tests

- FR-110. THE test suite SHALL include contract tests for the Integration_Catalog, every event schema and fixture, every OpenAPI document and every Internal_API consumer fixture.
- FR-111. THE test suite SHALL include integration tests against real PostgreSQL and RabbitMQ containers for the Outbox, relay, Inbox, consumer retry, dead-letter, unroutable, replay and correlation behavior.
- FR-112. THE test suite SHALL include a concurrency test in which two simultaneous reservations for one donation produce one success and one `DONATION_ALREADY_RESERVED`.
- FR-113. THE test suite SHALL include model-based property tests of the saga rules under duplicated, reordered and dropped-then-replayed events.
- FR-114. THE test suite SHALL include end-to-end tests through the Gateway for the full lifecycle in both fulfillment modes and for the failure paths of the design.
- FR-115. THE CI SHALL fail the merge when a reservation, privacy, lifecycle, catalog, topology or contract test fails (`testing.md`).

### Non-functional requirements

- NFR-001. THE shared library changes of PL-012 SHALL compile under the strict TypeScript configuration with no `any` lacking a justified comment.
- NFR-002. THE catalog validator, backoff schedule, version guard and saga model SHALL be pure functions or classes with no framework, ORM or broker import, unit-tested without I/O.
- NFR-003. THE Integration_Catalog validation SHALL complete in a single Nx target without containers.
- NFR-004. THE Outbox_Relay SHALL publish a committed row within three poll intervals when the broker is healthy (engineering target, OD-02).
- NFR-005. THE Consumer_Runtime SHALL keep the number of unacknowledged messages per queue at or below the configured prefetch.
- NFR-006. THE PL-012 changes to `libs/backend/common` SHALL remain backward compatible for the existing in-memory doubles and tests until each service adopts the transactional ports.
- NFR-007. THE PL-012 tooling SHALL add no runtime dependency to a service beyond packages already in the workspace (`amqplib`, `ajv`, `yaml`, `zod`, `fast-check`, `prisma`). Any other package needs approval (OD-13).

### Security requirements

- SEC-001. THE Internal_API register SHALL require a Service_Token on every `/internal/v1` operation and SHALL record the audience and scopes it checks.
- SEC-002. THE Gateway SHALL NOT route `/internal/v1`, and a contract test SHALL fail if any Gateway route table entry or Gateway OpenAPI path starts with `/internal`.
- SEC-003. THE DLQ_Replay_Tool and the republish operation SHALL run only on the private network with operator credentials and SHALL write an audit record for every invocation.
- SEC-004. THE Event_Bus credentials SHALL come from environment configuration, never from source control, and `.env.example` SHALL hold placeholders only.
- SEC-005. THE service-token verifier SHALL reject a token whose audience differs from the receiving service or whose scopes do not include every required scope (PL-002 R19, R20).
- SEC-006. THE consumers SHALL treat event content as data and SHALL NOT execute or interpolate payload text into queries or templates without the owning spec's allow-list.

### Privacy requirements

- PRV-001. THE event schemas, fixtures, Outbox rows, DLQ messages, logs, metrics labels and audit records SHALL carry no exact address, private coordinate, contact person, phone number, email address, free-text reason, OTP material or signed URL.
- PRV-002. THE Integration_Catalog validation SHALL run `findPrivateData` over every schema property name and every fixture.
- PRV-003. THE DLQ_Replay_Tool and monitoring SHALL print event identifiers and types but SHALL NOT print payloads by default.
- PRV-004. THE metrics labels SHALL use event types, queue names and result codes, and SHALL NOT use organization identifiers, user identifiers or donation identifiers.
- PRV-005. THE Notification payload rule of `security.md` (no private address or contact in notifications) SHALL hold in the canonical Notification inputs of the catalog.

### Data ownership requirements

- DO-001. THE PL-012 tooling SHALL NOT read another service's database schema. A Reconciliation_Job SHALL read its own schema and the owner's Internal_API.
- DO-002. THE Integration_Catalog and shared library SHALL be the only artifacts shared between services (`libs/contracts`, `libs/backend/common`).
- DO-003. THE Outbox, Inbox, Terminal_Marker and reconciliation records SHALL live in the schema of the service that owns them.
- DO-004. THE Reconciliation_Job SHALL treat the owner's snapshot as authoritative and its own projection as disposable.

### API requirements

- API-001. THE OpenAPI documents SHALL reference one shared components file `libs/contracts/api/shared/components.yaml` (name proposed) for `ErrorEnvelope`, pagination parameters and response, `IdempotencyKeyHeader`, `CorrelationIdHeader` and `NoStoreCacheControl`.
- API-002. EVERY operation SHALL declare the `ErrorEnvelope` for 400, 401, 403, 404, 409, 422, 429, 500 and 503 where applicable, and every state-changing public `POST` SHALL declare the `Idempotency-Key` header parameter.
- API-003. EVERY `/internal/v1` operation SHALL carry tag `Internal`, an `x-required-scopes` list and an `x-timeout-class` value, and SHALL NOT appear in the Gateway OpenAPI document.
- API-004. EVERY `operationId` SHALL be unique across all service documents and SHALL start with the service prefix.
- API-005. EVERY response that carries a snapshot used for a decision, a signed URL, an invitation code or private data SHALL declare `Cache-Control: no-store`.
- API-006. THE contract validation SHALL load every service OpenAPI document and SHALL fail when two documents define the same path under the same prefix, or when a path prefix is not owned by exactly one service in the Gateway route table.
- API-007. THE Gateway route table SHALL include every public prefix of every spec, including `/api/v1/admin` and `/api/v1/audit` (F-19).

### Event requirements

- EVT-001. THE canonical event catalog of the design SHALL be the contract that every Producer_Service implements and every Consumer_Service reads, once the Product Owner accepts it (OD-01).
- EVT-002. THE catalog SHALL cover all 34 event types published or proposed in PL-003, PL-004, PL-007, PL-008 and the shared `AuditEventRecorded`, and the three proposed events of PL-011 (`AccountStatusChanged`, `NoShowAppealSubmitted`, `NoShowAppealResolved`).
- EVT-003. THE catalog SHALL record for every event type each consumer and the spec that declares or needs the consumption.
- EVT-004. WHEN two specs define different field names, types or optionality for one event, THE catalog SHALL define one canonical shape and SHALL list the disagreement as a Finding.
- EVT-005. THE catalog SHALL define `AuditEventRecorded` once, with `sourceAuditEventId`, `actor`, `action`, `resource`, `outcome`, `occurredAt`, `correlationId` and optional `organizationId`, for every producer (F-16).
- EVT-006. THE catalog SHALL define which events no consumer reads in Phase 1 and SHALL flag them `expectedUnroutable` (F-24).

### Failure scenarios

| ID | Scenario | Stable code or observable result | HTTP status |
|---|---|---|---|
| FS-001 | RabbitMQ unreachable during a state change | State change commits, Outbox row waits, `/ready` degraded | not applicable |
| FS-002 | Relay crashes after confirm before marking published | Row republished, consumers skip duplicate | not applicable |
| FS-003 | Consumer crashes after handler commit before ack | Message redelivered, Inbox skips it | not applicable |
| FS-004 | Consumer crashes mid-transaction | Transaction rolls back, Inbox row absent, message redelivered and applied | not applicable |
| FS-005 | Event fails schema validation | Dead-lettered at once, no Inbox row | not applicable |
| FS-006 | Transient dependency failure in a handler | Retried with backoff, then dead-lettered | not applicable |
| FS-007 | Poison message redelivered after crashes | Dead-lettered by `x-delivery-limit` | not applicable |
| FS-008 | Event type published with no binding | Routed to `unroutable.events`, defect reported unless expected | not applicable |
| FS-009 | Release event arrives before creation event | Terminal_Marker written, later creation ignored | not applicable |
| FS-010 | Duplicate delivery of any event | Skipped by Inbox | not applicable |
| FS-011 | Older aggregate version arrives after a newer one | Ignored as stale | not applicable |
| FS-012 | Donation, Organization or Matching unavailable at reserve time | `UPSTREAM_UNAVAILABLE`, nothing written | 503 |
| FS-013 | Dependency exceeds timeout at reserve time | `UPSTREAM_TIMEOUT`, nothing written | 504 |
| FS-014 | Two simultaneous reservations for one donation | One success, one `DONATION_ALREADY_RESERVED` | 409 |
| FS-015 | Donation cannot apply `DonationReserved` | `ReservationRejectedByDonation`, Reservation `REJECTED` | not applicable |
| FS-016 | Replayed request with the same idempotency key | Original result, no second event | per owning spec |
| FS-017 | Projection drifted from the owner | Reconciliation reports drift, rebuild from snapshot | not applicable |
| FS-018 | DLQ message replayed above the maximum count | Tool refuses, message stays in DLQ | not applicable |
| FS-019 | Missing or malformed `correlationId` header | Generated, warning logged | not applicable |
| FS-020 | `/internal/v1` call with user token only or wrong scope | `FORBIDDEN` | 403 |
| FS-021 | Outbox backlog older than `OUTBOX_LAG_DEGRADED_MS` | `/ready` degraded, metric raised | not applicable |
| FS-022 | Schema version unsupported by a consumer | Dead-lettered at once | not applicable |
| FS-023 | Completed Reservation reaches its deadline | No expiry, no event (after F-01 resolution) | not applicable |

### Dependencies

- PL-000: Nx workspace, `libs/backend/common`, `libs/contracts`, `infrastructure/rabbitmq`, baseline migration with `outbox`, `inbox`, `audit_event`, Docker Compose RabbitMQ and PostgreSQL, CI contracts job.
- PL-002: Service_Token verifier, Gateway route table, rate-limit classes. Several pieces are Proposed.
- PL-003 to PL-011: the event and API definitions consolidated here. All are Proposed or DRAFT.
- ADR-0002 (Proposed), ADR-0003 (Proposed), ADR-0005 (Proposed), ADR-0006 (Proposed), ADR-0007 (Proposed).
- `docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md` for header names, pagination and error codes.

### Assumptions

- A-01. Phase 1 runs one replica per service on one Docker Compose host. The relay still takes an advisory lock so that a second replica cannot publish concurrently.
- A-02. Event volume is low (demo and pilot). In-process retry on the consumer delivery and one queue per consumer are acceptable. A delayed-retry queue tier is not built (YAGNI) and is revisited if DLQ depth shows transient causes.
- A-03. Retry, backoff, polling and delivery-limit numbers in the design are engineering values, proposed for acceptance under OD-02. They carry no business policy and are configuration, not constants.
- A-04. Published Outbox rows are retained until the Product Owner decides retention (OD-04), because republish-for-repair needs them.
- A-05. The audit read-model host (D9) is the Impact Service `admin-read-models` module, as PL-011 assumes, until OD-08 is decided.
- A-06. No event schema file exists yet (`libs/contracts/events` holds only a README), so canonical shapes can change without a deprecation window until the first producer ships.
- A-07. Services other than the skeleton do not exist yet. Cross-service integration tests are written against the shared harness and become runnable as each service lands.
- A-08. The canonical catalog adopts the resolutions marked "recommended" in the Findings register. Alternatives are listed so the Product Owner can choose.
- A-09. A recorded Finding changes no other spec until accepted. Until then PL-012 documents the proposed canonical shape and the consuming specs keep their text.
- A-10. UI end-to-end tests depend on the PL-001 feature libraries that are not built. API-level end-to-end tests through the Gateway stand in until then.
- A-11. Tracing (OpenTelemetry) stays optional. The Correlation_ID is the required trace link (OD-15).

### Open decisions for Product Owner

Each item names the assumption used meanwhile and the tasks that stay blocked.

- OD-01. Acceptance of each Finding resolution and of the canonical event catalog as the contract. Assumption: the recommended resolution (A-08). Blocks: every `BLOCKED` change-request task in `tasks.md`.
- OD-02. Acceptance of the proposed engineering values: `OUTBOX_POLL_INTERVAL_MS` 1000, relay batch 50, `CONSUMER_MAX_RETRIES` 4 (five attempts), `CONSUMER_BACKOFF_MS` 500 doubling with full jitter and an 8000 ms cap, prefetch 10 (1 for order-sensitive queues), `x-delivery-limit` 10, `OUTBOX_LAG_DEGRADED_MS` 30000, unroutable queue TTL 7 days, DLQ replay maximum 3. Assumption: these values in `.env.example` placeholders only until accepted.
- OD-03. Length of the schema deprecation window. None is set. Assumption: not needed before the first breaking change.
- OD-04. Retention of published Outbox rows, Inbox rows, DLQ messages and unroutable messages. Assumption: no deletion (`OUTBOX_PUBLISHED_RETENTION_DAYS` and `INBOX_RETENTION_DAYS` unset). Retention is on the "not decided" list of `business-rules.md`.
- OD-05. Availability handling in Matching: option A (Donation emits `DonationUpdated` on availability change, Matching ignores Reservation events, recommended) or option B (reservation-keyed overlay in Matching). Assumption: option A (F-04, F-05).
- OD-06. Whether and when the system may release or cancel a Reservation without a user action: on `DonationCancelled`, on `OrganizationSuspended`, on Fulfillment terminal failure (`FAILED_DELIVERY`, `FAILED_PICKUP`, `CANCELLED` by incident termination). `business-rules.md` forbids silent auto-release outside a defined policy. Assumption: none of these releases is applied. They stay as Findings F-12 and are documented as unapplied until decided.
- OD-07. Notification recipient resolution (F-15): membership projection from `MembershipChanged` plus a snapshot route, or organization-addressed notifications resolved at read time. Assumption: organization-addressed (recommended), pending the PL-009 owner.
- OD-08. Audit read-model host (D9), also PL-003 OD-16 and PL-010 OD-01. Assumption: Impact Service.
- OD-09. Shape of the republish and DLQ replay operations (internal route with scope `events:republish` versus a CLI inside the service container) and who may invoke them. Assumption: CLI inside the service container run by an Operator, each run audited.
- OD-10. Donation events carry a public projection block (event-carried state, recommended) versus consumers fetching the Donation snapshot after each event (F-10). Assumption: public projection block.
- OD-11. Reconciliation schedule, thresholds and alert routing. No alerting infrastructure exists (`infrastructure/monitoring` is empty). Assumption: metrics and logs only, run on demand and on a fixed interval proposed in the design.
- OD-12. Prefetch 1 for order-sensitive queues in addition to Terminal_Markers. Assumption: both until Terminal_Markers are proven.
- OD-13. Any new package (for example a container test helper). Assumption: none, existing Docker Compose pattern is used.
- OD-14. Whether API-level end-to-end tests are enough for Phase 1 CI cost, with UI end-to-end deferred to PL-001 feature work. Assumption: yes (A-10).
- OD-15. OpenTelemetry tracing and W3C `traceparent` propagation. Assumption: not built in PL-012.
- OD-16. Owner and contract of Image_Reference issuance between Donation and the AI service (F-18).
- OD-17. Gateway route prefixes `/api/v1/admin` and `/api/v1/audit` and the overlap with `/api/v1/impact/audit-events` (F-19).
- OD-18. Acceptance of the scope naming convention `<provider>:<verb>-<noun>` and the scope register (F-22).
- OD-19. Change control for PL-000 library behavior: PL-012 changes the semantics of `Inbox`, `AmqpConsumer.emit` and `OutboxStore` that PL-000 accepted (F-07, F-26). This is a change to an approved baseline, so it needs explicit approval.

### Findings register

Severity: **S1** breaks a critical invariant or can lose or corrupt state. **S2** an integration cannot work as written. **S3** naming, documentation or hygiene. "Resolution" is the proposal. Status of every Finding at authoring time is `OPEN` (FR-013). Spec references use the identifiers of the cited spec.

| ID | Sev | Specs | Finding and evidence | Proposed resolution (recommended first) |
|---|---|---|---|---|
| F-01 | S1 | PL-007, PL-008, PL-004, PL-009 | No service moves a Reservation to a completed state. PL-007 has no `COMPLETED` status and consumes neither `RecipientReceiptConfirmed` nor `DonationCompleted`. A finished Reservation stays `ACCEPTED`, keeps the active-reservation slot, and the expiry sweep (PL-007 FR-050) later emits `ReservationExpired` for a completed donation. PL-009 would notify "reservation expired", and PL-008 FR-006 opens `UPSTREAM_CANCELLED_AFTER_CUSTODY` for fulfillments in custody. The sweep also ignores custody, so a reservation whose food is already picked up can expire. | CR-007-A: add terminal status `COMPLETED`, consume `DonationCompleted` (carries `reservationId`), exclude `COMPLETED` from the unique index and sweep. CR-007-B: consume `FulfillmentPickedUp`, store `custodyStartedAt`, exclude from sweep. CR-008-A: ignore `ReservationExpired` for `COMPLETED` Fulfillments explicitly. |
| F-02 | S1 | PL-007, PL-004 | PL-004 FR-080 requires `validatedDonationVersion` in `DonationReserved`. PL-007's payload (`reservationId`, `donationId`, `ngoOrganizationId`, `fulfillmentMode`, `aggregateVersion`, `occurredAt`) has no such field, and `aggregateVersion` is the Reservation's version. Donation cannot perform the version match and would reject every reservation or accept without the check. Donor organization is also absent (needed by Notification, F-15). | CR-007-C: add `validatedDonationVersion` (from the Reservation's stored `donationAggregateVersion`), `donorOrganizationId` and `collectionDeadline` to `DonationReserved`. Reservation sets `aggregateVersion` to its own version. |
| F-03 | S1 | ADR-0006, PL-000, PL-007, PL-004, PL-010 | ADR-0006 and PL-000 say Reservation "cancels and releases" on `ReservationRejectedByDonation`. PL-007 FR-021 sets `REJECTED` and emits nothing. Consumers that counted the reservation never learn it ended: Impact keeps `reservedQuantity`, because PL-010 does not consume `ReservationRejectedByDonation` and the topology does not bind it to Impact. | Keep `REJECTED` (a distinct, auditable fact). CR-010-A: Impact consumes `ReservationRejectedByDonation` and clears the reservation's reserved quantity. Update ADR-0006 wording: reject frees the active slot. No new event. |
| F-04 | S1 | PL-006, PL-004, PL-010, PL-007 | Version-space collision. Matching applies `DonationReserved` (Reservation version) and `DonationCompleted` (Fulfillment version) to the Donation projection under "strictly greater `aggregateVersion`" (PL-006 FR-003) and merges them into `listingStatus`, which Donation does not change on reservation (it changes `availabilityStatus`). Donation's own stale rule (PL-004 FR-089) compares a foreign version with its own. PL-010 Property 6 keeps one watermark per `SourceEventType`, which breaks when one donation has several reservations over time. | Recommended (OD-05 option A): Matching takes availability only from Donation events (F-05) and drops `DonationReserved`, `DonationCompleted`, `ReservationCancelled`, `ReservationExpired` bindings. Rule FR-052 and FR-054 for Cross_Aggregate_Event consumers. CR-006-A, CR-004-A, CR-010-B. Alternative B: reservation-keyed overlay table in Matching. |
| F-05 | S1 | PL-004, PL-006 | Donation emits nothing when `availabilityStatus` changes. PL-004 states Donation "does not announce reservation success", and FR-081 (release) emits no event. Matching has no event that makes a released donation reservable again, or that hides a reserved one before Donation applies it. | CR-004-B: emit `DonationUpdated` with `changedFieldCodes` containing `AVAILABILITY_STATUS`, plus `availabilityStatus` and `reservable`, on every availability change, in the same transaction. |
| F-06 | S1 | PL-004, PL-008, PL-000 library | Release-before-reserve race. `AmqpConsumer` handles up to `prefetch` messages concurrently with in-process retry. If `DonationReserved` fails once and retries while `ReservationCancelled` is processed, Donation ignores the release (PL-004 FR-081: identifier differs or not `RESERVED`), then applies `DonationReserved`. The donation stays `RESERVED` for a cancelled reservation. Fulfillment has the same shape: `ReservationCancelled` before `ReservationAccepted` leaves an orphan Fulfillment. | CR-004-C, CR-008-B: Terminal_Marker (FR-053). Prefetch 1 on order-sensitive queues meanwhile (FR-055). Property test of the saga model (P5). |
| F-07 | S1 | PL-000 library, ADR-0007, PL-004, PL-006, PL-008 | `Inbox.process` records `(eventId, consumer)` through a store that is not tied to the handler's transaction, and removes the row on failure. A crash between the record and the effect leaves the Inbox row without the effect, and the redelivery is skipped as a duplicate (lost event). `HandlerContext.emit` publishes directly to the broker, so an event caused by a consumer (for example `ReservationRejectedByDonation`) can be lost after the handler commits. ADR-0007 section 3 and PL-006 FR-005 and PL-008 FR-009 require the Inbox write in the effect transaction. | CR-000-A (OD-19): transaction-bound `InboxStore.tryRecord(tx, ...)`, handler receives `tx`, `emit` writes to the Outbox through `tx`. Keep the in-memory doubles. |
| F-08 | S2 | PL-007, PL-004, PL-003, PL-006 | Reserve-time contracts disagree. Donation reservability: PL-007 expects `{status, aggregateVersion, quantity, unit, collectionDeadline}`, PL-004 FR-090 returns `version`, `listingStatus`, `availabilityStatus`, `holds`, `currentQuantity`, `reservable` and reason codes. Organization eligibility: PL-007 expects `verificationStatus` and `callerMembership{active, role}`, PL-003 returns `status` and `callerMembership?{role, status}`. Matching evaluate: PL-006 takes `{donation: DonationSnapshot, organization, policyVersionId?, includeScore}` and returns `{result{status, failedChecks}, score?, policyVersionId}`, PL-007 sends the reservability snapshot only and reads `{eligible, policyVersion, failedCheck?}`. The six checks need handling and storage tags and the pickup window, which the PL-004 reservability response does not list. | One canonical shape per operation in the Internal_API register (design). Reservation calls Donation reservability (decision) and Donation snapshot (checks), or Donation returns both in one `reservability` response (recommended: single call, superset). CR-007-D, CR-006-B, CR-004-D. |
| F-09 | S2 | PL-008, PL-010, PL-004, PL-011, PL-009 | Fulfillment payloads lack the keys other specs read. `FulfillmentPickedUp`, `FulfillmentDelivered`, `RecipientReceiptConfirmed`, `DeliveryTaskAssigned`, `QuantityDiscrepancyReported`, `IncidentOpened/Resolved`, `PickupDetailsRevoked` carry `fulfillmentId` but not `donationId`, `reservationId` or organization ids. PL-010 reads `donationId`, `reservationId`, `fulfillmentMode`, `confirmedQuantity` (PL-008: `recipientReceivedQuantity`), `correctedQuantity` and `reasonCode` (PL-008: `previousQuantity`, `declaredQuantity`, `stage`, no code). PL-004 FR-085 needs `IncidentOpened` to name a Donation. PL-011 needs `severity?`, `donationId`, `reservationId`, `organizationId`. PL-010 has no consumer for `VerifiedQuantityCorrected` or `DeliveryTaskAssigned` (needs `deliveryOrganizationId`). | CR-008-C: FR-008 correlation block on all Fulfillment events, `fulfillmentMode` on picked-up and delivered, coded `reasonCode` field (enum) beside free text kept out. CR-010-C: Impact consumes `VerifiedQuantityCorrected` and `DeliveryTaskAssigned`, uses canonical names. |
| F-10 | S2 | PL-004, PL-006, PL-010 | `DonationPublished` carries only `categoryCode`, quantity, unit and deadline. Matching's projection (PL-006 FR-001) needs approximate location, handling and storage tags and pickup window. PL-010 reads `localityLabel` and public coordinates. | OD-10 recommended: CR-004-E adds a `publicView` block (public-safe fields only) to `DonationPublished` and `DonationUpdated`. Alternative: consumers fetch `/internal/v1/donations/{id}/snapshot` after each event. |
| F-11 | S2 | PL-000 generator, PL-003 to PL-011 | Topology differs from the specs. See the table "Topology versus spec consumers" in the design. Summary: bindings missing for `OrganizationReactivated` (Donation, Notification, Matching), `OrganizationRejected` (Notification), and for Impact's `ReservationCancelled`, `ReservationExpired`, `DonationCancelled`, `DonationExpired`, `ReservationRejectedByDonation`. Six Reservation bindings and two Matching bindings have no consumer in the specs. Seven catalog events have no `EVENTS` entry, so they are dropped silently (no binding, no alternate exchange). PL-011 needs status-event bindings on `audit-read-model.events`. | Generate topology from the catalog (FR-020). Alternate exchange (FR-024). Apply the design table. |
| F-12 | S2 | PL-007, PL-004, PL-008 | Reservation reacts to nothing that makes it end. PL-007 FR-080 records `DonationCancelled`, `DonationExpired` and `DonationUpdated` for display only. PL-004 FR-066 lets a donor cancel a donation that is `RESERVED`. The Reservation stays active until its deadline. Fulfillment (PL-008 FR-005, FR-006) ends its own work on `DonationCancelled`. PL-008 FR-086 leaves Reservation and Donation untouched after a terminal failure (its OD-10). The topology binds `OrganizationSuspended`, `DonationPaused`, `IncidentOpened/Resolved` and `MembershipChanged` to Reservation, but PL-007 consumes none of them. | Document the intended chain; apply only after OD-06: CR-007-E Reservation consumes `DonationCancelled` and cancels (actor `system:donation-service`, reason `DONATION_CANCELLED`). Fulfillment terminal failure propagation event `FulfillmentFailed` proposed, not applied. Remove unconsumed bindings. |
| F-13 | S2 | PL-008, PL-004 | PL-008 FR-008 sets a Hold on any `DonationPaused` and has no release path. Donation emits `DonationUpdated` when a Hold is released (PL-004 FR-084, FR-086), but Fulfillment neither consumes nor is bound to it. PL-008 does not distinguish `pauseKind` `DONOR` from `HOLD`. | CR-008-D: consume `DonationUpdated`, release the donation-sourced Hold when `reservable` and no active hold; apply Hold only for `pauseKind = HOLD`. Add binding. |
| F-14 | S2 | PL-010, PL-004 | PL-010 sets `ENDED_WITHOUT_COMPLETION` on `ReservationCancelled` and `ReservationExpired`. After either, Donation returns to `AVAILABLE` (PL-004 FR-081) and can be reserved and completed again. The funnel would be ended while the donation is live. | CR-010-D: on reservation end events clear that reservation's stage quantities only. End the funnel on `DonationCancelled` and `DonationExpired`. Key watermarks per source aggregate (FR-054). |
| F-15 | S2 | PL-009, PL-007, PL-004 | PL-009 FR-004 forbids a synchronous call and resolves recipients from the payload plus its own data, but a Recipient is `(userId, organizationId)` and no event carries user ids. No service gives Notification a membership list. Some events carry only one organization (`DonationReserved`, `ReservationExpired`, `DonationPaused` lack `donorOrganizationId`). PL-009 also treats Fulfillment events as unspecified (OD-06), though PL-008 now defines them, and its inventory omits the topology-bound Fulfillment events. | OD-07: recommended organization-addressed Notification with role target, per-user read state created at read time. Add the correlation block (FR-008) and `donorOrganizationId` to Reservation events. Register Fulfillment consumers now that schemas exist. Alternative: membership projection from `MembershipChanged` plus a snapshot route. |
| F-16 | S2 | PL-011, PL-003, PL-007, PL-008, PL-004 | PL-011 depends on events and routes no producer defines: `AccountStatusChanged` (CR-ORG-3), `NoShowAppealSubmitted`, `NoShowAppealResolved` (CR-RES-1), Incident fields (CR-FUL-1), `GET /internal/v1/audit-events` (CR-ALL-1) in every service, `sourceAuditEventId` in `AuditEventRecorded`, `holdType` (PL-004 names it `holdKind`), a `suspended` flag (PL-003 sends `previousStatus` and `restoredStatus`). Producer `AuditEventRecorded` payloads also differ: PL-003 and PL-004 list `occurredAt`, PL-007 and PL-008 omit it. | Catalog adds the three events and a single `AuditEventRecorded` (EVT-005). CR-003-A, CR-007-F, CR-008-C, CR-ALL-1. Use `holdKind`. PL-011 derives `suspended` from the event type. |
| F-17 | S2 | PL-003, PL-006, PL-004, PL-008 | `OrganizationSuspended` and `OrganizationReactivated` payloads (`organizationId`, `aggregateVersion`, `previousStatus` or `restoredStatus`) omit `organizationType`. Consumers act by type (Fulfillment revokes delivery-partner grants, Donation holds donor donations, Matching changes NGO projections). Matching consumes `OrganizationSuspended` but not `OrganizationReactivated`, so a reactivated NGO stays suspended in discovery. | CR-003-B: add `organizationType` to Organization status events. CR-006-C: Matching consumes `OrganizationReactivated`. |
| F-18 | S2 | PL-005, PL-004 | PL-005 FR-090 expects Donation to issue a signed `Image_Reference` with a published signing mechanism. PL-004 defines no such route, token or contract and does not mention the AI service. | OD-16: CR-004-F define the issuance contract (internal route or signed reference), or PL-005 fetches through a Donation internal route. Until decided PL-005 returns `IMAGE_REFERENCE_INVALID`. |
| F-19 | S2 | PL-002, PL-010, PL-011 | PL-002 R1 lists the routed prefixes. PL-011 adds `/api/v1/admin/**` and `/api/v1/audit/**`, absent from R1. PL-010 also exposes `GET /api/v1/impact/audit-events`, overlapping `GET /api/v1/audit/events`. | OD-17: CR-002-A add the two prefixes. Keep one audit read route (PL-011) and drop or alias the PL-010 route. |
| F-20 | S2 | PL-007, PL-008, PL-004 | Expiry versus Donation expiry ordering. Donation expires only an `AVAILABLE` donation (PL-004 FR-068). When a reservation expires, Donation returns to `AVAILABLE` after the deadline and expires on the next sweep. Between them the donation shows `reservable` per the deadline rule (FR-069), so no defect, but the sequence is undocumented and untested. | Document in the Expire_Saga and test it (design). No CR. |
| F-21 | S3 | PL-007, PL-008 | Internal route naming. `GET /internal/v1/reservations/{donationId}/active` uses a donation id under `reservations`. PL-008 FR-093 needs live status by reservation id. PL-008 lists Reservation as a consumer of `GET /internal/v1/fulfillments/by-reservation/{id}`, but PL-007 never calls it. | CR-007-G: `GET /internal/v1/reservations/by-donation/{donationId}/active` and `GET /internal/v1/reservations/{reservationId}`. Remove the unused consumer from PL-008. |
| F-22 | S3 | PL-002, PL-003 to PL-011 | Scope names are proposed per spec, with no register: `organization:read-membership`, `organization:read-snapshot`, `donation:read-reservability`, `donation:read-snapshot`, `location:read-private` (used by two providers), `matching:evaluate`, `matching:read-policy`, `reservation:read-snapshot`, `fulfillment:read-snapshot`, `audit:read-bulk`. | Scope register in `libs/contracts` (FR-061, OD-18). `location:read-private` stays one scope with the provider as audience. |
| F-23 | S3 | PL-010, PL-011 | PL-011 introduces `admin_inbox` while the baseline has `inbox` with a `consumer` column. Two consumers (PL-010 `impact-service`, PL-011 `audit-read-model`) live in the Impact service with different queues. | Use the baseline `inbox` with distinct consumer names `impact-service` and `audit-read-model`. CR-011-A. |
| F-24 | S3 | PL-003, PL-008, PL-009 | No consumer in Phase 1: `OrganizationRegistered`, `OrganizationPublicProfileChanged`, `DeliveryTaskCreated`. `VerifiedQuantityCorrected` has none in the specs but needs Impact (F-09). `PickupDetailsRevoked` and the delivery events are bound to Notification but PL-009 defers them. | Flag the first three `expectedUnroutable`. Resolve the others in F-09 and F-15. |
| F-25 | S3 | PL-008, PL-009, PL-007, PL-006 | Documentation drift. PL-008 says "seven consumed event types" and lists eight. PL-009 calls Fulfillment "not yet specified". PL-007 says its stubs are used "until PL-005/PL-006 ship", but Donation is PL-004 and PL-005 is the AI service. PL-006 calls Donation "not yet specced". | Doc corrections in the owning specs after acceptance. |
| F-26 | S3 | PL-000 baseline | The baseline `outbox` table has no sequence, aggregate id, attempt count or error code, and `fetchUnsent` has no locking. Ordering rests on `created_at`, which is not strictly monotonic. | CR-000-B: additive migration per service (FR-031), advisory-lock relay (FR-033). |

## Acceptance criteria

- AC-001. WHEN the catalog validator runs, THE Integration_Catalog SHALL pass only if every event has one producer, a schema, a fixture and consumers that match the generated bindings (FR-001 to FR-005, FR-014, FR-027).
- AC-002. WHEN `generate-definitions.mjs --check` runs, THE topology file SHALL equal the generated output (FR-020).
- AC-003. WHEN an event with no binding is published, THE event SHALL appear in `unroutable.events` and the monitoring check SHALL report it unless the catalog flags it expected (FR-024, FR-026).
- AC-004. WHEN a state change commits, THE Outbox row SHALL exist, and WHEN the transaction rolls back, THE Outbox row SHALL not exist (FR-030).
- AC-005. WHEN the broker is stopped and restarted during a stream of state changes, THE relay SHALL publish every row in `seq` order and no row SHALL be lost (FR-032, FR-034).
- AC-006. WHEN the relay is killed after a confirm and before marking a row, THE row SHALL be republished and the consumer effect SHALL occur once (FR-035, FR-040).
- AC-007. WHEN a consumer process is killed between the Inbox insert and the handler commit, THE redelivered event SHALL be applied (FR-040).
- AC-008. WHEN a handler raises a transient error five times, THE message SHALL be in the DLQ, and WHEN it raises a permanent error, THE message SHALL be in the DLQ after one attempt with no Inbox row (FR-043 to FR-045).
- AC-009. WHEN a DLQ message is replayed, THE consumer SHALL process it with the original `eventId` and `correlationId`, and a message replayed above the maximum SHALL be refused (FR-093).
- AC-010. WHEN a request enters the Gateway with `x-correlation-id`, THE same value SHALL appear in service logs, the Outbox row header, the AMQP header, the consumer logs and every event the consumer emits (FR-047, FR-048).
- AC-011. WHEN two reservations for one donation are submitted simultaneously, THE system SHALL create one and reject one with `DONATION_ALREADY_RESERVED` (FR-112).
- AC-012. WHEN Donation cannot apply `DonationReserved`, THE Reservation SHALL end `REJECTED`, the Donation SHALL stay unchanged and no consumer SHALL keep the reservation counted (FR-071, FR-072, F-03).
- AC-013. WHEN `ReservationCancelled` is delivered before `DonationReserved`, THE Donation SHALL NOT become `RESERVED` for that reservation (FR-053).
- AC-014. WHEN `ReservationCancelled` is delivered before `ReservationAccepted`, THE Fulfillment SHALL NOT create a Fulfillment for that reservation (FR-053).
- AC-015. WHEN a Reservation is released, THE Matching projection SHALL show the donation reservable again after Donation emits `DonationUpdated` (FR-073).
- AC-016. WHEN the Fulfillment completes, THE Reservation SHALL reach `COMPLETED`, SHALL NOT expire at its deadline and no `ReservationExpired` event SHALL exist (FR-075, FR-076, FS-023).
- AC-017. WHEN a Fulfillment is `DELIVERED` and no receipt exists, THE donation SHALL NOT be completed and impact SHALL NOT increase (FR-078, FR-087).
- AC-018. WHEN `RecipientReceiptConfirmed` and reconciliation are done, THE system SHALL emit `DonationCompleted` once, and replay of any event of the lifecycle SHALL leave impact unchanged (FR-078, FR-086).
- AC-019. WHEN any dependency of the reserve operation is unavailable, THE Reservation SHALL not be created and the same idempotency key SHALL succeed after recovery (FR-063).
- AC-020. WHEN a Reconciliation_Job finds an `ACCEPTED` Reservation without a Fulfillment, THE job SHALL report drift and republish the unchanged `ReservationAccepted`, and no business status SHALL change (FR-090, FR-091).
- AC-021. WHEN `/ready` is called with RabbitMQ down, THE response SHALL be degraded, and with PostgreSQL down, THE response SHALL be failing (FR-100).
- AC-022. WHEN the Outbox backlog age exceeds the threshold, THE `/ready` outbox check SHALL report degraded and the age metric SHALL be exposed (FR-101, FR-103).
- AC-023. WHEN every event fixture is scanned, THE private-data guard SHALL find no private field (FR-009, PRV-002).
- AC-024. WHEN the OpenAPI documents are validated together, THE result SHALL pass only if shared components are referenced, `operationId` values are unique, internal operations declare scopes and are absent from the Gateway document (API-001 to API-006, SEC-002).
- AC-025. WHEN a consumer fixture is validated against the provider's OpenAPI response schema, THE result SHALL pass for every Internal_API operation in the register (FR-065).
- AC-026. WHEN the E2E suite runs the self-pickup lifecycle through the Gateway, THE system SHALL reach `DonationCompleted`, Reservation `COMPLETED`, Donation `COMPLETED` and verified impact equal to the recipient-confirmed quantity (FR-085).
- AC-027. WHEN the E2E suite runs the delivery lifecycle, THE system SHALL reach the same end state, with `FulfillmentDelivered` adding nothing to impact (FR-085, FR-087).
- AC-028. WHEN the model-based saga test runs with duplicated and reordered events, THE final states SHALL equal the in-order result for every order-tolerant consumer (FR-113).
- AC-029. WHEN the Findings register is checked, THE catalog SHALL list a status for every Finding that changes an event or API and the document SHALL list every proposed Change_Request (FR-013).
