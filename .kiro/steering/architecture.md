# Architecture

Detailed ownership matrix, REST ownership, event producers and consumers: `.kiro/specs/pl-000-foundation/design.md`. Cross-service decisions: `docs/architecture/adr/`. Items marked (proposal) need Product Owner acceptance.

## Services and data ownership
- API Gateway: token validation, routing, request IDs, rate limits, versioning, safe error envelope. No domain logic, no domain data.
- Organization: organizations, public profiles, private contacts, memberships, roles, verification, service areas, NGO capabilities.
- Donation: donations, images, listing lifecycle, food declarations, public and private location, quantity history.
- Matching: eligibility policy versions, deterministic scoring, explanations, marketplace discovery projection.
- Reservation: reservations, active-reservation integrity, deadlines, cancellation, release, donor approval.
- Fulfillment: fulfillment mode, tasks, assignment, OTP and evidence, location access grants, handover, receipt, reconciliation, incidents, verified completion.
- Notification: templates, preferences, delivery attempts. Privacy-safe payloads.
- Impact: projections from verified events only (consolidated audit read model host is open, see design.md).
- AI Intelligence (Python): suggestions and metadata only. Owns no donation truth or eligibility.

## Data access rules
- One PostgreSQL cluster is acceptable initially. Each service has its own schema, one runtime role and one separate migration role.
- A service reads or writes only its own schema. Other services' data is reached only through that service's APIs or through events and local projections.
- Clients (Angular, Capacitor, Electron) never access the database directly, including through the Supabase Data API or client libraries. All data access goes through the gateway to service APIs.
- No distributed transactions. Use events and compensating steps.

## Communication
REST (`/api/v1`, OpenAPI 3.x) for synchronous calls. Internal service-to-service REST uses `/internal/v1`, which the gateway never exposes. RabbitMQ for asynchronous events.
Event envelope: eventId, eventType, schemaVersion, occurredAt, correlationId, causationId, producer, aggregateId, payload.
Transactional outbox publishes after commit. Consumers are idempotent through an inbox. Retries are bounded with backoff. Poison messages go to a dead-letter queue.
Never put private addresses or contact details in events.

## Internal service-to-service authentication (proposal)
- User-initiated calls carry the user's Supabase token. Every service validates it again and enforces its own authorization. The gateway is not trusted as the only check.
- Service-initiated calls carry a short-lived signed service token with caller identity, audience and scopes. Exact mechanism is finalized in PL-002. PL-000 provides the interface in the common library.

## Donation lifecycle ownership and saga (proposal, finalized in PL-007/PL-008)
Each service owns the status of its own aggregate and changes it only in its own transaction:
- Donation owns listing status (Draft, Published, Paused, Cancelled, Expired). It applies reserved and completed availability only after consuming events.
- Reservation owns reservation status (Reserved, Accepted, Rejected, Expired, Cancelled, No-show).
- Fulfillment owns task, handover, delivery and receipt status, and is the only emitter of `DonationCompleted`.
Coordination is event choreography with compensating steps (no central orchestrator in Phase 1). Each flow (reserve, cancel, expire, complete) gets a documented saga in its spec.

## Reservation-time validation (proposal)
At reserve time Reservation validates synchronously with authoritative data, not projections:
1. Donation internal API returns reservability (status, deadline, quantity, version).
2. Organization internal API returns the eligibility snapshot (verification status, caller membership, capabilities).
3. Matching evaluates the mandatory checks as a pure function over those snapshots under the current policy version.
4. Reservation commits under a partial unique index on active reservations per donation.
If any dependency is unavailable the request fails closed with a stable error, and the client retries with the same idempotency key.

## Projection consistency
Projections (Matching, Reservation, Notification, Impact) are eventually consistent. They support discovery, ranking and display. They never authorize a state change. Each projection stores the source event time and aggregate version and ignores stale or duplicate events. A broken projection is rebuilt from the owner's snapshot API.

## Audit (proposal)
Every service writes its own append-only audit table in its own schema (runtime role has insert and select only). Services also publish `AuditEventRecorded` with no private data. A consolidated audit read model serves admin search.

## Critical invariants
1. At most one active reservation per donation, for the whole quantity. Enforced by a partial unique index plus a transaction.
2. Reservation is concurrency-safe and idempotent.
3. The backend owns every state transition.
4. Completion requires recipient receipt confirmation.
5. Only verified completed quantity counts as impact.
6. AI never certifies food safety or decides eligibility.
7. Exact addresses are released only through purpose-bound, expiring, revocable grants with recorded consent.

## Change control
To change a LOCKED decision, state why, list affected requirements/services/data/contracts/tests, present alternatives, and wait for explicit Product Owner approval. Widening a service's blueprint responsibility counts as a change.

## ADRs (docs/architecture/adr)
0001 hosting and environment. 0002 cross-service address disclosure. 0003 cross-service interaction (lifecycle, projections, internal auth, audit). 0004 to 0007 are written in PL-000 task 22: Angular cross-platform packaging, microservice boundaries and data ownership, reservation integrity, event reliability.
