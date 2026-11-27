# ADR-0007: Event reliability (outbox, inbox, retries, dead-letter)

Status: Proposed. Awaiting Product Owner acceptance. Numeric values (retry counts, backoff, polling) are chosen in PL-012.
Date: 2026-11-25

## Context

Services coordinate through RabbitMQ events and cannot share transactions. A state change and its event must not diverge, consumers must tolerate duplicates and reordering, and failing messages must not block the queue. Events must carry a correlation ID and no private address or contact data.

## Decision (proposal)

### 1. Envelope

Every event has: `eventId`, `eventType`, `schemaVersion`, `occurredAt`, `correlationId`, `causationId`, `producer`, `aggregateId`, `payload`. The aggregate version travels in the payload (proposal) so consumers can discard stale events. Events are validated against schemas in `libs/contracts/events`.

Compatibility rule (proposal): additive changes stay within a `schemaVersion`. Breaking changes bump the version, and both versions run during a deprecation window.

### 2. Transactional outbox

The producer writes the `outbox` row in the same transaction as the state change. A relay publishes to the `pantryloop.events` topic exchange with the correlation ID header and marks the row published. If RabbitMQ is down, rows stay unpublished, `/ready` reports degraded, and the relay retries. Delivery is at least once.

### 3. Idempotent consumers (inbox)

Each consumer records `eventId` and consumer name in its `inbox` table with a unique key, in the same transaction as its effect. A duplicate is skipped. Replayed events create no duplicate reservations, handovers, notifications or impact events.

### 4. Ordering and projections

Delivery order is not assumed. Projections store source event time and aggregate version, ignore stale and duplicate events, and are rebuilt from the owner's snapshot API when broken.

### 5. Retries and dead-letter

Retries are bounded with exponential backoff. After retries are exhausted the message goes to a per-consumer dead-letter queue. Counts and delays are configuration (`CONSUMER_MAX_RETRIES`, `CONSUMER_BACKOFF_MS`, `OUTBOX_POLL_INTERVAL_MS`) and their values are set in PL-012, not here. Handling of dead-lettered messages (alerting, replay procedure) is also decided in PL-012.

### 6. Correlation and privacy

The correlation ID is set at the gateway (`x-correlation-id`) and travels in the AMQP header `correlationId` and in the envelope field of the same name. A consumer reads it into its logs and into any event it emits. Events never contain private addresses, phone numbers or emails. `AuditEventRecorded` carries no private data.

### 7. Scope in PL-000

PL-000 builds the interfaces, in-memory doubles, RabbitMQ topology (exchange, per-consumer queues, dead-letter queues) and tests for correlation propagation and dead-lettering. Full relay and consumer behavior is built in later specs.

## Alternatives considered

- Publish after commit without an outbox: an event can be lost if the process dies between commit and publish. Rejected.
- Publish before commit: can announce a change that rolls back. Rejected.
- Distributed transactions or two-phase commit: forbidden in Phase 1.
- Kafka or event sourcing: excluded from Phase 1 by the baseline.
- Exactly-once broker semantics: not available. At-least-once delivery with idempotent consumers is used instead.

## Consequences

- Every service carries outbox and inbox tables and a relay, which adds code and operational surface.
- Consumers must be written and tested for duplicates, reordering and poison messages.
- Event volume is higher than the blueprint list because projections and compensation need extra events (see `design.md` section on events). Those additions are proposals pending approval.
- Dead-letter queues need monitoring, which depends on the observability work in PL-012.
