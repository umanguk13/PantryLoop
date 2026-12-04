# PL-011 Design

Status: Proposed, waiting for Product Owner approval of `requirements.md`, this file and `tasks.md`, and specifically of open decisions OD-01 through OD-25 in `requirements.md` (first of all OD-01, the D9 audit host). Depends on PL-000 (`apps/services/impact-service` skeleton, `libs/backend/common`, `libs/contracts`, baseline migration), PL-002 (user-token middleware, `JwtServiceIdentityVerifier`, route policy), PL-003 (delivered Membership_Snapshot, verification, suspension and account routes), PL-004, PL-006 and PL-007 (admin-relevant routes and events), and PL-001 (Angular shell). PL-008, PL-009, PL-010 and PL-012 are not yet written. Tasks that need them use contract doubles and are marked blocked in `tasks.md`. Items marked (proposal) are not yet Product Owner decisions.

## Overview

PL-011 is a coordination layer. It adds no domain aggregate and no service. It has two parts.

1. **Admin_Console** (frontend, `libs/frontend/features/admin`). Screens that call the owning services' own public routes through the Gateway, display the owner's answer, and never repeat an owner's rule.
2. **Admin_Read_Model_Module** (backend, `apps/services/impact-service/src/modules/admin-read-models`). A read-only module that consumes events and serves cross-service audit search, a case list, a restriction register and dashboard counts. Its tables are derived and rebuildable.

The central design problem is ownership. Every capability the brief lists already has an owner in `architecture.md` or an approved spec, so the design starts from a boundary table (`requirements.md`, "Ownership boundary") and then states, per capability, the one thing PL-011 adds.

Design rules that follow from the locked baseline:

1. **Owners write, PL-011 reads.** The only write route of the module is a Backfill command that touches derived tables. Every moderation action is the owner's route called with the Platform_Admin's own token, so the owner audits it under that administrator's identity and enforces its own state machine (FR-006, FR-060).
2. **A read-model row is a hint, never an authority.** Case_View, Restriction_View and Audit_Read_Model rows are projections with an Aggregate_Version and a Freshness. Nothing authorizes a state change from them (ADR-0003 section 4, FR-094). When the console opens an item, it fetches the live owner record and shows it (FR-045).
3. **No new private-data surface.** The module stores identifiers, status strings, versions and timestamps only. Every consumed payload passes the shared Private_Data_Guard before any write. A payload that fails is dead-lettered whole (FR-052, PRV-002).
4. **Policy-dependent behavior fails soft or closed without invented values.** Age buckets, staleness threshold, limits and rate limits come from configuration. Unset means "not configured" in the response, never a guessed number (A-08).
5. **Incident severity, retention, SLOs and reason catalogs are open decisions.** The design carries a `severity` column that is empty unless an owner supplies a value, and no code path derives one.
6. **No impersonation.** No route, flag, header or UI control acts as another user. The actor of every audit row is the verified token `sub` (FR-005, SEC-010).

### Incident and dispute ownership (resolved)

`architecture.md` assigns incidents to Fulfillment. The design splits the concept into three parts so nothing is owned twice.

| Part | Owner | Consequence for PL-011 |
|---|---|---|
| Incident aggregate: kind, status, resolution, reconciliation outcome, `Disputed` and `Failed delivery` lifecycle effects, `IncidentOpened`, `IncidentResolved`, `QuantityDiscrepancyReported` | Fulfillment_Service (PL-008) | PL-011 calls its Platform_Admin routes (CR-FUL-1) and never stores a status of its own |
| No-show record and its appeal | Reservation_Service (PL-007 FR-060 to FR-065) | PL-011 lists and decides appeals through PL-007 routes |
| Cross-service admin queue: "what needs an administrator now", with age and Freshness | Impact_Service Admin_Read_Model_Module (PL-011) | Derived Case_View keyed by `sourceService:sourceType:sourceId`, status copied verbatim from the owner |

Dispute is not an aggregate of its own. A dispute is an owner state: a quantity discrepancy in Fulfillment, a no-show appeal in Reservation, a verification rejection in Organization. The Case_View lists them uniformly and the console deep-links each to the owner's decision route.

## Architecture

### Position in the system

```mermaid
flowchart LR
  subgraph Client
    AC[Admin_Console<br/>libs/frontend/features/admin]
  end
  GW[API Gateway]
  subgraph Owners["Owning services (write state, write own audit)"]
    ORG[Organization]
    DON[Donation]
    MAT[Matching]
    RES[Reservation]
    FUL[Fulfillment]
  end
  subgraph IMP["Impact Service (schema impact)"]
    ARM[admin-read-models module<br/>read-only + Backfill]
    IMPP[impact projections<br/>PL-010]
  end
  MQ[(RabbitMQ)]

  AC -->|owner routes with admin token| GW
  AC -->|GET /api/v1/audit, /api/v1/admin| GW
  GW --> ORG & DON & MAT & RES & FUL
  GW --> ARM
  ORG & DON & RES & FUL & MAT -.->|AuditEventRecorded + status events via outbox| MQ
  MQ -.-> ARM
  ARM -->|internal GET audit-events, service token| ORG & DON & RES & FUL
  ARM -->|membership-snapshot, service token| ORG
```

Solid arrows are synchronous HTTP. Dotted arrows are RabbitMQ events through each service's transactional outbox. The console never calls an owner directly, never calls `/internal/v1`, and never reaches PostgreSQL (NFR-011). The module is the only component that calls owners' `/internal/v1/audit-events`.

### Mode B (D9 not accepted)

If the Product Owner rejects D9, the module and its tables are not built. The console keeps its owner-route screens and replaces the audit and case screens with a source selector that reads each owner's own Platform_Admin audit route (PL-003 FR-112, PL-004 FR-122, PL-007 FR-072). There is no cross-service search, no Case_View and no counts. Gateway fan-out is rejected because it would put aggregation logic in a component that must hold no domain logic. The tasks for the module are BLOCKED on OD-01, and the console tasks that do not use it proceed.

### Component responsibilities

| Component | Responsibility |
|---|---|
| Admin_Console shell and guard | Route guard on `PLATFORM_ADMIN` (presentation only), navigation, locale and timezone display |
| Owner registry | Typed list of owner routes the console calls, with method, path template, reason requirement and `delivered` flag |
| Action flow | Pure state machine for confirm, reason, idempotency key, submit, retry (section "Action flow") |
| Screens | Verification, organizations and members, donations, reservations, fulfillments, cases, restrictions, audit, dashboard, policy registry |
| `AdminAuthzMiddleware` | Authenticates the user token, calls the Organization membership snapshot, requires active `PLATFORM_ADMIN` |
| Consumer registry | Binds each consumed event type to a schema, a guard run and an adapter |
| Adapters | One per owning service. Map owner payloads to `AuditRow`, `CaseUpdate` or `RestrictionUpdate`. The only code that changes when an owner spec fixes its shapes (EVT-006) |
| Domain layer | Pure functions: case key, version ordering, restriction fold, filter model, cursor codec |
| Repositories | Tenant-free repositories for `admin_*` tables. Audit repository exposes insert and select only |
| Backfill runner | Pages an owner's bulk audit route and inserts missing rows by Source_Audit_Reference |
| Audit writer | Writes the module's own `AUDIT_SEARCHED` and `READ_MODEL_BACKFILL_REQUESTED` rows to `audit_event` and emits `AuditEventRecorded` |

### Project structure

```
apps/services/impact-service/src/modules/admin-read-models/
  domain/            case-key.ts  case-projection.ts  restriction-projection.ts
                     audit-filter.ts  cursor.ts
  application/       ingest-audit-event.ts  apply-source-event.ts  search-audit.ts
                     list-cases.ts  list-restrictions.ts  dashboard-summary.ts
                     backfill.ts  authorize-admin.ts
  infrastructure/    adapters/{organization,donation,reservation,fulfillment,audit}.adapter.ts
                     prisma/*.repository.ts  clients/organization-context.client.ts
                     clients/audit-bulk.client.ts  consumers/consumer-registry.ts
                     policy/admin-config.ts
  presentation/      routes/{audit,cases,restrictions,dashboard,backfill}.router.ts
                     errors.ts  schemas/*.ts
apps/services/impact-service/prisma/   (schema delta and migration)
libs/contracts/events/AuditEventRecorded.v1.schema.json  (+ consumed event fixtures)
libs/frontend/features/admin/
  src/lib/{shell,owner-registry,action-flow,data-access,screens/*,i18n}/
```

PL-010 keeps `modules/impact` (or its own folder) and does not touch `admin-read-models` (CR-IMP-1). The two modules share only the service skeleton.

### Dependency map

`impact-service` stays tagged `scope:impact` and depends only on `type:lib` libraries (`libs/backend/common`, `libs/contracts`). It never imports another service's source. It calls owners through typed HTTP clients defined inside its own `infrastructure/clients`. The admin feature library is tagged `scope:admin` and `type:lib`, depends on `libs/frontend/core/*` and `libs/frontend/shared/*`, and imports no other feature library. No new third-party backend dependency is required (`zod`, `prisma`, `pg`, `fast-check` already exist). A table or chart component for the console may need approval (OD-19).

## Components and Interfaces

### Authorization of read routes

Order of checks on every `/api/v1/audit` and `/api/v1/admin` request, enforced by middleware before any handler:

1. User token verified by the shared user-token middleware (`role` is `authenticated`, non-empty `sub`).
2. `OrganizationContextClient.getMembershipSnapshot(sub)` with a Service_Token of scope `organization:read-membership`. No cache. Unavailable or indeterminate means 503 `UPSTREAM_UNAVAILABLE` (FR-008).
3. `accountStatus` must be `ACTIVE` and `platformRoles` must contain `PLATFORM_ADMIN`. Any other result is 403 `FORBIDDEN`, and a `DENIED` Audit_Event is written (FR-001, FR-002).
4. Every consumed event, every stored row and every response is passed through NFR-004/PRV-001 redaction rules before leaving the process.

```ts
interface AdminAuthzContext {
  readonly userId: string;
  readonly correlationId: string;
}

interface AdminAuthorizer {
  authorize(token: VerifiedUserToken): Promise<AdminAuthzContext>; // throws AppError(FORBIDDEN | UPSTREAM_UNAVAILABLE)
}
```

No part of this interface reads a Case_View or Restriction_View row. Authorization never depends on derived data (NFR-009, SEC-001).

### Owner registry and action flow (frontend)

```ts
interface OwnerRoute {
  readonly id: string;               // e.g. "organization.suspend"
  readonly method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  readonly path: (params: Record<string, string>) => string;
  readonly requiresReason: boolean;
  readonly requiresIdempotencyKey: boolean;
  readonly delivered: boolean;       // false until the owning spec's change request lands (CR-*)
}

interface ConfirmedAction {
  readonly routeId: string;
  readonly params: Record<string, string>;
  readonly reason?: string;
  readonly idempotencyKey: string;   // stable per pending confirmation, regenerated only for a new confirmation
}

interface ActionFlow {
  stage: 'idle' | 'confirming' | 'submitting' | 'succeeded' | 'failed';
  confirm(route: OwnerRoute, params: Record<string, string>): void;
  submit(reason?: string): Promise<OwnerActionResult>; // single HTTP call, no silent retry with a new key
  retry(): Promise<OwnerActionResult>;                 // reuses the same idempotencyKey (FR-062)
}
```

`OwnerRoute.delivered = false` drives FR-024/FR-065/AC-025: the screen renders a disabled control and a `FEATURE_NOT_AVAILABLE` state instead of calling anything. `ActionFlow` is a pure state machine (no HTTP inside the type), unit-tested without Angular, and wrapped by a thin Angular service in `data-access` that performs the actual `HttpClient` call through `libs/frontend/core/api`.

### Case projection (domain layer, no framework or ORM imports)

```ts
type SourceType =
  | 'INCIDENT' | 'QUANTITY_DISCREPANCY' | 'NO_SHOW_APPEAL'
  | 'FOOD_SAFETY_HOLD' | 'ADMIN_HOLD' | 'VERIFICATION';

interface CaseKey {
  readonly sourceService: string;
  readonly sourceType: SourceType;
  readonly sourceId: string;
}

interface CaseSourceEvent {
  readonly key: CaseKey;
  readonly aggregateVersion: number;
  readonly status: string;           // the owner's own status string, stored verbatim
  readonly severity?: string;        // present only if the owner supplied it
  readonly organizationId?: string;
  readonly donationId?: string;
  readonly reservationId?: string;
  readonly occurredAt: string;
}

interface CaseViewRow {
  readonly key: CaseKey;
  readonly sourceVersion: number;
  readonly status: string;
  readonly severity?: string;
  readonly organizationId?: string;
  readonly donationId?: string;
  readonly reservationId?: string;
  readonly open: boolean;            // derived from a per-sourceType closed-status set, itself owner-defined
  readonly updatedAt: string;
}

function caseKeyToString(key: CaseKey): string; // "sourceService:sourceType:sourceId", FR-040
function applyCaseSourceEvent(current: CaseViewRow | undefined, event: CaseSourceEvent): CaseViewRow;
// returns `current` unchanged (same reference) when event.aggregateVersion <= current.sourceVersion (FR-042)
```

`applyCaseSourceEvent` never inspects `status` to decide domain meaning beyond the owner-supplied `open` classification table (one small per-`sourceType` map of "which strings count as closed", reviewed whenever an owning spec's status enum changes, not reinterpreted). This keeps FR-043 true: PL-011 stores the owner's status, it does not run a status machine of its own.

### Restriction projection

```ts
type RestrictionKind = 'ORGANIZATION_SUSPENDED' | 'ACCOUNT_DISABLED' | 'DONATION_HOLD';

interface RestrictionSourceEvent {
  readonly kind: RestrictionKind;
  readonly subjectId: string;        // organizationId, userId or donationId depending on kind
  readonly aggregateVersion: number;
  readonly active: boolean;          // true = suspended/disabled/held, false = lifted
  readonly occurredAt: string;
}

interface RestrictionViewRow {
  readonly kind: RestrictionKind;
  readonly subjectId: string;
  readonly sourceVersion: number;
  readonly active: boolean;
  readonly updatedAt: string;
}

function applyRestrictionEvent(current: RestrictionViewRow | undefined, event: RestrictionSourceEvent): RestrictionViewRow;
```

Same fold shape as `applyCaseSourceEvent`, kept as a separate function because the "key" is `(kind, subjectId)` rather than three parts, and because a restriction has exactly two states (`active`/not) while a case has an open owner-defined status vocabulary (FR-090 to FR-094).

### Audit ingestion and search

```ts
interface AuditSourceReference {
  readonly sourceService: string;
  readonly sourceAuditEventId: string;
}

interface IncomingAuditEvent {
  readonly source: AuditSourceReference;
  readonly occurredAt: string;
  readonly actorUserId: string;
  readonly actorRole?: string;
  readonly action: string;
  readonly resourceType: string;
  readonly resourceId: string;
  readonly organizationId?: string;
  readonly outcome: 'SUCCESS' | 'DENIED';
  readonly correlationId: string;
  readonly metadata?: Record<string, string | number | boolean>; // allow-listed keys only, PRV-003
}

interface AuditIngestPort {
  ingest(event: IncomingAuditEvent): Promise<'inserted' | 'duplicate' | 'rejected'>;
}

interface AuditSearchFilter {
  readonly sourceService?: string;
  readonly actorUserId?: string;
  readonly actorRole?: string;
  readonly organizationId?: string;
  readonly action?: string;
  readonly resourceType?: string;
  readonly resourceId?: string;
  readonly outcome?: 'SUCCESS' | 'DENIED';
  readonly correlationId?: string;
  readonly occurredFrom?: string;
  readonly occurredTo?: string;
  readonly cursor?: string;
  readonly limit?: number;
}
```

`AuditIngestPort.ingest` is the single write path into `admin_audit_event`. It runs, in order: JSON Schema validation against `AuditEventRecorded.v1.schema.json`; `findPrivateData` (Private_Data_Guard) over the whole payload; a uniqueness check on `(sourceService, sourceAuditEventId)` via a database unique constraint (not a pre-check, to stay race-free); on any failure before the uniqueness check, the message is NACKed to the dead-letter queue and `admin_audit_rejected_total{source}` increments (FR-052, EVT-004). `metadata` is re-built from an explicit allow-list per `action`, discarding any key not on the list, so a future producer cannot smuggle a new private field through a generic metadata bag (PRV-003).

### Adapters

One adapter per owning service maps its native event payload to `CaseSourceEvent` or `RestrictionSourceEvent`. Each adapter is the only place that reads an owner's field names, so a later fix to those names (PL-004 OD-15, PL-007's eventual shapes, PL-008 once it exists) changes one file and its fixture, not the domain layer (EVT-006):

```ts
interface SourceEventAdapter<TRaw> {
  readonly eventType: string;
  readonly schemaRef: string; // libs/contracts/events/<EventType>.v1.schema.json
  toCaseEvent?(raw: TRaw): CaseSourceEvent | null;
  toRestrictionEvent?(raw: TRaw): RestrictionSourceEvent | null;
}
```

Registered adapters at initial scope: `OrganizationSuspended`/`OrganizationReactivated` → restriction (`ORGANIZATION_SUSPENDED`); `AccountStatusChanged` (CR-ORG-3) → restriction (`ACCOUNT_DISABLED`); `DonationPaused`/`DonationUpdated` → restriction (`DONATION_HOLD`) and, when the pause kind is `HOLD`, also a case of type `FOOD_SAFETY_HOLD` or `ADMIN_HOLD` depending on the hold reason (CR-DON-1); `VerificationSubmitted`/`OrganizationVerified`/`OrganizationRejected` → case of type `VERIFICATION`; `NoShowAppealSubmitted`/`NoShowAppealResolved` (CR-RES-1) → case of type `NO_SHOW_APPEAL`; `IncidentOpened`/`IncidentResolved`/`QuantityDiscrepancyReported` (CR-FUL-1, once PL-008 exists) → case of type `INCIDENT`/`QUANTITY_DISCREPANCY`. Until a CR lands, its adapter is registered against a contract-test double only and the consumer for that event type stays unregistered in the real exchange binding (so there is nothing to consume yet, not a silently-failing subscription).

### Consumer registry and inbox

```ts
interface ConsumerRegistryEntry {
  readonly eventType: string;
  readonly schemaRef: string;
  readonly handle: (raw: unknown, envelope: EventEnvelope) => Promise<void>;
}
```

Every entry wraps its `handle` in the existing PL-000 inbox pattern: read `(eventId, consumer)` in the same transaction as the write; if present, no-op; if absent, apply and insert the inbox row (FR-041, FR-042, EVT-003, NFR-006). `AuditEventRecorded` and the status events share one inbox table (`admin_inbox`, keyed the same way as every other service's `inbox`) so replay semantics are identical across event families.

### Backfill

```ts
interface AuditBulkClient {
  fetchPage(sourceService: string, cursor: string | undefined, limit: number): Promise<{ events: IncomingAuditEvent[]; nextCursor?: string }>;
}

interface BackfillRunner {
  run(sourceService: string, idempotencyKey: string): Promise<{ read: number; inserted: number; skipped: number }>;
}
```

`BackfillRunner.run` pages `AuditBulkClient.fetchPage` (which calls the owner's `GET /internal/v1/audit-events?cursor=&limit=`, CR-ALL-1, with a Service_Token of scope `audit:read-bulk`) until `nextCursor` is absent, calling `AuditIngestPort.ingest` per row. Because `ingest` is idempotent on the unique source reference, running Backfill twice inserts the same zero rows the second time (FR-058, AC-010). A `SOURCE_NOT_AVAILABLE` error is returned for a source service whose CR-ALL-1 route is not delivered yet (FS-008), tracked per source in `admin_backfill_run` (source, requested at, read, inserted, skipped, status).

### Dashboard summary

```ts
interface DashboardSummary {
  readonly cases: { bySourceType: Record<SourceType, { open: number; closed: number }>; ageBuckets?: { boundaryMinutes: number[]; counts: number[] } };
  readonly restrictions: Record<RestrictionKind, number>;
  readonly freshness: Array<{ sourceService: string; lastAppliedAt: string; appliedAt: string }>;
  readonly ageBucketsConfigured: boolean;
}
```

`dashboard-summary.ts` is a single read-only aggregation query (`GROUP BY` over `admin_case_view` and `admin_restriction_view`) plus one read of `admin_projection_state` for Freshness per `sourceService`. No impact figure is computed here; the console reads those from PL-010's own route (FR-074).

### Error handling building blocks

Reused from PL-000 without modification: `AppError`, `errorHandler`, `buildErrorEnvelope`, `badRequest`/`unauthorized`/`forbidden`/`notFound` helpers. New `AppError` factories in this module's `presentation/errors.ts`: `upstreamUnavailable`, `sourceNotAvailable`, `idempotencyKeyRequired`, `idempotencyKeyReused`, `policyNotConfigured` (reused pattern from PL-003/PL-007), matching the stable codes of the failure-scenario table.

## Data Models

### Prisma schema additions (schema `impact`, delta over the PL-000 baseline; additive to whatever PL-010 adds for its own impact projections)

```prisma
model AdminAuditEvent {
  id                 String   @id @default(uuid())
  sourceService      String
  sourceAuditEventId String
  occurredAt         DateTime
  actorUserId        String
  actorRole          String?
  action             String
  resourceType       String
  resourceId         String
  organizationId     String?
  outcome            String   // SUCCESS | DENIED
  correlationId      String
  metadata           Json?    // allow-listed keys only, PRV-003
  createdAt          DateTime @default(now())

  @@unique([sourceService, sourceAuditEventId])
  @@index([occurredAt])
  @@index([organizationId])
  @@index([actorUserId])
  @@index([correlationId])
  @@map("admin_audit_event")
}

model AdminCaseView {
  sourceService  String
  sourceType     String
  sourceId       String
  sourceVersion  Int
  status         String
  severity       String?
  organizationId String?
  donationId     String?
  reservationId  String?
  open           Boolean
  updatedAt      DateTime

  @@id([sourceService, sourceType, sourceId])
  @@index([open, sourceType])
  @@index([organizationId])
  @@map("admin_case_view")
}

model AdminRestrictionView {
  kind       String
  subjectId  String
  sourceVersion Int
  active     Boolean
  updatedAt  DateTime

  @@id([kind, subjectId])
  @@index([active, kind])
  @@map("admin_restriction_view")
}

model AdminProjectionState {
  sourceService  String   @id
  lastEventType  String?
  lastAppliedAt  DateTime?
  appliedAt      DateTime?

  @@map("admin_projection_state")
}

model AdminBackfillRun {
  id            String   @id @default(uuid())
  sourceService String
  requestedAt   DateTime @default(now())
  readCount     Int      @default(0)
  insertedCount Int      @default(0)
  skippedCount  Int      @default(0)
  status        String   // RUNNING | COMPLETED | FAILED
  idempotencyKey String

  @@unique([sourceService, idempotencyKey])
  @@map("admin_backfill_run")
}
```

`Outbox`, `Inbox` (as `admin_inbox` if PL-010's module needs its own inbox namespace, or the shared service-level `inbox` table partitioned by `consumer`, decided at task level) and `AuditEvent` (the module's own writes of `AUDIT_SEARCHED` and `READ_MODEL_BACKFILL_REQUESTED`) reuse the existing PL-000 baseline models unchanged. Database roles stay `impact_rt` (DML on schema `impact`, no DDL; `SELECT`/`INSERT` only on `admin_audit_event` and the service's own `audit_event`, per `SEC-004`) and `impact_mig` (DDL on schema `impact` only). `database/impact/bootstrap.sql` needs the same per-table privilege trim already applied to `audit_event` in PL-000, extended to `admin_audit_event`.

### Policy configuration (fails soft or closed when unset)

```ts
interface AdminPolicyConfig {
  readonly listDefaultLimit: number;   // engineering default allowed (A-08)
  readonly listMaxLimit: number;       // engineering default allowed
  readonly caseAgeBucketsMinutes?: number[];     // unset => ageBucketsConfigured: false (FR-071)
  readonly staleFreshnessThresholdSeconds?: number; // unset => no stale notice (FR-073)
  readonly auditSearchRateLimitPerMinute?: number;
  readonly backfillRateLimitPerHour?: number;
}
```

Every field except the two list-pagination bounds is optional with no default anywhere in code.

### Event payloads consumed (adapter input; schemas owned by each producing spec, referenced here for traceability)

| Event | Producer | Key fields the adapter reads |
|---|---|---|
| `AuditEventRecorded` | every producer | actor, action, resource, outcome, occurredAt, correlationId, sourceAuditEventId |
| `OrganizationVerified`, `OrganizationRejected`, `VerificationSubmitted` | Organization | organizationId, aggregateVersion, status |
| `OrganizationSuspended`, `OrganizationReactivated` | Organization | organizationId, aggregateVersion, suspended (bool) |
| `AccountStatusChanged` (CR-ORG-3) | Organization | userId, aggregateVersion, status |
| `DonationPaused`, `DonationUpdated` | Donation | donationId, aggregateVersion, holdKind, holdType, reservable (CR-DON-1) |
| `NoShowAppealSubmitted`, `NoShowAppealResolved` (CR-RES-1) | Reservation | reservationId, aggregateVersion, appealStatus, organizationId |
| `IncidentOpened`, `IncidentResolved`, `QuantityDiscrepancyReported` (CR-FUL-1) | Fulfillment | incidentId, aggregateVersion, status, severity?, donationId, reservationId, organizationId |

`findPrivateData` runs over every one of these payloads in contract-test fixtures, identical in method to PL-003's `Property 17`-equivalent guard test. No payload above carries an address, a contact field, a decision reason or a free-text note; a producing spec that adds one fails this module's contract test, not silently.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Audit ingestion is idempotent on source reference

For any `IncomingAuditEvent` and any number of times it is delivered, in any order relative to other events, `admin_audit_event` SHALL contain exactly one row for its `(sourceService, sourceAuditEventId)`.

**Validates: Requirements FR-050, FR-051, AC-005**

### Property 2: Private data never reaches storage

For any payload containing a value matching a forbidden field name or a known private-data pattern (address, phone, email, exact coordinate pair), ingestion SHALL insert no row derived from that payload, and the message SHALL be dead-lettered.

**Validates: Requirements FR-052, PRV-002, AC-006**

### Property 3: Audit search filters are conjunctive and complete

For any set of stored audit rows and any combination of `AuditSearchFilter` fields, the search result SHALL include every stored row that satisfies every supplied filter and no row that fails any supplied filter, and concatenating all pages in order SHALL reproduce the same set with no duplicate and no omission.

**Validates: Requirements FR-054, AC-008**

### Property 4: Case projection reflects the highest version seen

For any sequence of `CaseSourceEvent` values for one `CaseKey`, delivered in any order and with any duplicates, the resulting `CaseViewRow` SHALL equal the row produced by applying only the event with the highest `aggregateVersion`, and SHALL be unaffected by replaying any event whose version is less than or equal to the currently stored version.

**Validates: Requirements FR-041, FR-042, FR-043, AC-011**

### Property 5: Restriction view reflects the highest version seen

For any sequence of `RestrictionSourceEvent` values for one `(kind, subjectId)`, delivered in any order and with any duplicates, the resulting `active` flag SHALL equal the `active` flag of the event with the highest `aggregateVersion`.

**Validates: Requirements FR-090, AC-020**

### Property 6: Backfill is idempotent

For any source service and any sequence of pages returned by its bulk audit route, running Backfill twice with the same window SHALL insert the same rows once: the second run's `insertedCount` SHALL be zero and its `readCount` SHALL equal the first run's `readCount`.

**Validates: Requirements FR-058, NFR-006, AC-010**

### Property 7: Dashboard counts partition the case set

For any set of `CaseViewRow` values, the dashboard's per-`sourceType`, open/closed counts SHALL sum to the total number of `CaseViewRow` values, and every row SHALL be counted in exactly one open/closed bucket of exactly one `sourceType`.

**Validates: Requirements FR-070, AC-017**

### Property 8: Admin authorization is exact and re-checked

For any token whose `platformRoles` do not currently contain `PLATFORM_ADMIN`, or whose `accountStatus` is not `ACTIVE`, every route in the API route inventory SHALL respond `FORBIDDEN`, and for any token that currently satisfies both, every call SHALL re-evaluate the Membership_Snapshot rather than reuse a previous decision.

**Validates: Requirements FR-001, FR-002, FR-003, AC-001, AC-002**

### Reflection on property coverage

Properties 4 and 5 are kept separate even though both are "apply the highest version" folds, because their key shapes differ (three-part `CaseKey` with an open owner-status vocabulary vs. a two-part `(kind, subjectId)` key with a boolean), and a single generic property would hide a bug specific to one fold's key construction (for example, a `CaseKey` string-join collision) that a shared property could pass while one implementation is wrong. Property 1 (ingestion idempotence) is not merged with Property 6 (Backfill idempotence) because Backfill additionally exercises pagination and a `SOURCE_NOT_AVAILABLE` boundary that ingestion-from-the-queue never sees; Property 6 is intentionally stated in terms of repeated full runs rather than repeated single-row `ingest` calls, which Property 1 already covers, so the two do not duplicate coverage of the same code path. `FR-044`/`FR-091` (list filtering by status/kind/subject/open) are exercised as examples of Property 3's filter machinery applied to the case and restriction read paths rather than given their own properties, since the filter-conjunction logic is shared. `FR-056` (writing `AUDIT_SEARCHED`) and `FR-006`/`SEC-010` (actor attribution on Owner_Actions) are unit/integration-tested, not stated as properties, because they are single fixed-shape side effects of a request rather than a behavior that varies meaningfully across the input space in a way 100 iterations would explore better than 2 to 3 examples.

## Error Handling

### Failure modes

| Failure | Response |
|---|---|
| User token missing, malformed, expired | 401 `UNAUTHENTICATED` / `TOKEN_EXPIRED` |
| Caller not an active Platform_Admin | 403 `FORBIDDEN`, `DENIED` Audit_Event written |
| Organization_Service unavailable during role check | 503 `UPSTREAM_UNAVAILABLE`, no cached role used |
| Invalid filter, cursor or body | 400 `VALIDATION_FAILED` |
| Case or audit row not found | 404 `NOT_FOUND` |
| Backfill missing/duplicated Idempotency-Key | 400 `IDEMPOTENCY_KEY_REQUIRED` / 422 `IDEMPOTENCY_KEY_REUSED` |
| Backfill for a source with no CR-ALL-1 route yet | 422 `SOURCE_NOT_AVAILABLE` |
| Rate limit exceeded | 429 `RATE_LIMITED` with `Retry-After` |
| Consumed event fails schema or Private_Data_Guard | dead-letter, `admin_audit_rejected_total` increments, no write |
| Owner route rejects an Owner_Action from the console | the owner's own stable code and status, shown unchanged |
| Owner route not delivered (CR open) | console shows `FEATURE_NOT_AVAILABLE`, no request sent |
| RabbitMQ unavailable | read routes keep serving, `/ready` reports `degraded`, Freshness ages visibly |
| Database unavailable | 503 `UPSTREAM_UNAVAILABLE` |

No handler invents a default for an owner-controlled value: a `POLICY_NOT_CONFIGURED` from an owner is passed through, never replaced by a PL-011 guess (FR-065, FR-083).

### Resilience notes

- The module never blocks an owner's write path; it is a downstream consumer only, so an outage of `impact-service` degrades admin visibility, not any domain write (consistent with `architecture.md`'s projection-consistency rule).
- Out-of-order and duplicate event delivery is expected and handled by version comparison (Properties 4 and 5) plus the inbox (Property 1), not by consumer-side ordering guarantees from RabbitMQ.
- A stale Case_View or Restriction_View is a UX signal (Freshness, "read model behind" notice), never a correctness issue, because every admin action re-reads the owner before acting (FR-045).

## Testing Strategy

### Unit tests (domain layer, no I/O)

`case-key.ts`, `case-projection.ts`, `restriction-projection.ts`, `audit-filter.ts` and `cursor.ts` are tested with no database, no Express and no Prisma import (NFR-002): every version-ordering case (lower, equal, higher, first-ever), key construction for every `sourceType`, and the filter predicate for every field combination with representative examples.

### Property tests

Implemented with `fast-check` (existing workspace dependency), minimum 100 iterations each, tagged `// Feature: pl-011-admin-audit-incidents, Property N: <title>`:

- Property 1 (ingestion idempotence): generate arbitrary `IncomingAuditEvent` sequences with duplicates and random order; assert single-row-per-reference using the in-memory repository double.
- Property 2 (private data never reaches storage): generate payloads with an injected forbidden field at a random path; assert zero rows written and a dead-letter call.
- Property 3 (search filters): generate a random row set and random filter combinations; assert conjunctive correctness and page-concatenation equality.
- Property 4 (case projection): generate random event sequences per key with random version order; assert convergence to the highest-version state.
- Property 5 (restriction projection): same shape as Property 4, boolean-keyed.
- Property 6 (Backfill idempotence): generate a random paged owner response; run Backfill twice against an in-memory bulk client double; assert the second run's `insertedCount` is zero.
- Property 7 (dashboard partition): generate a random `CaseViewRow` set; assert the summary counts partition it exactly.
- Property 8 (admin authorization): generate random `Membership_Snapshot` shapes (role present/absent, account status variants); assert exact allow/deny per route.

### Integration tests

Against real PostgreSQL/PostGIS, Redis and RabbitMQ containers (`testing.md`): the `admin_inbox`/dedup path with a real broker replay, a live RabbitMQ dead-letter routing for a schema-invalid or guard-failing message, the `admin_audit_event` append-only grants (runtime role rejects UPDATE/DELETE, rejects DDL, cannot read another service's schema), Backfill against a stub `/internal/v1/audit-events` HTTP server, and OpenAPI/event-schema contract validation for every route and every consumed/emitted event.

### Privacy tests (mandatory, `testing.md`)

Exactly the platform's standard privacy suite applied to this module: no exact address, private contact, route detail, OTP or signed URL reachable through any `/api/v1/audit` or `/api/v1/admin` response, log line, stored row or emitted event; `Cache-Control: no-store` on every response; disclosure (here: audit search and case detail) is audited (`AUDIT_SEARCHED`); consent records are not applicable to this module (it discloses no address) and that absence is itself asserted by a test that greps every response fixture for address-shaped and contact-shaped values using the shared `findPrivateData` guard.

### Frontend tests (PL-001 conventions)

Unit tests for `ActionFlow` (confirm → reason → submit → single idempotency key → retry-reuses-key) and the owner registry (`delivered: false` disables the control and sends no request). Component tests for each screen's empty, loading, error (`FEATURE_NOT_AVAILABLE`, `UPSTREAM_UNAVAILABLE`) and populated states. One Playwright E2E per mandatory admin flow: verify an organization end to end (console → PL-003 → console reflects `VERIFIED`), suspend and reactivate, resolve a no-show appeal, search audit by organization and by correlation ID and confirm `no-store` on the response, confirm that no screen renders a private address field (grep rendered DOM against the guard's pattern list as a Playwright assertion, not just a unit test).

### Why PBT applies here and where it stops

The projection folds (Properties 4, 5), the ingestion/search logic (Properties 1, 3) and the dashboard aggregation (Property 7) are pure functions over structured input with a large input space (arbitrary event orderings, arbitrary filter combinations), which is exactly where property-based testing earns its cost. Admin authorization (Property 8) is a pure decision table over a small but combinatorial `Membership_Snapshot` shape, also a good PBT fit. Deployment of the Impact_Service Docker image, RabbitMQ topology wiring and OpenAPI document generation are infrastructure/configuration concerns tested by integration and contract tests with 1 to 3 examples, not PBT, per the "When NOT to use PBT" guidance.

## Deployment considerations

No new deployable is introduced; `apps/services/impact-service` already has a `Dockerfile`, `project.json` and a place in `docker-compose.yml` from PL-000. PL-011 adds: a `db:migrate` target run for the new baseline-delta migration through `impact_mig`; new environment variables (`ADMIN_CASE_AGE_BUCKETS_MINUTES`, `ADMIN_STALE_FRESHNESS_THRESHOLD_SECONDS`, `ADMIN_AUDIT_SEARCH_RATE_LIMIT_PER_MINUTE`, `ADMIN_BACKFILL_RATE_LIMIT_PER_HOUR`) added to `.env.example` as placeholders only, with no value and no default for the two that are policy values; no change to the Dockerfile; no new deployable; no cloud resource provisioned by this spec. The frontend adds `libs/frontend/features/admin` to the existing Angular workspace, lazy-loaded behind the `PLATFORM_ADMIN` route guard, with no new build target beyond the existing `web`/`desktop` targets picking it up through the normal Angular router.

## Service boundaries and database ownership

| Concern | Owner | Boundary rule |
|---|---|---|
| Organization, membership, verification, account status | Organization_Service | PL-011 calls its API only; never reads `organization` schema |
| Donation, Holds, private location | Donation_Service | PL-011 calls its API only; never reads `donation` schema; never renders Private_Location |
| Eligibility policy versions | Matching_Service | PL-011 calls its API only |
| Reservation, no-show, appeal | Reservation_Service | PL-011 calls its API only |
| Incident, discrepancy, task, grant, OTP | Fulfillment_Service | PL-011 calls its API only (once CR-FUL-1 lands); never reads `fulfillment` schema, never reads a grant |
| Impact figures | Impact_Service `impact` module (PL-010) | PL-011 reads its route; the two modules share a schema but not tables |
| Audit search, case list, restriction register, dashboard counts | Impact_Service `admin-read-models` module (PL-011) | Sole writer of `admin_*` tables; `impact_rt` has no rights outside schema `impact` |

Every `admin_*` table is additive to schema `impact`; no existing PL-010 table is renamed, moved or altered by this spec.

## API contracts

The authoritative route inventory is in `requirements.md` ("API requirements"). This section records the contract rules the OpenAPI file must encode: every response carries `Cache-Control: no-store` (SEC-006); list routes use the cursor convention of `docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md` section 18; `Backfill` requires `Idempotency-Key`; every error uses the Safe_Error_Envelope with a stable UPPER_SNAKE_CASE code; new optional fields are additive within `v1`, a breaking change needs `v2` and a Product Owner decision.

## Event contracts

Producer: every Node service (for `AuditEventRecorded`) and the five domain services listed in "Event payloads consumed" (for status events). Consumer: `impact-service`'s `admin-read-models` module only; it emits only its own `AuditEventRecorded` rows for `AUDIT_SEARCHED` and `READ_MODEL_BACKFILL_REQUESTED`. The canonical `AuditEventRecorded.v1.schema.json` (CR-CON-1) is authored once in `libs/contracts/events/` and referenced by every producing spec; this spec is the first to need it as a consumer and therefore proposes its initial shape (actor, action, resource, outcome, occurredAt, correlationId, sourceAuditEventId, optional organizationId, optional allow-listed metadata), subject to Product Owner acceptance alongside every other producer's own OD-17-style event approval.

## Additional sequence diagrams

### Audit event ingestion and search

```mermaid
sequenceDiagram
  participant Owner as Owning Service
  participant MQ as RabbitMQ
  participant ARM as admin-read-models
  participant DB as impact schema
  participant Admin as Platform_Admin (console)

  Owner->>MQ: AuditEventRecorded (outbox relay)
  MQ->>ARM: deliver
  ARM->>ARM: validate schema + Private_Data_Guard
  alt invalid
    ARM->>MQ: dead-letter, counter++
  else valid
    ARM->>DB: INSERT admin_audit_event (unique on source ref)
    DB-->>ARM: inserted | duplicate (unique violation)
    ARM->>DB: upsert admin_projection_state (Freshness)
  end
  Admin->>ARM: GET /api/v1/audit/events?filters
  ARM->>DB: SELECT ... WHERE filters, cursor
  ARM->>DB: INSERT audit_event (AUDIT_SEARCHED)
  ARM-->>Admin: results + Freshness, Cache-Control: no-store
```

### Case lifecycle via owner action

```mermaid
sequenceDiagram
  participant Admin as Platform_Admin (console)
  participant GW as Gateway
  participant FUL as Fulfillment (owner, PL-008)
  participant MQ as RabbitMQ
  participant ARM as admin-read-models

  Admin->>GW: GET /api/v1/admin/cases (list)
  GW->>ARM: forwarded
  ARM-->>Admin: Case_View rows + Freshness
  Admin->>GW: GET owner live record (deep link)
  GW->>FUL: forwarded
  FUL-->>Admin: live incident status
  Admin->>GW: POST .../incidents/{id}/resolve (reason, Idempotency-Key)
  GW->>FUL: forwarded, admin's own token
  FUL->>FUL: validate, resolve, write Audit_Event (actor = admin userId)
  FUL->>MQ: IncidentResolved (outbox)
  FUL-->>Admin: 200 resolved
  MQ->>ARM: deliver IncidentResolved
  ARM->>ARM: applyCaseSourceEvent (version check)
  Note over ARM: Case_View updates only now, never from the console call directly
```

## Authentication and authorization

Order of checks on every `/api/v1/audit` and `/api/v1/admin` request, enforced by middleware before any handler: (1) user-token verification; (2) Membership_Snapshot re-fetch, no cache; (3) `accountStatus === 'ACTIVE'` and `'PLATFORM_ADMIN' in platformRoles`; (4) route-specific input validation. Platform_Admin identity is a platform role record, never a Membership (PL-003 FR-043, A-10); this module never grants or revokes that role (PL-003 OD-07 owns bootstrap). Internal calls this module makes outbound (membership snapshot, audit bulk read) carry this module's own short-lived Service_Token, never the admin's user token (SEC-002, SEC-003).

## Security and privacy

- **No new private-data surface.** Every stored column is listed in Data Models; none is an address, contact or free-text field. The allow-list in `AdminAuditEvent.metadata` is enforced at write time, not just documented (PRV-003).
- **No impersonation.** No interface in this design accepts or forwards an actor identifier other than the verified token's own `sub` (FR-004, FR-005, SEC-010).
- **No unrestricted private-organization access.** The console's only path to a Private_Contact is PL-003's existing `VERIFICATION_REVIEW`-purpose route, called as-is; this module adds no route that returns one (PRV-004, PRV-006).
- **Append-only audit.** `admin_audit_event` grants to `impact_rt` are INSERT/SELECT only, enforced at the database role level, identical in mechanism to every other service's `audit_event` (SEC-004, FR-057).
- **Cache-Control.** Every response of this module's two route groups sets `no-store`; the Angular `HttpInterceptor` for this feature library also strips these URLs from the PWA service-worker's cacheable-route list (SEC-006, SEC-007, CR-FE-1).
- **Rate limiting.** Audit search and Backfill are in the Gateway's `sensitive` class once CR-GW-1 lands; this module additionally enforces its own limit from `AdminPolicyConfig` so a direct (non-Gateway, e.g. compromised-Gateway) caller inside the private network is still bounded (SEC-005), though in Phase 1 only the Gateway can reach `/api/v1/*` from outside.

## Reliability

- **Idempotent ingestion and Backfill.** Every write path in this module is idempotent on a natural key (`(sourceService, sourceAuditEventId)` for audit, `(key)` highest-version for cases/restrictions, `(sourceService, idempotencyKey)` for Backfill runs), so at-least-once delivery from RabbitMQ and repeated Backfill runs are both safe (NFR-006).
- **Fail-soft dashboards, fail-closed authorization.** A missing age-bucket or staleness configuration degrades a dashboard field to `configured: false`, never a guessed number; a missing or failing role check always denies, never defaults to allow (A-08 vs. FR-001).
- **No distributed transaction.** Every Owner_Action is a single HTTP call to one owner, by one administrator, with one Idempotency_Key; this module's own transactions touch only its own `admin_*` tables plus the shared `inbox`/`audit_event`/`outbox` tables in the same schema (no cross-schema transaction, consistent with the locked baseline).
- **Availability targets are not set**, because SLOs are undecided (OD-22).

## Observability

- **Logs.** Structured JSON via `createLogger`, with `correlationId`, route, status, duration and actor `userId` (never email). Adapter failures log the producing event type and `aggregateId` only, never the raw payload.
- **Metrics.** `admin_audit_rejected_total{source}` (guard/schema failures), `admin_backfill_duration_seconds{source}`, `admin_case_view_lag_seconds{source}` (Freshness as a gauge), reusing the existing `/metrics` Prometheus-text endpoint from the service skeleton. No new metrics infrastructure is introduced (PL-012 owns alerting).
- **Readiness.** `/ready` aggregates the existing database/Redis/RabbitMQ checks; this module adds no new readiness dependency beyond what `impact-service` already reports.

## Deferred to other specs (explicit, not silently dropped)

- Incident severity workflow, reason-code catalogs, retention, SLOs, two-person approval, user-reported flags, case assignment, audit export, bulk actions, runtime policy editing, Capacitor exposure of the console, push updates: all listed as open decisions in `requirements.md` and not designed here.
- The real shapes of `AccountStatusChanged`, `NoShowAppealSubmitted`/`Resolved`, the Fulfillment incident routes and events, and the canonical `AuditEventRecorded` schema: each is a change request (section "Change requests to other specs" in `requirements.md`) owned by another spec's author, not finalized by this document.
