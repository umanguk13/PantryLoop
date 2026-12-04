# Design Document: PL-008 Fulfillment and Delivery

Status: Safe-path implementation authorized by the Product Owner on 2026-12-02, including proposed contract additions, without supplying business policy values or accepting ADR-0002. Depends on PL-000 (service skeleton), PL-002 (authentication and Gateway routing), PL-003 (membership), PL-004 (Donation) and PL-007 (Reservation). The original design used doubles for undelivered upstream contracts; implementations now exist in those services and each required contract must be verified before wiring it. ADR-0002 must still be Accepted before real owner-side private-location routes are called; until then contract doubles stand in for disclosure. Other open decisions retain their documented safe behavior.

## Overview

PL-008 turns the `fulfillment-service` skeleton into the system that converts an accepted reservation into a physical hand-off and a recipient-verified result. Three ideas drive every design choice:

1. **Handover, partner pickup, drop-off and receipt are four separate facts, never inferred from each other.** `business-rules.md` states delivery confirmation alone never completes a donation. The state machine makes `RECEIPT_CONFIRMED` reachable only through an explicit Receipt action, never as a side effect of `DELIVERED`.
2. **An exact address is a live decision, not a cached fact.** ADR-0002 option C puts Fulfillment in the business of re-deriving "can this caller see this address right now" on every request, from the database, never from a token claim or a cache. A grant row and a point-in-time revalidation function are the whole mechanism; there is no address field anywhere else in this service.
3. **Every policy-dependent behavior fails closed**, except evidence, which is explicitly disabled (not merely blocked) until the Product Owner defines its rules (OD-06), because gating a transition on an undefined evidence rule would invent the rule.

## Architecture

### Implemented layout and contract clarifications

- Related commands share the typed `application/fulfillment-service.ts`, rather than one forwarding file per action. Event application, scoped reads and live disclosure live in `consume-events.ts`, `read-fulfillment.ts` and `disclose-location.ts`. Scope-bound child repositories share `infrastructure/prisma/scoped-repositories.ts`; transaction-bound audit, outbox and idempotency writers are reused throughout. The component responsibilities below are unchanged.
- Inbox effects and source checkpoints commit together. Acceptance and pickup authorization are independent reservation facts, so either arrival order works. Cancellation prevents later resurrection. Versioned source events verify their producer and aggregate identity; unversioned membership events use their occurrence time and a separate organization/user checkpoint.
- Claim accepts an optional `partnerOrgId`; a delivery administrator with multiple eligible organizations must select one explicitly. Concurrent mutations retain an expected aggregate version and the database still enforces a single current assignment.
- History uses `(occurredAt, aggregateVersion, id)` ordering and version-bearing cursors, preserving the complete sequence even when several transitions share a timestamp.
- OTP issuance returns the plaintext once. Idempotent issuance replay returns only issuance metadata, never a stored plaintext code. Failed verification attempts commit before returning their error, so transaction rollback cannot bypass lockout. Only explicitly configured `NUMERIC_6` is supported; its TTL and attempt policy have no business defaults.
- FR-082 incident termination applies to every mode-valid non-completed/non-cancelled stage, including early incidents, failed pickup and held receipt. It cannot erase an already completed impact. Resolving another incident on an already cancelled fulfillment adds no duplicate cancellation.
- Consent recording alone creates no grant. FR-091's only grant triggers remain designation/replacement, operator acceptance and partner pickup; consent must exist when the relevant delivery trigger runs.
- A nonparty disclosure denial audits the requested identifier without discovering another tenant's fulfillment. Party denials associate their grant where available and count repeated denials transactionally. Neither audit events nor their emitted notifications contain an address or OTP.
- `materialDiscrepancyThreshold`, when supplied, is compared in the donation's declared quantity units. No threshold or other undecided business value is supplied by the implementation.
- Production owner clients use real scoped service identities for delivered snapshots and membership contracts. Pickup disclosure stays disabled pending ADR-0002; drop-off additionally requires an authoritative Organization location identifier. Authorized disclosure acceptance tests use owner doubles, never a successful production fallback.

See [testing.md](./testing.md) for executable acceptance and optional-property coverage. This backend implementation does not add frontend fulfillment screens.

### Position in the system

```mermaid
flowchart LR
    GW[API Gateway] -->|"/api/v1/fulfillments, /delivery-tasks"| FS[Fulfillment_Service]
    GW -->|"/api/v1/reservations/{id}/pickup-details (ADR-0002)"| FS
    GW -->|"/api/v1/delivery-tasks/{id}/route-details"| FS
    FS -->|/internal/v1 snapshot + private-location, scoped token| DON[Donation_Service]
    FS -->|/internal/v1 membership + private-location, scoped token| ORG[Organization_Service]
    FS -->|/internal/v1 snapshot, scoped token| RES[Reservation_Service]
    RES -.ReservationAccepted/Cancelled/Expired, PickupDetailsAuthorized.-> FS
    ORG -.OrganizationSuspended, MembershipChanged.-> FS
    DON -.DonationPaused, DonationCancelled.-> FS
    FS -.DeliveryTaskAssigned/Reassigned, FulfillmentPickedUp/Delivered, RecipientReceiptConfirmed, DonationCompleted, QuantityDiscrepancyReported, IncidentOpened/Resolved, PickupDetailsRevoked.-> MQ[RabbitMQ]
    MQ -.-> NOTIF[Notification_Service]
    MQ -.-> IMPACT[Impact_Service]
    MQ -.-> DON
    FS --> DB[(PostgreSQL schema fulfillment)]
    FS -->|signed URL, private bucket| STOR[Supabase Storage]
```

Solid arrows are synchronous HTTP (`/internal/v1`, scoped Service_Tokens). Dotted arrows are RabbitMQ events through the transactional outbox. Fulfillment is the only service that both consumes a long event sequence from three upstream services and serves two caller-facing synchronous disclosure routes that themselves make further synchronous calls — the disclosure path is the one request type in this spec with four hops (caller -> Fulfillment -> Organization or Donation -> response), which is why FR-093/FR-094 require every check to run before the fourth hop, not after.

#### Component responsibilities

| Component | Responsibility |
|---|---|
| Reservation event consumer | Creates the Fulfillment, records Pickup_Authorization, applies cancellation/expiry/suspension/removal effects (FR-001 to FR-009) |
| Collector module | Designates and replaces the Collector, creates/revokes the self-pickup grant (FR-010 to FR-013) |
| Delivery task module | Creates the task, claim, assign, reassign, accept, decline, reopen (FR-020 to FR-028) |
| Consent module | Records `DONOR_PICKUP_CONSENT`, `NGO_DROPOFF_CONSENT`, the Pickup_Authorization-derived `SELF_PICKUP_ADDRESS` consent reference (FR-030 to FR-032) |
| OTP module | Issues, verifies, invalidates OTPs; HMAC hashing only (FR-040 to FR-045) |
| Custody module | Pickup confirmation, Handover, Partner_Pickup, Drop_Off, Receipt, reconciliation (FR-050 to FR-059A) |
| Completion module | Emits `DonationCompleted` exactly once after Receipt with no Hold (FR-060 to FR-063) |
| Evidence module | Validates, strips metadata, stores, serves signed URLs (FR-070 to FR-073) |
| Incident module | Opens, holds, resolves, failed pickup/delivery, reopen (FR-080 to FR-086) |
| Grant and disclosure module | Creates/revokes `LocationAccessGrant`, serves the two Disclosure routes (FR-090 to FR-102) |
| Read module | List/read, Status_History, Tracking_View, internal snapshot (FR-110 to FR-114) |
| Audit writer | Appends to `audit_event` in the same transaction as the state change; emits `AuditEventRecorded` |

#### Project structure (delta within `apps/services/fulfillment-service/src/modules/fulfillment`)

```
domain/
  fulfillment-status.ts        nextFulfillmentStatus (pure)
  no-show equivalent: n/a (owned by Reservation)
  quantity-ledger.ts            bounds checks, discrepancy detection (pure)
  otp.ts                        hash/compare/attempt/expiry rules (pure, injected clock)
  grant-decision.ts             pure disclosure decision function
  hold.ts                       hold derivation from open incidents / paused flag
  idempotency.ts
  tenant-scope.ts
application/
  reserve-accepted.consumer-handler.ts
  pickup-details-authorized.consumer-handler.ts
  reservation-cancelled-expired.consumer-handler.ts
  organization-event.consumer-handler.ts
  donation-event.consumer-handler.ts
  designate-collector.ts
  create-delivery-task.ts
  claim-task.ts / assign-task.ts / reassign-task.ts / accept-task.ts / decline-task.ts / reopen-task.ts
  record-consent.ts
  issue-otp.ts / verify-otp.ts
  confirm-pickup.ts / confirm-handover.ts / confirm-partner-pickup.ts / confirm-dropoff.ts / confirm-receipt.ts
  correct-quantity.ts
  upload-evidence.ts / read-evidence.ts
  open-incident.ts / resolve-incident.ts / report-failure.ts
  get-pickup-details.ts / get-route-details.ts
  list-fulfillments.ts / get-fulfillment.ts / get-history.ts / get-tracking.ts
infrastructure/
  prisma/{client,unit-of-work,*.repository}.ts
  clients/{donation-service-client, organization-service-client, reservation-service-client}.ts
  storage/{supabase-storage, in-memory-storage}.ts
  otp/hmac-otp-hasher.ts
  policy/policy-config.ts
presentation/
  routers/{fulfillments,delivery-tasks,disclosure,internal}.router.ts
  schemas/*.schema.ts
  errors.ts
  no-store.ts
```

New third-party dependencies beyond the PL-004 precedent (`sharp` or equivalent for EXIF/GPS stripping, a multipart body parser): none beyond what PL-004 already proposes. `fast-check`, `zod`, `prisma`, `pg` are existing workspace dependencies.

#### Dependency map

`fulfillment-service` stays tagged `scope:fulfillment`, depending only on `libs/backend/common` and `libs/contracts`. It never imports Donation's, Organization's or Reservation's source; it calls their `/internal/v1` routes through its own typed HTTP clients under `infrastructure/clients`.

## Components and Interfaces

### Domain layer: fulfillment status machine

```ts
type FulfillmentMode = "NGO_SELF_PICKUP" | "DELIVERY_PARTNER";

type FulfillmentStatus =
  | "CREATED" | "COLLECTOR_DESIGNATED" | "TASK_OPEN" | "TASK_ASSIGNED" | "OPERATOR_ACCEPTED"
  | "PICKUP_CONFIRMED" | "HANDED_OVER" | "PICKED_UP" | "DELIVERED" | "RECEIPT_CONFIRMED"
  | "COMPLETED" | "CANCELLED" | "FAILED_PICKUP" | "FAILED_DELIVERY";

type FulfillmentAction =
  | "create" | "designateCollector" | "replaceCollector" | "removeCollector"
  | "assignOperator" | "operatorAccept" | "operatorDecline" | "reassignOperator" | "adminUnassign"
  | "confirmPickup" | "confirmHandover" | "confirmPartnerPickup" | "confirmDropoff" | "confirmReceipt"
  | "complete" | "cancelUpstream" | "terminateByIncident" | "reportFailedPickup" | "reportFailedDelivery"
  | "reopen";

/** Pure function. No I/O. Mirrors the Lifecycle table in requirements.md exactly. */
function nextFulfillmentStatus(
  current: FulfillmentStatus | null,
  action: FulfillmentAction,
  mode: FulfillmentMode,
): FulfillmentStatus | InvalidTransition;

/** Pure. A Fulfillment is held while this returns true. */
function isHeld(openIncidentCount: number, donationPaused: boolean): boolean;
```

`nextFulfillmentStatus` takes `mode` as an argument for the same reason PL-007's `nextReservationStatus` takes `fulfillmentMode`: `TASK_OPEN`/`TASK_ASSIGNED`/`OPERATOR_ACCEPTED`/`PICKED_UP`/`DELIVERED` only exist for `DELIVERY_PARTNER`, and `COLLECTOR_DESIGNATED` only for `NGO_SELF_PICKUP`; keeping mode explicit at the call site makes the illegality of a cross-mode action structural rather than a runtime surprise. `isHeld` is intentionally separate from the status field (Hold is orthogonal, requirements.md "Lifecycle").

#### Domain layer: quantity ledger and reconciliation

```ts
interface QuantityLedger {
  readonly reservedQuantity: Decimal;      // from Donation snapshot, read-only here
  readonly handedOverQuantity: Decimal | null;
  readonly partnerCollectedQuantity: Decimal | null;
  readonly deliveredQuantity: Decimal | null;
  readonly recipientReceivedQuantity: Decimal | null;
  readonly verifiedCompletedQuantity: Decimal | null;
  readonly unitCode: string;
}

/** Pure. Throws no exception; returns a discriminated result. */
function checkQuantityBound(declared: Decimal, bound: Decimal): "OK" | "QUANTITY_OUT_OF_RANGE";

/** Pure. Compares a newly declared quantity against the previous stage's declared quantity
 *  (or reservedQuantity for the first custody step) and says whether a Reconciliation_Reason
 *  is required. */
function requiresReconciliationReason(declared: Decimal, previousStage: Decimal): boolean;
```

`checkQuantityBound` enforces `0 < declared <= bound` (FR-051 to FR-054, FR-057). `requiresReconciliationReason` is `declared !== previousStage`, exactly, because OD-09 leaves no tolerance; the function signature keeps the (currently zero) tolerance as a single call site to change once the Product Owner sets one.

#### Domain layer: OTP

```ts
type OtpPurpose = "PICKUP" | "DROPOFF";

interface OtpPolicy {
  readonly format: "NUMERIC_6" | string;   // OD-01, no default
  readonly ttlSeconds: number;             // OD-01, no default
  readonly maxAttempts: number;            // OD-01, no default
}

interface OtpRecord {
  readonly purpose: OtpPurpose;
  readonly codeHash: string;       // HMAC-SHA256(secret, code), never the plaintext
  readonly issuedAt: Date;
  readonly expiresAt: Date;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly consumedAt: Date | null;
  readonly invalidatedAt: Date | null;
}

/** Pure given an injected clock and an injected constant-time comparator. */
function verifyOtp(
  record: OtpRecord,
  submittedCode: string,
  now: Date,
  hmacCompare: (code: string, hash: string) => boolean,
): "VERIFIED" | "OTP_INVALID" | "OTP_EXPIRED" | "OTP_ATTEMPTS_EXCEEDED";
```

The plaintext code never enters this module's return type or any log call; `hmacCompare` is injected so the pure function is testable without a real HMAC secret, while the real implementation (`infrastructure/otp/hmac-otp-hasher.ts`) uses `crypto.timingSafeEqual` over the HMAC digest, not the code itself (SEC-006, FR-042).

#### Domain layer: grant and disclosure decision

```ts
type GrantPurpose = "SELF_PICKUP_ADDRESS" | "DELIVERY_PICKUP_ADDRESS" | "DELIVERY_DROPOFF_ADDRESS";

interface DisclosureContext {
  readonly callerUserId: string;
  readonly callerIsPartyOfFulfillment: boolean;     // false -> NOT_FOUND, computed by the caller
  readonly callerMembershipActive: boolean;          // live Organization_Service check
  readonly organizationStatus: "VERIFIED" | "PENDING" | "REJECTED" | "SUSPENDED";
  readonly reservationStatus: string;                // live Reservation_Service snapshot
  readonly fulfillmentStatus: FulfillmentStatus;
  readonly isHeld: boolean;
  readonly isDesignatedCollector: boolean;            // for SELF_PICKUP_ADDRESS
  readonly isAssignedOperator: boolean;               // for DELIVERY_*_ADDRESS
  readonly grant: { exists: boolean; revokedAt: Date | null; expiresAt: Date; hasConsentRecord: boolean } | null;
  readonly now: Date;
}

/** Pure. The single place "may this caller see this address right now" is decided.
 *  Every field above is revalidated by the caller of this function on every request (FR-093);
 *  this function performs no I/O and caches nothing. */
function decideDisclosure(ctx: DisclosureContext): "ALLOW" | "ACCESS_GRANT_INVALID" | "FULFILLMENT_ON_HOLD" | "FORBIDDEN";
```

`decideDisclosure` is a total function over every condition FR-093 lists; a caller who fails `callerIsPartyOfFulfillment` never reaches this function (mapped to `NOT_FOUND` one level up, consistent with PL-007's `SEC-004` pattern of hiding existence from non-parties). Structuring it this way makes "every single listed condition is necessary" a property statable over this one function rather than over the Express handler (Property 15).

### Reservation-accepted and consumed-event handling

```ts
async function onReservationAccepted(
  event: ReservationAcceptedEvent,
  ports: { donation: DonationServiceClient },
  repo: FulfillmentRepository,
): Promise<void> {
  // 1. Inbox check: if eventId already recorded for this consumer, return (FR-009).
  // 2. Fetch Donation snapshot for reservedQuantity/unit. Failure -> no DB write, let the
  //    bounded-retry/dead-letter policy (ADR-0007) apply (FR-003); this is a consumer, not a
  //    user-facing request, so there is no 503 response to return.
  // 3. BEGIN; insert Fulfillment (unique on reservationId) in CREATED or TASK_OPEN per mode;
  //    insert Delivery_Task row when DELIVERY_PARTNER; insert status_history "created";
  //    insert inbox row; insert audit_event; add outbox row DeliveryTaskCreated when applicable;
  //    COMMIT. A unique-violation on reservationId means a replay or a race; treat as success,
  //    no-op (FR-002).
}
```

Each of the seven consumed event types (`ReservationAccepted`, `PickupDetailsAuthorized`, `ReservationCancelled`, `ReservationExpired`, `OrganizationSuspended`, `MembershipChanged`, `DonationPaused`, `DonationCancelled` — EVT-004) gets its own handler module following this shape: Inbox check, any read-only upstream call needed, one transaction containing every write named in FR-004 to FR-008. None of the cancellation/suspension/removal handlers call the Donation or Organization snapshot again; they act on the event's own payload and the Fulfillment's current stored state, because re-fetching a snapshot inside a reactive handler would reintroduce the staleness the handler exists to close.

### Delivery task, assignment and the single-current-assignment invariant

```ts
async function assignOrClaim(
  input: { taskId: string; operatorUserId?: string; mode: "ADMIN_ASSIGNED" | "SELF_ASSIGNED"; actorOrgId?: string },
  ports: { organization: OrganizationServiceClient },
  repo: FulfillmentRepository,
): Promise<AssignmentView> {
  // 1. Live membership check: operator ACTIVE DELIVERY_OPERATOR of a VERIFIED DELIVERY_PARTNER
  //    organization (FR-027). For SELF_ASSIGNED claim-and-assign, the claiming Delivery_Admin's
  //    own organization is checked VERIFIED.
  // 2. BEGIN; end any current Assignment (if reassigning); insert the new Assignment row under
  //    the partial unique index on (taskId) WHERE endedAt IS NULL; a concurrent winner's commit
  //    makes this insert fail with a unique-violation, mapped to 409 ASSIGNMENT_CONFLICT
  //    (FR-024); set status TASK_ASSIGNED; COMMIT.
}
```

The partial unique index is the same pattern PL-007 uses for "at most one active reservation per donation" (ADR-0006 section 1); here it enforces "at most one current Assignment per Delivery_Task," which is the task-level analogue of the same invariant family and is why Property 3 below is modeled the same way as PL-007's Property 2.

### Assignment and disclosure sequence (assign, accept, reassign, disclose)

```mermaid
sequenceDiagram
    participant DA as Delivery_Admin / Platform_Admin
    participant FS as Fulfillment_Service
    participant OP as Delivery_Operator
    participant ORG as Organization_Service
    participant DB as PostgreSQL fulfillment

    DA->>FS: POST /delivery-tasks/{id}/assign (operatorUserId)
    FS->>ORG: live membership check (ACTIVE DELIVERY_OPERATOR, VERIFIED partner)
    alt fails
        FS-->>DA: 403 FORBIDDEN
    else passes
        FS->>DB: BEGIN; insert Assignment (partial unique index); status TASK_ASSIGNED; COMMIT
        FS-->>DA: 200, emits DeliveryTaskAssigned
    end
    OP->>FS: POST /delivery-tasks/{id}/accept
    FS->>DB: status OPERATOR_ACCEPTED; create DELIVERY_PICKUP_ADDRESS grant if DONOR_PICKUP_CONSENT exists
    OP->>FS: GET /delivery-tasks/{id}/route-details
    FS->>FS: decideDisclosure(ctx) — revalidate token, membership, org status, task status, hold, assignment, grant
    alt ALLOW
        FS->>FS owner (Donation/Organization): GET private-location, scope location:read-private
        FS-->>OP: 200 address, Cache-Control: no-store
    else denied
        FS-->>OP: 403/503 per decision
    end
    DA->>FS: POST /delivery-tasks/{id}/reassign (newOperatorUserId)
    FS->>DB: BEGIN; end current Assignment; revoke grant + OTPs; insert new Assignment; COMMIT
    FS-->>DA: 200, emits DeliveryTaskReassigned, PickupDetailsRevoked
    OP->>FS: GET /delivery-tasks/{id}/route-details (stale operator, after reassignment)
    FS->>FS: decideDisclosure(ctx) — isAssignedOperator now false
    FS-->>OP: 403 ACCESS_GRANT_INVALID
```

The last two steps are the acceptance test for FR-026/FR-097/AC-004/AC-P04: there is no separate "revocation propagation" step because `decideDisclosure` reads `isAssignedOperator` fresh from the Assignment table on every call.

### Custody, reconciliation and completion

```ts
async function confirmReceipt(
  input: { fulfillmentId: string; receivedQuantity: Decimal; reason?: string; idempotencyKey: string },
  repo: FulfillmentRepository,
): Promise<FulfillmentView> {
  // 1. Idempotency check (FR-056).
  // 2. Load Fulfillment; verify caller is an ACTIVE member of the Recipient_Organization
  //    (FR-054, FR-055); verify current status is HANDED_OVER (SELF) or DELIVERED (DELIV);
  //    otherwise INVALID_STATE_TRANSITION.
  // 3. checkQuantityBound(receivedQuantity, reservedQuantity) -> QUANTITY_OUT_OF_RANGE on failure.
  // 4. requiresReconciliationReason(receivedQuantity, previousStageQuantity) -> if true and
  //    reason is empty, DISCREPANCY_REASON_REQUIRED, nothing written (FR-058).
  // 5. BEGIN; set recipientReceivedQuantity, verifiedCompletedQuantity = receivedQuantity;
  //    set status RECEIPT_CONFIRMED; write status_history; emit RecipientReceiptConfirmed;
  //    if a reason was required, store it and emit QuantityDiscrepancyReported (no reason text);
  //    if isHeld() is false, set status COMPLETED in the SAME transaction and emit
  //    DonationCompleted (unique on fulfillmentId, FR-063) with completionId = fulfillmentId;
  //    write audit_event; COMMIT.
}
```

Completion is folded into the Receipt transaction rather than a separate step, which is what makes Property 9 ("DonationCompleted only after Receipt, never from Delivery alone, at most once") a statement about a single transaction boundary instead of a two-step race: there is no window between `RECEIPT_CONFIRMED` and `COMPLETED` during which a concurrent request could observe or act on an uncompleted-but-received Fulfillment when no Hold applies. When a Hold is set, the transaction stops at `RECEIPT_CONFIRMED`; `resolveIncident(outcome: "RESUME")` is the only other call site that reaches the same "set COMPLETED, emit DonationCompleted" code path (FR-061), implemented as one shared `tryComplete(fulfillmentId)` function both call inside their own transaction, so the uniqueness guarantee has one implementation, not two.

### Evidence

Upload flow mirrors PL-004's image pipeline exactly, generalized to any custody-step evidence: multipart body received -> declared content-type and size checked against the configured evidence policy -> magic bytes checked -> re-encode to strip EXIF/GPS -> `putObject` under a server-generated opaque key in a private bucket -> metadata row inserted in the same request. `HttpSupabaseStorage` (real) and `InMemoryEvidenceStorage` (test double) both implement `EvidenceStorage`. Until the evidence policy (OD-06) is configured, both upload and read endpoints return `POLICY_NOT_CONFIGURED` and no transition is ever gated on an Evidence_Item's presence (FR-072, A-09) — this is the one capability in the service that is off by default rather than failing a specific attempted write.

### Incidents and hold

```ts
function recalculateHold(openIncidentCount: number, donationPausedFlag: boolean): boolean {
  return openIncidentCount > 0 || donationPausedFlag;
}
```

Hold is a derived value recomputed on every incident open/resolve and on `DonationPaused`/resume, stored denormalized on the Fulfillment row for query efficiency but always written from `recalculateHold`, never set directly by a handler — this keeps "Hold if and only if at least one open incident or donation-paused flag" true by construction rather than by every call site remembering to check both.

### Error handling building blocks

Reused from PL-000/PL-002/PL-003/PL-004/PL-007 without modification: `AppError`, `errorHandler`, `buildErrorEnvelope`, `badRequest`/`unauthorized`/`forbidden`/`notFound` helpers. New `AppError` factories in `presentation/errors.ts`: `pickupNotAuthorized`, `assignmentConflict`, `discrepancyReasonRequired`, `otpInvalid`, `otpExpired`, `otpAttemptsExceeded`, `accessGrantInvalid`, `fulfillmentOnHold`, `quantityOutOfRange`, `invalidStateTransition`, `policyNotConfigured`, `upstreamUnavailable`, `idempotencyKeyRequired`, `idempotencyKeyReused` — exact codes and statuses per FS-001 to FS-020.

## Data Models

### Prisma schema additions (schema `fulfillment`, delta over the PL-000 baseline)

```prisma
model Fulfillment {
  id                        String    @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  reservationId              String    @unique @map("reservation_id") @db.Uuid
  donationId                 String    @map("donation_id") @db.Uuid
  ngoOrganizationId           String    @map("ngo_organization_id") @db.Uuid
  donorOrganizationId         String    @map("donor_organization_id") @db.Uuid
  fulfillmentMode             String    @map("fulfillment_mode")   // NGO_SELF_PICKUP | DELIVERY_PARTNER
  status                      String
  isHeld                      Boolean   @default(false) @map("is_held")
  reservedQuantity             Decimal   @db.Decimal(12, 3) @map("reserved_quantity")
  handedOverQuantity           Decimal?  @db.Decimal(12, 3) @map("handed_over_quantity")
  partnerCollectedQuantity     Decimal?  @db.Decimal(12, 3) @map("partner_collected_quantity")
  deliveredQuantity            Decimal?  @db.Decimal(12, 3) @map("delivered_quantity")
  recipientReceivedQuantity    Decimal?  @db.Decimal(12, 3) @map("recipient_received_quantity")
  verifiedCompletedQuantity    Decimal?  @db.Decimal(12, 3) @map("verified_completed_quantity")
  unitCode                     String    @map("unit_code")
  collectorUserId               String?   @map("collector_user_id") @db.Uuid
  version                      Int       @default(1)
  createdAt                    DateTime  @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt                    DateTime  @updatedAt @map("updated_at") @db.Timestamptz(3)
  donationCompletedEmittedAt    DateTime? @map("donation_completed_emitted_at") @db.Timestamptz(3)

  deliveryTask        DeliveryTask?
  grants               LocationAccessGrant[]
  otps                 Otp[]
  statusHistory        FulfillmentStatusHistory[]
  incidents            Incident[]
  consents             ConsentRecord[]
  evidence             EvidenceItem[]
  quantityAdjustments  QuantityAdjustment[]

  @@index([ngoOrganizationId])
  @@index([donorOrganizationId])
  @@index([status])
  @@map("fulfillment")
}

model PickupAuthorization {
  reservationId String   @id @map("reservation_id") @db.Uuid
  policyVersion String   @map("policy_version")
  authorizedAt  DateTime @map("authorized_at") @db.Timestamptz(3)

  @@map("pickup_authorization")
}

model DeliveryTask {
  id              String   @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  fulfillmentId    String   @unique @map("fulfillment_id") @db.Uuid
  fulfillment      Fulfillment @relation(fields: [fulfillmentId], references: [id])
  claimedByOrgId    String?  @map("claimed_by_org_id") @db.Uuid
  createdAt         DateTime @default(now()) @map("created_at") @db.Timestamptz(3)

  assignments       Assignment[]

  @@map("delivery_task")
}

model Assignment {
  id                String    @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  deliveryTaskId     String    @map("delivery_task_id") @db.Uuid
  deliveryTask       DeliveryTask @relation(fields: [deliveryTaskId], references: [id])
  partnerOrgId        String    @map("partner_org_id") @db.Uuid
  operatorUserId       String    @map("operator_user_id") @db.Uuid
  assignmentMode       String    @map("assignment_mode")  // ADMIN_ASSIGNED | SELF_ASSIGNED
  startedAt            DateTime  @default(now()) @map("started_at") @db.Timestamptz(3)
  endedAt               DateTime? @map("ended_at") @db.Timestamptz(3)
  endReason              String?   @map("end_reason")

  // Partial unique index on (delivery_task_id) WHERE ended_at IS NULL, added via raw SQL in the
  // migration (Prisma has no native partial-index attribute for this case, same technique PL-007
  // uses for its active-reservation index).
  @@map("assignment")
}

model ConsentRecord {
  id             String   @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  fulfillmentId   String   @map("fulfillment_id") @db.Uuid
  fulfillment     Fulfillment @relation(fields: [fulfillmentId], references: [id])
  userId           String   @map("user_id") @db.Uuid
  kind             String   // DONOR_PICKUP_CONSENT | NGO_DROPOFF_CONSENT | DONOR_APPROVAL_REFERENCE
  purpose           String
  policyVersion      String   @map("policy_version")
  recordedAt          DateTime @default(now()) @map("recorded_at") @db.Timestamptz(3)

  @@map("consent_record")
}

model LocationAccessGrant {
  id             String    @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  fulfillmentId   String    @map("fulfillment_id") @db.Uuid
  fulfillment     Fulfillment @relation(fields: [fulfillmentId], references: [id])
  purpose          String    // SELF_PICKUP_ADDRESS | DELIVERY_PICKUP_ADDRESS | DELIVERY_DROPOFF_ADDRESS
  organizationId    String    @map("organization_id") @db.Uuid
  authorizedUserId   String    @map("authorized_user_id") @db.Uuid
  consentRecordId     String    @map("consent_record_id") @db.Uuid
  consentRecord       ConsentRecord @relation(fields: [consentRecordId], references: [id])
  grantedAt            DateTime  @default(now()) @map("granted_at") @db.Timestamptz(3)
  expiresAt             DateTime  @map("expires_at") @db.Timestamptz(3)
  revokedAt              DateTime? @map("revoked_at") @db.Timestamptz(3)
  revokedReason            String?   @map("revoked_reason")

  @@index([fulfillmentId, purpose])
  @@map("location_access_grant")
}

model Otp {
  id           String    @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  fulfillmentId String    @map("fulfillment_id") @db.Uuid
  fulfillment   Fulfillment @relation(fields: [fulfillmentId], references: [id])
  purpose        String    // PICKUP | DROPOFF
  codeHash        String    @map("code_hash")
  issuedAt         DateTime  @default(now()) @map("issued_at") @db.Timestamptz(3)
  expiresAt         DateTime  @map("expires_at") @db.Timestamptz(3)
  attempts           Int       @default(0)
  maxAttempts          Int       @map("max_attempts")
  consumedAt            DateTime? @map("consumed_at") @db.Timestamptz(3)
  invalidatedAt          DateTime? @map("invalidated_at") @db.Timestamptz(3)

  @@index([fulfillmentId, purpose])
  @@map("otp")
}

model EvidenceItem {
  id            String   @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  fulfillmentId  String   @map("fulfillment_id") @db.Uuid
  fulfillment    Fulfillment @relation(fields: [fulfillmentId], references: [id])
  step            String   // which custody step this evidence documents
  storageKey       String   @map("storage_key")
  contentType        String   @map("content_type")
  sizeBytes            Int      @map("size_bytes")
  contentHash            String   @map("content_hash")
  uploadedByUserId         String   @map("uploaded_by_user_id") @db.Uuid
  uploadedAt                DateTime @default(now()) @map("uploaded_at") @db.Timestamptz(3)

  @@map("evidence_item")
}

model Incident {
  id            String    @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  fulfillmentId  String    @map("fulfillment_id") @db.Uuid
  fulfillment    Fulfillment @relation(fields: [fulfillmentId], references: [id])
  type            String
  reason           String
  openedByUserId    String    @map("opened_by_user_id") @db.Uuid
  openedAt           DateTime  @default(now()) @map("opened_at") @db.Timestamptz(3)
  resolvedByUserId     String?   @map("resolved_by_user_id") @db.Uuid
  resolvedAt             DateTime? @map("resolved_at") @db.Timestamptz(3)
  outcome                 String?   // RESUME | TERMINATE

  @@index([fulfillmentId])
  @@map("incident")
}

model QuantityAdjustment {
  id             String   @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  fulfillmentId   String   @map("fulfillment_id") @db.Uuid
  fulfillment     Fulfillment @relation(fields: [fulfillmentId], references: [id])
  beforeValue      Decimal  @db.Decimal(12, 3) @map("before_value")
  afterValue        Decimal  @db.Decimal(12, 3) @map("after_value")
  reason             String
  actorUserId          String   @map("actor_user_id") @db.Uuid
  correctedAt            DateTime @default(now()) @map("corrected_at") @db.Timestamptz(3)

  @@map("quantity_adjustment")
}

model FulfillmentStatusHistory {
  id             String   @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  fulfillmentId   String   @map("fulfillment_id") @db.Uuid
  fulfillment     Fulfillment @relation(fields: [fulfillmentId], references: [id])
  fromStatus       String?  @map("from_status")
  toStatus           String   @map("to_status")
  actor               String
  reason               String?
  occurredAt            DateTime @default(now()) @map("occurred_at") @db.Timestamptz(3)

  @@index([fulfillmentId, occurredAt])
  @@map("fulfillment_status_history")
}

model IdempotencyRecord {
  userId       String   @map("user_id") @db.Uuid
  key          String
  payloadHash   String   @map("payload_hash")
  responseBody   Json     @map("response_body")
  statusCode      Int      @map("status_code")
  createdAt        DateTime @default(now()) @map("created_at") @db.Timestamptz(3)

  @@id([userId, key])
  @@map("idempotency_record")
}
```

`Outbox`, `Inbox` and `AuditEvent` are the existing PL-000 baseline models, not redefined here. Database roles stay `fulfillment_rt` (DML on schema `fulfillment`, no DDL; SELECT/INSERT only on `audit_event`, `fulfillment_status_history`, `consent_record`, `quantity_adjustment` per SEC-005) and `fulfillment_mig` (DDL on schema `fulfillment` only). `incident` keeps ordinary UPDATE rights for its resolution fields, the same deliberate asymmetry PL-007 applies to `no_show_record`: the fact that an incident was opened, by whom and why, is never rewritten; only its resolution sub-state is mutable. `database/fulfillment/bootstrap.sql` needs the per-table privilege trim already applied in PL-000, extended to the four append-only tables above.

### Policy configuration (fails closed when unset; evidence is disabled, not failed, per FR-072)

Implementation clarifications (2026-12-02): the disclosure context also carries the requested purpose,
grant purpose and authorized user, active-account and role checks so that a grant cannot be reused by
another user or for another custody stage. Non-party requests are still mapped to `NOT_FOUND` by the
application layer before this pure function is called. The schema persists `donationPaused` separately
from the derived Hold, binds each OTP to its authorized user, records the incident resolution reason,
and ties a grant's consent to the same fulfillment through a composite foreign key. These additions
preserve the existing requirements rather than adding new policy. The completion-event unique index
uses the nested payload of the complete event envelope stored in `outbox.payload`, consistent with the
existing services' outbox format.

```ts
interface FulfillmentPolicyConfig {
  readonly otp?: { format: string; ttlSeconds: number; maxAttempts: number };          // OD-01
  readonly locationGrantTtlSeconds?: number;                                             // OD-02
  readonly deliverySelfAssignmentEnabled?: boolean;                                       // OD-05
  readonly evidence?: { maxSizeBytes: number; allowedContentTypes: readonly string[]; signedUrlTtlSeconds: number }; // OD-06
  readonly materialDiscrepancyThreshold?: number;                                          // OD-09
  readonly listDefaultLimit: number;                                                         // technical, has a default
  readonly listMaxLimit: number;                                                               // technical, has a default
}
```

Every field except the two list-pagination bounds is optional with no default, identical in spirit to PL-007's `ReservationPolicyConfig`.

### Event payloads (schema `libs/contracts/events/<EventType>.v1.schema.json`)

| Event | Key payload fields (no private data) |
|---|---|
| `DeliveryTaskCreated` (NEW, OD-14) | `fulfillmentId`, `taskId`, `donationId`, `aggregateVersion`, `occurredAt` |
| `DeliveryTaskAssigned` | `taskId`, `fulfillmentId`, `partnerOrgId`, `operatorUserId`, `assignmentMode`, `aggregateVersion` |
| `DeliveryTaskReassigned` | `taskId`, `fulfillmentId`, `previousOperatorUserId`, `newOperatorUserId` (nullable), `reasonCode`, `aggregateVersion` |
| `FulfillmentPickedUp` | `fulfillmentId`, `custodyKind` (`DONOR_HANDOVER` \| `PARTNER_PICKUP`), `quantity`, `unitCode`, `aggregateVersion` |
| `FulfillmentDelivered` | `fulfillmentId`, `quantity`, `unitCode`, `aggregateVersion` |
| `RecipientReceiptConfirmed` | `fulfillmentId`, `reservationId`, `recipientReceivedQuantity`, `unitCode`, `aggregateVersion` |
| `DonationCompleted` | `completionId`, `fulfillmentId`, `donationId`, `reservationId`, `verifiedQuantity`, `unitCode`, `aggregateVersion` |
| `QuantityDiscrepancyReported` | `fulfillmentId`, `stage`, `previousQuantity`, `declaredQuantity`, `unitCode`, `aggregateVersion` (no reason text) |
| `VerifiedQuantityCorrected` (NEW, OD-14) | `fulfillmentId`, `beforeValue`, `afterValue`, `unitCode`, `aggregateVersion` (no reason text) |
| `IncidentOpened` | `fulfillmentId`, `incidentId`, `type`, `aggregateVersion` |
| `IncidentResolved` | `fulfillmentId`, `incidentId`, `outcome`, `aggregateVersion` |
| `PickupDetailsRevoked` | `grantId`, `fulfillmentId`, `purpose`, `reasonCode`, `aggregateVersion` |
| `AuditEventRecorded` | `actor`, `action`, `resource`, `outcome`, `correlationId` (no private data) |

`reason`, `appealStatement`-equivalent free text, any address field, coordinate, contact field, OTP code, OTP hash and Signed_URL never appear in any payload (EVT-006), enforced in tests by running `libs/contracts/src/private-data-guard.ts`'s `findPrivateData` over every emitted payload fixture, identical in method to PL-003's Property 17 and PL-007's Property 22.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Fulfillment creation is exactly-once per reservation

For any `ReservationAccepted` event, consuming it any number of times SHALL result in exactly one Fulfillment for that reservation, with `reservedQuantity` and `unitCode` taken from the Donation snapshot, and exactly one `created` Status_History row and one Audit_Event.
**Validates: Requirements FR-001, FR-002, FR-009, AC-001**

### Property 2: Fulfillment and no-show-equivalent lifecycle transitions are exactly the declared table

For any `(currentStatus, action, mode)` triple, the resulting status SHALL equal the Lifecycle table's declared outcome when that triple is listed there, and SHALL be rejected with `409 INVALID_STATE_TRANSITION` for every triple not listed there, with no exception.
**Validates: Requirements FR-005 to FR-008, FR-010, FR-025, FR-026, FR-028, FR-050 to FR-054, FR-081, FR-082, FR-084, AC-008, AC-015**

### Property 3: At most one current Assignment per Delivery_Task under concurrency

For any Delivery_Task and any number of assign, claim or reassign requests submitted concurrently against it, exactly one SHALL commit a new current Assignment and every other SHALL be rejected with `409 ASSIGNMENT_CONFLICT`, and the database SHALL contain at most one Assignment per task with `endedAt IS NULL` at any time thereafter.
**Validates: Requirements FR-024, AC-003**

### Property 4: OTP verification succeeds only for the correct, unexpired, unconsumed code within the attempt limit

For any OTP record and any submitted code, `verifyOtp` SHALL return `VERIFIED` if and only if the code's HMAC matches the stored hash, the current time is before `expiresAt`, the record is not already consumed or invalidated, and `attempts < maxAttempts`; every other combination SHALL return `OTP_INVALID`, `OTP_EXPIRED` or `OTP_ATTEMPTS_EXCEEDED` and SHALL leave the Fulfillment's status unchanged.
**Validates: Requirements FR-040, FR-042, FR-043, AC-005, AC-006**

### Property 5: OTP material never appears outside its own hash comparison

For any OTP issuance, verification attempt or invalidation, no log line, event payload, audit metadata field, notification or error message produced by the operation SHALL contain the plaintext code or the stored hash.
**Validates: Requirements FR-045, NFR-004, AC-005**

### Property 6: Declared quantities are always within bounds and separately tracked

For any custody confirmation (Handover, Partner_Pickup, Drop_Off, Receipt) with a declared quantity, the confirmation SHALL succeed if and only if `0 < declared <= bound` for that step's defined bound, and on success the corresponding Quantity_Ledger field alone SHALL change; every other ledger field SHALL remain exactly as it was before the confirmation.
**Validates: Requirements FR-051 to FR-054, FR-057, AC-016**

### Property 7: A reconciliation reason is required exactly when quantities differ

For any two consecutive custody stages, submitting a declared quantity equal to the previous stage's quantity SHALL require no Reconciliation_Reason, and submitting a different quantity without one SHALL be rejected with `DISCREPANCY_REASON_REQUIRED` and change nothing; submitting a different quantity with a non-empty reason SHALL succeed and set `verifiedCompletedQuantity` (at the Receipt step) to exactly the recipient-confirmed value.
**Validates: Requirements FR-058, FR-059, AC-010, AC-011**

### Property 8: DonationCompleted is emitted at most once, only after a recorded Receipt, and never from delivery alone

For any sequence of custody confirmations and consumed events applied to a Fulfillment, `DonationCompleted` SHALL be emitted if and only if a Receipt confirmation has been recorded and no Hold is set at the moment completion is attempted, SHALL be emitted at most once per Fulfillment regardless of how many times completion is attempted or a Receipt-bearing request is replayed, and SHALL never be emitted as a result of a Handover, Partner_Pickup or Drop_Off confirmation alone.
**Validates: Requirements FR-053 (negative case), FR-056, FR-060 to FR-063, AC-008, AC-009, AC-013, AC-014**

### Property 9: Consumed events are idempotent through the inbox and ignore stale aggregate versions

For any consumed event, applying it twice with the same `eventId` SHALL produce the same end state as applying it once, with no second Status_History row, no second emitted event and no second Audit_Event; and for any two events for the same source aggregate carrying versions v1 < v2, applying v2 before v1 SHALL make the later application of v1 have no effect.
**Validates: Requirements FR-009, EVT-004, EVT-007**

### Property 10: Disclosure is allowed if and only if every revalidated condition holds

For any `DisclosureContext`, `decideDisclosure` SHALL return `ALLOW` if and only if the caller is the designated Collector (for `SELF_PICKUP_ADDRESS`) or the currently assigned operator (for `DELIVERY_*_ADDRESS`), the caller's Membership is active, the organization is `VERIFIED`, the Fulfillment is not held, the Reservation is in a status consistent with an active fulfillment, and a grant exists that is not revoked, has not expired and has a Consent_Record; changing any single one of those conditions to false SHALL change the result away from `ALLOW`.
**Validates: Requirements FR-093, FR-098, FR-100, FR-101, AC-P03, AC-P06, AC-P14**

### Property 11: Ending a grant's validity makes the next disclosure fail with no delay

For any grant and any ending cause (revocation, reassignment, member removal, organization suspension, cancellation, failure, expiry, Hold, or completion), once the causing event has been applied, the very next `decideDisclosure` evaluation for that grant's subject SHALL NOT return `ALLOW`.
**Validates: Requirements FR-097, AC-004, AC-P04, AC-P05, AC-P07, AC-P08**

### Property 12: No LocationAccessGrant exists without a Consent_Record

For any LocationAccessGrant created by any code path (Collector designation, operator acceptance, Partner_Pickup), the grant row SHALL reference exactly one Consent_Record, and no code path SHALL construct a grant when the required consent is absent.
**Validates: Requirements FR-031, FR-032, AC-P12**

### Property 13: Evidence validation rejects before any byte is stored

For any uploaded file whose declared content type, actual magic bytes or size does not satisfy the configured evidence policy, the Fulfillment_Service SHALL reject it with `EVIDENCE_REJECTED` or `PAYLOAD_TOO_LARGE` and SHALL store no object and no metadata row; when the evidence policy is not configured, every upload and read SHALL be rejected with `POLICY_NOT_CONFIGURED`.
**Validates: Requirements FR-070, FR-072, AC-017**

### Property 14: Evidence metadata stripping is total

For any uploaded image carrying EXIF or GPS metadata, the stored object SHALL contain no EXIF or GPS metadata, regardless of the original metadata's content or size, and the original bytes SHALL NOT be retained.
**Validates: Requirements FR-070, AC-017**

### Property 15: Hold is derived exactly from open incidents and the paused flag, and blocks every forward transition and disclosure

For any Fulfillment and any number of Incidents opened and resolved and any `DonationPaused`/resume sequence, `isHeld` SHALL equal `true` if and only if at least one Incident is currently open or the donation-paused flag is currently set, and while held, every forward status transition, every completion attempt and every `decideDisclosure` evaluation SHALL be blocked.
**Validates: Requirements FR-006, FR-008, FR-061, FR-082, AC-014**

### Property 16: Only Platform_Admin resolves an Incident

For any Incident and any user, a resolve action SHALL succeed if and only if the user holds `PLATFORM_ADMIN`; every other user SHALL receive `403 FORBIDDEN` and the Incident SHALL remain open.
**Validates: Requirements FR-082, AC-018**

### Property 17: Reads are scoped to the caller's own party relationship

For any caller and any set of Fulfillments, the list and read endpoints SHALL return exactly those Fulfillments where the caller's organization is the Recipient_Organization, the donor, or the assigned Delivery_Partner, or where the caller is the currently assigned operator, except for a Platform_Admin caller who SHALL receive the full set; the result set SHALL never include a Fulfillment outside those conditions.
**Validates: Requirements FR-110, AC-P02**

### Property 18: Status History is complete and chronologically ordered

For any Fulfillment and any sequence of transitions applied to it, reading its Status_History SHALL return one row per transition, in non-decreasing `occurredAt` order, each with a non-null `actor` and a `toStatus` matching the sequence, and with a non-null `reason` whenever the transition is into `CANCELLED`, `FAILED_PICKUP` or `FAILED_DELIVERY`.
**Validates: Requirements FR-081, FR-111**

### Property 19: No private data ever appears outside an authorized shape

For any event payload emitted by this service and any API response other than the two Disclosure routes, running `findPrivateData` over the payload or response body SHALL report zero findings for addresses, coordinates, contact fields, OTP codes, OTP hashes and Signed_URLs.
**Validates: Requirements PRV-001, PRV-002, EVT-006, NFR-004, AC-P01, AC-P09**

### Property 20: Quantity corrections are append-only and auditable

For any sequence of Platform_Admin quantity corrections applied to a Fulfillment, each correction SHALL create exactly one new `QuantityAdjustment` row recording the before and after values, actor and reason, SHALL change `verifiedCompletedQuantity` to the corrected value, and SHALL NOT delete or modify any previously recorded `QuantityAdjustment`, Status_History or event-fixture row.
**Validates: Requirements FR-059A**

### Consolidation notes for correctness properties

Several per-trigger transition statements from the prework (FR-005's cancellation-before-custody, FR-007's membership-removal rollback, FR-010's designation success, FR-025/FR-026's accept/decline/reassign, FR-050 to FR-054's forward custody steps, FR-081's failure reporting, FR-082's incident-driven termination, FR-084's reopen) collapsed into Property 2, since each is a specific row of the same lifecycle table and a model satisfying "the result always equals the declared table entry, and every undeclared pair is rejected" automatically satisfies every narrower per-trigger claim. FR-098's `NOT_FOUND`-for-non-party vs `FORBIDDEN`-for-party-without-grant distinction and FR-100/FR-101's stage- and role-specific address scoping folded into Property 10 rather than standing alone, because they are specific instances of "the decision function's output changes exactly when a listed input condition changes" — introducing separate properties for each condition would restate the same universal claim eight times instead of once over the function's whole input space, the same reasoning PL-007 applied when it folded FR-034/FR-042's narrower transition claims into its own Property 8. FR-059's "quantities stay separate" and FR-057's bound check were initially drafted as two properties but are one claim about one function's output (Property 6), since a function proven to leave every non-written field untouched on success has already proven "stages stay separate." FR-045's "no OTP material in logs" and NFR-004's broader "no secret in logs" are the OTP-specific instance of the same general private-data invariant that Property 19 checks for addresses and contacts; OTP material got its own Property 5 rather than folding into Property 19 because OTP hashing uses a different mechanism (HMAC comparison, not field-shape scanning) and a different test fixture (the OTP module's own log/event capture, not `findPrivateData`), so merging them would hide a real test-infrastructure difference behind one property name. FR-006's "Hold set, incident opened, status unchanged" and FR-008's "DonationPaused holds every non-terminal Fulfillment" are both specific triggers of the general Hold-derivation rule and are covered by Property 15, not restated. DO-004 ("no address copy persisted beyond one request") and SEC-004/SEC-005 (database role restriction) are architectural/role constraints verified by a boundary-lint test and a database-role integration test respectively in Testing Strategy, not as a property, following the same precedent PL-007 set for its own FR-045/SEC-008-equivalent constraints. FR-113 (pagination convention) is contract conformance to the already-specified shared shape in `docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md` section 18, tested as a fixed-example contract test rather than a bespoke property, again matching PL-007's and PL-003's treatment. FR-092's "grant TTL unset blocks grant creation" and FR-041's "OTP policy unset blocks OTP issuance" are each a single fixed configuration scenario, covered as a unit/integration example in Testing Strategy rather than as their own properties, consistent with how PL-007 treated its own three equivalent unset-policy scenarios inside one property (Property 19 there).

## Error Handling

### Failure modes

| Condition | Response |
|---|---|
| Any FS-001 to FS-020 condition | Mapped `AppError` via `errorHandler`, Safe_Error_Envelope, stable code and status per the Failure Scenarios table in `requirements.md` |
| Donation_Service, Organization_Service or Reservation_Service internal call fails during a synchronous user-facing request (Disclosure, Collector designation, assignment membership check) | `503 UPSTREAM_UNAVAILABLE`, naming the failed dependency in `details.dependency`, no partial write |
| Donation_Service call fails while consuming `ReservationAccepted` | No DB write, no Inbox row; ADR-0007 bounded retry and dead-letter apply; this is not a user-facing response |
| RabbitMQ unavailable at publish time | Outbox rows remain unpublished; `/ready` reports `degraded`; writes already committed are not rolled back |
| Database unavailable | `503 UPSTREAM_UNAVAILABLE` |
| Evidence policy unset | `503 POLICY_NOT_CONFIGURED` on upload and read; no transition ever depends on evidence existing (FR-072) |
| OTP, grant TTL, self-assignment or discrepancy-threshold policy unset | `503 POLICY_NOT_CONFIGURED` on the specific dependent action only; every other action proceeds normally |
| Storage unavailable during evidence upload | `503 UPSTREAM_UNAVAILABLE`, no metadata row written |

### Design notes carried as open risks

- **The live membership check on every sensitive Fulfillment action (FR-013, FR-027, SEC-001) adds a synchronous Organization_Service dependency on a wide set of write paths, not only on disclosure.** This mirrors the cost PL-007 already accepted for its own tenant-scoped reads, and is necessary for FR-007's "removal ends access at once" to hold without a cache. No cache is built in PL-008 (same decision PL-007 made, flagged there for the Product Owner to weigh against read volume if it becomes a problem).
- **`decideDisclosure`'s context must be assembled from up to four different sources (local Fulfillment row, local grant row, a live Reservation_Service snapshot call, a live Organization_Service membership call) before the function runs.** A partial assembly failure (one call succeeds, one fails) must fail the whole disclosure closed (FR-099); the assembly code treats "could not determine" as `false`/`not-allowed` for every boolean field, never as "assume true."
- **Reopening a `FAILED_PICKUP` delivery task (FR-084) creates a second Delivery_Task lifecycle for the same Fulfillment without a second Fulfillment row.** The Assignment history from the failed attempt stays in place (ended, not deleted) so Status_History and audit remain complete across the reopen.

## Testing Strategy

### Unit tests (domain layer, no I/O)

- `nextFulfillmentStatus`: every `(status, action, mode)` triple in and out of the Lifecycle table.
- `isHeld`/`recalculateHold`: every combination of open-incident count and paused flag.
- `checkQuantityBound`, `requiresReconciliationReason`: boundary values (zero, negative, exactly equal, exactly at bound, one unit over).
- `verifyOtp`: correct code, wrong code, expired, attempts-exceeded, already-consumed, already-invalidated, each as its own example plus the property test below.
- `decideDisclosure`: one example per listed condition flipped false in isolation, plus the property test below.

### Integration tests (real PostgreSQL container, per `testing.md`)

- Partial unique index on `(delivery_task_id) WHERE ended_at IS NULL`: two concurrent assign/claim/reassign requests for the same task; exactly one succeeds (Property 3, the mandatory `testing.md` concurrency pattern applied to assignment rather than reservation).
- Unique constraint on `reservation_id`: two concurrent `ReservationAccepted` consumptions for the same reservation create exactly one Fulfillment (Property 1).
- Unique constraint on `fulfillment_id` for `DonationCompleted`: two concurrent Receipt-path completion attempts emit the event exactly once (Property 8).
- `fulfillment_rt` cannot run DDL, cannot read another service's schema, cannot UPDATE/DELETE `audit_event`, `fulfillment_status_history`, `consent_record`, `quantity_adjustment`; `fulfillment_mig` cannot read another service's schema.
- Outbox/inbox: event written in the same transaction as its state change; a replayed consumed `eventId` produces no second effect (Property 9).
- A boundary-lint test scanning `infrastructure/prisma/*.repository.ts` for any query against a table outside schema `fulfillment` (DO-002/DO-004), mirroring PL-007's equivalent lint-level contract test.
- Evidence storage round trip against the Docker Compose Storage emulator (or `InMemoryEvidenceStorage` where no emulator is available): upload, strip, read back with `no-store`.

### Contract tests

- Runtime responses of every route in `openapi.yaml` validate against its schema (API-005).
- Every emitted event payload validates against its `libs/contracts/events/<EventType>.v1.schema.json` and passes `findPrivateData` with zero findings (Property 19).
- The `Stub*Client` fixtures for Donation, Organization and Reservation are this spec's proposed contract; a shape mismatch against their eventual real implementations is a cross-spec change request, not silently absorbed here.
- Cursor pagination response shape against fixed example pages, per integration-contract section 18.

### Concurrency tests (`testing.md`: "two simultaneous reservations for one donation, only one succeeds" — applied here to assignment and completion)

- Two simultaneous assign/claim requests for the same Delivery_Task (Property 3).
- Two simultaneous Receipt-path completion attempts for the same Fulfillment (Property 8).
- Two simultaneous reassignment requests for the same task (folded into Property 3's generator).

### Privacy tests (mandatory, per `testing.md`, matching every bullet of the "Privacy tests" list)

- Marketplace never returns an exact address: verified by Property 19 over this service's own payloads; the marketplace projection itself is PL-006's responsibility and is cross-checked in the E2E suite, not re-implemented here.
- NGO A cannot read NGO B's reservation address: AC-P02 (`pickup-details` for another NGO's reservation returns 404 with a `DENIED` audit).
- Unassigned operator cannot read route details: AC-P03.
- Reassigned operator loses access: AC-P04/Property 11.
- Revoked grants fail immediately: AC-P05/Property 11.
- Expired grants fail: AC-P06/Property 10.
- Cancelled reservation or task exposes nothing: AC-P07.
- Removed member loses access immediately: AC-P08/Property 11.
- Notifications contain no private address or contact: Property 19 over every event a Notification-bound consumer reads.
- Disclosure is audited: AC-P10.
- Disclosure responses are `no-store`: AC-P11, extended here to OTP issuance and evidence responses (PRV-003).
- Consent record exists for every grant: AC-P12/Property 12.

### Lifecycle tests (mandatory, per `testing.md`)

- Invalid actor/state/deadline transitions fail with stable errors (Property 2).
- Replayed confirmations, assignments and consumed events create no duplicate Fulfillments, Status_History rows or events (Property 1, Property 9, FR-056).
- Partner delivery alone does not complete a donation (Property 8, explicit negative case).
- Completion requires Receipt (Property 8).

### Impact acceptance tests (mandatory, per `testing.md`)

- Listed, reserved, handed-over, partner-collected, delivered, recipient-received and verified-completed quantities stay separate (Property 6).
- Only recipient-confirmed quantity increases primary impact: `verifiedCompletedQuantity` is set exclusively from `recipientReceivedQuantity` at Receipt or by an audited correction, never from `deliveredQuantity` (Property 8, Property 20).
- Delivery confirmation alone adds nothing to impact: `verifiedCompletedQuantity` remains null through `DELIVERED` (Property 8).
- Quantity discrepancy with reason adjusts impact to the recipient-confirmed amount, and the adjustment is audited (Property 7, Property 20).
- Replayed completion events do not double count (Property 8, Property 9).

### AI-independence tests

- A static scan confirms no import of the AI Intelligence Service's client or schema package from `apps/services/fulfillment-service/src` (FR-073); a unit test asserts `upload-evidence.ts` and `confirm-*.ts` modules never construct or send an AI-service request.

### Property-based tests

Each Correctness Property above is implemented as a single property-based test using `fast-check` (existing workspace dependency, consistent with PL-003/PL-004/PL-007 and `testing.md`'s "property-based: score range, eligibility, lifecycle invariants"). Minimum 100 iterations per test. Each test is tagged:

```
// Feature: pl-008-fulfillment-delivery, Property 10: Disclosure is allowed if and only if every revalidated condition holds
```

Generators: random `(status, action, mode)` triples over the finite enums (Property 2); random `DisclosureContext` fixtures with exactly one boolean field flipped per generated case, to directly test the "any single failing condition denies" claim (Property 10, Property 11); random OTP record/clock/code combinations including boundary attempts counts (Property 4); random quantity decimals including zero, negative and bound-exceeding values (Property 6, Property 7); random event-payload shapes for the private-data scan (Property 19); random Incident open/resolve sequences (Property 15); random file byte buffers with injected wrong magic numbers and injected EXIF blocks (Property 13, Property 14). None of these properties call a real database, a real Storage bucket or a real downstream service; domain-layer properties run against pure functions, and application-layer properties run against in-memory repository and `Stub*Client` test doubles. The two mandatory concurrency properties (3, 8) additionally get a real-database integration test, for the same reason PL-007 gives its own equivalent pair: a pure in-memory double cannot exercise an actual unique-index or row-lock race, so the property-based version checks the application-level retry/error-mapping logic while the integration test checks the database-level exclusivity guarantee.

### Dual testing approach

Unit tests cover one example per boundary (a specific illegal transition, a specific unset policy value, a specific OTP failure mode) and the non-concurrent happy path for self-pickup and for delivery; property tests cover the full input space of each universally-quantified behavior. Concurrency, privacy, lifecycle, impact-acceptance and AI-independence tests are distinct, mandatory layers per `testing.md` and are not folded into the property-test count, since each asserts about the system under a specific racing, privacy-boundary, replay, accounting or independence condition rather than about a pure function's input/output relationship.

## Deployment considerations

No new deployable is introduced; `apps/services/fulfillment-service` already has a `Dockerfile`, `project.json` and is already a member of `docker-compose.yml`'s service set from PL-000. PL-008 adds: the `db:migrate` target runs the new baseline-delta migration through `fulfillment_mig`, including the raw-SQL partial unique index on `assignment`; new environment variables (policy values, downstream service base URLs, the OTP HMAC secret, Storage bucket/signed-URL settings) are added to `.env.example` as placeholders only, with no value and no default for any policy field; the OTP HMAC secret is added to the logger redaction list if not already matched; no change to the Dockerfile, no new deployable, no cloud resource provisioned by this spec.

## Service boundaries and database ownership

| Concern | Owner | Boundary rule |
|---|---|---|
| Fulfillment mode, status, tasks, assignment, OTP, evidence, grants, consent, incidents, quantity ledger, completion | Fulfillment_Service (this spec) | Sole writer of schema `fulfillment` |
| Reservation status, donor approval, `PickupDetailsAuthorized` | Reservation_Service (PL-007) | Fulfillment reads only through consumed events and the internal snapshot; never writes |
| Donation quantity truth, exact pickup location | Donation_Service (PL-004) | Fulfillment reads `reservedQuantity`/unit from the snapshot once at creation and reads the exact address only through the owner's `location:read-private` route per Disclosure request; never copies either beyond one request (DO-004) |
| Organization, membership, NGO private address | Organization_Service (PL-003) | Fulfillment reads membership and private location live on every sensitive action and every Disclosure request; never copies |
| Impact figures, dashboards | Impact_Service (later spec) | Fulfillment emits `RecipientReceiptConfirmed`, `DonationCompleted`, `QuantityDiscrepancyReported`, `VerifiedQuantityCorrected`; Impact's copies are projections that never authorize a state change |

Database facts PL-008 relies on and must not change: `fulfillment_rt`/`fulfillment_mig` isolation (SEC-004), the append-only columns of `audit_event`/`fulfillment_status_history`/`consent_record`/`quantity_adjustment` (SEC-005), and the PL-000 baseline `outbox`/`inbox`/`audit_event` shapes.

## API contracts

The authoritative route inventory is in `requirements.md` (section "API requirements"). It is the single list. This section records the contract rules the OpenAPI file must encode.

- **Base paths.** Public `/api/v1/fulfillments/**` and `/api/v1/delivery-tasks/**`, the only prefixes the Gateway routes to this service, plus the two ADR-0002 exception routes `GET /api/v1/reservations/{id}/pickup-details` and `GET /api/v1/delivery-tasks/{id}/route-details`. Internal `/internal/v1/**`, never routed by the Gateway.
- **Idempotency.** `Idempotency-Key` required on every state-changing `POST` (API-003).
- **Cache control.** `Cache-Control: no-store` on every Disclosure response, every OTP issuance response, every evidence response, and every response carrying a free-text reason (PRV-003).
- **Concurrency.** `expectedVersion` in the body of every state-changing action. A mismatch returns `409 INVALID_STATE_TRANSITION` or `409 ASSIGNMENT_CONFLICT` as appropriate.
- **Pagination.** Cursor pagination with opaque `cursor` and `limit`, following integration-contract section 18. Defaults come from `listDefaultLimit`/`listMaxLimit`.
- **Versioning.** New optional fields are additive within `v1`. Removing or renaming a field needs `v2` and a Product Owner decision.

## Event contracts

Producer: `fulfillment-service`. Exchange and routing follow ADR-0007 (Proposed) and the PL-000 design. Each event uses the PL-000 envelope (EVT-001) and a JSON Schema at `libs/contracts/events/<EventType>.v1.schema.json`. Payload fields are listed under "Event payloads" in Data Models. `DeliveryTaskCreated` and `VerifiedQuantityCorrected` are proposed additions (OD-14) needing Product Owner acceptance alongside the rest of PL-000's proposed event list.
