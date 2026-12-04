# Design Document: PL-007 Reservation Management

Status: Proposed, waiting for Product Owner approval of `requirements.md`, this file and `tasks.md`, and specifically of the open decisions OD-01 through OD-10 in `requirements.md`. Depends on PL-000 (`apps/services/reservation-service` skeleton, `libs/backend/common`, `libs/contracts`, baseline migration) and PL-002 (`AuthProvider`/user-token middleware, `JwtServiceIdentityVerifier`, route policy, rate-limit classes). Calls into PL-003 (delivered) for the Eligibility_Snapshot and membership check, and into PL-005 (Donation, not yet delivered) and PL-006 (Matching, not yet delivered) through stubbed contract doubles until those specs ship their real routes. Items marked (proposal) are not yet Product Owner decisions.

## Overview

PL-007 turns the `reservation-service` skeleton into the system that converts a Matching recommendation into a binding, exclusive commitment. It is the one service in PantryLoop that enforces "at most one active reservation per donation, for the whole quantity" under real concurrency, and the one service that re-validates every mandatory eligibility check against authoritative data at the instant of commitment rather than trusting a projection that might be stale by seconds or minutes.

Three design commitments shape every component below:

1. **The database is the final safeguard, not the only one.** Application-level checks (snapshot fetch, eligibility evaluation) run first and reject most invalid attempts cheaply, but the partial unique index inside the same transaction is what actually guarantees exclusivity when two requests race (ADR-0006 section 1).
2. **Reservation never calls Fulfillment, and it is never called synchronously by Fulfillment.** Coordination with Fulfillment, Notification and Impact is event choreography only (ADR-0003 section 2). Reservation's synchronous dependencies run in one direction only: outward to Donation, Organization and Matching at reserve time.
3. **Every policy-dependent behavior fails closed.** Where this spec needs a value nobody has set (deadline grace period, expiry poll interval, pickup window, appeal window), the dependent action returns `503 POLICY_NOT_CONFIGURED` instead of guessing (`business-rules.md`: "Not decided yet... do not invent values").

## Architecture

### Position in the system

```mermaid
graph LR
    GW[API Gateway] -->|"/api/v1/reservations"| RS[Reservation_Service]
    RS -->|"/internal/v1 reservability snapshot"| DON[Donation_Service]
    RS -->|"/internal/v1 eligibility snapshot, membership check"| ORG[Organization_Service]
    RS -->|"eligibility/evaluate"| MATCH[Matching_Service]
    RS -.->|DonationReserved| DON
    DON -.->|ReservationRejectedByDonation| RS
    DON -.->|DonationUpdated, DonationCancelled, DonationExpired| RS
    RS -.->|ReservationAccepted, ReservationCancelled, ReservationExpired, PickupDetailsAuthorized| FUL[Fulfillment_Service]
    RS -.->|same events| NOT[Notification_Service]
    RS -.->|DonationReserved, ReservationExpired, ReservationCancelled| IMP[Impact_Service]
    RS -->|"/internal/v1/reservations/{donationId}/active"| DON
    RS -->|"same route"| FUL
```

Solid arrows are synchronous HTTP (`/internal/v1`, scoped service tokens). Dotted arrows are RabbitMQ events through the transactional outbox. Reservation is the only service that calls out synchronously to three other services during a single user-facing request (the reserve request); every other request this service handles is local.

### Component responsibilities

| Component | Responsibility |
|---|---|
| Presentation (Express routers) | Request validation (Zod), authentication/authorization middleware, response shaping, OpenAPI-documented routes |
| Application (use cases) | Orchestrates the reserve, accept, donor-approval, cancel, no-show and appeal flows; calls the three synchronous ports during reserve; commits the transaction; adds to the Outbox |
| Domain (pure) | The Reservation_Status machine, the No_Show appeal state machine, lifecycle-table lookup, the reason-code mapping from an Eligibility_Evaluation, idempotency payload-hash comparison |
| Infrastructure: Prisma repositories | `reservation`, `status_history`, `no_show_record`, `consent_record`, `idempotency_record`, `outbox`, `inbox`, `audit_event` tables, all scoped by tenant where applicable |
| Infrastructure: snapshot clients | `DonationServiceClient` (reservability snapshot), `OrganizationServiceClient` (eligibility snapshot, membership check), `MatchingServiceClient` (`eligibility/evaluate`) — each has a real HTTP implementation and an in-memory/contract-test double |
| Infrastructure: event consumer | Consumes `ReservationRejectedByDonation`, `DonationUpdated`, `DonationCancelled`, `DonationExpired`; records to Inbox before effect |
| Infrastructure: scheduled expiry process | Polls for `RESERVED`/`ACCEPTED` reservations past their configured deadline and runs the Expire_Saga for each, idempotently |
| Audit writer | Appends to `audit_event` in the same transaction as the state change; emits `AuditEventRecorded` |

### Project structure (delta within `apps/services/reservation-service/src`)

```
modules/reservation/
  domain/
    reservation-status.ts        # nextReservationStatus(current, action) -> status | InvalidTransition
    no-show-appeal-status.ts     # PENDING | APPEALED | UPHELD | OVERTURNED
    eligibility-reason.ts         # maps an Eligibility_Evaluation failure to a stable reason code
    idempotency.ts                # payload hashing and comparison (shared pattern with PL-003)
    tenant-scope.ts                # which organization (as NGO or as donor) may act on a reservation
  application/
    reserve.ts                    # the Reserve_Saga orchestration (fetch snapshots, evaluate, insert, outbox)
    accept.ts
    donor-approval.ts
    cancel.ts
    no-show.ts
    no-show-appeal.ts
    expire-scheduler.ts           # the Expire_Saga, invoked by a poller
    consume-donation-rejected.ts  # ReservationRejectedByDonation handler (compensation)
    consume-donation-projection.ts # DonationUpdated/Cancelled/Expired handlers (display only)
  infrastructure/
    prisma/
      reservation.repository.ts
      status-history.repository.ts
      no-show.repository.ts
      idempotency.repository.ts
    clients/
      donation-service-client.ts      # HttpDonationServiceClient, StubDonationServiceClient
      organization-service-client.ts  # HttpOrganizationServiceClient, StubOrganizationServiceClient
      matching-service-client.ts      # HttpMatchingServiceClient, StubMatchingServiceClient
    policy/
      policy-config.ts               # OD-01..OD-03 fields, all optional, no default
  presentation/
    reservations.router.ts
    errors.ts
    no-store.ts
```

No change to `libs/backend/common`'s public surface is required. New third-party dependencies: none beyond what PL-003 already uses (`zod`, `prisma`, `pg`, `fast-check` are workspace dependencies).

### Dependency map

`reservation-service` stays tagged `scope:reservation`, depending only on `type:lib` libraries (`libs/backend/common`, `libs/contracts`) per the existing Nx boundary rule. It never imports Donation's, Organization's or Matching's source; it calls their `/internal/v1` routes through its own typed HTTP clients defined inside its own `infrastructure/clients`.

## Components and Interfaces

### Domain layer: status machines

```ts
type ReservationStatus =
  | "RESERVED" | "ACCEPTED" | "REJECTED" | "EXPIRED" | "CANCELLED" | "NO_SHOW";

type ReservationAction =
  | "create"              // (none) -> RESERVED
  | "acceptDeliveryMode"  // RESERVED -> ACCEPTED (Fulfillment_Mode = DELIVERY_PARTNER)
  | "donorApprove"        // RESERVED -> ACCEPTED (Fulfillment_Mode = NGO_SELF_PICKUP)
  | "donorDeny"           // RESERVED -> CANCELLED (reason DONOR_APPROVAL_DENIED)
  | "rejectByDonation"    // RESERVED -> REJECTED (compensation)
  | "cancel"              // RESERVED | ACCEPTED -> CANCELLED
  | "expire"              // RESERVED | ACCEPTED -> EXPIRED
  | "recordNoShow";       // ACCEPTED -> NO_SHOW

/** Pure function. No I/O. Mirrors the Lifecycle table in requirements.md exactly;
 *  this function IS the lifecycle table, expressed once. */
function nextReservationStatus(
  current: ReservationStatus | null,
  action: ReservationAction,
  fulfillmentMode?: "NGO_SELF_PICKUP" | "DELIVERY_PARTNER",
): ReservationStatus | InvalidTransition;

type NoShowAppealStatus = "PENDING" | "APPEALED" | "UPHELD" | "OVERTURNED";

function nextAppealStatus(
  current: NoShowAppealStatus,
  action: "submitAppeal" | "uphold" | "overturn",
): NoShowAppealStatus | InvalidTransition;

/** Maps a failed mandatory check (one of the six named in business-rules.md) to the
 *  stable reason code returned in details.reasonCode. Pure lookup, no I/O. */
function eligibilityReasonCode(
  evaluation: EligibilityEvaluation,
): string; // e.g. "SERVICE_AREA_INELIGIBLE", "ORGANIZATION_NOT_ELIGIBLE", ...
```

`nextReservationStatus` takes `fulfillmentMode` as an argument (not stored state it reads itself) because the legality of `acceptDeliveryMode` vs. requiring `donorApprove`/`donorDeny` depends on it (FR-030, FR-031) — this keeps the function pure and the mode's relevance explicit at every call site. All three functions are unit-tested with no database, no Express and no Prisma import, per `NFR-002`.

### Synchronous dependency ports (reserve-time validation)

```ts
interface ReservabilitySnapshot {
  readonly donationId: string;
  readonly status: "PUBLISHED" | "PAUSED" | "CANCELLED" | "EXPIRED" | "COMPLETED" | "RESERVED";
  readonly collectionDeadline: string; // ISO 8601 UTC
  readonly quantity: number;
  readonly unit: string;
  readonly aggregateVersion: number;
}

interface DonationServiceClient {
  getReservabilitySnapshot(donationId: string, callerToken: ServiceToken): Promise<ReservabilitySnapshot>;
}

interface EligibilitySnapshot {
  readonly organizationId: string;
  readonly organizationType: "DONOR" | "NGO" | "DELIVERY_PARTNER";
  readonly verificationStatus: "PENDING" | "VERIFIED" | "REJECTED" | "SUSPENDED";
  readonly callerMembership: { active: boolean; role: string } | null;
  readonly capabilityVersion: number;
  readonly serviceAreas: readonly ServiceAreaSummary[];
  readonly aggregateVersion: number;
}

interface OrganizationServiceClient {
  getEligibilitySnapshot(organizationId: string, userId: string, callerToken: ServiceToken): Promise<EligibilitySnapshot>;
}

interface EligibilityEvaluation {
  readonly eligible: boolean;
  readonly policyVersion: string;
  readonly failedCheck?:
    | "SERVICE_AREA" | "FOOD_CATEGORY" | "QUANTITY_CAPACITY"
    | "HANDLING_STORAGE" | "COLLECTION_READINESS" | "COLLECTION_DEADLINE";
}

interface MatchingServiceClient {
  evaluateEligibility(
    reservability: ReservabilitySnapshot,
    eligibility: EligibilitySnapshot,
    callerToken: ServiceToken,
  ): Promise<EligibilityEvaluation>;
}
```

Each port has an `Http*Client` (real, calls `/internal/v1` with a scoped Service_Token minted by this service) and a `Stub*Client` (in-memory, deterministic, used until PL-005/PL-006 ship and in every test that does not specifically exercise the HTTP boundary). None of these snapshots is persisted beyond the lifetime of the request that fetched it (`DO-005`): the reserve use case holds them in memory only for the duration of one transaction attempt.

### Reserve orchestration (the Reserve_Saga, forward path)

```ts
async function reserve(
  input: ReserveInput, // donationId, fulfillmentMode, idempotencyKey, callerUserId, callerOrgId
  ports: { donation: DonationServiceClient; organization: OrganizationServiceClient; matching: MatchingServiceClient },
  repo: ReservationRepository,
): Promise<ReservationView> {
  // 1. Idempotency check (outside any dependency call): replay or reject on hash mismatch.
  // 2. Fetch snapshots (steps run even on an idempotent "new key" path, never skipped for a fresh key).
  //    Any failure here -> UPSTREAM_UNAVAILABLE, nothing written (FR-005).
  // 3. Reservability check from the Donation snapshot (FR-007) and eligibility pre-check
  //    (organization verified + membership active, FR-013) before the mandatory-check call.
  // 4. eligibility/evaluate -> NOT_ELIGIBLE with reason code on any failed mandatory check (FR-006).
  // 5. BEGIN; insert reservation RESERVED; insert status_history "created"; insert idempotency
  //    record; insert audit_event; add outbox row DonationReserved; COMMIT.
  //    The partial unique index on (donationId) WHERE status IN ('RESERVED','ACCEPTED') is the
  //    final safeguard: a concurrent winner's commit makes this transaction's insert fail with a
  //    unique-violation, mapped to 409 DONATION_ALREADY_RESERVED (FR-002, FR-003).
}
```

The ordering in step 3 matters for `A-07`: an ineligible-organization response and a dependency-down response must both be distinguishable from "someone else already reserved it," but the organization-not-eligible check is cheap (already fetched) and runs before the Matching call so a known-ineligible caller never triggers an unnecessary third dependency call.

### Reserve saga sequence

```mermaid
sequenceDiagram
    participant NGO as NGO_Admin/Staff
    participant RS as Reservation_Service
    participant DON as Donation_Service
    participant ORG as Organization_Service
    participant MATCH as Matching_Service
    participant DB as PostgreSQL reservation

    NGO->>RS: POST /api/v1/reservations (Idempotency-Key, donationId, fulfillmentMode)
    RS->>RS: look up (userId, key)
    alt replay, same payload
        RS-->>NGO: original response, no new write
    else replay, different payload
        RS-->>NGO: 422 IDEMPOTENCY_KEY_REUSED
    else new key
        RS->>DON: GET reservability snapshot
        RS->>ORG: GET eligibility snapshot
        alt either call fails/unavailable
            RS-->>NGO: 503 UPSTREAM_UNAVAILABLE (nothing written)
        else both succeed
            RS->>RS: reservable? organization eligible? (cheap checks)
            alt not reservable or not eligible
                RS-->>NGO: 409 DONATION_NOT_RESERVABLE or 422 NOT_ELIGIBLE
            else proceed
                RS->>MATCH: POST eligibility/evaluate
                alt a mandatory check fails
                    RS-->>NGO: 422 NOT_ELIGIBLE {reasonCode}
                else all pass
                    RS->>DB: BEGIN
                    RS->>DB: INSERT reservation RESERVED, status_history, idempotency_record, audit_event
                    RS->>DB: INSERT outbox DonationReserved
                    RS->>DB: COMMIT (unique index enforces exclusivity)
                    alt unique violation (lost the race)
                        RS-->>NGO: 409 DONATION_ALREADY_RESERVED
                    else committed
                        RS-->>NGO: 201 reservation RESERVED
                    end
                end
            end
        end
    end
```

### Reserve saga compensation (consumed path)

```mermaid
sequenceDiagram
    participant DON as Donation_Service
    participant RS as Reservation_Service
    participant DB as PostgreSQL reservation

    DON->>RS: event ReservationRejectedByDonation {reservationId, reason}
    RS->>DB: BEGIN; SELECT inbox WHERE eventId
    alt already processed
        RS->>DB: ROLLBACK (no-op)
    else new event
        RS->>DB: INSERT inbox row
        RS->>DB: SELECT reservation FOR UPDATE
        alt status = RESERVED
            RS->>DB: UPDATE reservation SET status = REJECTED
            RS->>DB: INSERT status_history (actor system:donation-service, reason)
            RS->>DB: INSERT audit_event
            RS->>DB: COMMIT
        else status already changed (e.g. already CANCELLED)
            RS->>DB: COMMIT (inbox recorded, no reservation effect; stale-event case)
        end
    end
```

### Acceptance and donor approval

```ts
interface AcceptInput { reservationId: string; callerUserId: string; callerOrgId: string; }
interface DonorApprovalInput { reservationId: string; callerUserId: string; callerOrgId: string; approved: boolean; }

// accept(): only legal when fulfillmentMode === "DELIVERY_PARTNER" and status === "RESERVED" (FR-030, FR-034).
// recordDonorApproval(): only legal when fulfillmentMode === "NGO_SELF_PICKUP" and status === "RESERVED" (FR-031..FR-034).
//   approved=true  -> ACCEPTED, Consent_Record(purpose=PICKUP_ADDRESS_DISCLOSURE_APPROVAL), emits
//                     ReservationAccepted + PickupDetailsAuthorized (FR-032).
//   approved=false -> CANCELLED(reason=DONOR_APPROVAL_DENIED), emits ReservationCancelled (FR-033).
```

Both payloads for `PickupDetailsAuthorized` and `ReservationAccepted` are constructed from a fixed allowlist of fields (`reservationId`, `donationId`, `organizationId`, `fulfillmentMode`, `aggregateVersion`, `occurredAt`) rather than by copying an input object, which is the mechanism that makes `FR-035`/`PRV-001`/`EVT-006` structurally true rather than merely reviewed: there is no code path through which an address field could be added to the payload without changing this allowlist.

### Cancellation, expiry and no-show

```ts
// cancel(): legal from RESERVED or ACCEPTED, by the NGO or the donor side, to CANCELLED (FR-040..FR-044).
// Concurrency: the UPDATE carries a WHERE status IN ('RESERVED','ACCEPTED') clause; a losing
// concurrent cancel/accept/expire attempt affects zero rows and is mapped to 409 INVALID_STATE_TRANSITION,
// the same optimistic-locking pattern as the reserve-time unique index, applied to every later transition.

// Expire_Saga, run by the scheduler (FR-050..FR-053):
async function runExpirySweep(now: Date, policy: PolicyConfig): Promise<{ expired: number }> {
  // if policy.expiryPollIntervalMs is undefined -> this function is never invoked by the scheduler
  // loop in the first place (FR-051); /ready reports the scheduler dependency as "down" (optional).
  // Otherwise: SELECT id FROM reservation WHERE status IN ('RESERVED','ACCEPTED')
  //   AND collection_deadline < now FOR UPDATE SKIP LOCKED, batch by batch;
  //   for each row, UPDATE ... WHERE status IN (...) (same optimistic guard as cancel);
  //   zero rows affected means another process already transitioned it -> skip, not an error (FR-053).
}

// recordNoShow(): legal from ACCEPTED, to NO_SHOW, by any ACTIVE member of either organization
// on the reservation (A-06), only once the configured pickup window has elapsed (FR-060, FR-064).
// Creates a No_Show_Record { reservationId, reportedBy, reason, appealStatus: "PENDING" }.
// No other aggregate (membership, verification, capability) is touched (FR-061).

// submitNoShowAppeal(): legal only from the organization named on the No_Show_Record, within
// the configured appeal window, moving appealStatus PENDING -> APPEALED (FR-062, FR-064).
// resolveNoShowAppeal(): Platform_Admin only, APPEALED -> UPHELD | OVERTURNED; never touches
// reservation.status, which stays NO_SHOW either way (FR-063).
```

`SKIP LOCKED` lets concurrent scheduler ticks (or a scheduler restart racing its own previous tick) proceed without blocking on rows another worker is already expiring, which is what makes FR-052 and FR-053 hold together under a process restart, not just under a single-threaded test.

### Tenant and role resolution

```ts
interface ReservationTenantScope {
  readonly reservationId: string;
  readonly callerUserId: string;
  readonly actingAs: "NGO" | "DONOR" | "PLATFORM_ADMIN";
  readonly organizationId: string; // the NGO or donor organization the caller belongs to
}

/** Express middleware. Loads the reservation, calls Organization_Service's membership-check
 *  internal route for the caller against both the reservation's NGO org and its donation's
 *  donor org, and resolves which side (if any) the caller is on. 404s (not 403) on no match,
 *  so a caller cannot distinguish "not party to this reservation" from "does not exist" (SEC-004),
 *  mirroring PL-003's tenant-scope resolver. */
function resolveReservationScope(): RequestHandler;
```

Every reservation-owned repository method requires `ReservationTenantScope` or an explicit `Platform_Admin` bypass flag, with no method that fetches a reservation-owned row by identifier alone on a user-initiated path — the same rule PL-003 applies to organization-owned data (`SEC-003`).

### Idempotency

```ts
interface IdempotencyRecord {
  readonly key: string;
  readonly userId: string;
  readonly payloadHash: string; // SHA-256 of the normalized request body
  readonly responseStatus: number;
  readonly responseBody: unknown;
  readonly createdAt: Date;
}
```

Identical mechanism and guarantee to PL-003's (`POST /api/v1/organizations`): same `(userId, key, payloadHash)` replays the stored response with no new write; same `(userId, key)` with a different hash is `422 IDEMPOTENCY_KEY_REUSED`; the record is written in the same transaction as the reservation insert.

### Error handling building blocks

Reused from PL-000/PL-002/PL-003 without modification: `AppError`, `errorHandler`, `buildErrorEnvelope`, `badRequest`/`unauthorized`/`forbidden`/`notFound` helpers (`libs/backend/common/src/errors.ts`). New `AppError` factory functions added in this spec's `presentation/errors.ts` (PL-007-specific stable codes): `donationAlreadyReserved`, `donationNotReservable`, `notEligible`, `invalidStateTransition`, `policyNotConfigured`, `upstreamUnavailable`, `idempotencyKeyRequired`, `idempotencyKeyReused`.

## Data Models

### Prisma schema additions (schema `reservation`, delta over the PL-000 baseline)

```prisma
model Reservation {
  id                String   @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  donationId        String   @map("donation_id") @db.Uuid
  donorOrganizationId String @map("donor_organization_id") @db.Uuid
  ngoOrganizationId String   @map("ngo_organization_id") @db.Uuid
  fulfillmentMode   String   @map("fulfillment_mode") // NGO_SELF_PICKUP | DELIVERY_PARTNER
  status            String   // RESERVED | ACCEPTED | REJECTED | EXPIRED | CANCELLED | NO_SHOW
  collectionDeadline DateTime @map("collection_deadline") @db.Timestamptz(3)
  donationAggregateVersion Int @map("donation_aggregate_version")
  version           Int      @default(1) // this aggregate's own version, carried as aggregateVersion in events
  createdBy         String   @map("created_by")
  createdAt         DateTime @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt         DateTime @updatedAt @map("updated_at") @db.Timestamptz(3)

  statusHistory     StatusHistory[]
  noShowRecord      NoShowRecord?
  consentRecords     ConsentRecord[]

  // Partial unique index declared in raw SQL in the migration (Prisma DSL cannot express a
  // WHERE clause on a unique constraint portably): CREATE UNIQUE INDEX ... ON reservation(donation_id)
  // WHERE status IN ('RESERVED', 'ACCEPTED'). This is ADR-0006 section 1's final safeguard.
  @@index([donationId])
  @@index([ngoOrganizationId])
  @@index([donorOrganizationId])
  @@index([status, collectionDeadline])
  @@map("reservation")
}

/// Append-only. organization_rt-equivalent role (reservation_rt) has INSERT/SELECT only.
model StatusHistory {
  id            String   @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  reservationId String   @map("reservation_id") @db.Uuid
  fromStatus    String?  @map("from_status")
  toStatus      String   @map("to_status")
  actor         String   // userId, or "system:donation-service" / "system:reservation-scheduler"
  reason        String?
  occurredAt    DateTime @default(now()) @map("occurred_at") @db.Timestamptz(3)

  reservation   Reservation @relation(fields: [reservationId], references: [id])

  @@index([reservationId, occurredAt])
  @@map("status_history")
}

/// One row per reservation at most (a reservation that is never ACCEPTED/past-pickup has none).
model NoShowRecord {
  id             String   @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  reservationId  String   @unique @map("reservation_id") @db.Uuid
  reportedBy     String   @map("reported_by")
  reason         String
  appealStatus   String   @default("PENDING") @map("appeal_status") // PENDING|APPEALED|UPHELD|OVERTURNED
  appealStatement String? @map("appeal_statement")
  appealedAt     DateTime? @map("appealed_at") @db.Timestamptz(3)
  resolvedBy     String?  @map("resolved_by")
  resolvedAt     DateTime? @map("resolved_at") @db.Timestamptz(3)
  createdAt      DateTime @default(now()) @map("created_at") @db.Timestamptz(3)

  reservation    Reservation @relation(fields: [reservationId], references: [id])

  @@map("no_show_record")
}

/// Append-only. Donor_Approval consent only (PRV-002); distinct from Fulfillment's own grant records.
model ConsentRecord {
  id             String   @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  reservationId  String   @map("reservation_id") @db.Uuid
  userId         String   @map("user_id")
  purpose        String   // PICKUP_ADDRESS_DISCLOSURE_APPROVAL
  policyVersion  String   @map("policy_version")
  occurredAt     DateTime @default(now()) @map("occurred_at") @db.Timestamptz(3)

  reservation    Reservation @relation(fields: [reservationId], references: [id])

  @@map("consent_record")
}

/// Idempotent write support for state-changing POSTs (reserve, accept, donor-approval, cancel, no-show, appeal).
model IdempotencyRecord {
  key            String
  userId         String   @map("user_id")
  payloadHash    String   @map("payload_hash")
  responseStatus Int      @map("response_status")
  responseBody   Json     @map("response_body")
  createdAt      DateTime @default(now()) @map("created_at") @db.Timestamptz(3)

  @@id([key, userId])
  @@map("idempotency_record")
}

/// Tracks the last applied donation aggregateVersion per donation, for stale-event discards (FR-023, FR-081).
model DonationProjectionCheckpoint {
  donationId      String @id @map("donation_id") @db.Uuid
  aggregateVersion Int   @map("aggregate_version")
  updatedAt       DateTime @updatedAt @map("updated_at") @db.Timestamptz(3)

  @@map("donation_projection_checkpoint")
}
```

`Outbox`, `Inbox` and `AuditEvent` are the existing PL-000 baseline models and are not redefined here. Database roles stay `reservation_rt` (DML on schema `reservation`, no DDL; `SELECT`/`INSERT` only on `audit_event`, `status_history`, `consent_record` and `no_show_record`'s append-only fields per `SEC-008`) and `reservation_mig` (DDL on schema `reservation` only). `database/reservation/bootstrap.sql` needs the same per-table privilege trim already applied to `audit_event` in PL-000, extended to `status_history` and `consent_record`; `no_show_record` is mutable (appeal fields update in place) so it keeps ordinary `reservation_rt` UPDATE rights, which is a deliberate asymmetry: the record of *that a no-show happened* is append-only in spirit (never deleted, status/reason never rewritten after creation) but its *appeal sub-state* is a small, intentionally mutable workflow.

### Policy configuration (fails closed when unset)

```ts
interface ReservationPolicyConfig {
  readonly deadlineGraceMinutes?: number;           // OD-01
  readonly expiryPollIntervalMs?: number;            // OD-02
  readonly pickupWindowMinutes?: number;             // OD-03
  readonly noShowAppealWindowHours?: number;         // OD-03
  readonly listDefaultLimit: number;                 // engineering default allowed (A-08)
  readonly listMaxLimit: number;                     // engineering default allowed (A-08)
}
```

Every field except the two list-pagination bounds is optional with no default anywhere in code; a missing field is a real, representable state (`POLICY_NOT_CONFIGURED`), identical in spirit to PL-003's policy port.

### Event payloads (schema `libs/contracts/events/<EventType>.v1.schema.json`)

| Event | Key payload fields (no private data) |
|---|---|
| `DonationReserved` | `reservationId`, `donationId`, `ngoOrganizationId`, `fulfillmentMode`, `aggregateVersion`, `occurredAt` |
| `ReservationAccepted` | `reservationId`, `donationId`, `ngoOrganizationId`, `donorOrganizationId`, `fulfillmentMode`, `aggregateVersion` |
| `ReservationExpired` | `reservationId`, `donationId`, `ngoOrganizationId`, `priorStatus`, `aggregateVersion` |
| `ReservationCancelled` | `reservationId`, `donationId`, `ngoOrganizationId`, `donorOrganizationId`, `cancelledBy` (`"NGO"` \| `"DONOR"` \| `"SYSTEM"`), `noShow` (boolean), `aggregateVersion` |
| `PickupDetailsAuthorized` | `reservationId`, `donationId`, `ngoOrganizationId`, `consentPolicyVersion`, `aggregateVersion` |
| `AuditEventRecorded` | `actor`, `action`, `resource`, `outcome`, `correlationId` (no private data) |

`reason`, `appealStatement`, any address field, and any contact field never appear in any payload (`EVT-006`), enforced in tests by running `libs/contracts/src/private-data-guard.ts`'s `findPrivateData` over every emitted payload fixture, identical in method to PL-003's `Property 17`.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Reservation creation is transactional and exactly-once per key

For any valid reserve payload (donation, Fulfillment_Mode, Idempotency_Key) whose snapshots and eligibility evaluation all pass, submitting it any number of times with the same `(userId, key)` SHALL create exactly one Reservation in status `RESERVED`, one Status_History row, one Audit_Event and one `DonationReserved` Outbox row, and SHALL return the same response body every time; submitting the same `(userId, key)` with a different payload SHALL be rejected with `IDEMPOTENCY_KEY_REUSED` and SHALL create nothing.
**Validates: Requirements FR-001, FR-008, FR-009, FR-010, FR-012, AC-001, AC-003, AC-004**

### Property 2: At most one active reservation per donation under concurrency

For any donation and any number of reserve requests submitted concurrently against it, exactly one SHALL commit in status `RESERVED` and every other SHALL be rejected with `409 DONATION_ALREADY_RESERVED`, and the database SHALL contain at most one Reservation for that donation whose status is in `{RESERVED, ACCEPTED}` at any time thereafter.
**Validates: Requirements FR-002, FR-003, AC-002**

### Property 3: Reservation claims the whole quantity

For any reserve payload that includes an explicit quantity field, regardless of its value, the Reservation_Service SHALL reject it with `VALIDATION_FAILED` and SHALL create no Reservation.
**Validates: Requirements FR-004**

### Property 4: Reserve fails closed on any dependency outage

For any reserve attempt in which Donation_Service, Organization_Service or Matching_Service is unavailable, times out, or errors, regardless of which one, the Reservation_Service SHALL create no Reservation, no Outbox row and no Audit_Event, and SHALL respond `503 UPSTREAM_UNAVAILABLE` naming the failed dependency; a retry with the same Idempotency_Key after the dependency recovers SHALL succeed.
**Validates: Requirements FR-005, AC-005**

### Property 5: Ineligibility blocks reservation with the correct reason code

For any reserve attempt whose Eligibility_Snapshot shows the organization not `VERIFIED` or the caller's membership not `ACTIVE`, or whose Eligibility_Evaluation reports any one of the six mandatory checks as failed, the Reservation_Service SHALL create no Reservation and SHALL respond `422 NOT_ELIGIBLE` with the matching reason code (`ORGANIZATION_NOT_ELIGIBLE` for the former, the specific check's code for the latter).
**Validates: Requirements FR-006, FR-013, AC-006**

### Property 6: Non-reservable donation status blocks reservation

For any Reservability_Snapshot whose status is not reservable (anything other than `PUBLISHED` with no existing Active_Reservation), a reserve attempt against it SHALL be rejected with `409 DONATION_NOT_RESERVABLE` and SHALL create no Reservation.
**Validates: Requirements FR-007**

### Property 7: Invalid Fulfillment_Mode is always rejected

For any value supplied as Fulfillment_Mode that is not exactly `NGO_SELF_PICKUP` or `DELIVERY_PARTNER` (including absent), the reserve attempt SHALL be rejected with `VALIDATION_FAILED` and SHALL create no Reservation.
**Validates: Requirements FR-011**

### Property 8: Reservation status transitions are exactly the declared lifecycle table

For any `(currentStatus, action)` pair, the resulting status SHALL equal the Lifecycle table's declared outcome when that pair is listed there, respecting Fulfillment_Mode where the table distinguishes it, and SHALL be rejected with `409 INVALID_STATE_TRANSITION` for every pair not listed there, with no exception.
**Validates: Requirements FR-030, FR-031, FR-034, FR-040, FR-041, FR-042, FR-050, FR-060, AC-007, AC-008, AC-012, AC-018**

### Property 9: Donor approval grants or denies deterministically, with consent and no address

For any `RESERVED` reservation with Fulfillment_Mode `NGO_SELF_PICKUP`, recording Donor_Approval as granted SHALL transition it to `ACCEPTED`, write exactly one Consent_Record of purpose `PICKUP_ADDRESS_DISCLOSURE_APPROVAL`, and emit `ReservationAccepted` and `PickupDetailsAuthorized`, neither containing any address or contact field; recording it as denied SHALL transition the reservation to `CANCELLED` with reason `DONOR_APPROVAL_DENIED` and emit `ReservationCancelled`, with no Consent_Record written.
**Validates: Requirements FR-032, FR-033, FR-035, PRV-002, AC-009, AC-010**

### Property 10: Compensation applies only to a still-RESERVED reservation

For any Reservation and any `ReservationRejectedByDonation` event referencing it, consuming the event SHALL transition the Reservation to `REJECTED` with actor `system:donation-service` if and only if its status was `RESERVED` at the time of consumption, and SHALL leave the Reservation's status unchanged if it was already in any other status.
**Validates: Requirements FR-021, AC-011**

### Property 11: Consumed events are idempotent through the inbox

For any consumed event (`ReservationRejectedByDonation`, `DonationUpdated`, `DonationCancelled`, `DonationExpired`), applying it twice with the same `eventId` SHALL produce the same end state as applying it once, with no second Status_History row, no second emitted event and no second Audit_Event.
**Validates: Requirements FR-022, EVT-004**

### Property 12: Stale projection events have no effect

For any donation and any two consumed events for it carrying aggregate versions v1 and v2 with v1 < v2, if v2 is applied before v1, then applying v1 afterward SHALL have no effect on the stored projection state or on any Reservation's status.
**Validates: Requirements FR-023, FR-080, FR-081**

### Property 13: Every release carries an actor and a reason

For any Status_History row recording a transition into `CANCELLED`, `EXPIRED`, `REJECTED` or `NO_SHOW`, the row SHALL have a non-null `actor` and a non-null `reason`, with no exception, including transitions produced by the scheduled expiry process.
**Validates: Requirements FR-043**

### Property 14: Concurrent cancellations resolve to exactly one transition

For any Reservation in status `RESERVED` or `ACCEPTED` and any number of cancellation requests submitted concurrently against it, exactly one SHALL commit a transition to `CANCELLED` and every other SHALL be rejected with `409 INVALID_STATE_TRANSITION`.
**Validates: Requirements FR-044, AC-013**

### Property 15: Expiry sweep acts only on past-deadline reservations, independently per donation

For any set of Reservations in status `RESERVED` or `ACCEPTED` with a mix of passed and not-yet-passed deadlines, running the expiry sweep SHALL transition exactly those whose deadline has passed to `EXPIRED`, SHALL leave every other Reservation's status unchanged, and the outcome for any one Reservation SHALL NOT depend on the presence or order of any other Reservation in the batch.
**Validates: Requirements FR-050, FR-052, AC-014**

### Property 16: Expiry sweep is idempotent

For any set of Reservations, running the expiry sweep twice in immediate succession SHALL produce the same resulting statuses as running it once, with no duplicate `ReservationExpired` event and no duplicate Status_History row for any Reservation.
**Validates: Requirements FR-053, AC-014**

### Property 17: No-show recording creates a fact with no side effect on other aggregates

For any `ACCEPTED` Reservation whose configured pickup window has elapsed without confirmed pickup, recording a no-show SHALL transition it to `NO_SHOW`, create exactly one No_Show_Record with appeal state `PENDING`, and SHALL leave every other aggregate (membership, verification status, capability set) for the reporting and reported organizations unchanged.
**Validates: Requirements FR-060, FR-061, AC-015**

### Property 18: No-show appeal resolution never changes the reservation's terminal status

For any No_Show_Record in appeal state `APPEALED`, resolving it as `UPHELD` or `OVERTURNED` SHALL update only the appeal state and decision fields, and the owning Reservation's status SHALL remain `NO_SHOW` regardless of the resolution.
**Validates: Requirements FR-062, FR-063, AC-016**

### Property 19: Policy-dependent operations fail closed when unconfigured

For any operation whose behavior depends on a policy value (deadline grace period, expiry poll interval, pickup window, no-show appeal window), when that value is absent from configuration, the operation SHALL respond `503 POLICY_NOT_CONFIGURED` and SHALL make no partial write, and the expiry scheduler SHALL NOT run at all while its interval is unset.
**Validates: Requirements FR-051, FR-064, AC-019**

### Property 20: Reservation reads are scoped to the caller's own side of the reservation

For any set of Reservations spanning multiple NGO and donor organizations, and any authenticated caller who is not a Platform_Admin, a list or read request SHALL return only Reservations where the caller's organization is the reserving NGO or the donating organization, and a request referencing a Reservation on neither side SHALL respond `404 NOT_FOUND` and write a `DENIED` Audit_Event; a Platform_Admin's request SHALL return the Reservation or Reservations regardless of organization.
**Validates: Requirements FR-070, FR-071, FR-072, SEC-003, SEC-004, AC-017**

### Property 21: Status history is complete and chronologically ordered

For any Reservation and any sequence of lifecycle transitions legally applied to it, a Status_History read by an authorized caller SHALL return every transition in chronological order, each with actor, from-status, to-status, reason and timestamp, with no gap and no out-of-order entry.
**Validates: Requirements FR-073**

### Property 22: No private data ever appears outside an authorized shape

For any response body, event payload, log line or Audit_Event metadata produced by any operation in the test suite, running the private-data guard over it SHALL find no exact address, no phone value, no email value and no forbidden key name.
**Validates: Requirements PRV-001, PRV-003, EVT-006, NFR-004, AC-020**

### Property 23: Internal API requires a valid, correctly scoped service token

For any Internal_API request, it SHALL succeed only when it carries a Service_Token whose audience matches this service and whose scopes include every scope the endpoint requires; a request carrying only a user token, a wrong-audience token, a missing-scope token or an expired token SHALL be rejected with the status/code pair of FS-015/FS-016, and no such rejected request SHALL return any reservation snapshot data.
**Validates: Requirements SEC-005, SEC-006**

### Property 24: Outbox events are transactional with the state change

For any state-changing operation defined in this spec, when the database transaction commits, the Outbox SHALL contain exactly the events that operation defines, each carrying the `correlationId` of the originating request or consumed event and the Reservation's resulting `aggregateVersion`; when the transaction rolls back, the Outbox SHALL contain none of them.
**Validates: Requirements EVT-001, EVT-002, EVT-007, NFR-011**

### Reflection on property coverage

Several per-action transition properties from the prework (FR-034's "accept/approval on non-RESERVED rejected," FR-042's "cancel on terminal status rejected," and the implicit "expire only from RESERVED/ACCEPTED") collapsed into Property 8, since each is a special case of "the resulting status equals the lifecycle table's declared outcome, and every undeclared pair is rejected" — a model that satisfies Property 8 for the whole table satisfies every narrower per-action claim automatically. FR-032's "no address in the emitted events" half folded into Property 22 rather than staying inside Property 9, because the "no private data anywhere" guarantee is a single cross-cutting invariant checked the same way (the private-data guard) regardless of which action produced the payload, and keeping it as one property avoids re-deriving the same check eight different times across every action. FR-020 ("Donation applies reserved availability on its own side") is Donation_Service's behavior, not Reservation's, and is not restated as a Reservation property; this spec's obligation there is fully covered by Property 1's "emits `DonationReserved` exactly once." FR-045 ("Reservation never writes donation data directly") and SEC-008/SEC-010-equivalent append-only enforcement are architectural/database-role constraints rather than input-varying behaviors, so they appear in Testing Strategy as a boundary-lint check and an integration test respectively, not as properties, consistent with how PL-003 treated the equivalent `SEC-009`. FR-074 (pagination convention) is contract conformance to a fixed shared shape already specified in `docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md` section 18, tested as a contract test with fixed example pages rather than a bespoke property, again consistent with PL-003's treatment. FR-051's "scheduler reports degraded when unset" is a single fixed configuration scenario, covered inside Property 19 as one of its assertions rather than as its own property, since it is the same "fails closed when unconfigured" family as the other three policy values.

## Error Handling

### Failure modes

| Failure | Behavior |
|---|---|
| Missing/invalid/wrong-role/expired user token | `UNAUTHENTICATED` (401) or `TOKEN_EXPIRED` (401) (FS-001, FS-002) |
| Account disabled or organization ineligible | `FORBIDDEN` (403) before any transition logic (FS-003) |
| Caller role insufficient for the action | `FORBIDDEN` (403) (FS-004) |
| Reservation belongs to neither of the caller's organizations | `NOT_FOUND` (404), Audit_Event `DENIED` written (FS-005, Property 20) |
| Invalid request body/query | `VALIDATION_FAILED` (400) with field-level `details.issues` (FS-006) |
| Missing or reused Idempotency-Key | `IDEMPOTENCY_KEY_REQUIRED` (400) / `IDEMPOTENCY_KEY_REUSED` (422) (FS-007, FS-008, Property 1) |
| Donation already carries an Active_Reservation | `DONATION_ALREADY_RESERVED` (409) (FS-009, Property 2) |
| Donation not in a reservable state | `DONATION_NOT_RESERVABLE` (409) (FS-010, Property 6) |
| A mandatory eligibility check fails | `NOT_ELIGIBLE` (422) with `details.reasonCode` (FS-011, Property 5) |
| Illegal status transition or lost transition race | `INVALID_STATE_TRANSITION` (409) (FS-012, Properties 8, 14) |
| Policy value unset | `POLICY_NOT_CONFIGURED` (503), no partial write (FS-013, Property 19) |
| Donation/Organization/Matching unavailable at reserve time | `UPSTREAM_UNAVAILABLE` (503) (FS-014, Property 4) |
| Internal call missing/mis-scoped service token | `FORBIDDEN` (403) (FS-015, Property 23) |
| Internal call expired/malformed service token | `UNAUTHENTICATED` (401) (FS-016, Property 23) |
| RabbitMQ unavailable | Write still commits; Outbox rows stay unpublished; `/ready` reports `degraded` (FS-017) |
| Expiry scheduler disabled (interval unset) | `/ready` reports the scheduler as a degraded optional dependency, no exception thrown (FS-018, Property 19) |
| Database unavailable | `UPSTREAM_UNAVAILABLE` (503) (FS-019) |

### Risks

- **Three synchronous outbound calls on the hot path.** Every reserve request depends on Donation_Service, Organization_Service and Matching_Service being up. This is the deliberate fail-closed design of ADR-0006, not an oversight, but it means Reservation's own availability is bounded by the least-available of three other services. Mitigated only by making each call fast, timeout-bounded, and by ensuring the failure response (`UPSTREAM_UNAVAILABLE` plus a safe-to-retry idempotency key) gives the client a clear, correct recovery path.
- **PL-005 (Donation) and PL-006 (Matching) do not exist yet.** This spec's reserve flow is implemented and tested entirely against `Stub*Client` doubles until those specs ship their real `/internal/v1` routes. The contract (request/response shape) defined in this design is a proposal that both of those specs must honor or raise as a cross-spec change request; a shape mismatch discovered later is not a silent patch here.
- **Optimistic locking via `WHERE status IN (...)` on every transition, not just reserve.** Every mutating UPDATE (accept, donor-approval, cancel, expire, no-show) is written with a status-guard `WHERE` clause and checks the affected-row count, the same pattern as the reserve-time unique index but implemented as an ordinary optimistic check rather than a database constraint, because the lifecycle table has more than one legal predecessor state for some actions (cancel from `RESERVED` or `ACCEPTED`) and a single partial unique index cannot express "exactly one of several legal prior states." This must be verified by the concurrency test suite, not assumed from the code's intent.
- **`SKIP LOCKED` for the expiry sweep assumes a PostgreSQL row-locking semantics that must be verified against the real PostGIS container**, not just an in-memory repository double, before the idempotent-rerun guarantee (Property 16) is trusted in a multi-instance deployment.
- **The membership-check call inside `resolveReservationScope` adds a fourth synchronous Organization_Service dependency, this time on every read, not just on reserve.** This is intentional (tenant isolation must be re-checked per request, `SEC-003`), but it means a read-heavy caller (polling a reservation's status) also depends synchronously on Organization_Service's availability; this is flagged for the Product Owner to weigh against a short-TTL cache if read volume becomes a problem (not decided here, no cache is built in PL-007).

## Testing Strategy

### Unit tests (domain layer, no I/O)

- `nextReservationStatus`: every `(status, action, fulfillmentMode)` combination in and out of the Lifecycle table, including every illegal pair and both Fulfillment_Mode branches of `accept`/`donorApprove`.
- `nextAppealStatus`: every transition in and out of its declared table.
- `eligibilityReasonCode`: every one of the six mandatory-check failure codes maps correctly, plus the `ORGANIZATION_NOT_ELIGIBLE` pre-check code.
- Idempotency payload-hash comparison: identical payload, semantically-identical-but-differently-ordered JSON, and a changed field.

### Integration tests (real PostgreSQL/PostGIS container, per `testing.md`)

- Partial unique index: two concurrent inserts of a `RESERVED`/`ACCEPTED` reservation for the same `donationId`; exactly one succeeds (Property 2, the mandatory `testing.md` concurrency pattern).
- Optimistic `WHERE status IN (...)` guard on accept, donor-approval, cancel, expire and no-show: two concurrent updates against the same reservation; exactly one affects a row (Property 14).
- `SKIP LOCKED` expiry sweep under two concurrent scheduler ticks against an overlapping reservation set (Property 15, Property 16).
- `reservation_rt` cannot run DDL; cannot read another service's schema; cannot UPDATE/DELETE `audit_event`, `status_history`, `consent_record`. `reservation_mig` cannot read another service's schema.
- Outbox/inbox: event written in the same transaction, rolled-back transaction leaves no event row; a replayed consumed `eventId` produces no second effect (Property 11, Property 24).
- FR-045's "Reservation never writes donation data directly": a boundary-lint test scanning `infrastructure/prisma/*.repository.ts` for any query against a table outside schema `reservation`, mirroring PL-003's equivalent lint-level contract test.

### Contract tests

- Runtime responses of every route in `openapi.yaml` validate against the OpenAPI schemas (`API-005`).
- Every emitted event payload validates against its `libs/contracts/events/<EventType>.v1.schema.json` and passes `findPrivateData` with zero findings (Property 22).
- The `Stub*Client` fixtures for Donation, Organization and Matching are the contract this spec proposes; a shape mismatch against PL-005's or PL-006's eventual real implementation is raised as a cross-spec change request, not silently absorbed here.
- Cursor pagination response shape (`{ items, nextCursor }`) against fixed example pages, per integration-contract section 18.

### Concurrency tests (`testing.md`: "two simultaneous reservations for one donation, only one succeeds")

- Two simultaneous reserve requests for the same donation (Property 2) — the headline mandatory test for this spec.
- Two simultaneous cancellation requests for the same reservation (Property 14).
- Two concurrent expiry-sweep ticks over an overlapping reservation set (Property 16).

### Privacy tests (mandatory, per `testing.md`)

- No exact pickup address, exact organization address, or private contact field appears in any Reservation_Service response, event, log line or audit metadata (Property 22).
- Cancelled or compensation-rejected reservations expose nothing beyond their status and reason to a non-party caller.
- Donor_Approval's Consent_Record exists for every granted approval, and no Consent_Record is written for a denial.
- Disclosure-adjacent event (`PickupDetailsAuthorized`) carries no address field; this is Reservation's half of ADR-0002's handoff to Fulfillment, verified here even though Fulfillment's own grant and disclosure behavior is out of scope.

### Lifecycle tests (mandatory, per `testing.md`)

- Invalid actor/state/deadline transitions fail with stable errors (Property 8).
- Replayed reserve, accept, donor-approval, cancel and no-show requests create no duplicate reservations, status-history rows or events (Property 1, Property 11).
- `ReservationRejectedByDonation` alone does not complete or otherwise advance a reservation beyond `REJECTED` (Property 10).

### Property-based tests

Each Correctness Property above is implemented as a single property-based test using `fast-check` (an existing workspace dependency, consistent with the PL-003 precedent and with `testing.md`'s "property-based: score range, eligibility, lifecycle invariants"). Minimum 100 iterations per test. Each test is tagged:

```
// Feature: pl-007-reservation-management, Property 8: Reservation status transitions are exactly the declared lifecycle table
```

Generators: random `(status, action, fulfillmentMode)` triples over the finite enums (Property 8); random snapshot/evaluation fixtures with a controllable failing-check field (Properties 4, 5, 6, 7); random `(userId, key, payload)` triples including a deliberately mutated payload for the reuse branch (Property 1); random sets of reservations with mixed deadlines for the scheduler (Properties 15, 16); random JSON payload shapes for the private-data scan (Property 22); random service-token audience/scope combinations (Property 23). None of these calls a real database, a real downstream service or a real network; domain-layer properties run against pure functions, and application-layer properties run against in-memory repository and `Stub*Client` test doubles, keeping them fast and deterministic. The two mandatory concurrency properties (2, 14) additionally get a real-database integration test, because a pure in-memory double cannot exercise an actual unique-index or row-lock race; the property-based version of those two properties runs against the in-memory double to check the *application-level* retry/error-mapping logic, while the real-database integration test checks the *database-level* exclusivity guarantee ADR-0006 relies on as the final safeguard.

### Dual testing approach

Unit tests cover one example per boundary (a specific illegal transition, a specific unset policy value) and the non-concurrent happy path; property tests cover the full input space of each universally-quantified behavior (every status/action/mode triple, every failing-check code, arbitrary payload mutations). Concurrency, privacy and lifecycle tests are a distinct, mandatory layer per `testing.md` and are not folded into the property-test count, since they assert about the system under a specific racing, privacy-boundary or replay condition rather than about a pure function's input/output relationship.

## Deployment considerations

No new deployable is introduced; `apps/services/reservation-service` already has a `Dockerfile`, `project.json` and is already a member of `docker-compose.yml`'s service set from PL-000. PL-007 adds: the `db:migrate` target runs the new baseline-delta migration through `reservation_mig`; new environment variables (policy values, downstream service base URLs, service-token signing material) are added to `.env.example` as placeholders only, with no value and no default for any policy field; the expiry scheduler runs inside the existing service process (no separate worker deployable in Phase 1, consistent with "avoid more infrastructure than the defined domains" in `tech.md`); no change to the Dockerfile, no new deployable, no cloud resource provisioned by this spec.

## Service boundaries and database ownership

| Concern | Owner | Boundary rule |
|---|---|---|
| Reservation, status history, no-show records, Donor_Approval consent, idempotency, outbox, inbox, audit | Reservation_Service, schema `reservation` | Single writer (DO-001). Other services read only through `/internal/v1` or events (DO-004). |
| Donation listing status, pickup location, quantity | Donation_Service | Read via Reservability_Snapshot only; never persisted here beyond request lifetime (DO-003, DO-005). |
| Organization verification, membership, capabilities, service areas | Organization_Service | Read via Eligibility_Snapshot and membership check only; never persisted here beyond request lifetime (DO-003, DO-005). |
| Eligibility decision | Matching_Service | Reservation supplies snapshots as inputs and trusts the pure function's output only for the current request; it is never cached as a standing decision (DO-003). |
| Fulfillment mode execution, `LocationAccessGrant`, exact-address disclosure | Fulfillment_Service | Reservation stores only the `Fulfillment_Mode` enum value and emits the events Fulfillment consumes; it never reads or writes Fulfillment's schema (DO-003). |

Database facts that PL-007 relies on and must not change:

- Schema `reservation`, runtime role `reservation_rt` (DML, no DDL), migration role `reservation_mig` (DDL on its own schema). The PL-000 baseline migration already created `outbox`, `inbox` and `audit_event`. PL-007 extends the same append-only-privilege-trim mechanism to `status_history` and `consent_record`. Bootstrap SQL stays in `database/reservation/`. Prisma migrations stay in `apps/services/reservation-service/prisma/`.
- The partial unique index on `(donation_id) WHERE status IN ('RESERVED', 'ACCEPTED')` is raw SQL in the migration, not Prisma DSL, and is tested against the real PostGIS container, not assumed from the schema file (`tech.md`).
- Identifiers referring to donations, organizations and users are opaque UUID text with no foreign key to any other schema.

## API contracts

The authoritative route inventory is in `requirements.md` (section "API requirements"). It is the single list. This section records the contract rules the OpenAPI file must encode.

- **Base paths.** Public `/api/v1/reservations/**` (the only prefix the Gateway routes to this service for reservation actions, PL-000 design REST ownership table). Internal `/internal/v1/**`, never routed by the Gateway.
- **Headers.** Request: `Authorization: Bearer`, `x-correlation-id` (generated when absent), `Idempotency-Key` (required on `POST /api/v1/reservations`, accepted on other state-changing POSTs), `Accept-Language` (passed through). Response: `x-correlation-id` always. `Cache-Control: no-store` on every response carrying a free-text reason, a No_Show_Record or an appeal statement (`PRV-004`).
- **Concurrency.** No `expectedVersion` body field for reservation transitions (unlike PL-003's profile updates): the status-guard `WHERE` clause and the error mapping to `INVALID_STATE_TRANSITION` serve the same purpose without requiring the client to track a version number, because every transition here is a specific named action (`accept`, `cancel`) rather than an arbitrary field patch.
- **Pagination.** Cursor pagination with opaque `cursor` and `limit`, following section 18 of `docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md`. Defaults come from `listDefaultLimit` and `listMaxLimit`.
- **Errors.** One Safe_Error_Envelope with the stable codes of FS-001 to FS-019. Validation details list field paths and rule names, never submitted values.
- **Response shapes.** `ReservationView` (status, fulfillmentMode, donationId, organizationIds, deadlines, version — no address field exists in this shape because none is stored). `StatusHistoryEntryView`. `NoShowRecordView`. Zod response schemas are the source for the OpenAPI components, so documentation and runtime cannot drift (`API-005`).
- **Internal contract.** `Reservability_Snapshot` (consumed, proposed by this spec for PL-005 to implement), `Eligibility_Snapshot` and membership-check response (consumed, PL-003's existing implementation), `Eligibility_Evaluation` (consumed, proposed by this spec for PL-006 to implement), `GET /internal/v1/reservations/{donationId}/active` (served, this spec's own reservation snapshot for Donation, Matching and Fulfillment to consume).
- **Versioning.** New optional fields are additive within `v1`. Removing or renaming a field requires `v2` and a Product Owner decision.

## Event contracts

Producer: `reservation-service`. Exchange and routing follow ADR-0007 (Proposed) and the PL-000 design. Each event uses the PL-000 envelope (`EVT-001`) and a JSON Schema at `libs/contracts/events/<EventType>.v1.schema.json`. Payload fields are listed under "Event payloads" in Data Models.

| Event | Emitted by | Known or likely consumers | Consumer behavior required |
|---|---|---|---|
| `DonationReserved` | reserve use case | Donation, Matching, Impact, Notification | Donation applies reserved availability only after consuming this; others update projections by `aggregateVersion`. |
| `ReservationAccepted` | accept, donor-approval use cases | Fulfillment, Notification | Fulfillment creates its task only after this; never before. |
| `PickupDetailsAuthorized` | donor-approval use case | Fulfillment, Notification | Fulfillment creates its `LocationAccessGrant` only after this (ADR-0002 step 3); no address travels in the event itself. |
| `ReservationExpired` | expire-saga | Donation, Matching, Fulfillment, Notification | Donation makes the donation reservable again only after consuming this. |
| `ReservationCancelled` | cancel, donor-denial, no-show use cases | Donation, Matching, Fulfillment, Notification | Same as above; `noShow` flag lets Fulfillment distinguish an ordinary release from a missed-pickup release. |
| `AuditEventRecorded` | every audit write | Consolidated audit read model (host open, PL-003 OD-16) | Idempotent through the inbox. |

Rules: payloads carry no private data (`EVT-006`, enforced by `findPrivateData` in contract tests, Property 22); the Outbox row is written in the state-change transaction (Property 24); the relay publishes at-least-once, so consumers deduplicate on `eventId`; `correlationId` travels in the envelope and the AMQP header; poison messages go to the dead-letter queue configured in PL-000. The new stable error codes of this spec are contract additions that need Product Owner acceptance (OD-10).
