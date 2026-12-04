# Minimal verified-impact summary design

Status: proposed, not implemented or approved. This describes the smallest
addition to the existing Impact Service, not a change to accepted domain rules.
The current Impact OpenAPI exposes only operational endpoints.

## Proposed read contract

`GET /api/v1/impact/summary` accepts an explicit UTC half-open interval
`[from, to)` and an authorized platform or organization scope. A successful
response contains the interval, scope, number of distinct verified completed
donations, and rescued quantities grouped by `unitCode` as decimal strings.
It also identifies the source event types, projection version, and an honest
processing watermark or freshness state. Do not mix units, assume a conversion,
or claim completeness when replay, event attribution, or reconciliation is
unresolved. Invalid intervals and unauthorized scopes return explicit errors.

The platform view requires platform authorization. Organization views require
current, trusted organization membership and authorization; a caller cannot
choose an arbitrary organization ID. Deny a scoped response if attribution or
authorization cannot be established. Exact role permissions and the scope of
any platform-wide view require approval against the existing contracts.

## Projection and evidence

Impact owns an event-derived projection; there is no synchronous cross-service
quantity read. Consume the approved event stream with a durable inbox unique on
`(consumer, eventId)`, committing inbox and projection changes atomically.
Deduplicate completion by its stable completion/fulfillment identity as well.
Validate producer, event schema, identity and aggregate version; hold missing,
conflicting, stale or out-of-order information for reconciliation rather than
returning a success-shaped total. Replay and recovery must be defined before
claiming a complete historical total.

Only a `DonationCompleted.v1` record backed by the corresponding
`RecipientReceiptConfirmed.v1` is eligible. Published, reserved, picked-up or
delivered-only donations are not rescued impact. Store completion time and
provenance, receipt linkage, decimal verified quantity and unit. Apply an
authorized `VerifiedQuantityCorrected.v1` only after validating identity,
ordering, prior quantity and unit; preserve audit provenance and prevent duplicate
or stale corrections. The approved correction/event-ordering contract must define
how to resolve missing events, mismatches and late corrections.

## Verified contracts and decisions still needed

- `DonationCompleted.v1` has completion, fulfillment, donation and reservation
  IDs, verified quantity, unit and aggregate version, but no organization IDs.
- `RecipientReceiptConfirmed.v1` carries fulfillment/reservation IDs, received
  quantity, unit and aggregate version; it has no donation or organization IDs.
- `VerifiedQuantityCorrected.v1` carries fulfillment ID, before/after values,
  unit and aggregate version; it has no donation ID, organization IDs or reason.
- `DonationPublished.v1` carries donor organization ID and donation ID;
  `DonationReserved.v1` carries NGO organization ID, donation ID and reservation
  ID. These may provide attribution only if their full, ordered, replayable
  lifecycle and cross-event joins are explicitly approved and verified. Missing
  events must not result in guessed tenant ownership.
- Confirm authoritative receipt/completion and correction semantics, producer
  behavior, ordering, replay/backfill, correction audit provenance, membership
  permissions and platform/tenant scope before implementation. Existing event
  schema shapes alone do not prove these contracts or stream completeness.

See the proposed [Impact design](../../.kiro/specs/pl-010-impact-dashboards/design.md)
and the checked-in schemas under [events](../../libs/contracts/events).
No summary endpoint, consumer, projection, or synthetic impact data is supplied
by this proposal.
