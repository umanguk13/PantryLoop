# PL-010 Design

Status: Proposed, waiting for Product Owner approval of `requirements.md`, this file and `tasks.md`, and specifically of the open decisions OD-01 through OD-11 in `requirements.md`. Depends on PL-000 (`apps/services/impact-service` skeleton, `libs/backend/common`, `libs/contracts`, baseline migration), PL-002 (`AuthProvider`/user-token middleware, `JwtServiceIdentityVerifier`, route policy — partially implemented, so tasks that need them are marked blocked, following the PL-003 precedent) and PL-003 (Membership_Snapshot/Eligibility_Snapshot shape, for Role_Scope facts). It also depends on the event contracts of PL-004 (Donation, specced) and PL-007 (Reservation, specced), and on the not-yet-specced Fulfillment Service (planned PL-008), whose event payload shapes are an assumption (A-02) revisited when PL-008 is written.

## Overview

PL-010 turns the `impact-service` skeleton into the platform's reporting and dashboard layer. It is a pure projection consumer: every number it serves is derived from events already produced by Donation, Reservation and Fulfillment, never from a synchronous call to those services, and never from a value it invents. Its one hard job is keeping six quantities that look similar but mean different things — listed, reserved, handed-over, partner-collected, delivered, and recipient-confirmed/verified-completed — permanently distinct, and letting only the last one count as "impact."

Three design choices shape everything below:

1. **The funnel is a state machine per donation, not a running total.** Each tracked quantity is a column on one `DonationImpactState` row, written only by the specific event that owns it. There is no code path that adds to "impact" except the one that consumes `RecipientReceiptConfirmed` followed by `DonationCompleted`. This makes "delivery confirmation alone adds nothing" a structural fact, not a reminder in a comment.
2. **Projections are append-safe and replay-safe by construction.** Every consumed event is recorded in the Inbox keyed by `(eventId, consumer)` before its effect is applied, in the same transaction. A redelivered event is a no-op, not a careful "did I already see this" check scattered across handlers.
3. **Nothing is estimated without a named, versioned, approved source.** `Estimation_Assumption` is a reference-data table the service reads, never a constant in code. Until the Product Owner supplies one, the corresponding field is absent from every response — never zero, never null, never a guess.

## Architecture

### Position in the system

```mermaid
flowchart LR
    subgraph Producers
        DON[Donation Service]
        RES[Reservation Service]
        FUL["Fulfillment Service (planned PL-008)"]
        ORG[Organization Service]
    end
    MQ[(RabbitMQ)]
    subgraph GW[API Gateway]
        AUTHN[AuthN/AuthZ]
    end
    subgraph IMPSVC[Impact Service - PL-010]
        INBOX[(inbox)]
        PROJ[Projection consumers]
        STATE[(DonationImpactState)]
        AGG[(Dashboard_Projection aggregates)]
        REPORT[Report/dashboard read API]
        AUDIT[(audit_event)]
        OUTBOX[(outbox)]
    end
    PG[(PostgreSQL schema impact)]
    Web[Angular PWA / Capacitor / Electron]

    DON -- events --> MQ
    RES -- events --> MQ
    FUL -. events, assumption A-02 .-> MQ
    ORG -- events --> MQ
    MQ --> INBOX --> PROJ --> STATE --> AGG
    PROJ --> AUDIT --> OUTBOX --> MQ
    Web --> AUTHN --> REPORT
    REPORT --> STATE
    REPORT --> AGG
    REPORT -. role/org facts .-> ORG
```

Impact_Service re-validates the user token itself (SEC-001) and re-derives Role_Scope from Organization_Service-backed membership facts on every request (SEC-002), consistent with `security.md`. It never calls Donation, Reservation or Fulfillment synchronously (FR-011): the only synchronous outbound dependency is the membership/eligibility fact lookup needed for authorization, the same pattern the Gateway itself uses against Organization_Service.

### Component responsibilities

| Component | Responsibility |
|---|---|
| Event consumers (`src/modules/impact/application/consumers`) | One consumer per Source_Event; validates schema, checks Inbox, applies the funnel transition, writes Audit_Event where required, all in one transaction |
| Domain layer (`src/modules/impact/domain`) | Pure funnel state machine, quantity-separation invariants, Time_Bucket/Geographic_Bucket/Fulfillment_Mode partition functions, filter predicate, Estimate computation. No framework or ORM import |
| `DonationImpactState` repository | Tenant-agnostic by donation, but every read for a dashboard or report is filtered by Role_Scope before aggregation leaves the repository boundary |
| Dashboard/report routers (`src/modules/impact/presentation`) | `/api/v1/dashboards/*` and `/api/v1/impact/*`; resolve Role_Scope, apply filters, shape the response, never expose a write beyond Quantity_Discrepancy_Adjustment's event-driven path |
| Estimation_Assumption port | Reads configured, versioned conversion factors; returns "not configured" rather than a default |
| Audit writer | Appends to `audit_event` in the same transaction as the triggering event or admin read; emits `AuditEventRecorded` |
| Outbox relay | Existing PL-000 mechanism, reused unchanged |

### Project structure (delta within `apps/services/impact-service/src`)

```
src/modules/impact/
  domain/
    funnel-state.ts            # pure state machine: DonationFunnelState, applyEvent
    quantity-separation.ts      # invariant checks used by domain + tests
    time-bucket.ts              # UTC -> Asia/Kolkata day/week/month bucketing
    geographic-bucket.ts        # groups by already-public locality/grid fields
    fulfillment-mode-partition.ts
    report-filter.ts            # pure predicate over (timeRange, org, geography, mode, category)
    estimate.ts                  # quantity * EstimationAssumption -> labelled Estimate | absent
  application/
    consumers/
      donation-published.consumer.ts
      donation-reserved.consumer.ts
      fulfillment-picked-up.consumer.ts
      fulfillment-delivered.consumer.ts
      recipient-receipt-confirmed.consumer.ts
      quantity-discrepancy-reported.consumer.ts
      donation-completed.consumer.ts
      reservation-or-donation-ended.consumer.ts   # ReservationCancelled/Expired, DonationCancelled/Expired
      organization-status.consumer.ts              # OrganizationSuspended/Reactivated, for Role_Scope facts cache invalidation only
    dashboards/
      donor-dashboard.use-case.ts
      ngo-dashboard.use-case.ts
      delivery-dashboard.use-case.ts
      platform-dashboard.use-case.ts
    reports/
      impact-summary.use-case.ts
      impact-time-series.use-case.ts
      impact-geography.use-case.ts
      completed-donations.use-case.ts
      exceptions.use-case.ts
      audit-history.use-case.ts
  infrastructure/
    prisma/
      donation-impact-state.repository.ts
      dashboard-projection.repository.ts
      estimation-assumption.repository.ts
      audit.repository.ts
    messaging/
      inbox-guard.ts             # shared (eventId, consumer) idempotency wrapper
    policy/
      policy-config.ts           # report range limits; no Estimation_Assumption default
  presentation/
    routes/
      dashboards.router.ts
      impact.router.ts
      audit.router.ts
    role-scope.ts                # resolves Role_Scope from Membership_Snapshot facts
    errors.ts
```

### Dependency map

`impact-service` stays tagged `scope:impact`, depending only on `type:lib` libraries (`libs/backend/common`, `libs/contracts`), per the existing Nx boundary rule. No new third-party dependency is needed beyond what the workspace already has (`zod`, `prisma`, `fast-check` for tests); Prisma client and driver adapter usage follows the same approval precedent as PL-003/PL-004 (OD-10 covers accepting this as a contract addition, not a new dependency).

## Components and Interfaces

### Domain layer: funnel state machine

```ts
type FulfillmentModeCode = "NGO_SELF_PICKUP" | "DELIVERY_PARTNER";

/** One row per donation. Six quantities, never merged. */
interface DonationFunnelState {
  readonly donationId: string;
  readonly donorOrganizationId: string;
  readonly ngoOrganizationId?: string;
  readonly deliveryOrganizationId?: string;
  readonly fulfillmentMode?: FulfillmentModeCode;
  readonly listedQuantity?: Quantity;
  readonly reservedQuantity?: Quantity;
  readonly handedOverQuantity?: Quantity;      // NGO_SELF_PICKUP only
  readonly partnerCollectedQuantity?: Quantity; // DELIVERY_PARTNER only
  readonly deliveredQuantity?: Quantity;        // DELIVERY_PARTNER only
  readonly recipientConfirmedQuantity?: Quantity;
  readonly verifiedCompletedQuantity?: Quantity;
  readonly completionOutcome: "PENDING" | "COMPLETED" | "UNRECONCILED" | "ENDED_WITHOUT_COMPLETION";
  readonly pendingDiscrepancy?: { readonly correctedQuantity: Quantity; readonly reasonCode: string };
  readonly lastAppliedVersion: Record<SourceEventType, number>; // per-event-type version/eventId watermark (FR-012)
}

interface Quantity { readonly amount: string /* decimal as string */; readonly unitCode: string }

type SourceEventType =
  | "DonationPublished" | "DonationReserved"
  | "FulfillmentPickedUp" | "FulfillmentDelivered"
  | "RecipientReceiptConfirmed" | "QuantityDiscrepancyReported" | "DonationCompleted"
  | "ReservationCancelled" | "ReservationExpired" | "DonationCancelled" | "DonationExpired";

/** Pure function. No I/O. One transition rule per Source_Event, mirrors FR-003 to FR-010. */
function applyFunnelEvent(
  state: DonationFunnelState | undefined,
  event: { type: SourceEventType; aggregateVersion: number; payload: unknown; eventId: string },
): { next: DonationFunnelState; auditSignal?: "DISCREPANCY_ADJUSTMENT" | "UNRECONCILED_COMPLETION" } | "STALE_IGNORED";
```

`applyFunnelEvent` never throws on a stale or duplicate event; it returns `"STALE_IGNORED"` when `event.aggregateVersion` (or, where the Source_Event has no aggregate version, a strictly-increasing per-type sequence) is not newer than `state.lastAppliedVersion[event.type]`, which the caller logs and discards without changing stored state (FR-012). Replay safety at the `eventId` level is a separate, outer concern: the Inbox guard (`infrastructure/messaging/inbox-guard.ts`) short-circuits before `applyFunnelEvent` is ever called for a previously processed `eventId`, so the pure function need only handle legitimate re-ordering, not literal redelivery.

```ts
/** Pure partition/aggregation helpers, no I/O (FR-030 to FR-034). */
function bucketByTime(occurredAtUtc: string, granularity: "day" | "week" | "month", timezone: "Asia/Kolkata"): string;
function bucketByGeography(publicLocation: { localityLabel?: string; approxGridCell?: string }): string | "UNKNOWN";
function partitionByFulfillmentMode<T extends { fulfillmentMode?: FulfillmentModeCode }>(rows: readonly T[]):
  { selfPickup: readonly T[]; deliveryPartner: readonly T[]; unassigned: readonly T[] };

interface ReportFilter {
  readonly timeRange?: { readonly fromUtc: string; readonly toUtc: string };
  readonly organizationId?: string;
  readonly geographyBucket?: string;
  readonly fulfillmentMode?: FulfillmentModeCode;
  readonly categoryCode?: string;
}
/** Pure predicate: an omitted filter field matches every row on that dimension (FR-034). */
function matchesFilter<T extends FilterableRow>(row: T, filter: ReportFilter): boolean;

interface EstimationAssumption {
  readonly id: string;
  readonly version: number;
  readonly estimateType: string;      // e.g. "MEALS_EQUIVALENT", "CO2_AVOIDED_KG"
  readonly factor: string;            // decimal as string
  readonly sourceCitation: string;
  readonly effectiveFrom: string;
  readonly effectiveTo?: string;
}
/** Pure function: returns an Estimate only if an assumption is supplied; never guesses (FR-040 to FR-042). */
function computeEstimate(
  quantity: Quantity,
  assumption: EstimationAssumption | undefined,
): { readonly value: string; readonly estimateType: string; readonly assumptionId: string; readonly assumptionVersion: number; readonly isEstimate: true } | undefined;
```

All domain functions are unit- and property-tested with no database, no Express and no Prisma import, per `NFR-002` and `coding-standards.md`.

### Role scoping

```ts
interface RoleScope {
  readonly isPlatformAdmin: boolean;
  readonly organizationIds: readonly string[]; // ACTIVE memberships only, from Membership_Snapshot
}

/** Resolves RoleScope from the already-validated user token plus a Membership_Snapshot-shaped
 *  call to Organization_Service facts. Never trusts a client-supplied organization id alone (SEC-002, FR-050). */
function resolveRoleScope(userId: string, membershipFacts: MembershipSnapshotFacts): RoleScope;

/** Every dashboard/report repository query takes RoleScope (or isPlatformAdmin) as a mandatory
 *  argument, the same enforced-by-signature pattern PL-003 uses for TenantScope. */
interface DonationImpactStateRepository {
  aggregateForOrganizations(scope: RoleScope, filter: ReportFilter): Promise<AggregateRow[]>;
}
```

A caller who is not `PLATFORM_ADMIN` and requests an organization id outside `scope.organizationIds` gets `FORBIDDEN` or `NOT_FOUND` before any query runs (FR-051); the choice between the two stable codes is made once per route and applied uniformly so neither code leaks whether the organization exists.

### Idempotent event consumption

```ts
/** Wraps every consumer. Checks and writes the Inbox row in the same transaction as the
 *  funnel/aggregate update, so a redelivered eventId is a guaranteed no-op (EVT-001, Property 1). */
async function withInboxGuard<T>(
  eventId: string,
  consumer: string,
  work: (tx: PrismaTransaction) => Promise<T>,
): Promise<T | "ALREADY_PROCESSED">;
```

### Dashboard and report use cases

Each of the four dashboard use cases and five report use cases is a thin composition: resolve `RoleScope` → validate/parse `ReportFilter` (rejecting an over-range request per FR-035 before querying) → call the repository with `(scope, filter)` → shape the response, adding `Estimate` fields only when `computeEstimate` returns a value and the caller's role qualifies (FR-024). No use case contains a quantity calculation beyond calling the shared domain functions, so the "same filter semantics across dashboards" requirement (FR-025) is satisfied by sharing one `matchesFilter`/aggregation code path rather than by four independent implementations that must be kept in sync.

## Data Models

### Prisma schema additions (schema `impact`, delta over the PL-000 baseline)

```prisma
enum FulfillmentModeCode { NGO_SELF_PICKUP DELIVERY_PARTNER }
enum CompletionOutcome { PENDING COMPLETED UNRECONCILED ENDED_WITHOUT_COMPLETION }

/// One row per donation. The six tracked quantities are separate nullable columns,
/// never merged into one "quantity" field (FR-003).
model DonationImpactState {
  donationId                 String   @id @db.Uuid
  donorOrganizationId        String   @db.Uuid
  ngoOrganizationId           String?  @db.Uuid
  deliveryOrganizationId       String?  @db.Uuid
  fulfillmentMode             FulfillmentModeCode?
  categoryCode                String?
  localityLabel                String?   // from Donation's already-public location fields
  approxGridCell                String?   // from Donation's already-public location fields

  listedQuantity                Decimal? @db.Decimal(12, 3)
  listedUnitCode                 String?
  reservedQuantity               Decimal? @db.Decimal(12, 3)
  reservedUnitCode                String?
  handedOverQuantity              Decimal? @db.Decimal(12, 3)
  handedOverUnitCode               String?
  partnerCollectedQuantity         Decimal? @db.Decimal(12, 3)
  partnerCollectedUnitCode          String?
  deliveredQuantity                 Decimal? @db.Decimal(12, 3)
  deliveredUnitCode                  String?
  recipientConfirmedQuantity          Decimal? @db.Decimal(12, 3)
  recipientConfirmedUnitCode           String?
  verifiedCompletedQuantity             Decimal? @db.Decimal(12, 3)
  verifiedCompletedUnitCode              String?

  completionOutcome   CompletionOutcome @default(PENDING)
  completedAt          DateTime? @db.Timestamptz(3)
  publishedAt           DateTime? @db.Timestamptz(3)

  /// Per-event-type watermark so a stale/duplicate event is ignored, not reapplied (FR-012).
  lastAppliedVersions   Json      @default("{}")

  createdAt   DateTime @default(now()) @db.Timestamptz(3)
  updatedAt   DateTime @updatedAt @db.Timestamptz(3)

  discrepancies QuantityDiscrepancyAdjustment[]

  @@index([donorOrganizationId])
  @@index([ngoOrganizationId])
  @@index([deliveryOrganizationId])
  @@index([completionOutcome])
  @@index([publishedAt])
  @@map("donation_impact_state")
}

/// Append-only history of corrections to verifiedCompletedQuantity (FR-008, FR-009).
model QuantityDiscrepancyAdjustment {
  id                   String   @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  donationId            String   @db.Uuid
  previousQuantity       Decimal  @db.Decimal(12, 3)
  previousUnitCode        String
  newQuantity               Decimal  @db.Decimal(12, 3)
  newUnitCode                String
  reasonCode                 String
  sourceEventId                 String   @db.Uuid
  appliedAt                      DateTime @default(now()) @db.Timestamptz(3)

  donation DonationImpactState @relation(fields: [donationId], references: [donationId])

  @@index([donationId])
  @@map("quantity_discrepancy_adjustment")
}

/// Append-only. The runtime role has SELECT and INSERT only (PL-000 baseline trigger, extended
/// the same way PL-003 extends it to its own append-only tables).
model DashboardAggregateDaily {
  id                       String   @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  organizationId            String?  @db.Uuid   // null row = platform-wide
  timeBucket                  String             // e.g. "2026-11-24" (day granularity; week/month derived at query time)
  fulfillmentMode               FulfillmentModeCode?
  localityLabel                  String?
  categoryCode                    String?

  listedQuantitySum                 Decimal  @default(0) @db.Decimal(14, 3)
  reservedQuantitySum                 Decimal  @default(0) @db.Decimal(14, 3)
  handedOverQuantitySum                 Decimal  @default(0) @db.Decimal(14, 3)
  partnerCollectedQuantitySum             Decimal  @default(0) @db.Decimal(14, 3)
  deliveredQuantitySum                      Decimal  @default(0) @db.Decimal(14, 3)
  recipientConfirmedQuantitySum               Decimal  @default(0) @db.Decimal(14, 3)
  verifiedCompletedQuantitySum                  Decimal  @default(0) @db.Decimal(14, 3)
  completedDonationCount                          Int      @default(0)

  @@unique([organizationId, timeBucket, fulfillmentMode, localityLabel, categoryCode])
  @@index([timeBucket])
  @@map("dashboard_aggregate_daily")
}

/// Configurable, versioned, cited conversion factors. Never defaulted by this service (FR-040, A-05).
model EstimationAssumption {
  id              String   @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  estimateType     String
  version            Int
  factor               Decimal  @db.Decimal(12, 6)
  sourceCitation         String
  effectiveFrom           DateTime @db.Timestamptz(3)
  effectiveTo               DateTime? @db.Timestamptz(3)
  approvedByNote              String?  // free text recording Product Owner approval reference

  @@unique([estimateType, version])
  @@map("estimation_assumption")
}
```

The PL-000 baseline migration already provides `outbox`, `inbox` and `audit_event` for this service; PL-010 adds the above as a delta migration run by `impact_mig`. `DashboardAggregateDaily` is a pre-computed daily rollup that week/month report queries sum further at read time (keeping one write path and avoiding three separately-maintained rollup granularities drifting apart); `DonationImpactState` remains the single source of truth that `DashboardAggregateDaily` is rebuilt from if a projection is ever found inconsistent, per `architecture.md`'s "a broken projection is rebuilt from the owner's snapshot API" rule — here, rebuilt by replaying the Inbox-recorded event history instead of calling an owner snapshot API, since Impact_Service's "owner" for these numbers is its own event log.

### Policy configuration (fails closed when unset)

```ts
interface ImpactPolicyConfig {
  readonly maxReportRangeDays?: number;       // OD-06, no default
  readonly defaultReportRangeDays?: number;   // OD-06, no default
  // EstimationAssumption rows are read from the database table above, not from this config object.
}
```

### Event payloads consumed (schema reference, no new JSON Schema authored by this service except where noted)

| Event | Producer | Key fields this service reads | Schema source |
|---|---|---|---|
| `DonationPublished` | Donation | `donationId`, `donorOrganizationId`, `aggregateVersion`, `categoryCode`, `originalQuantity`, `originalUnitCode`, `localityLabel`/public coordinates | `libs/contracts/events/DonationPublished.v1.schema.json` (PL-004-owned) |
| `DonationReserved` | Reservation | `reservationId`, `donationId`, `ngoOrganizationId`, `fulfillmentMode`, `aggregateVersion` | `libs/contracts/events/DonationReserved.v1.schema.json` (PL-007-owned) |
| `FulfillmentPickedUp` | Fulfillment (planned) | `donationId`, `reservationId`, `aggregateVersion`, `quantity`, `unitCode`, `fulfillmentMode` (A-02) | to be defined by PL-008; referenced, not authored, here |
| `FulfillmentDelivered` | Fulfillment (planned) | `donationId`, `reservationId`, `aggregateVersion`, `quantity`, `unitCode` (A-02) | to be defined by PL-008 |
| `RecipientReceiptConfirmed` | Fulfillment (planned) | `donationId`, `reservationId`, `aggregateVersion`, `confirmedQuantity`, `unitCode` (A-02) | to be defined by PL-008 |
| `QuantityDiscrepancyReported` | Fulfillment (planned) | `donationId`, `correctedQuantity`, `unitCode`, `reasonCode`, `aggregateVersion` (A-02) | to be defined by PL-008 |
| `DonationCompleted` | Fulfillment (planned) | `donationId`, `aggregateVersion` | to be defined by PL-008 |
| `ReservationCancelled`, `ReservationExpired` | Reservation | `donationId`, `aggregateVersion` | PL-007-owned |
| `DonationCancelled`, `DonationExpired` | Donation | `donationId`, `aggregateVersion` | PL-004-owned |
| `OrganizationSuspended`, `OrganizationReactivated` | Organization | `organizationId` | PL-003-owned |

### Event payloads emitted

| Event | Key payload fields (no private data) |
|---|---|
| `AuditEventRecorded` | actor, action, resource, outcome, correlationId, occurredAt |

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Event processing is idempotent by eventId
For any sequence of events delivered to a consumer, where any event may be redelivered any number of times with the same `eventId`, the resulting `DonationImpactState`, `DashboardAggregateDaily` rows and `Audit_Event` count SHALL be identical to the result of delivering only the first occurrence of each `eventId`, in order.
**Validates: Requirements FR-001, FR-002, EVT-001, AC-005**

### Property 2: Tracked quantities remain separate and independently correct through the funnel
For any valid ordering of `DonationPublished`, `DonationReserved`, `FulfillmentPickedUp`, `FulfillmentDelivered` and `RecipientReceiptConfirmed` for one donation, after applying each event the corresponding field (Listed, Reserved, Handed-Over or Partner-Collected, Delivered, Recipient-Confirmed) SHALL equal the quantity carried by that event, and every other tracked quantity field SHALL be unaffected by that event's application.
**Validates: Requirements FR-003, FR-004, FR-005, AC-001, AC-002**

### Property 3: Completion after confirmed receipt sets verified impact; completion before it does not
For any donation, if `RecipientReceiptConfirmed` has been applied before `DonationCompleted` is applied, then `Verified_Completed_Quantity` SHALL equal the confirmed quantity and that amount SHALL be reflected in the aggregate rollup for the donation's organizations and time bucket; if `DonationCompleted` is applied with no prior `RecipientReceiptConfirmed`, then the donation SHALL be marked `UNRECONCILED`, `Verified_Completed_Quantity` SHALL remain unset, and no amount for that donation SHALL be reflected in Primary_Impact.
**Validates: Requirements FR-006, FR-007, AC-003**

### Property 4: Discrepancy adjustment round-trips through history, in either event order
For any donation and any `QuantityDiscrepancyReported` event carrying a corrected quantity and reason code, whether it is applied before or after `DonationCompleted` for that donation, the eventual `Verified_Completed_Quantity` (once both events have been applied) SHALL equal the corrected quantity, exactly one `QuantityDiscrepancyAdjustment` record SHALL exist carrying the previous amount, the new amount and the reason code, and exactly one `Audit_Event` SHALL be written for that adjustment.
**Validates: Requirements FR-008, FR-009, FR-060, AC-004**

### Property 5: A donation that never completes contributes nothing to completed counts or impact
For any donation that receives `ReservationCancelled`, `ReservationExpired`, `DonationCancelled` or `DonationExpired` and never receives a `DonationCompleted` with a prior confirmed receipt, that donation SHALL be excluded from every completed-donation count and from Primary_Impact in every dashboard and report that would otherwise include it.
**Validates: Requirements FR-010, AC-014**

### Property 6: Stale or out-of-order events never overwrite newer state
For any donation and any two events of the same `SourceEventType` with different version watermarks, applying the one with the lower watermark after the one with the higher watermark SHALL leave the stored state unchanged from what the higher-watermark event produced, regardless of the order the two are delivered in.
**Validates: Requirements FR-012**

### Property 7: Dashboard and report aggregates are exactly the sum over the caller's Role_Scope
For any set of donations distributed across organizations and any caller's `RoleScope`, the total of each tracked quantity returned by a dashboard or report SHALL equal the sum of that quantity across exactly the donations whose relevant organization id is in `RoleScope.organizationIds` (or, when `RoleScope.isPlatformAdmin` is true, across all donations in the filtered set), and SHALL include no donation belonging only to an organization outside that scope.
**Validates: Requirements FR-020, FR-021, FR-022, FR-023, FR-032, FR-050, AC-006**

### Property 8: Out-of-scope access is denied uniformly regardless of whether data exists
For any organization identifier not in the caller's `RoleScope` and any caller who is not `PLATFORM_ADMIN`, requesting that organization's dashboard or report SHALL produce the same response (same stable code and HTTP status) whether or not that organization has any donation data, and SHALL return no aggregate figure.
**Validates: Requirements FR-051, FR-052, AC-006, AC-007**

### Property 9: Time-bucket aggregation partitions events by their Asia/Kolkata-aligned bucket
For any set of events with arbitrary UTC timestamps and a chosen granularity (day, week or month), every event SHALL be assigned to exactly one time bucket consistent with converting its timestamp to Asia/Kolkata, and the sum of a tracked quantity for a given bucket SHALL equal the sum of that quantity across exactly the events assigned to that bucket.
**Validates: Requirements FR-030, AC-008**

### Property 10: Fulfillment-mode partition is exhaustive and non-overlapping
For any set of fulfillment-stage events, partitioning them by `Fulfillment_Mode` SHALL assign each event to exactly one of self-pickup, delivery-partner or unassigned, and the sum of the three partitions' quantities SHALL equal the unpartitioned total.
**Validates: Requirements FR-033, AC-008**

### Property 11: Combined filters return exactly the matching rows, with an omitted filter unrestricted
For any set of aggregate rows and any combination of time-range, organization, geography, fulfillment-mode and category filters where zero or more filters are omitted, the returned rows SHALL be exactly those matching every supplied filter, and omitting a filter dimension SHALL be equivalent to that dimension always matching.
**Validates: Requirements FR-025, FR-034, AC-008**

### Property 12: A report range beyond the configured maximum is rejected with no partial result
For any requested time range and any configured maximum range, if the requested span exceeds the maximum, the request SHALL be rejected with `VALIDATION_FAILED` and SHALL return no rows; if the span is within the maximum, the request SHALL proceed and return the matching rows.
**Validates: Requirements FR-035, AC-009**

### Property 13: An Estimate is present if and only if an Estimation_Assumption is configured, and is always labelled
For any tracked quantity and any estimate type, the response SHALL contain a value for that estimate type's `Estimate` field if and only if a matching `EstimationAssumption` is configured for the request's effective date, and whenever present, the field SHALL carry the assumption's identifier and version and SHALL be computed as the quantity multiplied by the assumption's factor.
**Validates: Requirements FR-040, FR-041, FR-042, AC-010, AC-011**

### Property 14: No private data ever appears in a stored or emitted Impact_Service artifact
For any `DonationFunnelState`, `DashboardAggregateDaily` row, report or dashboard response, `Audit_Event` or emitted event this service produces, scanning every field with the forbidden-key and value patterns of `libs/contracts/src/private-data-guard.ts` SHALL find no match.
**Validates: Requirements PRV-001, NFR-004, AC-012**

### Reflection on property coverage

`FR-005`'s "sets Recipient_Confirmed_Quantity to the event's amount" and `FR-003`'s "quantities stay separate" collapsed into Property 2, because testing that each field equals its own event's input value while every other field is untouched is one property applied across the funnel's early stages, not several. `FR-024` (Estimate visible only to Admin_Role/Platform_Admin) did not get its own property because the role gate is the same kind of check as Property 8's scope gate, and is exercised as a unit/integration example rather than duplicated as a property; the numeric and labelling half of the same requirement is Property 13. `FR-011` ("never calls other services synchronously for a reported quantity") is a code-structure constraint, not an input-varying behavior — no generator produces a meaningfully different "input" for it — so it is listed as an integration/architecture test in Testing Strategy rather than as a property. `FR-013`/`EVT-005`'s dead-letter-queue delivery is messaging infrastructure behavior (does the broker route a poison message correctly), not logic that varies with donation data, so only its "no partial update" half is covered, by Property 1 applied to a failing event; actual DLQ routing is an integration test with 1-2 examples. `FR-061`'s "no private data in audit history" is the general case of Property 14 applied to one route, not a separate property. `AC-013` (database role cannot UPDATE/DELETE `audit_event`) is a database/role-configuration check, not a property over varying input, so it is an integration test in Testing Strategy.

## Error Handling

### Failure modes

| Failure | Behavior |
|---|---|
| Missing/invalid/wrong-role/expired user token | `UNAUTHENTICATED` (401) or `TOKEN_EXPIRED` (401), via the shared `AuthProvider` (FS-001, FS-002) |
| Disabled account (Organization_Service fact) | `FORBIDDEN` (403) before any dashboard/report logic runs (FS-003) |
| Caller requests a dashboard/report outside `RoleScope` | `FORBIDDEN` or `NOT_FOUND` (403/404), uniform regardless of whether the target organization has data (FS-004, FS-006, Property 8) |
| Caller lacks `PLATFORM_ADMIN` for a platform-only route | `FORBIDDEN` (403) (FS-005) |
| Invalid query parameters or cursor | `VALIDATION_FAILED` (400) (FS-007) |
| Requested time range exceeds the configured maximum | `VALIDATION_FAILED` (400), no partial result (FS-008, Property 12) |
| Requested estimate type has no configured assumption | field omitted, HTTP 200 (FS-009, Property 13) |
| A needed policy value (e.g., max report range) is unset | `POLICY_NOT_CONFIGURED` (503) (FS-010) |
| Database unavailable | `UPSTREAM_UNAVAILABLE` (503) (FS-011) |
| Consumed event fails schema validation | Routed to the dead-letter queue, no projection change (FS-012, Property 1 applied to the rejected event) |
| Consumed event references a donation/organization with no prerequisite event applied yet | Bounded retry with backoff, then dead-letter queue if exhausted; no partial update meanwhile (FS-013) |

### Risks

- **The Fulfillment Service's event payload shape is not yet fixed** (A-02). Every consumer that parses a Fulfillment-originated event is written against an assumed minimal shape and validated by a Zod schema at the consumer boundary; when PL-008 is written, a contract review (OD-02) updates the schema reference and, if the assumed field names differ, only the consumer's parsing layer changes — the funnel state machine's input shape (`SourceEventType`, `aggregateVersion`, a `Quantity`) is deliberately narrow so the blast radius of a contract change is small.
- **Out-of-order delivery across different event types for the same donation** (e.g., `DonationCompleted` arriving before `RecipientReceiptConfirmed` due to network timing rather than genuine business ordering) is indistinguishable, from this service's point of view, from the legitimate "unreconciled completion" case (FR-007). This is accepted as a known limitation: Property 3 makes the behavior deterministic and auditable (the exception is visible to Platform_Admin) rather than silently wrong, but PL-010 cannot itself tell a genuine process gap from a messaging delay. A bounded reconciliation window (process the dead-letter/retry path before marking unreconciled) is a tuning parameter left to the task-level messaging configuration, not a value this design invents.
- **Daily aggregate table (`DashboardAggregateDaily`) drifting from `DonationImpactState`** if a bug in one write path and not the other causes inconsistency. Mitigated by treating `DonationImpactState` plus the Inbox-recorded event log as the rebuildable source of truth (consistent with `architecture.md`'s "a broken projection is rebuilt" rule) and by the property tests exercising both update paths together rather than independently.

## Testing Strategy

### Unit tests (domain layer, no I/O)

- `applyFunnelEvent` transition table for every `SourceEventType`, including the stale/out-of-order branch.
- `bucketByTime` boundary cases: exact midnight boundaries in Asia/Kolkata vs. UTC, week/month rollover, DST-free timezone (India has no DST, so no DST edge case exists, but the UTC-offset conversion boundary itself is tested).
- `bucketByGeography` with missing locality/grid fields (`"UNKNOWN"` bucket).
- `computeEstimate` with and without a matching `EstimationAssumption`, including an assumption whose `effectiveFrom`/`effectiveTo` window excludes the request.
- `matchesFilter` with every filter dimension individually omitted and all combined.

### Integration tests (real PostgreSQL container, per `testing.md`)

- Consumer transaction writes `DonationImpactState`, `DashboardAggregateDaily` and `Audit_Event` (where applicable) atomically; a simulated failure mid-transaction leaves no partial row.
- Dead-letter queue receives a schema-invalid message and a message whose bounded retries are exhausted; no projection change results.
- `impact_rt` cannot UPDATE or DELETE `audit_event` or `quantity_discrepancy_adjustment`; `impact_mig` can run DDL on schema `impact` only.
- `FR-011` architecture check: the dashboard/report use cases make no outbound HTTP call other than the Organization_Service role/membership lookup during a request (verified by asserting on a test double that fails the test if any other outbound client is invoked).

### Contract tests

- Every `/api/v1/dashboards/*` and `/api/v1/impact/*` route response validates against `openapi.yaml`.
- Every consumed event payload validates against its producing service's referenced JSON Schema (or, for the Fulfillment Service pending PL-008, against the assumed minimal schema of A-02, re-validated once PL-008 ships).

### Privacy tests (mandatory, per `testing.md`)

- Every dashboard/report response, `Audit_Event`, emitted event and log line produced during the full test suite run is scanned with `findPrivateData` (`libs/contracts/src/private-data-guard.ts`); zero findings (Property 14).
- An NGO staff member cannot read a donor's dashboard; a donor staff member cannot read another donor's dashboard; neither can read the platform dashboard.

### Property-based tests

Each Correctness Property above is implemented as exactly one property-based test using `fast-check` (already a workspace dependency), run at minimum 100 iterations, tagged `// Feature: pl-010-impact-dashboards, Property N: <title>`. Generators: random valid and invalid orderings of `SourceEventType` sequences for one donation (Properties 1 to 6); random sets of donations across random organization/role-scope combinations (Properties 7, 8); random UTC timestamps including bucket boundaries (Property 9); random fulfillment-mode-tagged event sets (Property 10); random filter combinations with random subsets omitted (Property 11); random time-range spans around a random configured maximum (Property 12); random quantities and random presence/absence of `EstimationAssumption` configuration (Property 13); random response/event/log fixtures assembled from the above (Property 14).

### Dual testing approach

Unit tests cover specific boundary examples (midnight bucket edges, an assumption window that excludes "now," a single stale event). Property tests cover the universal behaviors above across a wide generated input space. Both are required; property tests are not a substitute for the specific integration and privacy examples listed above.

## Deployment considerations

No new deployable is introduced; `apps/services/impact-service` already has a `Dockerfile`, `project.json` and is already a member of `docker-compose.yml`'s service set from PL-000. PL-010 adds: the `db:migrate` target runs the new baseline-delta migration through `impact_mig`; no new environment variable beyond the existing `IMPACT_DATABASE_URL`, `REDIS_URL` and `RABBITMQ_URL` placeholders plus the report-range policy values (added to `.env.example` with no value and no default); no change to the Dockerfile, no new deployable, no cloud resource provisioned by this spec (`tech.md`, Out of scope).

## Service boundaries and database ownership

| Concern | Owner | Boundary rule |
|---|---|---|
| Donation listing truth, original quantity, public/private pickup location | Donation_Service | Impact_Service reads only `DonationPublished`'s already-public fields; never calls Donation's internal API for a reported quantity (DO-003, DO-004). |
| Reservation truth | Reservation_Service | Impact_Service reads only `DonationReserved`/`ReservationCancelled`/`ReservationExpired` event fields (DO-003, DO-004). |
| Fulfillment, handover, delivery, receipt, discrepancy, completion truth | Fulfillment_Service (planned PL-008) | Impact_Service reads only the named events; owns no OTP, grant or incident data (DO-004). |
| Organization, membership, verification truth | Organization_Service | Impact_Service reads only Membership_Snapshot/Eligibility_Snapshot-shaped facts for Role_Scope and only `OrganizationSuspended`/`OrganizationReactivated` events; owns no membership data (DO-004). |
| Dashboard/report read models, funnel projection, discrepancy history, Estimation_Assumption configuration, audit | Impact_Service, schema `impact` | Single writer (DO-001). No other service reads this schema (DO-002). |

Database facts that PL-010 relies on and must not change:

- Schema `impact`, runtime role `impact_rt` (DML, no DDL), migration role `impact_mig` (DDL on its own schema). The PL-000 baseline migration already created `outbox`, `inbox` and `audit_event` with a trigger trimming `impact_rt` to SELECT and INSERT on `audit_event`. PL-010 extends the same mechanism to `quantity_discrepancy_adjustment`, and the task list must verify how the trigger is configured before relying on it.
- `DonationImpactState` and `QuantityDiscrepancyAdjustment` identifiers referring to donations, reservations and organizations are opaque UUID text with no foreign key to any other schema.
- No PostGIS geometry write access is needed by this service; `localityLabel`/`approxGridCell` are copied verbatim from already-public event fields, never computed from a raw coordinate this service receives.

## API contracts

The authoritative route inventory is in `requirements.md` (section "API requirements"). It is the single list. This section records the contract rules the OpenAPI file must encode.

- **Base paths.** Public `/api/v1/dashboards/**` and `/api/v1/impact/**` (the only prefixes the Gateway routes to this service, per the PL-000 design's route table). No `/internal/v1` route is added by this spec.
- **Headers.** Request: `Authorization: Bearer`, `x-correlation-id` (generated when absent), `Accept-Language` (passed through, not localized). Response: `x-correlation-id` always. `Cache-Control: no-store` on the audit-history route (SEC-005).
- **Pagination.** Cursor pagination with opaque `cursor` and `limit` on `completed-donations`, `exceptions` and `audit-events`, following section 18 of `docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md`. Defaults come from configuration; summary/time-series/geography/dashboard routes return bounded aggregate sets, not paginated lists.
- **Errors.** One Safe_Error_Envelope with the stable codes of FS-001 to FS-013. Validation details list field paths and rule names, never submitted values.
- **Response shapes.** Each dashboard and report route has its own response shape; an `Estimate` field is a distinct nested object (`{ value, estimateType, assumptionId, assumptionVersion, isEstimate: true }`), never a bare number mixed with verified quantities, so the OpenAPI schema itself enforces the "always labelled" rule structurally (API-004, FR-042).
- **Versioning.** New optional fields are additive within `v1`. Removing or renaming a field requires `v2` and a Product Owner decision.

## Event contracts

| Event | Direction | Consumer/producer in PL-010 | Rule |
|---|---|---|---|
| `DonationPublished` | consumed | Funnel state initializer | Ignored if a row for `donationId` already has a newer `aggregateVersion` applied for this event type (Property 6). |
| `DonationReserved` | consumed | Funnel state | Sets `reservedQuantity`, `ngoOrganizationId`, `fulfillmentMode`. |
| `FulfillmentPickedUp` | consumed | Funnel state | Routes to `handedOverQuantity` or `partnerCollectedQuantity` by `fulfillmentMode` (A-02). |
| `FulfillmentDelivered` | consumed | Funnel state | Sets `deliveredQuantity` only; never touches `recipientConfirmedQuantity` (Property 2, 3). |
| `RecipientReceiptConfirmed` | consumed | Funnel state | Sets `recipientConfirmedQuantity`. |
| `QuantityDiscrepancyReported` | consumed | Funnel state + `QuantityDiscrepancyAdjustment` + Audit_Event | Applies immediately if completed, else deferred (Property 4). |
| `DonationCompleted` | consumed | Funnel state + Audit_Event (if unreconciled) | Sets `verifiedCompletedQuantity` or marks `UNRECONCILED` (Property 3). |
| `ReservationCancelled`, `ReservationExpired`, `DonationCancelled`, `DonationExpired` | consumed | Funnel state | Marks `ENDED_WITHOUT_COMPLETION` if not already completed (Property 5). |
| `OrganizationSuspended`, `OrganizationReactivated` | consumed | No projection change | Reserved for a future need (e.g., flagging historic data from a suspended organization); PL-010 does not act on these beyond acknowledging the Inbox entry. |
| `AuditEventRecorded` | produced | Audit writer | Idempotent through the Inbox of whichever service eventually hosts the Consolidated_Audit_Read_Model (OD-01, host undecided). |

Rules: payloads carry no private data (EVT-006, enforced by `findPrivateData` in contract tests, Property 14); every consumer transaction writes its Inbox row and projection update together (Property 1); the relay publishes at-least-once, so consumption deduplicates on `eventId`; `correlationId` travels from the consumed event into this service's logs and into `AuditEventRecorded` (EVT-004); poison messages go to the dead-letter queue configured in PL-000.

## Additional sequence diagrams

### Verified completion after confirmed receipt

```mermaid
sequenceDiagram
    participant MQ as RabbitMQ
    participant IS as Impact_Service
    participant DB as PostgreSQL (impact)

    MQ->>IS: RecipientReceiptConfirmed{donationId, confirmedQuantity}
    IS->>DB: BEGIN; check inbox(eventId, consumer)
    IS->>DB: UPSERT donation_impact_state.recipientConfirmedQuantity
    IS->>DB: INSERT inbox row; COMMIT
    MQ->>IS: DonationCompleted{donationId}
    IS->>DB: BEGIN; check inbox(eventId, consumer)
    IS->>DB: recipientConfirmedQuantity is set -> verifiedCompletedQuantity = recipientConfirmedQuantity
    IS->>DB: UPSERT dashboard_aggregate_daily rollup
    IS->>DB: INSERT inbox row; COMMIT
```

### Completion before confirmed receipt (unreconciled)

```mermaid
sequenceDiagram
    participant MQ as RabbitMQ
    participant IS as Impact_Service
    participant DB as PostgreSQL (impact)
    participant Admin as Platform_Admin dashboard

    MQ->>IS: DonationCompleted{donationId}
    IS->>DB: BEGIN; check inbox(eventId, consumer)
    IS->>DB: recipientConfirmedQuantity is unset -> completionOutcome = UNRECONCILED
    IS->>DB: INSERT audit_event (unreconciled completion); INSERT inbox row; COMMIT
    Admin->>IS: GET /api/v1/impact/exceptions
    IS->>DB: SELECT donation_impact_state WHERE completionOutcome = UNRECONCILED
    IS-->>Admin: exception list (no impact added)
```

### Discrepancy adjustment after completion

```mermaid
sequenceDiagram
    participant MQ as RabbitMQ
    participant IS as Impact_Service
    participant DB as PostgreSQL (impact)

    MQ->>IS: QuantityDiscrepancyReported{donationId, correctedQuantity, reasonCode}
    IS->>DB: BEGIN; check inbox(eventId, consumer)
    IS->>DB: donation already COMPLETED -> INSERT quantity_discrepancy_adjustment(previous, new, reason)
    IS->>DB: UPDATE donation_impact_state.verifiedCompletedQuantity = correctedQuantity
    IS->>DB: UPDATE dashboard_aggregate_daily rollup by the delta
    IS->>DB: INSERT audit_event (adjustment); INSERT inbox row; COMMIT
```

## Authentication and authorization

Every `/api/v1/dashboards/*` and `/api/v1/impact/*` route requires a valid Supabase user token, re-validated by this service's own `AuthProvider` instance (SEC-001). `RoleScope` is re-derived from Organization_Service-backed membership facts on every request (SEC-002); it is never read from a client-supplied header or query parameter alone. The platform-wide routes (`/dashboards/platform`, `/impact/exceptions`, `/impact/audit-events`, and the unrestricted mode of `/impact/summary`, `/impact/time-series`, `/impact/geography`, `/impact/completed-donations`) additionally require `PLATFORM_ADMIN` (SEC-003, FR-052).

## Security and privacy

Impact_Service never receives an exact address or exact coordinate: every Source_Event it consumes already carries only Public_Location fields by the producing service's own design (PL-004's `LocationPublic`/`LocationPrivate` split). `PRV-001` and `PRV-002` are therefore enforced twice — structurally, by never defining a column for a private field, and procedurally, by the `findPrivateData` scan run across every test fixture (Property 14). Small-aggregate re-identification risk (e.g., a locality bucket with exactly one donor) is named as an open decision (OD-11) and is not mitigated by a suppression rule in this spec; dashboards are already scoped to the caller's own `RoleScope`, which limits (but does not eliminate, for the platform-admin view) the risk.

## Reliability

Every consumer is transactional: the Inbox row, the `DonationImpactState` update, any `QuantityDiscrepancyAdjustment`/`Audit_Event` write, and the `DashboardAggregateDaily` rollup update commit together or not at all. A crash between "Inbox check passed" and "commit" leaves no Inbox row, so RabbitMQ's at-least-once redelivery retries safely. A message that fails schema validation, or whose bounded retries are exhausted, goes to the dead-letter queue without a partial write (FS-012, FS-013).

## Observability

`x-correlation-id` HTTP and `correlationId` AMQP header propagate into logs and into the `AuditEventRecorded` event this service emits (`testing.md`, Messaging tests; EVT-004). Dashboard/report query latency and consumer lag are natural metrics for this service but no SLO is set here (OD-06).

## Alternatives considered

- **Compute every dashboard figure on read, directly from `DonationImpactState`, with no `DashboardAggregateDaily` rollup table.** Rejected for the platform dashboard and multi-month report ranges: summing over every donation row at request time does not scale as donation volume grows, and the daily rollup gives a bounded, indexable read path while `DonationImpactState` remains the auditable source of truth the rollup is built from.
- **Let the Fulfillment Service compute and own Primary_Impact, publishing a single pre-aggregated "impact" event instead of the five granular fulfillment events.** Rejected: `business-rules.md` requires the platform to keep listed, reserved, handed-over, partner-collected, delivered and recipient-confirmed quantities separately queryable, which a single pre-aggregated event would hide; Impact_Service doing the separation itself, from granular events, is also consistent with `architecture.md`'s rule that Fulfillment is the only emitter of `DonationCompleted` and Impact is a downstream projection, not a second source of truth.
- **Allow a default `Estimation_Assumption` (e.g., a commonly cited meals-per-kg figure) to ship with the service so demo dashboards show a number.** Rejected: `business-rules.md` and `product.md` both forbid inventing values and forbid impact claims without evidence; the fail-closed "field absent until configured" design is slower to demo but keeps every shown number backed by an approved, cited source.
- **Expose an internal API for other services to query aggregated impact**, instead of consuming events only. Rejected for PL-010's scope: no requirement in this spec calls for another service to read impact data synchronously; adding one now would be an unrequested widening of the Internal_API surface (`coding-standards.md`, no unrequested features). It is left as a future addition if a concrete consumer need arises.

## Accepted and open decisions

**Accepted in this design** (consistent with approved steering and prior specs, not requiring a new Product Owner decision): projection-only architecture with no synchronous calls to Donation/Reservation/Fulfillment; six separate quantity columns; Inbox-based idempotency following the PL-000/PL-003 pattern; fail-closed Estimation_Assumption and report-range configuration; `DonationImpactState` as the rebuildable source of truth for `DashboardAggregateDaily`; reuse of PL-000's outbox/inbox/audit baseline and PL-003's Membership_Snapshot-shaped Role_Scope derivation.

**Open, listed in full in `requirements.md`'s "Open decisions for Product Owner"**: OD-01 through OD-11, covering whether Impact_Service hosts the Consolidated_Audit_Read_Model (D9), confirmation of the Fulfillment Service's event payload shapes once PL-008 is written, Geographic_Bucket granularity and small-aggregate suppression, timezone handling, Estimation_Assumption values and evidence, report range limits and SLOs, unreconciled-completion handling versus Fulfillment's incident model, whether any direct API write ever triggers a discrepancy adjustment, retention/deletion, and acceptance of the new contract additions of this spec. No task in `tasks.md` invents a value for any of these; each blocked task names the specific OD it waits on.
