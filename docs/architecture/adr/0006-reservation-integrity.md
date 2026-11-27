# ADR-0006: Reservation integrity

Status: Proposed. Awaiting Product Owner acceptance. Finalized in the Reservation spec (PL-007) with the lifecycle matrix.
Date: 2026-11-25

## Context

The critical invariants require at most one active reservation per donation for the whole quantity, a concurrency-safe and idempotent reserve operation, and backend ownership of every state transition. Matching recommendations are a projection and are not a reservation. All mandatory eligibility checks must be re-evaluated at reservation time on authoritative data.

## Decision (proposal)

### 1. Database as final safeguard

The Reservation schema has a partial unique index on donation ID for reservations in an active state. The reservation insert and its outbox row commit in one transaction. Application checks are advisory. Two simultaneous reservations for one donation result in one success and one stable conflict error.

Which statuses count as active is defined in the Reservation spec with the lifecycle matrix. This ADR does not set it.

### 2. Reservation-time validation

Before inserting, Reservation validates synchronously with authoritative data:

1. Donation `/internal/v1` reservability snapshot (status, deadline, quantity, version).
2. Organization `/internal/v1` eligibility snapshot (verification status, caller membership, capabilities).
3. Matching `eligibility/evaluate`, a pure function over those snapshots under the current policy version.

Matching's discovery projection is never used for this decision. An LLM never decides eligibility.

### 3. Fail closed

If any dependency is unavailable, no reservation is created and the client receives a stable error. The client retries with the same idempotency key.

### 4. Idempotency

The reserve request carries an idempotency key. A replay returns the original result and creates no second reservation, outbox event or notification. Key storage and retention values are decided in the Reservation spec.

### 5. Whole quantity, one mode

Reservation covers the whole donation quantity. There is no split allocation. Fulfillment mode (`NGO_SELF_PICKUP` or `DELIVERY_PARTNER`) is exactly one per reservation.

### 6. Reserve saga

1. Reservation commits the reservation and outbox row.
2. Donation consumes `DonationReserved` and marks the donation unavailable.
3. If Donation cannot comply (for example it was paused in between), it emits `ReservationRejectedByDonation`. Reservation cancels and releases with a reason and actor, and the action is audited.

Cancel, expire and complete get their own documented sagas in their specs. Timeouts, reminders, cancellation windows and no-show policy are not decided and are not set here. Release is never silent outside a defined policy.

### 7. Ownership

Reservation owns reservation status. Donation owns listing status and applies reserved availability only after consuming events. Fulfillment alone emits `DonationCompleted`, and completion requires recipient receipt.

## Alternatives considered

- Application-level lock or check only: races under concurrency. Rejected.
- Distributed lock (Redis) as the guarantee: Redis is a cache and rate-limit store, and a lock can expire or be lost. May reduce contention later, never replaces the index.
- Donation Service owns the reservation lock: couples listing and reservation status, against ownership rules.
- Synchronous two-phase update of Donation and Reservation: a distributed transaction, forbidden in Phase 1.
- Use Matching projection for eligibility at reserve time: can be stale. Rejected.

## Consequences

- Reserve depends synchronously on Donation, Organization and Matching, so their outage blocks reservations (fail closed).
- Donation availability lags briefly after a reservation. The unique index prevents double booking in that window.
- Required tests: concurrency (two simultaneous reservations, one succeeds), idempotent replay, fail-closed on each dependency, compensation after `ReservationRejectedByDonation`.
