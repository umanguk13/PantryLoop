# ADR-0003: Cross-service interaction

Status: Proposed. Finalized per flow in PL-002, PL-004, PL-006, PL-007, PL-008 and PL-012.
Date: 2026-11-24

## Context

Services own their data and cannot read each other's tables. Several rules cross service boundaries: one active reservation per donation, reservation-time re-validation, the donation lifecycle, projections, internal authentication and audit.

## Decisions (proposal)

### 1. Lifecycle ownership

Each service owns the status of its own aggregate. Donation owns listing status, Reservation owns reservation status, Fulfillment owns task, handover, delivery and receipt status. Fulfillment alone emits `DonationCompleted`. Donation applies reserved and completed availability only after consuming events.

### 2. Saga style

Event choreography with compensating steps. No central orchestrator in Phase 1. Reserve, cancel, expire and complete each get a documented saga in their spec. Reserve saga compensation: Donation emits `ReservationRejectedByDonation`, Reservation cancels and releases with a reason.

### 3. Reservation-time validation

Reservation validates with authoritative data:

- Donation internal reservability snapshot.
- Organization internal eligibility snapshot.
- Matching `eligibility/evaluate`, a pure function over supplied snapshots, with the current policy version.
  Then it commits under a partial unique index (one active reservation per donation). Unavailable dependency means fail closed. Idempotency key makes retry safe.

### 4. Projection consistency

Projections are eventually consistent and used for discovery and display only. They never authorize a state change. Apply events by aggregate version, ignore stale and duplicate events, rebuild from the owner's snapshot API.

### 5. Internal service authentication

User calls carry the user token, validated again by each service. Service calls carry short-lived scoped service tokens. `/internal/v1` is private-network only. Implementation in PL-002.

### 6. Audit

Each service has an append-only audit table (runtime role insert and select only) and publishes `AuditEventRecorded` without private data. A consolidated read model serves admin search. Hosting that read model in the Impact Service widens the blueprint's Impact Service responsibility and is open decision D9. Alternative: gateway fan-out queries to each service, which is simpler but gives weaker search across services.

### 7. No direct client-to-database access

All data access goes through the gateway to service APIs. The Supabase Data API is disabled or unexposed for service schemas.

## Alternatives considered

- Central orchestrator service: adds a service beyond the blueprint's list. Rejected for Phase 1.
- Shared database reads between services: violates data ownership. Rejected.
- Gateway-only authorization: single point of trust. Rejected, services re-validate.

## Consequences

- More events than the blueprint list (see `design.md` section 6).
- Eventual consistency must be tested explicitly (stale projection, out-of-order events, replay).
- Reservation depends synchronously on Donation, Organization and Matching during a reserve.
