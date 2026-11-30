# PL-012 Design

Status: Proposed, waiting for Product Owner approval of `requirements.md`, this file and `tasks.md`, and specifically of the Findings register resolutions (OD-01) and the engineering values (OD-02). This spec consolidates PL-003 to PL-011 rather than redefining their business rules; every rule cited from another spec is a pointer, not a restatement for approval purposes.

## Overview

PantryLoop's nine services meet only at three seams: synchronous `/internal/v1` calls, RabbitMQ events, and the Gateway's public routing. Each domain spec designed its own side of these seams correctly in isolation. Reading them side by side exposed 26 Findings (`requirements.md`, "Findings register"), eight of them severity S1: a Reservation that never reaches a terminal "done" state, an event missing the field its only legitimate consumer needs to do its job, a version-comparison rule applied across two different aggregates, and a consumer-side idempotency guarantee that the shared library does not actually provide yet.

This design does five things:

1. Defines one canonical **Integration_Catalog** (event producers, consumers, schemas, scopes) that resolves every Finding with a recommended resolution, so that a service team implements against one contract instead of reconciling eleven documents.
2. Fixes the shared library (`libs/backend/common`) so the Inbox write and the handler's effect are atomic, closing F-07, the most structurally important finding.
3. Defines the Reserve, Cancel, Expire and Complete sagas as explicit state machines with compensation, closing F-01 through F-06 and F-12 through F-14.
4. Defines the RabbitMQ topology as generated output of the catalog, closing F-11, F-17 and F-24.
5. Defines reconciliation, replay, health signals and the test strategy that keeps this contract from drifting again.

PL-012 does not implement a domain service. It implements the catalog, the generator, the shared-library fix, and the saga/reconciliation logic as a small library (`libs/backend/integration`, new) that domain services import, plus the test harness that exercises it against the real RabbitMQ and PostgreSQL containers already in `docker-compose.yml`.

## Architecture

### Position in the system

```mermaid
graph TB
    subgraph Services
        ORG[organization-service]
        DON[donation-service]
        MATCH[matching-service]
        RES[reservation-service]
        FUL[fulfillment-service]
        NOTIF[notification-service]
        IMP[impact-service]
        AI[ai-intelligence-service]
    end
    subgraph "libs/backend/integration (NEW, this spec)"
        CAT[Integration_Catalog loader + validator]
        SAGA[Saga models: Reserve, Cancel, Expire, Complete]
        RECON[Reconciliation job runner]
        REPLAY[DLQ replay tool]
    end
    subgraph "libs/backend/common (MODIFIED, this spec)"
        OUTBOX[Outbox: tx-bound]
        INBOX[Inbox: tx-bound, FR-040]
        AMQP[AmqpConsumer: classification, backoff]
    end
    CAT --> |generates| TOPOLOGY[infrastructure/rabbitmq/definitions.json]
    ORG & DON & MATCH & RES & FUL & NOTIF & IMP --> OUTBOX
    ORG & DON & MATCH & RES & FUL & NOTIF & IMP --> INBOX
    INBOX --> AMQP
    AMQP --> MQ[(RabbitMQ pantryloop.events)]
    OUTBOX --> MQ
    SAGA -. consulted by .-> RES
    SAGA -. consulted by .-> DON
    SAGA -. consulted by .-> FUL
    RECON --> |reads snapshot| DON
    RECON --> |reads snapshot| RES
```

### Dependency map

`libs/backend/integration` depends only on `libs/backend/common` and `libs/contracts` (existing Nx boundary rule, `scope:shared`). It introduces no dependency on any domain service. Domain services depend on it the same way they depend on `libs/backend/common` today.

### The Integration_Catalog

A single JSON file, `libs/contracts/events/catalog.json`, validated by `libs/contracts/events/catalog.schema.json`. It is the one artifact every other generated or checked thing (`definitions.json`, the scope register, the Internal_API register, the contract tests) derives from or is checked against.

```ts
interface CatalogEntry {
  readonly eventType: string;                 // PascalCase, matches EventEnvelope.eventType
  readonly producer: ServiceName;              // from libs/contracts OPENAPI_LOCATIONS keys minus api-gateway
  readonly aggregateType: string;               // e.g. "Donation", "Reservation", "Fulfillment"
  readonly schemaVersion: 1;
  readonly schemaPath: string;                  // libs/contracts/events/<EventType>.v1.schema.json
  readonly fixturePath: string;                 // libs/contracts/events/fixtures/<EventType>.v1.json
  readonly consumers: readonly ServiceName[];   // services with a queue binding for this eventType
  readonly orderingCategory: "OWNER_VERSION" | "CROSS_AGGREGATE_GUARDED" | "ADDITIVE_RECORD"; // FR-056
  readonly expectedUnroutable: boolean;         // FR-026, true only for F-24 entries with no consumer yet
  readonly introducedBy: string;                // spec id, e.g. "pl-004", or "pl-012" for a catalog-only addition
  readonly findingIds: readonly string[];       // Findings this entry's shape resolves, e.g. ["F-02"]
}

interface Catalog {
  readonly events: readonly CatalogEntry[];
  readonly internalApis: readonly InternalApiEntry[]; // FR-060
  readonly findings: readonly FindingStatus[];          // FR-013
}

interface InternalApiEntry {
  readonly operationId: string;                 // "<provider>.<verb><Noun>"
  readonly method: "GET" | "POST";
  readonly path: string;                        // "/internal/v1/..."
  readonly provider: ServiceName;
  readonly callers: readonly ServiceName[];
  readonly scope: string;                       // "<provider>:<verb>-<noun>", FR-061
  readonly timeoutClass: "FAST" | "STANDARD";    // FR-060, values in "Internal API timeouts" below
  readonly noStore: boolean;
}

interface FindingStatus {
  readonly id: string;                           // "F-01"
  readonly status: "OPEN" | "ACCEPTED" | "APPLIED" | "REJECTED";
  readonly changeRequestIds: readonly string[];  // "CR-007-A"
}
```

`CatalogEntry.consumers` is the single source the generator reads (FR-020); `infrastructure/rabbitmq/definitions.json` is never hand-edited again. The existing generator script `tools/scripts/rabbitmq/generate-definitions.mjs` is rewritten to read `catalog.json` instead of its inline `EVENTS` map (which is exactly the drift source behind F-11).

### Catalog content: the canonical event list

The table below is the catalog's `events` array in human-readable form, already applying the recommended Finding resolutions. "Canonical payload (key fields)" lists only fields that changed from, or were missing from, the originating spec; see each spec's own design for fields that are unchanged. A row with a Finding id proposes a Change_Request against the named spec; until OD-01 is accepted the owning spec's text is unchanged and this table is the proposal.

| eventType | Producer | Ordering | Canonical payload (key fields) | Consumers | Findings resolved |
|---|---|---|---|---|---|
| `OrganizationRegistered` | organization | ADDITIVE_RECORD | organizationId, organizationType, aggregateVersion, registeredByUserId | *(none; `expectedUnroutable`)* | F-24 |
| `OrganizationPublicProfileChanged` | organization | OWNER_VERSION | organizationId, aggregateVersion, displayName | *(none; `expectedUnroutable`)* | F-24 |
| `OrganizationVerified` | organization | OWNER_VERSION | organizationId, organizationType, aggregateVersion | matching, notification | — |
| `OrganizationRejected` | organization | ADDITIVE_RECORD | organizationId, aggregateVersion, verificationCaseId | notification | F-16 |
| `OrganizationSuspended` | organization | OWNER_VERSION | organizationId, **organizationType**, aggregateVersion, previousStatus | matching, donation, reservation, fulfillment, notification | F-17 |
| `OrganizationReactivated` | organization | OWNER_VERSION | organizationId, **organizationType**, aggregateVersion, restoredStatus | **matching**, donation, notification | F-17 |
| `AccountStatusChanged` (NEW, CR-003-A) | organization | ADDITIVE_RECORD | userId, aggregateVersion, status (`ACTIVE`\|`DISABLED`) | admin read model (impact) | F-16 |
| `VerificationSubmitted` | organization | ADDITIVE_RECORD | organizationId, verificationCaseId, aggregateVersion, attemptNumber | admin read model (impact) | F-16 |
| `NgoCapabilitiesChanged` | organization | OWNER_VERSION | organizationId, aggregateVersion, capabilityVersion, codes | matching | — |
| `OrganizationServiceAreaChanged` | organization | OWNER_VERSION | organizationId, aggregateVersion, activeServiceAreaIds | matching | — |
| `MembershipChanged` | organization | ADDITIVE_RECORD | organizationId, userId, role, action | reservation, fulfillment, notification | — |
| `DonationPublished` | donation | OWNER_VERSION | donationId, donorOrganizationId, aggregateVersion, categoryCode, originalQuantity, originalUnitCode, collectionDeadlineAt, **publicView** (localityLabel, approxLat, approxLng, handlingTags, storageTags, pickupWindowStart, pickupWindowEnd) | matching, impact, notification | F-10 |
| `DonationUpdated` | donation | OWNER_VERSION | donationId, aggregateVersion, reservable, changedFieldCodes, **availabilityStatus**, publicView? | matching, reservation, fulfillment, impact | F-05, F-10, F-13 |
| `DonationPaused` | donation | OWNER_VERSION | donationId, aggregateVersion, pauseKind, holdKind?, reservable | matching, reservation, fulfillment, notification | — |
| `DonationCancelled` | donation | OWNER_VERSION | donationId, donorOrganizationId, aggregateVersion, reasonCode | matching, reservation, fulfillment, notification, impact | F-14 |
| `DonationExpired` | donation | OWNER_VERSION | donationId, aggregateVersion | matching, reservation, impact | F-14 |
| `DonationReserved` | reservation | CROSS_AGGREGATE_GUARDED | reservationId, donationId, **validatedDonationVersion**, **donorOrganizationId**, ngoOrganizationId, fulfillmentMode, **collectionDeadline**, aggregateVersion (Reservation's own) | donation, matching, impact, notification | F-02 |
| `ReservationAccepted` | reservation | CROSS_AGGREGATE_GUARDED | reservationId, donationId, ngoOrganizationId, donorOrganizationId, fulfillmentMode, aggregateVersion | fulfillment, notification | — |
| `ReservationRejectedByDonation` | donation | CROSS_AGGREGATE_GUARDED | donationId, reservationId, aggregateVersion, reasonCode | reservation, notification, **impact** | F-03 |
| `ReservationExpired` | reservation | CROSS_AGGREGATE_GUARDED | reservationId, donationId, ngoOrganizationId, priorStatus, aggregateVersion | donation, matching, fulfillment, notification, **impact** | F-14 |
| `ReservationCancelled` | reservation | CROSS_AGGREGATE_GUARDED | reservationId, donationId, ngoOrganizationId, donorOrganizationId, cancelledBy, noShow, aggregateVersion | donation, matching, fulfillment, notification, **impact** | F-14 |
| `PickupDetailsAuthorized` | reservation | ADDITIVE_RECORD | reservationId, donationId, ngoOrganizationId, consentPolicyVersion, aggregateVersion | fulfillment, notification | — |
| `PickupDetailsRevoked` | fulfillment | ADDITIVE_RECORD | grantId, fulfillmentId, purpose, reasonCode, aggregateVersion | notification | — |
| `DeliveryTaskCreated` | fulfillment | ADDITIVE_RECORD | fulfillmentId, taskId, donationId, aggregateVersion | *(none; `expectedUnroutable`)* | F-24 |
| `DeliveryTaskAssigned` | fulfillment | ADDITIVE_RECORD | taskId, fulfillmentId, **donationId, reservationId**, partnerOrgId, operatorUserId, assignmentMode, aggregateVersion | notification | F-09 |
| `DeliveryTaskReassigned` | fulfillment | ADDITIVE_RECORD | taskId, fulfillmentId, **donationId, reservationId**, previousOperatorUserId, newOperatorUserId, reasonCode, aggregateVersion | notification | F-09 |
| `FulfillmentPickedUp` | fulfillment | CROSS_AGGREGATE_GUARDED | fulfillmentId, **donationId, reservationId**, custodyKind, **fulfillmentMode**, quantity, unitCode, aggregateVersion | reservation, impact, notification | F-01, F-09 |
| `FulfillmentDelivered` | fulfillment | CROSS_AGGREGATE_GUARDED | fulfillmentId, **donationId, reservationId**, quantity, unitCode, aggregateVersion | impact, notification | F-09 |
| `RecipientReceiptConfirmed` | fulfillment | CROSS_AGGREGATE_GUARDED | fulfillmentId, **donationId**, reservationId, recipientReceivedQuantity, unitCode, aggregateVersion | reservation, impact, notification | F-09 |
| `QuantityDiscrepancyReported` | fulfillment | ADDITIVE_RECORD | fulfillmentId, **donationId, reservationId**, stage, previousQuantity, declaredQuantity, unitCode, **reasonCode**, aggregateVersion | impact, notification | F-09 |
| `VerifiedQuantityCorrected` | fulfillment | ADDITIVE_RECORD | fulfillmentId, **donationId**, beforeValue, afterValue, unitCode, **reasonCode**, aggregateVersion | **impact** | F-09, F-24 |
| `DonationCompleted` | fulfillment | CROSS_AGGREGATE_GUARDED | completionId, fulfillmentId, donationId, reservationId, verifiedQuantity, unitCode, aggregateVersion | donation, matching (removed, see below), reservation, impact, notification | F-01, F-04 |
| `IncidentOpened` | fulfillment | ADDITIVE_RECORD | fulfillmentId, incidentId, type, **severity?, donationId, reservationId, organizationId**, aggregateVersion | donation, reservation, notification, admin read model (impact) | F-09, F-16 |
| `IncidentResolved` | fulfillment | ADDITIVE_RECORD | fulfillmentId, incidentId, outcome, **donationId, reservationId, organizationId**, aggregateVersion | donation, reservation, notification, admin read model (impact) | F-09, F-16 |
| `NoShowAppealSubmitted` (NEW, CR-RES-1) | reservation | ADDITIVE_RECORD | reservationId, aggregateVersion, appealStatus, organizationId | admin read model (impact) | F-16 |
| `NoShowAppealResolved` (NEW, CR-RES-1) | reservation | ADDITIVE_RECORD | reservationId, aggregateVersion, appealStatus, organizationId | admin read model (impact) | F-16 |
| `AuditEventRecorded` | every service | ADDITIVE_RECORD | sourceAuditEventId, actor, action, resource, outcome, occurredAt, correlationId, organizationId? | admin read model (impact) | F-16 |

`DonationCompleted`'s Matching binding is **removed** under the recommended F-04 resolution (OD-05 option A): Matching takes availability only from Donation's own `DonationUpdated`/`DonationPaused`/`DonationCancelled`/`DonationExpired` events, never from Reservation's or Fulfillment's events. The same resolution removes Matching's bindings to `DonationReserved`, `ReservationExpired` and `ReservationCancelled`, which the PL-006 design currently merges into `listingStatus` incorrectly (F-04). Donation becomes the only source of availability truth for every downstream projection, consistent with `architecture.md`'s "Donation applies reserved and completed availability only after consuming events" read together with "each service owns the status of its own aggregate" — Matching reading a foreign aggregate's version into its Donation projection's version field was never a sound implementation of that rule.

### Ordering categories (FR-056)

Three categories, declared per catalog entry, drive which consumer pattern a service must implement:

1. **OWNER_VERSION** — the event's `aggregateId` is the consumer's own projected aggregate (for example Matching applying `DonationPublished` to `DonationProjection`). Guard: apply only if `aggregateVersion` is strictly greater than the stored version for that `aggregateId` (FR-051). This is the pattern already correct in PL-006 and PL-010 for same-aggregate events.
2. **CROSS_AGGREGATE_GUARDED** — the event's `aggregateId` belongs to a different aggregate than the one the consumer mutates (for example Donation applying `DonationReserved`, whose `aggregateId` is the Reservation). Guard: never compare `aggregateVersion` against the consumer's own aggregate version (that is F-04's bug). Instead guard by the referenced identifier plus the target's current state, using the Terminal_Marker pattern for the create/release race (FR-052, FR-053).
3. **ADDITIVE_RECORD** — the event creates a new row keyed by `eventId` or by a natural key that is never revised by a later event of the same type (for example `IncidentOpened`, `MembershipChanged`). Guard: Inbox dedup by `(eventId, consumer)` is sufficient; no version comparison is needed (FR-056).

### Topology generation

```mermaid
flowchart LR
    CAT[catalog.json] -->|generate-definitions.mjs| TOPO[infrastructure/rabbitmq/definitions.json]
    CAT -->|same script, --check| CHECK[CI: definitions.json matches catalog]
    TOPO -->|docker compose up| RMQ[(RabbitMQ)]
```

The generator (rewritten, same file path) builds, per consumer named in any `CatalogEntry.consumers`:
- Queue `<consumer>.events` (quorum, dead-letter exchange `pantryloop.events.dlx`, dead-letter routing key `<consumer>.events`, `x-delivery-limit` from OD-02).
- Queue `<consumer>.events.dlq` (quorum).
- One binding per `eventType` that names this consumer.

It additionally declares (new, closing F-11's "dropped silently" half):
- Exchange `pantryloop.events` gets `alternate-exchange: pantryloop.events.unroutable` (FR-024).
- Exchange `pantryloop.events.unroutable` (fanout) bound to queue `unroutable.events` (quorum, TTL from OD-02).
- A `topology.test.ts`-style check (extending the existing `topology.test.ts` in `libs/backend/common`) that every catalog entry with a non-empty `consumers` list has a matching binding set, and every binding corresponds to a catalog entry (FR-027, AC-002).

"Topology versus spec consumers" — bindings the current hand-maintained generator produces that no spec's requirements document currently claims to consume, found by diffing `tools/scripts/rabbitmq/generate-definitions.mjs`'s `EVENTS` map against every `EVT-003`/`EVT-004`/"Event consumption inventory" requirement:

| Binding present today | Spec consumption claim | Resolution |
|---|---|---|
| `donation.events` ← `OrganizationSuspended`, `DonationReserved`, `ReservationExpired`, `ReservationCancelled`, `DonationCompleted`, `IncidentOpened`, `IncidentResolved` | PL-004 EVT-003 lists only outgoing events; FR-080 to FR-087 confirm Donation consumes exactly these seven | Matches. Kept. |
| `fulfillment.events` ← `OrganizationSuspended`, `MembershipChanged`, `DonationPaused`, `DonationCancelled`, `ReservationAccepted`, `ReservationExpired`, `ReservationCancelled`, `PickupDetailsAuthorized` | PL-008 EVT-004 lists exactly these eight (PL-008's own prose undercounts them as seven, F-25) | Matches. Kept. |
| `impact.events` ← `DonationPublished`, `DonationReserved`, `FulfillmentPickedUp`, `FulfillmentDelivered`, `RecipientReceiptConfirmed`, `DonationCompleted`, `QuantityDiscrepancyReported` | PL-010 design lists these seven plus `ReservationCancelled`, `ReservationExpired`, `DonationCancelled`, `DonationExpired`, `OrganizationSuspended`, `OrganizationReactivated` | Missing five bindings. Added (F-14, F-03). |
| `matching.events` ← 13 events including `DonationReserved`, `DonationCompleted` | PL-006 EVT-001 lists these 13 | F-04 removes `DonationReserved`, `DonationCompleted`, `ReservationExpired`, `ReservationCancelled` (4 of the 13); adds `OrganizationReactivated` (F-17, not currently bound at all). Net: 10 bindings. |
| `notification.events` ← 18 events | PL-009 "Event consumption inventory" lists 14 and defers `DeliveryTaskAssigned`, `FulfillmentPickedUp`, `FulfillmentDelivered`, `RecipientReceiptConfirmed`, `DonationCompleted`, `IncidentOpened`, `IncidentResolved`, `PickupDetailsRevoked`, `QuantityDiscrepancyReported` as OD-06 ("registers consumers only once the schema exists") | Now that this spec defines those schemas, PL-009's OD-06 condition is met; its consumers should be implemented (F-15). Also missing: `OrganizationReactivated`, `OrganizationRejected` (F-16). Added. |
| `reservation.events` ← 10 events including `DonationUpdated`, `DonationPaused`, `DonationCancelled`, `DonationExpired` | PL-007 FR-080 records these "for display only", consumes none for status change; also missing `DonationCompleted` and `FulfillmentPickedUp` entirely (F-01) | F-01 adds `DonationCompleted`, `FulfillmentPickedUp`. F-12 (pending OD-06) would add a status effect for `DonationCancelled`; the binding is kept (display-only, FR-080) regardless of OD-06. |
| `audit-read-model.events` ← `AuditEventRecorded` only | PL-011 also needs `OrganizationVerified`, `OrganizationRejected`, `VerificationSubmitted`, `OrganizationSuspended`, `OrganizationReactivated`, `AccountStatusChanged`, `DonationPaused`, `DonationUpdated`, `NoShowAppealSubmitted`, `NoShowAppealResolved`, `IncidentOpened`, `IncidentResolved`, `QuantityDiscrepancyReported` | Missing 13 bindings. Added, all routed to the same `admin-read-model` consumer name used by PL-011's design (F-16, F-23 resolves the queue/consumer naming to reuse the baseline `inbox` table with consumer name `audit-read-model`, distinct from `impact-service`). |

### Shared library changes (closing F-07, F-26)

The current `libs/backend/common/src/inbox.ts` and `messaging.ts` let a consumer's effect and its Inbox row land in different transactions, and `AmqpConsumer.emit` publishes a caused event directly to the broker instead of through the causing handler's own Outbox. Both violate ADR-0007 section 3 ("in the same transaction as its effect") and are the mechanism behind F-07 (a crash can lose an event or mark a lost event as already handled).

```ts
// libs/backend/common/src/inbox.ts — REVISED (backward compatible: Transaction already exists)
export interface InboxStore {
  /** Returns true when newly recorded, false when already recorded. MUST run inside tx. */
  tryRecord(tx: Transaction, eventId: string, consumer: string, at: Date): Promise<boolean>;
}

export class Inbox {
  async process(
    event: unknown,
    // NEW: work receives the same tx the inbox row was written in, and returns the
    // list of events the handler wants to emit; the caller writes them to the Outbox
    // in the SAME tx, closing the emit-outside-the-transaction gap.
    work: (event: EventEnvelope, tx: Transaction) => Promise<readonly DraftEvent[]>,
    uow: UnitOfWork,
  ): Promise<InboxResult> {
    return uow.run(async (tx) => {
      assertValidEvent(event);
      const isNew = await this.store.tryRecord(tx, event.eventId, this.consumer, this.now());
      if (!isNew) return "duplicate";
      const drafts = await work(event, tx);
      for (const draft of drafts) await this.outbox.add(tx, buildCausedEvent(draft, event, this.consumer));
      return "processed";
    });
    // No try/catch-and-forget: uow.run rolls back the whole transaction (inbox row
    // included) on any thrown error, so a failed handler leaves no partial state and
    // the broker's redelivery (unacked message) retries cleanly. This replaces the old
    // forget()-on-failure path, which is now unreachable and removed (NFR-006 keeps the
    // in-memory doubles working: InMemoryInboxStore.tryRecord takes the same no-op tx).
  }
}
```

`AmqpConsumer.handleMessage` changes only in which `Inbox.process` overload it calls; its retry/backoff/classification loop (FR-043 to FR-045, already correct) is unchanged. `HandlerContext.emit` is removed from the public handler signature in favor of returning `DraftEvent[]` from the handler, which is a one-time signature change every future consumer module adopts; existing consumer modules (none shipped yet, since no domain service's event handlers are implemented) are unaffected. This is the single Product Owner approval this spec asks for against an already-accepted PL-000 artifact (OD-19) — everything else in PL-012 is new code or a proposal against not-yet-implemented specs.

### Internal API register and timeouts

Canonical scope naming (closing F-22, OD-18): `<provider-service-noun>:<verb>-<noun>`, verbs limited to `read`, `evaluate`, `republish`. Two services serving the same operation shape (`location:read-private`, served by both Donation and Fulfillment-as-owner... actually only by whichever service owns the address) keep one scope name per *provider*, so `donation:read-private-location` and `organization:read-private-location` are distinct scopes even though both gate "the same kind of disclosure" (F-22's `location:read-private` is renamed per-provider to avoid one scope string spanning two audiences, which `assertIdentityMatches` already keys by `audience` — the rename removes ambiguity for a human reading an access log, not a technical gap).

| operationId | Method, path | Provider | Callers | Scope | Timeout class | Resolves |
|---|---|---|---|---|---|---|
| `organization.getMembershipSnapshot` | GET `/internal/v1/users/{userId}/membership-snapshot` | organization | gateway | `organization:read-membership` | FAST | — |
| `organization.getMembership` | GET `/internal/v1/organizations/{id}/memberships/{userId}` | organization | reservation, fulfillment, donation | `organization:read-membership` | FAST | — |
| `organization.getEligibilitySnapshot` | GET `/internal/v1/organizations/{id}/eligibility-snapshot` | organization | reservation, matching | `organization:read-snapshot` | FAST | F-08 (canonical shape below) |
| `organization.listEligibilitySnapshots` | GET `/internal/v1/organizations/snapshots` | organization | matching | `organization:read-snapshot` | STANDARD | — |
| `organization.getPrivateLocation` | GET `/internal/v1/organizations/{id}/private-location` | organization | fulfillment | `organization:read-private-location` | FAST | F-22 (rename) |
| `donation.getReservability` | GET `/internal/v1/donations/{id}/reservability` | donation | reservation | `donation:read-reservability` | FAST | F-08 (canonical shape below) |
| `donation.getSnapshot` | GET `/internal/v1/donations/{id}/snapshot` | donation | reservation, matching, fulfillment, impact | `donation:read-snapshot` | FAST | — |
| `donation.listSnapshots` | GET `/internal/v1/donations/snapshots` | donation | matching | `donation:read-snapshot` | STANDARD | — |
| `donation.getPrivateLocation` | GET `/internal/v1/donations/{id}/private-location` | donation | fulfillment | `donation:read-private-location` | FAST | F-22 (rename) |
| `matching.evaluateEligibility` | POST `/internal/v1/eligibility/evaluate` | matching | reservation | `matching:evaluate` | FAST | — |
| `matching.getActivePolicy` | GET `/internal/v1/match-policies/active` | matching | reservation | `matching:read-policy` | FAST | — |
| `reservation.getActiveByDonation` | GET `/internal/v1/reservations/by-donation/{donationId}/active` | reservation | donation, matching, fulfillment | `reservation:read-snapshot` | FAST | F-21 (renamed path) |
| `fulfillment.getByReservation` | GET `/internal/v1/fulfillments/by-reservation/{reservationId}` | fulfillment | reservation, impact | `fulfillment:read-snapshot` | FAST | — |
| `fulfillment.listSnapshots` | GET `/internal/v1/fulfillments/snapshots` | fulfillment | impact | `fulfillment:read-snapshot` | STANDARD | — |
| `*.getAuditEvents` (one per service) | GET `/internal/v1/audit-events` | each service | admin read model (impact) | `audit:read-bulk` | STANDARD | F-16 (CR-ALL-1) |

Timeout classes (engineering values, OD-02): `FAST` = 2000 ms (a single-row authoritative read); `STANDARD` = 5000 ms (a paged bulk read). A caller that exceeds the class timeout treats the call as `UPSTREAM_TIMEOUT` (FR-063), identical in effect to `UPSTREAM_UNAVAILABLE` for the purpose of failing the state-changing request closed.

**Canonical `ReservabilitySnapshot` (resolves F-08's Donation half)** — Reservation's reserve use case makes exactly one call to Donation, not two; the response carries both the reservability decision inputs and the fields Matching's checks need, because splitting them into a second call would add a fourth synchronous dependency to the already-synchronous reserve path for no isolation benefit (both calls are to the same service and the same authoritative row):

```ts
interface ReservabilitySnapshot {
  readonly donationId: string;
  readonly donorOrganizationId: string;
  readonly listingStatus: "DRAFT" | "PUBLISHED" | "PAUSED" | "CANCELLED" | "EXPIRED";
  readonly availabilityStatus: "AVAILABLE" | "RESERVED" | "COMPLETED";
  readonly reservable: boolean;
  readonly reasonCodes: readonly string[]; // why reservable=false, [] when true
  readonly collectionDeadline: string;      // ISO 8601 UTC
  readonly currentQuantity: number;
  readonly unitCode: string;
  readonly categoryCode: string;
  readonly handlingTags: readonly string[];
  readonly storageTags: readonly string[];
  readonly pickupWindowStart: string;
  readonly pickupWindowEnd: string;
  readonly aggregateVersion: number;        // Donation's own version -> validatedDonationVersion
}
```

**Canonical `EligibilitySnapshot` (resolves F-08's Organization half)**, aligning PL-007's and PL-003's shapes on PL-003's field names since Organization is the provider:

```ts
interface EligibilitySnapshot {
  readonly organizationId: string;
  readonly organizationType: "DONOR" | "NGO" | "DELIVERY_PARTNER";
  readonly status: "PENDING" | "VERIFIED" | "REJECTED" | "SUSPENDED";
  readonly callerMembership?: { readonly role: string; readonly status: "ACTIVE" };
  readonly capabilityVersion: number;
  readonly serviceAreas: readonly { readonly id: string; readonly geometry: unknown }[];
  readonly aggregateVersion: number;
}
```

**Canonical `eligibility/evaluate` request (resolves F-08's Matching half)**: Reservation sends the two snapshots it already fetched, not a re-derived shape; Matching's `EvaluateEligibilityRequest.donation`/`.organization` fields are typed as `ReservabilitySnapshot`/`EligibilitySnapshot` directly rather than a separately-named `DonationSnapshot`/`OrganizationSnapshot`, closing the "which shape" ambiguity in PL-006's design at the type level.

## Components and Interfaces

### `libs/backend/integration` (new library)

| Component | Responsibility |
|---|---|
| `catalog-loader.ts` | Loads and parses `libs/contracts/events/catalog.json`, typed as `Catalog` above. No I/O beyond `fs.readFileSync`; pure parse/validate split so the validator (Property 1) is testable without touching disk. |
| `catalog-validator.ts` | Implements Property 1: producer uniqueness, schema/fixture existence, consumer-binding set equality, `findingIds` cross-reference into the Findings register. |
| `topology-generator.ts` | Implements Property 2. Pure function `Catalog -> RabbitMqDefinitions`; replaces the inline `EVENTS` map in `tools/scripts/rabbitmq/generate-definitions.mjs`, which becomes a thin CLI wrapper around this function. |
| `ordering-guard.ts` | Three guard functions, one per `orderingCategory` (FR-056): `ownerVersionGuard`, `crossAggregateGuard` (consults a `TerminalMarkerStore`), `additiveRecordGuard` (delegates to Inbox dedup only). |
| `terminal-marker.ts` | `TerminalMarkerStore` port + in-memory double, implementing Property 5. |
| `saga-models.ts` | Pure state machines for Reserve, Cancel, Expire, Complete sagas (the guard predicates referenced by Properties 8, 9, 10), used both by tests and, by import, by each domain service's real handler so the model and the implementation cannot drift silently. |
| `reconciliation-runner.ts` | Generic `ReconciliationJob<TDrift>` runner: `detect(): Promise<TDrift[]>`, `repair(drift): Promise<RepairAction>` where `RepairAction` is a closed union (`{kind: "republish", eventId}` \| `{kind: "rebuild", aggregateId}` \| `{kind: "report-only"}`), enforcing Property 13 at the type level — there is no constructor for a status-mutating repair. |
| `dlq-replay.ts` | `DlqReplayTool` implementing Property 6: `listDeadLettered(queue)`, `replay(messageId, {dryRun})`. |
| `internal-client.ts` | Thin `InternalApiClient` wrapping `fetch` with the timeout classes (FAST 2000 ms / STANDARD 5000 ms) and the `UPSTREAM_UNAVAILABLE`/`UPSTREAM_TIMEOUT` mapping (FR-063), used by every domain service's `Http*Client` adapters so the fail-closed behavior (Property 12) is implemented once. |

### Modified `libs/backend/common` components

| Component | Change |
|---|---|
| `inbox.ts` | `InboxStore.tryRecord` takes a `Transaction`; `Inbox.process` takes a `UnitOfWork` and a `work` callback returning `DraftEvent[]`, written to the Outbox inside the same transaction (closes F-07). See "Shared library changes" above for the full interface. |
| `messaging-amqp.ts` | `AmqpConsumer.handleMessage` calls the revised `Inbox.process` overload; removes `HandlerContext.emit` from the public handler signature (handlers return drafts instead). Retry/backoff loop body is unchanged. |
| `messaging-memory.ts` | `InMemoryInboxStore.tryRecord` accepts a no-op `Transaction` so existing tests keep compiling (NFR-006). |
| `topology.test.ts` | Extended with the catalog-completeness assertion (Property 2's binding-correspondence half). |

### Sequence: Internal_API call through the fail-closed client

```mermaid
sequenceDiagram
    participant SVC as Calling service
    participant CLIENT as InternalApiClient
    participant PROV as Provider service
    SVC->>CLIENT: call(operationId, args, serviceToken)
    CLIENT->>PROV: HTTP request, x-correlation-id, Authorization: Bearer <serviceToken>
    alt response within timeout class
        PROV-->>CLIENT: 200 + snapshot (Cache-Control: no-store where required)
        CLIENT-->>SVC: typed snapshot
    else timeout exceeded
        CLIENT-->>SVC: throw UpstreamTimeoutError (FR-063)
    else connection refused / 5xx
        CLIENT-->>SVC: throw UpstreamUnavailableError (FR-063)
    end
    Note over SVC: caller never retries inside the request (Property 12); nothing is written before this call returns successfully
```

## Data Models

### Catalog and topology (delta over `libs/contracts`)

```
libs/contracts/events/
  catalog.json                       # NEW: the Catalog structure above
  catalog.schema.json                # NEW: JSON Schema for catalog.json
  <EventType>.v1.schema.json         # one per catalog event, strict (additionalProperties: false)
  fixtures/<EventType>.v1.json       # one valid sample per event, scanned by findPrivateData
  internal-api-register.json         # NEW: the InternalApiEntry[] array, scope source of truth
```

No Prisma schema or migration is added by PL-012: `TerminalMarker`, reconciliation watermarks and replay counters are additive columns/tables each owning service adds in its own `prisma/` folder when it implements the corresponding saga step, not a PL-012-owned schema (`architecture.md`: services never share a schema). The shapes below are the column-level contract every owning service's migration must satisfy; PL-012 defines the shape, the owning service's spec/task applies it.

```ts
// Owned by Reservation (CROSS_AGGREGATE_GUARDED consumer side of Donation's and Fulfillment's events,
// and the two new guard columns used by the Expire Saga, Property 9):
interface ReservationTerminalMarkerRow {
  readonly reservationId: string;        // PK, this service's own id space
  readonly terminalStatus: "REJECTED" | "CANCELLED" | "EXPIRED";
  readonly recordedAt: Date;
}
// Additive to Reservation's own aggregate (not a new table):
//   custodyStartedAt: Date | null   -- set on FulfillmentPickedUp, read by the expiry sweep (Property 9)
//   (status already includes COMPLETED, terminal, excluded from the active-reservation unique index)

// Owned by Donation (CROSS_AGGREGATE_GUARDED consumer side of Reservation's events):
interface DonationTerminalMarkerRow {
  readonly reservationId: string;        // the foreign reference being guarded, not Donation's own id
  readonly outcome: "REJECTED_BY_DONATION" | "RELEASED";
  readonly recordedAt: Date;
}

// Owned by Fulfillment (same pattern, keyed by reservationId before a Fulfillment row may exist):
interface FulfillmentTerminalMarkerRow {
  readonly reservationId: string;
  readonly outcome: "CANCELLED" | "EXPIRED" | "REJECTED";
  readonly recordedAt: Date;
}

// Owned by each service that runs a Reconciliation_Job (RJ-01 to RJ-05, RJ-07):
interface ReconciliationRunRow {
  readonly jobId: string;                // "RJ-01" etc.
  readonly runAt: Date;
  readonly driftDetected: number;
  readonly repaired: number;
  readonly reportOnly: number;
}

// Owned by the service operating the DLQ_Replay_Tool against its own queues (every service):
interface ReplayCounterRow {
  readonly originalEventId: string;      // PK
  readonly replayCount: number;
  readonly lastReplayedAt: Date;
}
```

### Outbox row additions (F-26, additive migration per service)

```ts
interface OutboxRow {
  // existing PL-000 baseline columns: event_id, event_type, payload, headers, created_at, published_at
  readonly seq: bigint;          // NEW: monotonic per-service sequence, generated column or identity
  readonly aggregateId: string;  // NEW: denormalized from payload for the relay's ordering and for RJ-02
  readonly attemptCount: number; // NEW: publish attempts, for diagnosing a stuck row
  readonly lastErrorCode: string | null; // NEW
}
```

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Catalog validation accepts only a fully-resolved catalog

*For any* generated catalog data structure, validation succeeds if and only if every event has exactly one producer, a schema file reference, a fixture reference, and a `consumers` list that is set-equal to the generated topology's binding consumers for that event type; any event missing one of these, or any binding with no corresponding catalog entry, is reported.
**Validates: Requirements FR-001, FR-002, FR-004, FR-005, FR-014, FR-027, AC-001**

### Property 2: Topology generation is deterministic and catalog-complete

*For any* valid catalog, generating the topology twice produces byte-identical output, every catalog entry with a non-empty `consumers` list produces a binding for the exact set of named consumers, and every event type with an empty `consumers` list produces no binding and is classified `expectedUnroutable` only if the catalog says so.
**Validates: Requirements FR-020, FR-021, FR-024, FR-026, AC-002, AC-003**

### Property 3: Inbox processing is atomic and exactly-once-effective

*For any* event and any handler that either succeeds or throws, redelivering the same event any number of times, in any mix of orders relative to a prior failed attempt, results in the handler's effect (its database writes and the events it causes) being durably applied exactly once if it ever succeeds, and the Inbox row for `(eventId, consumer)` exists if and only if that effect is durably applied.
**Validates: Requirements FR-040, FR-041, FR-042, AC-006, AC-007**

### Property 4: Retry classification and backoff are deterministic

*For any* sequence of handler outcomes (a mix of `TRANSIENT` and `PERMANENT` failures and an eventual success or exhaustion) and any configured `maxAttempts`, the number of attempts made before dead-lettering equals 1 for a `PERMANENT` failure and equals `min(maxAttempts, attempts until success)` for `TRANSIENT` failures, the delay before attempt *n+1* is always within `[0, base * 2^(n-1)]` (full jitter), and no Inbox row is written for a `PERMANENT` failure.
**Validates: Requirements FR-043, FR-044, FR-045, AC-008**

### Property 5: Terminal-before-creation ordering never produces an inconsistent target state

*For any* pair of events where one creates a reference to an aggregate (`DonationReserved` referencing a `reservationId`, `ReservationAccepted` referencing a `reservationId`) and the other is that same reference's terminal/release event (`ReservationCancelled`, `ReservationExpired`, `ReservationRejectedByDonation`), delivering the terminal event before the creation event, in either order and with either or both duplicated, results in the same final state as delivering the terminal event strictly after the creation event: the referenced entity is never left active.
**Validates: Requirements FR-052, FR-053, AC-013, AC-014**

### Property 6: DLQ replay preserves identity and respects the replay ceiling

*For any* dead-lettered message and any number of prior replay attempts recorded for it, replaying it again republishes the message with the same `eventId` and `correlationId` and an incremented `x-replay-count` header when the prior count is below the configured maximum, and is refused without republishing when the prior count is at or above the maximum.
**Validates: Requirements FR-093, AC-009**

### Property 7: Correlation ID is preserved end-to-end

*For any* valid correlation ID entering through an HTTP request or an AMQP message, every event written to an Outbox during that request or that message's handling carries the same correlation ID in its envelope and AMQP header, and every event caused by a consumed event carries `causationId` equal to the consumed event's `eventId`.
**Validates: Requirements FR-047, FR-048, AC-010**

### Property 8: The Reserve Saga's rejection path excludes the donation from every active count

*For any* sequence culminating in Donation emitting `ReservationRejectedByDonation` for a Reservation in `RESERVED`, the resulting Reservation state is `REJECTED`, that donation is absent from Donation's own active-reservation state, and the reservation is absent from the set of reservations Impact (or any other consumer) counts as reserved.
**Validates: Requirements FR-071, FR-072, AC-012**

### Property 9: A completed Reservation is permanently excluded from expiry

*For any* Reservation that has reached `COMPLETED` through the Complete Saga, running the expiry sweep's eligibility predicate against it at any later time, any number of times, never selects it, and no `ReservationExpired` event is ever produced for it.
**Validates: Requirements FR-075, FR-076, FR-077, AC-016**

### Property 10: Completion requires both delivery and receipt, never delivery alone

*For any* sequence of lifecycle events applied to the Impact funnel reducer that includes `FulfillmentDelivered` but no `RecipientReceiptConfirmed` for the same `fulfillmentId`, the reducer's `recipientConfirmedQuantity` and `verifiedCompletedQuantity` remain unset, regardless of how many times `FulfillmentDelivered` is replayed.
**Validates: Requirements FR-078, FR-086, FR-087, AC-017**

### Property 11: Lifecycle event processing is idempotent under arbitrary duplication

*For any* valid, causally-ordered sequence of donation-lifecycle events and any sequence formed by inserting arbitrary duplicates of events already in it at arbitrary positions, applying the duplicated sequence through the Inbox-guarded reducer produces a final state identical to applying the original sequence once.
**Validates: Requirements FR-040, FR-046, FR-078, AC-018**

### Property 12: Reserve fails closed and is retry-safe across a dependency outage

*For any* reserve request and any pattern of a synchronous dependency (Donation, Organization or Matching) being unavailable on the first attempt and available on a retry with the same idempotency key, the first attempt creates no Reservation row, no Outbox row and no Audit_Event, and the retried attempt succeeds exactly as a fresh request would.
**Validates: Requirements FR-063, FR-064, AC-019**

### Property 13: Reconciliation repair is limited to republish and rebuild, never a status mutation

*For any* detected drift matching one of the Reconciliation_Job rules (an `ACCEPTED` Reservation with no Fulfillment past the expected delay, a projection row behind the owner's snapshot), the repair action the job takes is exactly republish-unchanged or rebuild-from-snapshot, and no business status field reachable from that repair changes value.
**Validates: Requirements FR-090, FR-091, FR-092, AC-020**

### Property 14: Outbox backlog readiness threshold is a pure function of age and limit

*For any* oldest-unpublished-row age and any configured `OUTBOX_LAG_DEGRADED_MS`, the readiness check reports `degraded` if and only if the age strictly exceeds the threshold, and reports `ok` otherwise, including at the exact boundary.
**Validates: Requirements FR-101, AC-022**

## Reserve, Cancel, Expire and Complete sagas

Each saga is event choreography with compensation (ADR-0003 section 2), no central orchestrator. The table format matches `requirements.md` FR-080: owner, local transaction, event, compensation, terminal state.

### Reserve Saga (forward path, unchanged from ADR-0006/PL-007 design; shown for completeness)

```mermaid
sequenceDiagram
    participant NGO as NGO caller
    participant RES as Reservation
    participant DON as Donation
    participant ORG as Organization
    participant MATCH as Matching
    NGO->>RES: POST /api/v1/reservations
    RES->>DON: GET reservability (FAST timeout)
    RES->>ORG: GET eligibility snapshot (FAST timeout)
    RES->>MATCH: POST eligibility/evaluate (FAST timeout)
    Note over RES: any failure above -> UPSTREAM_UNAVAILABLE/TIMEOUT, nothing written (Property 12)
    RES->>RES: BEGIN; INSERT reservation RESERVED (unique index); INSERT outbox DonationReserved{validatedDonationVersion}; COMMIT
    RES->>DON: (async) DonationReserved
    alt Donation can comply
        DON->>DON: availabilityStatus=RESERVED; emit DonationUpdated{AVAILABILITY_STATUS}
    else cannot comply (version mismatch, hold, deadline passed, not reservable)
        DON->>RES: (async) ReservationRejectedByDonation{reasonCode}
        RES->>RES: status RESERVED -> REJECTED (terminal, not active) [Property 8]
    end
```

### Cancel Saga

| Step | Owner | Local transaction | Event written | Compensation | Terminal state reached |
|---|---|---|---|---|---|
| 1 | Reservation or Donor/NGO actor | `cancel()`: `RESERVED`/`ACCEPTED` → `CANCELLED` | `ReservationCancelled{cancelledBy, noShow}` | none (user-initiated, not a compensating step) | Reservation `CANCELLED` |
| 2 | Donation (consumer) | release: `availabilityStatus RESERVED → AVAILABLE` only if `reservationId` matches | `DonationUpdated{AVAILABILITY_STATUS}` | none | Donation `AVAILABLE` (unless a Hold is active) |
| 3 | Fulfillment (consumer) | if Fulfillment exists and status is before `HANDED_OVER`: → `CANCELLED`, revoke grants, invalidate OTPs | `PickupDetailsRevoked` | none | Fulfillment `CANCELLED` |
| 3b | Fulfillment (consumer) | if Fulfillment exists and status is `HANDED_OVER` or later (custody already taken, F-01's `custodyStartedAt` guard applies): set Hold, open Incident `UPSTREAM_CANCELLED_AFTER_CUSTODY` | `IncidentOpened` | Platform_Admin resolves (PL-008 FR-082) | unchanged pending admin |
| 4 | Matching (consumer) | none — Matching never consumed `ReservationCancelled` (F-04); it sees the donation reservable again only through step 2's `DonationUpdated` | — | — | — |

**System-initiated cancellation (OD-06, not applied until the Product Owner decides):** the design names, but PL-012 does not implement, three system-initiated triggers for this same saga: `DonationCancelled` while a Reservation is `RESERVED`/`ACCEPTED` (F-12), `OrganizationSuspended` for either party's organization, and a Fulfillment terminal failure (`FAILED_PICKUP`, `FAILED_DELIVERY`, or Incident resolved `TERMINATE`). Each would start at step 1 with actor `system:<producer-service>` and a reason code instead of a user action. `tasks.md` marks the implementing task `BLOCKED` on OD-06, consistent with `business-rules.md`'s "no silent auto-release outside a defined policy."

### Expire Saga

| Step | Owner | Local transaction | Event written | Compensation | Terminal state reached |
|---|---|---|---|---|---|
| 1 | Reservation scheduler | sweep: `RESERVED`/`ACCEPTED` AND deadline passed AND **not** `custodyStartedAt` set (F-01) AND **not** `COMPLETED` (Property 9) → `EXPIRED` | `ReservationExpired{priorStatus}` | none (system action, itself the defined policy, FR-050) | Reservation `EXPIRED` |
| 2 | Donation (consumer) | release only if `reservationId` matches and `availabilityStatus = RESERVED` | `DonationUpdated{AVAILABILITY_STATUS}` | none | Donation `AVAILABLE`, then independently eligible for Donation's own deadline-based `EXPIRED` transition (F-20, sequence intentional and tested, not a defect) |
| 3 | Fulfillment (consumer) | same as Cancel Saga step 3/3b, keyed on the same `ReservationExpired` event | `PickupDetailsRevoked` or `IncidentOpened` | same | same |
| 4 | Impact (consumer, F-03/F-14) | clear `reservedQuantity`/`ngoOrganizationId` for the funnel row if not already `COMPLETED`; mark `ENDED_WITHOUT_COMPLETION` | — | — | Funnel row `ENDED_WITHOUT_COMPLETION` |

The sweep's exclusion rule in step 1 is Property 9. "Not `custodyStartedAt` set" is set by consuming `FulfillmentPickedUp` (F-01); "not `COMPLETED`" is set by consuming `DonationCompleted` (F-01). Both are additive guard columns on the existing Reservation row, not a new aggregate.

### Complete Saga

```mermaid
sequenceDiagram
    participant REC as Recipient_Organization member
    participant FUL as Fulfillment
    participant RES as Reservation
    participant DON as Donation
    participant IMP as Impact
    REC->>FUL: POST .../receipt {recipientReceivedQuantity}
    FUL->>FUL: BEGIN; status -> RECEIPT_CONFIRMED; emit RecipientReceiptConfirmed; COMMIT
    FUL->>IMP: (async) RecipientReceiptConfirmed -> recipientConfirmedQuantity set [Property 10]
    Note over FUL: reconciliation check (FR-078): Hold clear, discrepancy within threshold or resolved
    FUL->>FUL: BEGIN; status -> COMPLETED (unique per fulfillmentId); emit DonationCompleted{verifiedQuantity}; COMMIT
    FUL->>RES: (async) DonationCompleted -> status ACCEPTED -> COMPLETED [Property 9]
    FUL->>DON: (async) DonationCompleted -> availabilityStatus -> COMPLETED; emit DonationUpdated
    FUL->>IMP: (async) DonationCompleted -> verifiedCompletedQuantity = verifiedQuantity [Property 10, 11]
```

`DonationCompleted` is Fulfillment's own event, emitted exactly once per `fulfillmentId` through the unique constraint PL-008 already specifies (PL-008 Property 1's sibling for completion). Reservation and Donation both react to it as a `CROSS_AGGREGATE_GUARDED` consumer: guarded by `reservationId`/`donationId` plus current state, never by comparing `aggregateVersion` against their own aggregate (this is the fix for the second half of F-04).

## The donation-to-verified-receipt lifecycle (FR-085)

Full event sequence for both fulfillment modes, naming actor, owner, state change and every consumer effect. States in brackets are the owning aggregate's status after the step.

| # | Actor | Owning service, transition | Events emitted | Consumer effects |
|---|---|---|---|---|
| 1 | Donor | Donation `DRAFT → PUBLISHED` | `DonationPublished` | Matching: creates `DonationProjection`. Impact: creates `DonationImpactState{listedQuantity}`. Notification: notifies donor org of success. |
| 2 | NGO | Reservation created `[RESERVED]` (Reserve Saga) | `DonationReserved` | Donation: `[RESERVED]`, emits `DonationUpdated`. Matching: projection `reservable=false` via step 2b. Impact: `reservedQuantity` set. Notification: notifies both orgs. |
| 2b | Donation (consumer) | `DonationUpdated{AVAILABILITY_STATUS}` | `DonationUpdated` | Matching: projection updated from this event only (F-04). |
| 2c (compensation) | Donation (consumer) | if step 2 cannot apply: Donation unchanged | `ReservationRejectedByDonation` | Reservation `[REJECTED]` (Property 8). Impact: clears `reservedQuantity`. |
| 3a (DELIVERY_PARTNER) | NGO | Reservation `[ACCEPTED]` | `ReservationAccepted` | Fulfillment: creates Fulfillment `[TASK_OPEN]` + Delivery_Task, emits `DeliveryTaskCreated`. Notification: notifies donor. |
| 3b (NGO_SELF_PICKUP) | Donor | Reservation donor-approval `[ACCEPTED]` | `ReservationAccepted`, `PickupDetailsAuthorized` | Fulfillment: creates Fulfillment `[COLLECTOR_DESIGNATED` pending, or `CREATED]`; stores `Pickup_Authorization`. Notification: notifies NGO. |
| 4a (DELIVERY_PARTNER) | Delivery_Admin/Operator | Fulfillment `[TASK_ASSIGNED] → [OPERATOR_ACCEPTED]` | `DeliveryTaskAssigned` | Notification: notifies operator. |
| 4b (DELIVERY_PARTNER) | Operator | Fulfillment `[HANDED_OVER]` (donor hands to operator) → `[PICKED_UP]` | `FulfillmentPickedUp{custodyKind=PARTNER_PICKUP, fulfillmentMode=DELIVERY_PARTNER}` | Reservation: `custodyStartedAt` set, excluded from Expire Saga (Property 9 precondition). Impact: `partnerCollectedQuantity` set. |
| 4c (DELIVERY_PARTNER) | Operator | Fulfillment `[DELIVERED]` | `FulfillmentDelivered` | Impact: `deliveredQuantity` set only; `verifiedCompletedQuantity` untouched (Property 10). Notification: notifies NGO. |
| 4a' (NGO_SELF_PICKUP) | Donor | Fulfillment `[PICKUP_CONFIRMED] → [HANDED_OVER]` | `FulfillmentPickedUp{custodyKind=DONOR_HANDOVER, fulfillmentMode=NGO_SELF_PICKUP}` | Reservation: `custodyStartedAt` set. Impact: `handedOverQuantity` set. |
| 5 | Recipient_Organization member | Fulfillment `[HANDED_OVER` or `DELIVERED] → [RECEIPT_CONFIRMED]` | `RecipientReceiptConfirmed{recipientReceivedQuantity}` | Reservation: recorded, no status change yet. Impact: `recipientConfirmedQuantity` set — first point impact may increase (Property 10). Notification: notifies donor. |
| 6 | Fulfillment (system, after reconciliation) | Fulfillment `[RECEIPT_CONFIRMED] → [COMPLETED]` | `DonationCompleted{verifiedQuantity}` | Reservation: `[COMPLETED]` (Property 9). Donation: `[COMPLETED]`, emits `DonationUpdated`. Matching: projection updated from Donation's `DonationUpdated` only. Impact: `verifiedCompletedQuantity = verifiedQuantity` (Property 10, 11). Notification: notifies both orgs, Platform_Admin dashboard. |
| exception | any party | discrepancy at any custody step | `QuantityDiscrepancyReported{reasonCode}` | Impact: if before completion, deferred; if Fulfillment already `COMPLETED`, applies immediately and records `QuantityDiscrepancyAdjustment` (PL-010 Property 4, unchanged by this spec). |
| exception | any party | failure before custody leaves donor | `ReservationCancelled`/`ReservationExpired` → Cancel/Expire Saga | as tabled above |
| exception | Platform_Admin | failure after custody | `IncidentOpened`/`IncidentResolved` | Donation, Reservation: Hold set/cleared via consumption; no status forced (PL-008 FR-085, FR-086, unchanged) |

Quantities stay in separate fields at every step (`FR-086`): `listedQuantity`, `reservedQuantity`, `handedOverQuantity`, `partnerCollectedQuantity`, `deliveredQuantity`, `recipientReceivedQuantity`/`recipientConfirmedQuantity`, `verifiedCompletedQuantity`, matching PL-010's existing `DonationImpactState` columns exactly — PL-012 adds no new quantity field, only the missing correlation keys (F-09) that let Impact populate the ones PL-010 already defined.

## Reconciliation jobs

| ID | Owner service | Input | Detection rule | Allowed repair | Metric |
|---|---|---|---|---|---|
| RJ-01 | reservation | own rows, Fulfillment's `fulfillment:read-snapshot` | `ACCEPTED` Reservation older than `RECONCILIATION_ACCEPT_GRACE_MS` (OD-02) with no Fulfillment snapshot found | republish `ReservationAccepted` unchanged (Property 13) | `reconciliation_drift_total{job="RJ-01"}` |
| RJ-02 | donation | own rows, own Outbox | `availabilityStatus` changed but no corresponding unsent or sent-and-confirmed `DonationUpdated` found in Outbox history for that transition | republish the original event from the Outbox (FR-037) | `reconciliation_drift_total{job="RJ-02"}` |
| RJ-03 | matching | own `DonationProjection`, Donation's `donation:read-snapshot` (paged) | projection `aggregateVersion` older than the owner's current version by more than `RECONCILIATION_STALE_VERSIONS` | rebuild that row from the snapshot (PL-006 FR-007) | `reconciliation_drift_total{job="RJ-03"}` |
| RJ-04 | matching | same, for `NgoProjection` via `organization:read-snapshot` | same rule | rebuild | `reconciliation_drift_total{job="RJ-04"}` |
| RJ-05 | impact | own funnel rows, `donation:read-snapshot`, `fulfillment:read-snapshot` | funnel row has `reservedQuantity` set but Reservation reports the reservation `REJECTED`/`CANCELLED`/`EXPIRED` (lagging F-03/F-14 consumer) | clear the stale quantity field, mark `ENDED_WITHOUT_COMPLETION` if applicable (the funnel's own documented transition, not a new status) | `reconciliation_drift_total{job="RJ-05"}` |
| RJ-06 | every service | own Outbox | unpublished row older than `OUTBOX_LAG_DEGRADED_MS` | none (detection only; FR-101 readiness already reports this) | `outbox_oldest_unpublished_age_seconds` |
| RJ-07 | admin read model (impact) | own `admin_inbox` watermark per source service, source's `audit:read-bulk` | watermark older than `RECONCILIATION_AUDIT_LAG_MS` | run `BackfillRunner` (PL-011 design, unchanged) for that source | `reconciliation_drift_total{job="RJ-07"}` |

Every job's repair is read-only with respect to business status (Property 13); RJ-05's "mark ENDED_WITHOUT_COMPLETION" is the funnel's own existing terminal label, not a status this spec invents, and is only reached by replaying a transition PL-010 already defines for exactly this case.

## Error Handling

### Failure modes (extends the PL-000 table with cross-service specifics)

| Failure | Behavior |
|---|---|
| RabbitMQ down during publish | Outbox row stays unpublished; relay backs off and resumes; `/ready` `outbox` check degrades past the lag threshold (Property 14) |
| Consumer crash mid-handler | Transaction rolls back; Inbox row absent; message stays unacked; broker redelivers; Property 3 guarantees exactly-once-effective reapplication |
| Schema-invalid inbound event | Dead-lettered at once, no retry, no Inbox row (FR-044) |
| Unsupported `schemaVersion` | Dead-lettered at once (FR-012, FR-044) |
| Transient dependency failure in a handler | Retried with full-jitter exponential backoff, then dead-lettered (Property 4) |
| Poison message surviving broker-level redelivery after process crashes | `x-delivery-limit` forces it to the DLQ even without the in-process retry loop exhausting (FR-023) |
| Event published with no binding | Routed to `unroutable.events` via the alternate exchange; reported unless `expectedUnroutable` (Property 2) |
| Terminal event arrives before creation event | Terminal_Marker recorded; later creation event has no effect (Property 5) |
| Reserve-time dependency unavailable or slow | `UPSTREAM_UNAVAILABLE`/`UPSTREAM_TIMEOUT`, nothing written, idempotency key safe to retry (Property 12) |
| Two simultaneous reservations | Partial unique index yields one `RESERVED`, one `409 DONATION_ALREADY_RESERVED` (ADR-0006, re-verified here end-to-end) |
| DLQ message replayed beyond the ceiling | Replay tool refuses (Property 6) |
| Projection drifted from its owner | Reconciliation job detects and republishes/rebuilds only (Property 13) |
| `/internal/v1` call with wrong audience or missing scope | `403 FORBIDDEN`, no reason leaked (reuses `requireServiceIdentity`) |
| A Finding's recommended resolution is rejected by the Product Owner | The catalog entry keeps `findingIds` pointing at the Finding; its `status` becomes `REJECTED`; the alternative in the Findings register is picked up as a new design iteration, not silently applied |

### Risks

- The Inbox/Outbox signature change (F-07 fix) touches `libs/backend/common`, an already-accepted PL-000 artifact; every domain spec's design snippets that show `Inbox.process(event, handler)` with the old two-argument shape need a mechanical update when implemented. No domain service has implemented a real consumer yet, so the blast radius is documentation, not running code.
- Removing Matching's bindings to `DonationReserved`/`DonationCompleted`/`ReservationExpired`/`ReservationCancelled` (F-04) is a behavior change from PL-006's shipped design text, not just an addition; it needs explicit Product Owner acceptance (OD-01) before PL-006's tasks that implement those consumers are marked done against the old text.
- OD-06 (system-initiated cancellation) stays unresolved; until decided, a donor cancelling a published-and-reserved donation leaves the Reservation live until its own deadline (F-12's documented, not silently fixed, gap).
- `x-delivery-limit` is a RabbitMQ 3.12+/quorum-queue feature; `rabbit_version: "4.0"` in `definitions.json` already satisfies this.
- No alerting infrastructure exists (`infrastructure/monitoring` is empty); DLQ depth and drift metrics are exposed but nothing pages anyone yet (OD-11).

## Testing Strategy

### Unit tests
Pure-function and pure-state-machine tests with no database, no broker, no Express: catalog validator (Property 1), topology generator (Property 2), retry classification and backoff (Property 4), correlation header functions (Property 7's pure half), readiness threshold function (Property 14), the saga guard predicates (Terminal_Marker decision, expiry-exclusion predicate, completion-requires-receipt reducer) underlying Properties 5, 8, 9, 10, 11, 13. Avoid duplicating what PL-000/PL-003/PL-006/PL-010 already unit-test for their own pure functions; PL-012's unit tests target the new catalog/topology/library code and the saga models as cross-cutting entities, not each service's domain logic.

### Property-based tests
Library: `fast-check` (already a workspace dependency), minimum 100 iterations per property, tagged `// Feature: pl-012-cross-service-integration-reliability, Property N: <title>`. Properties 1 through 14 above are each implemented as exactly one property-based test, using in-memory fakes for `OutboxStore`/`InboxStore`/`MessagePublisher` (already available as `libs/backend/common/src/messaging-memory.ts`) so no property test needs a live broker or database; Properties 3, 4, 5, 6, 11 and 12 generate event sequences, failure patterns, and duplication/reordering patterns as their input space, consistent with the model-based testing guidance for saga and idempotency logic.

### Integration tests
Against real PostgreSQL and RabbitMQ containers (`docker-compose.yml`, already present): Outbox transactionality (commit/rollback produces/omits the row), relay publish-and-mark-sent across a broker restart, Inbox atomicity under an injected crash point, consumer retry-then-dead-letter against a real queue with `x-delivery-limit`, unroutable routing via the alternate exchange, DLQ replay tool against a real DLQ, and the two-simultaneous-reservations concurrency test (`testing.md` mandatory) against the real partial unique index. These exercise the same properties as their property-based counterparts but validate the real infrastructure wiring, not the pure logic.

### Contract tests
Catalog-to-topology consistency (`generate-definitions.mjs --check`, FR-020/AC-002), every event schema and fixture passes strict Ajv validation and the private-data guard (FR-009, FR-010, PRV-002, AC-023 — enumeration over the fixed, finite fixture set, not a generated-input property), OpenAPI shared-component and `operationId`-uniqueness rules (API-001 to API-006) tested with a small set of synthetic OpenAPI-like documents to exercise the rule generatively, plus the real per-service documents once they exist (AC-024), and Internal_API consumer fixtures validated against each provider's declared response schema (AC-025, enumeration over the Internal_API register).

### End-to-end tests
Through the Gateway, API-level (OD-14; UI E2E is PL-001 feature-library scope): the self-pickup lifecycle from `DonationPublished` to `DonationCompleted` with correct final impact (AC-026), the delivery-partner lifecycle with the same end state and `FulfillmentDelivered` alone adding nothing (AC-027), and the documented failure paths (reservation conflict, dependency-unavailable fail-closed, cancel-before-custody, cancel-after-custody incident). These run once the services they traverse exist; `tasks.md` sequences them after each dependency's own spec delivers a real (non-stub) implementation.

### CI gates
Extends the existing `contracts` job (`.github/workflows/ci.yml`): catalog validation, topology `--check`, event schema/fixture/private-data checks, and (once real service OpenAPI documents exist) the shared-component and scope-register checks become blocking. Reservation, privacy and lifecycle test failures block merge per `testing.md`, which this spec's integration and E2E suites feed directly.
