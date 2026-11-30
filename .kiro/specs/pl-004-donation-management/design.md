# PL-004 Design

Status: Proposed, waiting for Product Owner approval of `requirements.md`, this file and `tasks.md`, and specifically of the open decisions OD-01 through OD-24 in `requirements.md`. Depends on PL-000 (`apps/services/donation-service` skeleton, `libs/backend/common`, `libs/contracts`, baseline migration), PL-002 (`AuthProvider`/user-token middleware, `JwtServiceIdentityVerifier`, route policy, rate-limit classes, forwarding of `X-Active-Organization-Id`) and PL-003 (membership check, membership snapshot, organization events). PL-002 and PL-003 are themselves Proposed/partially implemented; tasks that need them are marked blocked in `tasks.md`. Items marked (proposal) are not yet Product Owner decisions.

## Overview

PL-004 turns the `donation-service` skeleton into the authoritative source of donation listing data for PantryLoop. It is the service every donor client calls to create and manage listings, the service NGO clients read through for listing detail, and the service Reservation, Matching, Fulfillment and Impact call, through `/internal/v1`, to find out whether a donation can be reserved, what it declares, and where it is (publicly).

Three design decisions carry the rest of this document:

1. **Listing_Status and Availability_Status are separate fields, and a Hold is a third, independent concept.** `architecture.md` assigns listing status to Donation and reservation status to Reservation. A donation can be `PUBLISHED` and `RESERVED` at once; it can also be `PUBLISHED`, `AVAILABLE` and still not Reservable because of an active Hold. Collapsing these into one enum would make "reserved but suspended" or "paused for a food-safety concern while still technically published" unrepresentable.
2. **The Donation_Service is the sole decider of "can this be reserved right now," computed fresh from its own authoritative row on every Internal_API call.** Reservation never infers reservability from a stale projection (`architecture.md`, "Reservation-time validation uses authoritative data, not Matching's projection"). This makes `GET /internal/v1/donations/{id}/reservability` the single most important contract in this spec.
3. **Every policy-dependent behavior fails closed, not with an invented default.** Where PL-004 needs a value nobody has set (category/unit/condition catalogs, coordinate precision, declaration policy version, image policy, signed-URL TTL), the dependent write or read returns `503 POLICY_NOT_CONFIGURED` instead of silently applying a guessed number (`business-rules.md`, "Not decided yet").

## Architecture

### Position in the system

```mermaid
flowchart LR
    subgraph Clients
        Web[Angular PWA / Capacitor / Electron]
    end
    subgraph GW[API Gateway - PL-002]
        AUTHN[AuthN/AuthZ]
    end
    subgraph DONSVC[Donation Service - PL-004]
        PUB[Public API /api/v1/donations]
        INT[Internal API /internal/v1]
        DOM[Domain layer: Listing_Status, Availability_Status, Hold, Reservable, publication completeness]
        REPO[Repositories - TenantScope required]
        OUTBOX[(outbox)]
        INBOX[(inbox)]
    end
    ORGSVC[Organization Service - PL-003]
    PG[(PostgreSQL schema donation)]
    STORE[(Supabase Storage - private bucket)]
    SUPA[Supabase Auth - JWKS]
    MQ[(RabbitMQ)]
    OTHERS[Reservation / Matching / Fulfillment / Impact]

    Web --> AUTHN --> PUB
    OTHERS -. service token .-> INT
    PUB --> DOM --> REPO --> PG
    INT --> DOM
    PUB -. verify user token again .-> SUPA
    PUB -. membership + org status .-> ORGSVC
    PUB -- signed URL --> STORE
    REPO --> OUTBOX --> MQ
    MQ --> INBOX --> DOM
```

PL-004 re-validates the user token itself (`SEC-001`) and calls the Organization Service's membership and eligibility reads live on every protected request (`FR-106`, `FR-113`) rather than trusting the Gateway's prior check or caching a membership, consistent with `security.md`. Until PL-003's real `/internal/v1/organizations/{id}/memberships/{userId}` lands, this service uses its own `StubOrganizationContextClient` test double, matching the precedent PL-003 itself set for PL-002 dependencies.

### Component responsibilities

| Component | Responsibility |
|---|---|
| Public router (`/api/v1/donations/**`) | Create, list, read, public view, edit, pickup location, images, lifecycle (publish/pause/resume/cancel), moderation holds, history, audit, reference data |
| Internal router (`/internal/v1/**`) | Reservability snapshot, donation snapshot, bulk snapshots, private-location read (ADR-0002-gated) |
| AuthN (shared middleware) | Re-validates the user token (`AuthProvider` from `libs/backend/common`) |
| Internal AuthN | Verifies `Service_Token` audience and scopes (`requireServiceIdentity`) |
| Organization context client | Calls PL-003's Internal_API for membership and organization status on every protected request; fails the request closed on error (`FR-113`) |
| Tenant resolver | Derives `TenantScope` from the caller's own active membership (validated live) and the route's donation id; rejects a mismatch before a handler runs |
| Domain layer (`src/modules/donation/domain`) | Pure Listing_Status machine, Availability_Status rules, Hold rules, Edit_Lock, Reservable predicate, publication completeness, quantity rules, date rules, coordinate approximation, public-label guard, the saga decision function for `DonationReserved`. No framework or ORM import |
| Application layer (`src/modules/donation/application`) | Use cases: orchestrate domain + repositories + outbox + audit inside one transaction; event consumers that apply inbox-guarded state changes |
| Infrastructure layer (`src/modules/donation/infrastructure`) | Prisma repositories (tenant-scoped), Supabase Storage client, policy/config port, idempotency store, expiration sweeper job, `OrganizationContextClient` (real + stub) |
| Presentation layer (`src/modules/donation/presentation`) | Express routers, Zod schemas, response shaping (never one object with both public and private location fields) |
| Outbox relay | Existing PL-000 mechanism, reused unchanged; publishes `donation.events` with `correlationId` |
| Inbox consumer | Existing PL-000 mechanism, reused; processes `DonationReserved`, `ReservationCancelled`, `ReservationExpired`, `DonationCompleted`, `OrganizationSuspended`, `OrganizationReactivated`, `IncidentOpened`, `IncidentResolved` exactly once per `(eventId, consumer)` |
| Audit writer | Appends to `audit_event` in the same transaction as the state change; emits `AuditEventRecorded` |

### Project structure (delta within `apps/services/donation-service/src`)

```
apps/services/donation-service/src/
  app.ts                                   # extended: mounts public + internal routers, inbox consumer wiring
  config/config.ts                         # extended: policy values (see Data Models), Supabase Storage, Organization Service base URL
  modules/donation/
    domain/
      listing-status.ts                    # status machine: DRAFT/PUBLISHED/PAUSED/CANCELLED/EXPIRED
      availability-status.ts               # AVAILABLE/RESERVED/COMPLETED, applied only from events
      hold.ts                               # Hold kinds, add/release rules, Reservable composition
      edit-lock.ts                          # pure predicate: is a Content_Field change allowed right now
      publication-completeness.ts          # pure check used by publish and by edit-of-published
      quantity-rules.ts                     # Original_Quantity immutability, Current_Quantity validation
      date-rules.ts                         # preparation/use-by/deadline ordering
      location-approximation.ts            # deterministic exact -> approximate coordinate function
      public-label-guard.ts                # rejects a public/locality label containing private address text
      reservation-saga.ts                   # pure decision function for consuming DonationReserved
      tenant-scope.ts                       # TenantScope value type
    application/
      create-donation.ts
      edit-donation.ts / set-pickup-location.ts / manage-images.ts
      publish-donation.ts / pause-donation.ts / resume-donation.ts / cancel-donation.ts
      place-hold.ts / release-hold.ts
      run-expiration-sweep.ts
      consume-donation-reserved.ts / consume-reservation-released.ts / consume-donation-completed.ts
      consume-organization-suspended.ts / consume-organization-reactivated.ts
      consume-incident-opened.ts / consume-incident-resolved.ts
      get-reservability-snapshot.ts / get-donation-snapshot.ts / get-bulk-snapshots.ts / get-private-location.ts
    infrastructure/
      prisma/*.repository.ts               # tenant-scoped repositories
      storage/supabase-storage.ts, in-memory-document-storage.ts
      organization-context/http-organization-context-client.ts, stub-organization-context-client.ts
      policy/policy-config.ts
      idempotency/idempotency-store.ts
      jobs/expiration-sweeper.ts
    presentation/
      routers/donations.router.ts, internal.router.ts
      schemas/*.ts                          # Zod request/response schemas
      errors.ts, no-store.ts
```

No change to `libs/backend/common`'s public surface is required beyond what PL-002 and PL-003 already add (`AuthProvider`, user-token middleware, `JwtServiceIdentityVerifier`, `requireServiceIdentity`). PL-004 adds its own Zod schemas and policy port inside its own `src`, consistent with "no framework or ORM import in the domain layer" and "services never import another service's code."

### Dependency map

`donation-service` stays tagged `scope:donation`, depending only on `type:lib` libraries (`libs/backend/common`, `libs/contracts`) per the existing Nx boundary rule. New third-party dependencies this spec needs (reported for Product Owner approval per OD-17, none installed by this document): a Prisma driver adapter for the PostgreSQL connection, a multipart body parser for image upload, and an image re-encoding library for EXIF/GPS removal. `zod`, `prisma`, `pg` and `fast-check` are already workspace dependencies and need no new approval.

## Components and Interfaces

### Domain layer: status and hold model

```ts
type ListingStatus = "DRAFT" | "PUBLISHED" | "PAUSED" | "CANCELLED" | "EXPIRED";
type AvailabilityStatus = "AVAILABLE" | "RESERVED" | "COMPLETED";
type HoldKind = "ORGANIZATION_SUSPENDED" | "FOOD_SAFETY_CONCERN" | "ADMIN_MODERATION";
type PauseKind = "DONOR" | "HOLD";

interface InvalidTransition {
  readonly kind: "InvalidTransition";
  readonly from: ListingStatus;
  readonly to: ListingStatus;
}

/** FR-067: pure, returns a typed left value instead of throwing. */
function nextListingStatus(
  current: ListingStatus,
  action: "PUBLISH" | "PAUSE" | "RESUME" | "CANCEL" | "EXPIRE",
  availability: AvailabilityStatus,
): ListingStatus | InvalidTransition;

/** FR-088, A-17: a Donation is Reservable only with no active Hold, PUBLISHED, AVAILABLE,
 *  before the deadline and with positive quantity. Returns every failing reason code,
 *  never just a boolean, so FR-090's snapshot can list them all. */
function evaluateReservable(input: {
  readonly listingStatus: ListingStatus;
  readonly availabilityStatus: AvailabilityStatus;
  readonly activeHolds: readonly HoldKind[];
  readonly collectionDeadline: Date;
  readonly now: Date;
  readonly currentQuantity: number;
}): { readonly reservable: boolean; readonly reasons: readonly string[] };
```

Both are unit-tested with no database, no Express and no Prisma import, per `NFR-002` and `coding-standards.md`. `evaluateReservable` is the single function both the public read path and the Internal_API reservability endpoint call, so the two paths can never disagree (a risk flagged in Error Handling).

### Edit lock and publication completeness

```ts
/** FR-013, FR-014: pure predicate over current state, no policy value needed. */
function canEditContentFields(
  listingStatus: ListingStatus,
  availabilityStatus: AvailabilityStatus,
): { readonly allowed: true } | { readonly allowed: false; readonly code: "EDIT_LOCKED_BY_RESERVATION" | "DONATION_NOT_EDITABLE" };

/** FR-061: pure, takes the catalog/policy values already resolved by the caller so the
 *  domain function holds no policy state itself (same pattern as PL-003's service-area validator). */
function checkPublicationCompleteness(donation: DonationDraftView, resolvedCategoryCatalog: ReadonlySet<string> | undefined): {
  readonly complete: true;
} | { readonly complete: false; readonly missingFieldCodes: readonly string[] };
```

### Reservation saga decision (consumer of `DonationReserved`)

```mermaid
sequenceDiagram
    participant RES as Reservation Service
    participant MQ as RabbitMQ
    participant DON as Donation Service (inbox consumer)
    participant DB as PostgreSQL (donation schema)

    RES->>MQ: publish DonationReserved(donationId, reservationId, validatedDonationVersion)
    MQ->>DON: deliver (at-least-once)
    DON->>DB: SELECT ... FOR UPDATE donation WHERE id = donationId
    alt version matches AND reservable
        DON->>DB: UPDATE availabilityStatus = RESERVED, reservationId = ...; INSERT status_history; INSERT inbox row
        DON->>MQ: (no event; Donation does not announce reservation success)
    else version stale OR not reservable
        DON->>DB: INSERT inbox row (no donation row change)
        DON->>MQ: publish ReservationRejectedByDonation(donationId, reservationId, reasonCode)
    end
```

The decision function itself is pure (`reservation-saga.ts`): given the current authoritative row and the event payload, it returns `{ outcome: "ACCEPTED" }` or `{ outcome: "REJECTED", reasonCode }`. The application layer wraps it in a `SELECT ... FOR UPDATE` transaction (`NFR-011`) so a concurrent edit and a concurrent `DonationReserved` consumption cannot both win against the same version. This mirrors the PL-000 reserve-saga design ("Donation consumes `DonationReserved` and marks the donation unavailable... If Donation cannot comply, it emits `ReservationRejectedByDonation`").

### Organization context client

```ts
interface OrganizationContextClient {
  /** FR-106, FR-112: live membership check, never cached. */
  checkMembership(userId: string, organizationId: string): Promise<
    { readonly active: true; readonly role: DonorRole; readonly organizationStatus: OrganizationStatus }
    | { readonly active: false }
  >;
}
```

`HttpOrganizationContextClient` (real, calls PL-003's `/internal/v1/organizations/{id}/memberships/{userId}` with a Service_Token of scope `organization:read-membership`) and `StubOrganizationContextClient` (test double, in-memory fixtures) both implement this port. Every call that fails or times out causes the caller to reject with `UPSTREAM_UNAVAILABLE` (`FR-113`, `FR-094`); there is no fallback to a cached answer, matching PL-003's own `architecture.md` rule that "a broken dependency fails closed, not with a cached projection."

### Pickup location split

```ts
interface SetPickupLocationCommand {
  readonly exactAddress: string;
  readonly exactLat: number;
  readonly exactLng: number;
  readonly pickupInstructions?: string;
  readonly publicLabel?: string;
  readonly localityLabel?: string;
}
```

`PUT /api/v1/donations/{id}/pickup-location` writes `DonationLocationPrivate` and `DonationLocationPublic` in one transaction (`FR-040`). `location-approximation.ts` computes the public coordinates deterministically from the exact coordinates and the configured precision (`FR-041`, shared pattern with PL-003's `location-approximation.ts`, same deterministic-grid-snapping approach so the two services behave consistently even though they hold separate code). `public-label-guard.ts` rejects a label that contains the normalized exact address line or postal code verbatim (`FR-043`). Every Donation representation returned to any caller embeds only the `LocationPublic` shape; the `LocationPrivate` shape is returned only by the dedicated private-location read and the ADR-0002-gated internal read, each a distinct response type so a code review can see at a glance that no handler accidentally merges the two (same technique PL-003 uses for `LocationPublicView`/`LocationPrivateView`).

### Image pipeline

```ts
interface ImageStoragePort {
  putObject(key: string, bytes: Buffer, contentType: string): Promise<void>;
  deleteObject(key: string): Promise<void>;
  getSignedUrl(key: string, ttlSeconds: number): Promise<string>;
}
```

Upload flow: multipart body received -> declared content-type and size checked against `ImagePolicyConfig` -> magic bytes checked -> re-encode to strip EXIF/GPS -> `putObject` under a server-generated opaque key -> metadata row inserted in the same request (`FR-050` to `FR-053`). `HttpSupabaseStorage` (real, service-role key server-side only) and `InMemoryImageStorage` (test double) both implement the port. A Signed_URL is never logged (`NFR-004`); every response carrying one sets `Cache-Control: no-store` (`SEC-011`). If `imageSignedUrlTtlSeconds` is unset, access requests fail with `POLICY_NOT_CONFIGURED` (`FR-054`) rather than using an invented expiry. `FS-027`'s compensating delete (object stored, DB commit failed) runs the same best-effort reconciliation pattern PL-003 uses for verification documents.

### Error handling building blocks

Reused from PL-000/PL-002/PL-003 without modification: `AppError`, `errorHandler`, `buildErrorEnvelope`, `badRequest`/`unauthorized`/`forbidden`/`notFound` helpers (`libs/backend/common/src/errors.ts`). New `AppError` factory functions added in this spec (PL-004-specific stable codes, not added to `libs/backend/common`): `versionConflict`, `invalidStateTransition`, `editLockedByReservation`, `donationNotEditable`, `donationIncomplete`, `publicLabelContainsPrivateData`, `imageRejected`, `organizationNotVerified`, `organizationSuspended`, `organizationTypeNotAllowed`, `policyNotConfigured`, `idempotencyKeyRequired`, `idempotencyKeyReused`, `storageUnavailable`, `upstreamUnavailable`.

## Data Models

### Prisma schema additions (schema `donation`, delta over the PL-000 baseline)

```prisma
enum ListingStatus { DRAFT PUBLISHED PAUSED CANCELLED EXPIRED }
enum AvailabilityStatus { AVAILABLE RESERVED COMPLETED }
enum HoldKind { ORGANIZATION_SUSPENDED FOOD_SAFETY_CONCERN ADMIN_MODERATION }
enum AllergenMode { LISTED NONE_DECLARED UNKNOWN }

model Donation {
  id                   String   @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  donorOrganizationId  String   @db.Uuid
  listingStatus        ListingStatus @default(DRAFT)
  availabilityStatus   AvailabilityStatus @default(AVAILABLE)
  aggregateVersion     Int      @default(1)
  reservationId        String?  @db.Uuid

  foodName             String
  description          String?
  categoryCode         String?
  foodConditionCode    String?
  allergenMode         AllergenMode?
  allergenCodes        String[] @default([])
  storageCodes         String[] @default([])
  handlingCodes        String[] @default([])
  preparedAt           DateTime? @db.Timestamptz(3)
  useByAt              DateTime? @db.Timestamptz(3)
  collectionWindowStartAt DateTime? @db.Timestamptz(3)
  collectionDeadlineAt DateTime? @db.Timestamptz(3)

  originalQuantity     Decimal? @db.Decimal(12, 3)
  originalUnitCode     String?
  currentQuantity      Decimal? @db.Decimal(12, 3)
  currentUnitCode      String?

  createdByUserId      String
  createdAt            DateTime @default(now()) @db.Timestamptz(3)
  updatedAt            DateTime @updatedAt @db.Timestamptz(3)
  publishedAt          DateTime? @db.Timestamptz(3)
  cancelledAt          DateTime? @db.Timestamptz(3)
  cancelReasonCode     String?

  locationPublic       DonationLocationPublic?
  locationPrivate      DonationLocationPrivate?
  images               DonationImage[]
  holds                DonationHold[]
  statusHistory        DonationStatusHistory[]
  quantityHistory      DonationQuantityHistory[]
  revisions            DonationRevision[]
  declarations         DonorDeclaration[]
  fieldProvenance      FieldProvenance[]

  @@index([donorOrganizationId])
  @@index([listingStatus, availabilityStatus])
  @@index([collectionDeadlineAt])
}

/// FR-040/FR-041: public and private pickup location are separate rows, never one response shape.
model DonationLocationPublic {
  donationId     String   @id @db.Uuid
  approxLat      Float
  approxLng      Float
  publicLabel    String?
  localityLabel  String?
  donation       Donation @relation(fields: [donationId], references: [id])
}

model DonationLocationPrivate {
  donationId         String   @id @db.Uuid
  exactAddress       String
  exactLat           Float
  exactLng           Float
  pickupInstructions String?
  donation           Donation @relation(fields: [donationId], references: [id])
}

/// FR-053/PRV-004: storageKey is a server-generated opaque object key, never a public URL.
model DonationImage {
  id             String   @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  donationId     String   @db.Uuid
  storageKey     String
  contentType    String
  sizeBytes      Int
  position       Int
  uploadedByUserId String
  deletedAt      DateTime? @db.Timestamptz(3)
  createdAt      DateTime @default(now()) @db.Timestamptz(3)
  donation       Donation @relation(fields: [donationId], references: [id])

  @@index([donationId])
}

/// FR-083 to FR-088: a Donation may carry more than one active Hold kind at once.
model DonationHold {
  id             String   @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  donationId     String   @db.Uuid
  kind           HoldKind
  reasonCode     String?
  placedByUserId String?  // null for system-driven holds (e.g. ORGANIZATION_SUSPENDED)
  placedAt       DateTime @default(now()) @db.Timestamptz(3)
  releasedAt     DateTime? @db.Timestamptz(3)
  releasedByUserId String?
  donation       Donation @relation(fields: [donationId], references: [id])

  @@index([donationId])
}
// Partial unique index added via raw SQL in the migration (same technique PL-003 uses for its
// membership uniqueness): CREATE UNIQUE INDEX ... ON donation_hold (donation_id, kind) WHERE released_at IS NULL.

model DonationStatusHistory {
  id             String   @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  donationId     String   @db.Uuid
  fromListingStatus String?
  toListingStatus   String?
  fromAvailabilityStatus String?
  toAvailabilityStatus   String?
  reasonCode     String?
  actorUserId    String   // "system" for sweeper/consumer-driven transitions
  occurredAt     DateTime @default(now()) @db.Timestamptz(3)
  donation       Donation @relation(fields: [donationId], references: [id])

  @@index([donationId])
}

/// FR-024/FR-025: ORIGINAL_DECLARED exactly once per donation, CHANGED for every later edit.
model DonationQuantityHistory {
  id             String   @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  donationId     String   @db.Uuid
  kind           String   // ORIGINAL_DECLARED | CHANGED
  previousQuantity Decimal? @db.Decimal(12, 3)
  previousUnitCode String?
  newQuantity    Decimal  @db.Decimal(12, 3)
  newUnitCode    String
  actorUserId    String
  donationVersion Int
  occurredAt     DateTime @default(now()) @db.Timestamptz(3)
  donation       Donation @relation(fields: [donationId], references: [id])

  @@index([donationId])
}

model DonationRevision {
  id             String   @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  donationId     String   @db.Uuid
  changedFieldCodes String[]
  actorUserId    String
  donationVersion Int
  occurredAt     DateTime @default(now()) @db.Timestamptz(3)
  donation       Donation @relation(fields: [donationId], references: [id])

  @@index([donationId])
}

/// PRV-003: donor's confirmation at a specific version, under a specific policy version.
model DonorDeclaration {
  id             String   @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  donationId     String   @db.Uuid
  userId         String
  declarationPolicyVersion String
  donationVersion Int
  occurredAt     DateTime @default(now()) @db.Timestamptz(3)
  donation       Donation @relation(fields: [donationId], references: [id])

  @@index([donationId])
}

/// FR-031: per-field record of donor-confirmed vs AI-suggested-then-overridden provenance.
model FieldProvenance {
  donationId     String
  fieldCode      String
  source         String   // DONOR_ENTERED | DONOR_CONFIRMED_AI_SUGGESTION
  updatedAt      DateTime @default(now()) @db.Timestamptz(3)
  donation       Donation @relation(fields: [donationId], references: [id])

  @@id([donationId, fieldCode])
}

model DonationIdempotencyRecord {
  key            String
  userId         String
  donorOrganizationId String
  payloadHash    String
  responseStatus Int
  responseBody   Json
  createdAt      DateTime @default(now()) @db.Timestamptz(3)

  @@id([donorOrganizationId, key])
}
```

`Outbox`, `Inbox` and `AuditEvent` are the existing PL-000 baseline models and are not redefined here. Database roles stay `donation_rt` (DML on schema `donation`, no DDL; `SELECT`/`INSERT` only on `audit_event`, `donation_status_history`, `donation_quantity_history`, `donation_revision` and `donor_declaration` per `SEC-009`, enforced by the same `pl_admin` event-trigger mechanism PL-000 and PL-003 use for their append-only tables) and `donation_mig` (DDL on schema `donation` only). No change to `database/donation/bootstrap.sql` is anticipated; the per-table privilege trim for the new append-only tables reuses the same mechanism already applied to `audit_event`.

### Policy configuration (fails closed when unset)

```ts
interface DonationPolicyConfig {
  readonly categoryCatalog?: ReadonlySet<string>;                 // OD-01
  readonly unitCatalog?: ReadonlySet<string>;                     // OD-02
  readonly foodConditionCatalog?: ReadonlySet<string>;            // OD-03
  readonly allergenCatalog?: ReadonlySet<string>;                 // OD-03
  readonly storageCatalog?: ReadonlySet<string>;                  // OD-03
  readonly handlingCatalog?: ReadonlySet<string>;                 // OD-03
  readonly publicCoordinatePrecisionMeters?: number;              // OD-04
  readonly declarationPolicyVersion?: string;                     // OD-05
  readonly imageAllowedContentTypes?: readonly string[];          // OD-06
  readonly imageMaxBytes?: number;                                // OD-06
  readonly imageMaxCountPerDonation?: number;                     // OD-06
  readonly imageSignedUrlTtlSeconds?: number;                     // OD-07
  readonly listDefaultLimit?: number;
  readonly listMaxLimit?: number;
  readonly expirationSweepIntervalSeconds?: number;               // engineering value, A-10
}
```

Every field is optional at the type level on purpose: a missing field is a real, representable state (`POLICY_NOT_CONFIGURED`), not an implementation accident, mirroring PL-003's `OrganizationPolicyConfig`. `listDefaultLimit`, `listMaxLimit` and `expirationSweepIntervalSeconds` are engineering values (assumption `A-10`) and may ship with a sensible default; every other field has no default anywhere in code.

### Event payloads (schema `libs/contracts/events/<EventType>.v1.schema.json`)

| Event | Key payload fields (no private data) |
|---|---|
| `DonationPublished` | donationId, donorOrganizationId, aggregateVersion, categoryCode, originalQuantity, originalUnitCode, collectionDeadlineAt |
| `DonationUpdated` | donationId, aggregateVersion, reservable, changedFieldCodes |
| `DonationPaused` | donationId, aggregateVersion, pauseKind (`DONOR`\|`HOLD`), holdKind?, reservable |
| `DonationCancelled` | donationId, donorOrganizationId, aggregateVersion, reasonCode |
| `DonationExpired` | donationId, aggregateVersion |
| `ReservationRejectedByDonation` | donationId, reservationId, aggregateVersion, reasonCode |
| `AuditEventRecorded` | actor, action, resource, outcome, occurredAt, correlationId (mirrors `audit_event`) |

`exactAddress`, `pickupInstructions`, `exactLat`/`exactLng`, `createdByUserId`, Signed_URLs and declaration text never appear in any payload (`EVT-005`), enforced in tests by running `libs/contracts/src/private-data-guard.ts`'s `findPrivateData` over every emitted payload fixture. `DonationReserved` (consumed, produced by Reservation) is expected to carry `donationId`, `reservationId`, `validatedDonationVersion`, `correlationId`; this spec documents the shape it needs (`A-18`'s note on `OrganizationReactivated` applies analogously here: if Reservation's real payload differs, that is a contract-level change request, not a silent adaptation).

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Creation is idempotent by key

For any user, any Donor_Organization, any valid creation payload and any Idempotency_Key, submitting the same `(userId, donorOrganizationId, key, payload)` any number of times SHALL create exactly one Donation and SHALL return the same response body every time; submitting the same `(userId, donorOrganizationId, key)` with a different payload SHALL be rejected with `IDEMPOTENCY_KEY_REUSED` and SHALL create nothing.

**Validates: Requirements FR-001, FR-002, FR-003, FR-004, AC-001, AC-002, AC-003**

### Property 2: Organization type, status and account gates are enforced uniformly

For any write route in the route inventory, any caller whose active context is not a DONOR Organization, whose Donor_Organization is `SUSPENDED` or `REJECTED`, or whose account is `DISABLED`, the request SHALL be rejected with `ORGANIZATION_TYPE_NOT_ALLOWED`, `ORGANIZATION_SUSPENDED`, `ORGANIZATION_NOT_VERIFIED` or `FORBIDDEN` respectively, except that a `SUSPENDED` Donor_Organization's member SHALL still be able to cancel a Donation.

**Validates: Requirements FR-005, FR-006, FR-007, FR-009, AC-004**

### Property 3: Optimistic concurrency is exact

For any Donation and any edit, publish, pause, resume or cancel request carrying an `expectedVersion` that differs from the stored version, the request SHALL be rejected with `VERSION_CONFLICT` and the Donation SHALL be unchanged; for any two such requests submitted concurrently against the same stored version, exactly one SHALL commit.

**Validates: Requirements FR-010, FR-011, NFR-011, AC-006**

### Property 4: A donor-submitted value always overrides a pending AI suggestion

For any Content_Field carrying a stored AI suggestion and any Donor_Role-submitted value for that field, the stored value after the request SHALL equal the submitted value, Field_Provenance for that field SHALL record the donor-confirmed source, and the discarded suggestion SHALL never reappear in a later read of that field.

**Validates: Requirements FR-012, FR-031, AC-033**

### Property 5: Content fields are locked in every non-editable state

For any Donation whose Availability_Status is `RESERVED`, or whose Listing_Status is `CANCELLED` or `EXPIRED`, or whose Availability_Status is `COMPLETED`, any attempted Content_Field change (edit, pickup-location write, image upload, image deletion) SHALL be rejected with `EDIT_LOCKED_BY_RESERVATION` or `DONATION_NOT_EDITABLE` as FR-013/FR-014 assign, regardless of the submitted `expectedVersion`, and the Donation and its related rows SHALL be unchanged.

**Validates: Requirements FR-013, FR-014, FR-121, AC-019**

### Property 6: Editing a published Donation always re-declares and never breaks completeness

For any edit to a `PUBLISHED` Donation that changes at least one value, the Donation_Service SHALL record a new Donor_Declaration at the resulting version and emit `DonationUpdated`; for any edit that would leave the Donation failing the FR-061 completeness check, the request SHALL be rejected with `DONATION_INCOMPLETE` and the Donation SHALL be unchanged; for any edit that changes no value, the version SHALL NOT increment and no event SHALL be emitted.

**Validates: Requirements FR-015, FR-016, FR-017, PRV-003, AC-008**

### Property 7: Catalog-gated fields accept exactly the configured catalog

For any catalog-gated field (category, food condition, allergen code, storage code, handling code) and any code, the write SHALL be accepted if and only if the field's catalog is configured and contains the code; a configured catalog that does not contain the code SHALL reject with `VALIDATION_FAILED`, and an unconfigured catalog required for publication SHALL reject with `POLICY_NOT_CONFIGURED`.

**Validates: Requirements FR-022, FR-026, FR-029, AC-032**

### Property 8: Quantity acceptance is exactly positive-finite-with-unit

For any proposed quantity value and unit code, the write SHALL be accepted if and only if the quantity is finite, strictly greater than zero, and a non-blank unit code is present; every other combination SHALL be rejected with `VALIDATION_FAILED`.

**Validates: Requirements FR-023, AC-010**

### Property 9: The Original_Quantity is immutable and the Quantity_History is append-only and accurate

For any Donation and any sequence of operations including its first publication and any number of later quantity edits, the Original_Quantity and its unit recorded at first publication SHALL never change, exactly one `ORIGINAL_DECLARED` row SHALL exist, and each later quantity edit SHALL append exactly one `CHANGED` row whose previous value equals the Current_Quantity immediately before the edit and whose new value equals the Current_Quantity immediately after it.

**Validates: Requirements FR-024, FR-025, AC-009**

### Property 10: Allergen declaration mode and code list are always consistent

For any Allergen_Declaration write, the write SHALL be accepted if and only if the mode is `LISTED` with a non-empty code list, or the mode is `NONE_DECLARED` or `UNKNOWN` with an empty code list; every other pairing of mode and code list SHALL be rejected with `VALIDATION_FAILED`.

**Validates: Requirements FR-027**

### Property 11: Declared dates are always chronologically consistent

For any combination of preparation date, use-by date, Collection_Window start and Collection_Deadline supplied together, the write SHALL be accepted if and only if the preparation date is not later than the current time, the use-by date is not earlier than the preparation date when both are present, the Collection_Deadline is not later than the use-by date when both are present, and the Collection_Window start is not later than the Collection_Deadline; every other combination SHALL be rejected with `VALIDATION_FAILED` naming the violated field.

**Validates: Requirements FR-028, FR-030**

### Property 12: Coordinate approximation is deterministic and never finer than configured precision

For any exact coordinate and any configured precision, applying the approximation function any number of times to the same input SHALL yield the same approximate coordinate, and the distance between the approximate and exact coordinate SHALL never be smaller than the configured precision allows.

**Validates: Requirements FR-041, AC-012**

### Property 13: The public-label guard rejects every label that leaks the private address

For any pickup location write whose public label or locality label contains the normalized exact address line or the postal code of that same write, the request SHALL be rejected with `PUBLIC_LABEL_CONTAINS_PRIVATE_DATA`, and for any label containing neither, the write SHALL succeed on that ground.

**Validates: Requirements FR-043, AC-012**

### Property 14: Out-of-range or non-finite coordinates are always rejected

For any coordinate pair where latitude is outside -90 to 90, longitude is outside -180 to 180, either value is non-finite, or the address line is blank, the pickup-location write SHALL be rejected with `VALIDATION_FAILED`.

**Validates: Requirements FR-047**

### Property 15: Private-location access is granted only to the owning donor role

For any Donation and any caller, a request for its Private_Location SHALL succeed with `Cache-Control: no-store` if and only if the caller holds an `ACTIVE` Donor_Role Membership in the Donation's own Donor_Organization; every other caller (another tenant's Donor_Role member, any NGO member, any Platform_Admin) SHALL receive `NOT_FOUND`.

**Validates: Requirements FR-044, FR-045, AC-013**

### Property 16: Image validation rejects before any byte is stored

For any uploaded file whose declared content type, actual magic bytes or size does not satisfy the configured image policy, the Donation_Service SHALL reject it with `IMAGE_REJECTED` or `PAYLOAD_TOO_LARGE` and SHALL store no object and no metadata row; when the image policy is not configured, every upload SHALL be rejected with `POLICY_NOT_CONFIGURED`.

**Validates: Requirements FR-050, FR-051, FR-052, AC-014**

### Property 17: Image metadata stripping is total

For any uploaded image carrying EXIF or GPS metadata, the stored object SHALL contain no EXIF or GPS metadata, regardless of the original metadata's content or size.

**Validates: Requirements FR-053, PRV-004, AC-014**

### Property 18: Image access is granted exactly to the declared caller set

For any Donation and any caller, a request for image access SHALL succeed with an expiring Signed_URL and `Cache-Control: no-store` if and only if the caller is a Donor_Role member of the owning Donor_Organization, a Platform_Admin, or a member of a `VERIFIED` NGO Organization when the Donation's Listing_Status is `PUBLISHED`; every other caller SHALL receive `NOT_FOUND`, and when the Signed_URL expiry is not configured every such request SHALL be rejected with `POLICY_NOT_CONFIGURED`.

**Validates: Requirements FR-054, FR-056, AC-015**

### Property 19: Publication succeeds exactly when the Donation is complete and the organization is eligible

For any Donation and any combination of present or missing required fields, catalog configuration, and Donor_Organization status, publication SHALL succeed if and only if the food name, a catalog-valid category, a positive quantity and unit, a complete pickup location, a Collection_Deadline later than the current time and a donor confirmation under a configured declaration policy version are all present, and the Donor_Organization status is `VERIFIED`; every other combination SHALL be rejected with the single most specific applicable code (`DONATION_INCOMPLETE`, `ORGANIZATION_NOT_VERIFIED`, `ORGANIZATION_SUSPENDED` or `POLICY_NOT_CONFIGURED`) and SHALL leave the Donation `DRAFT`.

**Validates: Requirements FR-060, FR-061, FR-062, FR-063, AC-007, AC-008**

### Property 20: Listing_Status transitions are exactly the declared set

For any Listing_Status, any Availability_Status and any action (publish, pause, resume, cancel, expire), the resulting Listing_Status SHALL equal the "Listing_Status transitions" table's outcome when the triple is listed there, and the action SHALL be rejected with `INVALID_STATE_TRANSITION` for every triple not listed there.

**Validates: Requirements FR-067, AC-016**

### Property 21: Expiration is exactly-once under concurrency and immediate in snapshots

For any Donation whose Collection_Deadline has passed, every Reservability_Snapshot computed from that moment onward SHALL report it not Reservable, independent of whether the sweeper has run; for any number of expiration sweepers running concurrently over the same eligible Donation, the Donation SHALL be set `EXPIRED` exactly once and `DonationExpired` SHALL be emitted exactly once.

**Validates: Requirements FR-068, FR-069, FR-070, AC-018**

### Property 22: Cancellation emits an event only for a Donation that was ever published

For any Donation cancelled while in Listing_Status `DRAFT`, `PUBLISHED` or `PAUSED`, `DonationCancelled` SHALL be emitted if and only if the Donation reached `PUBLISHED` at least once before cancellation.

**Validates: Requirements FR-066, AC-017**

### Property 23: The reservation saga decision is exactly reservable-and-version-matched

For any Donation and any consumed `DonationReserved` event, the Donation_Service SHALL set Availability_Status `RESERVED` and store the reservation identifier if and only if, at the moment of consumption under a row lock, the Donation is Reservable and its version equals the event's `validatedDonationVersion`; in every other case the Donation_Service SHALL leave the Donation unchanged and SHALL emit `ReservationRejectedByDonation` with a reason code.

**Validates: Requirements FR-080, AC-020**

### Property 24: Reservation release returns a Donation to its exact prior content

For any `RESERVED` Donation and any consumed `ReservationCancelled` or `ReservationExpired` event whose reservation identifier equals the stored one, Availability_Status SHALL return to `AVAILABLE` and the reservation identifier SHALL clear, with every Content_Field byte-identical to its value immediately before the reservation; an event whose reservation identifier differs from the stored one, or that arrives for a Donation not in `RESERVED`, SHALL be ignored.

**Validates: Requirements FR-081, AC-021**

### Property 25: Completion is terminal

For any `RESERVED` Donation, consuming `DonationCompleted` SHALL set Availability_Status `COMPLETED`, and for any Donation already `COMPLETED`, every later edit, publish, pause, resume or reservation attempt SHALL be rejected and the Donation SHALL remain not Reservable.

**Validates: Requirements FR-082, FR-071, AC-021**

### Property 26: Hold release authority is exactly as declared

For any active Hold and any attempted release, the release SHALL succeed if and only if the releaser is a Platform_Admin; `IncidentResolved` alone SHALL never release a `FOOD_SAFETY_CONCERN` Hold; and a Donation with at least one active Hold, of any kind or combination, SHALL always be reported not Reservable.

**Validates: Requirements FR-085, FR-086, FR-087, FR-088, AC-023**

### Property 27: Event consumption is idempotent and monotonic

For any event consumed more than once, or any event whose carried version is not newer than the Donation's current state, the second and later applications SHALL produce no additional change beyond the first, and the Inbox SHALL record the event exactly once per `(eventId, consumer)`.

**Validates: Requirements FR-089, EVT-007, AC-030**

### Property 28: The reservability snapshot never disagrees with the Reservable evaluation it is built from

For any Donation and any moment it is read, the `reservable` boolean and reason codes returned by the Internal_API reservability snapshot SHALL equal the result of evaluating Reservable against that same Donation's authoritative row at that same moment, and SHALL never report `reservable: true` for a Donation that is past its Collection_Deadline, held, reserved, paused, cancelled, expired, completed or not published.

**Validates: Requirements FR-090, FR-069, AC-024**

### Property 29: Bulk snapshot pagination is complete and duplicate-free

For any set of Donations and any sequence of bulk-snapshot pages fetched by following `nextCursor` until it is `null`, the concatenation of all pages SHALL contain each Donation's snapshot exactly once, in the service's stable sort order.

**Validates: Requirements FR-092, AC-025**

### Property 30: Tenant isolation holds for every Donor_Organization-owned resource

For any two distinct Donor_Organizations A and B, any resource owned by B (Donation, image, history row), and any caller whose only permitted role is in A, a request for that resource SHALL respond `NOT_FOUND` and SHALL write a `DENIED` Audit_Event, regardless of the resource's own identifier being supplied correctly.

**Validates: Requirements SEC-003, SEC-004, FR-103, AC-005**

### Property 31: Private fields never appear outside an authorized read

For any response body, event payload, log line or Audit_Event metadata produced by any operation in the test suite, running the private-data guard over it SHALL find no email value, no phone value and no forbidden key name, except in the private-location read authorized for the owning Donor_Role (Property 15) or the ADR-0002-gated internal private-location read.

**Validates: Requirements PRV-001, PRV-006, PRV-007, PRV-009, PRV-010, NFR-004, EVT-005, AC-011, AC-029**

### Property 32: Policy-dependent operations fail closed when unconfigured

For any operation whose behavior depends on a Policy_Value (category/unit/condition/allergen/storage/handling catalogs, coordinate precision, declaration policy version, image policy, signed-URL TTL), when that value is absent from configuration, the operation SHALL respond `503 POLICY_NOT_CONFIGURED` and SHALL make no partial write.

**Validates: Requirements FR-022, FR-042, FR-052, FR-054, FR-063, AC-032**

### Property 33: The Internal_API requires a valid, correctly scoped service token

For any Internal_API request, it SHALL succeed only when it carries a Service_Token whose audience matches this service and whose scopes include every scope the endpoint requires; a request carrying only a user token, a wrong-audience token, a missing-scope token or an expired token SHALL be rejected with the status/code pair of FS-023/FS-024, and no such rejected request SHALL return any Reservability_Snapshot, Donation_Snapshot or private-location data.

**Validates: Requirements SEC-005, FR-090, FR-091, FR-093, AC-026**

### Property 34: Outbox events are transactional with the state change

For any state-changing operation, when the database transaction commits, the Outbox SHALL contain exactly the events that operation defines, each carrying the `correlationId` of the originating request or consumed event and the Donation's resulting `aggregateVersion`; when the transaction rolls back, the Outbox SHALL contain none of them.

**Validates: Requirements EVT-001, EVT-002, EVT-006, AC-028**

### Reflection on property coverage

Properties 5's two halves (`FR-013` reservation-lock and `FR-014` terminal-state-lock) share one property because both are branches of the same `canEditContentFields` predicate: a model that rejects correctly for every `(ListingStatus, AvailabilityStatus)` pair satisfies both FRs at once, and splitting them would duplicate the same generator. Property 20 (Listing_Status transitions) subsumes the individual pause/resume/cancel behaviors of FR-064 through FR-067 for the same reason PL-003's Property 9 subsumes its own approve/reject/suspend/reactivate FRs: they are branches of one exhaustive transition table, not independently falsifiable beyond that table. Property 19 (publication completeness) absorbs FR-061 and FR-062 together, because organization-status gating and field-completeness gating interact in a single decision (which specific code fires depends on both), and testing them separately would hide a correctly-ordered-precedence bug (for example, checking completeness before organization status, which would wrongly return `DONATION_INCOMPLETE` for a suspended organization with a complete draft). Property 32 is written once, parameterized over every Policy_Value, rather than once per `FR-022`/`FR-042`/`FR-052`/`FR-054`/`FR-063`, because PL-003's own Property 18 established that the fail-closed shape is identical across policy values and a single property with a policy-value generator finds the same bugs as five separate ones. `NFR-010` (technical configuration startup validation), `API-003`/`API-004` (presence of a header, a fixed small-cardinality check), and `SEC-008`/`SEC-009` (database role DDL and cross-schema isolation) are not modeled as properties because none varies meaningfully with input in the sense `architecture.md`'s and `testing.md`'s property guidance requires; they are listed as integration and database tests in Testing Strategy instead. Acceptance criteria that only restate a requirement already covered by a property above (`AC-009`'s "no operation changes the Original_Quantity" restates Property 9; `AC-022`'s organization-suspension/reactivation behavior restates the Hold-composition half of Property 26 together with Property 19's organization-status gate; `AC-027`'s ADR-0002 gate restates Property 33) are exercised as unit or integration tests in Testing Strategy, not as additional properties.

## Error Handling

### Failure modes

| Failure | Behavior |
|---|---|
| Missing/invalid/wrong-role/expired user token | `UNAUTHENTICATED` (401) or `TOKEN_EXPIRED` (401), via the shared `AuthProvider` (FS-001, FS-002) |
| Disabled account | `FORBIDDEN` (403) before any role check (FS-003) |
| Cross-tenant resource reference, or not visible to the caller | `NOT_FOUND` (404), Audit_Event `DENIED` written (FS-004, Property 30) |
| Donor organization suspended, member write other than cancel | `ORGANIZATION_SUSPENDED` (403) (FS-005, Property 2) |
| Donor organization not verified for publish/resume, or REJECTED for other writes | `ORGANIZATION_NOT_VERIFIED` (403) (FS-006, Property 2, Property 19) |
| Organization is not of type DONOR | `ORGANIZATION_TYPE_NOT_ALLOWED` (422) (FS-007, Property 2) |
| Invalid request body/query | `VALIDATION_FAILED` (400) with field-level `details.issues`, no echoed value (FS-008) |
| Missing or reused Idempotency-Key | `IDEMPOTENCY_KEY_REQUIRED` (400) / `IDEMPOTENCY_KEY_REUSED` (422) (FS-009, FS-010, Property 1) |
| Stale `expectedVersion` | `VERSION_CONFLICT` (409) (FS-011, Property 3) |
| Illegal Listing_Status transition or lost race | `INVALID_STATE_TRANSITION` (409) (FS-012, Property 20) |
| Edit while a reservation is active | `EDIT_LOCKED_BY_RESERVATION` (409) (FS-013, Property 5) |
| Donation cancelled/expired/completed, edit attempted | `DONATION_NOT_EDITABLE` (409) (FS-014, Property 5) |
| Publication or edit leaves required fields missing | `DONATION_INCOMPLETE` (422) (FS-015, Property 19) |
| Public or locality label contains private address text | `PUBLIC_LABEL_CONTAINS_PRIVATE_DATA` (422) (FS-016, Property 13) |
| Image fails type/size/magic-byte check | `IMAGE_REJECTED` (422) (FS-017, Property 16) |
| Body exceeds the route limit | `PAYLOAD_TOO_LARGE` (413) (FS-018, Property 16) |
| Policy value unset | `POLICY_NOT_CONFIGURED` (503), no partial write (FS-019, Property 32) |
| Supabase Storage unavailable | `STORAGE_UNAVAILABLE` (503); the dependent database write does not commit (FS-020) |
| Database or Organization_Service unavailable | `UPSTREAM_UNAVAILABLE` (503) (FS-021) |
| Rate limit exceeded | `RATE_LIMITED` (429) (FS-022) |
| Internal call missing/mis-scoped service token | `FORBIDDEN` (403) (FS-023, Property 33) |
| Internal call expired/malformed service token | `UNAUTHENTICATED` (401) (FS-024, Property 33) |
| Hold release by a non-Platform_Admin | `FORBIDDEN` (403) (FS-025, Property 26) |
| RabbitMQ unavailable | Write still commits; Outbox rows stay unpublished; `/ready` reports `degraded` (existing PL-000 mechanism) (FS-026) |
| Storage upload succeeds, DB commit fails | Compensating delete of the orphaned Storage object; no metadata row created (FS-027) |
| `DonationReserved` consumed but not reservable or version mismatch | `ReservationRejectedByDonation` emitted with reason code, no other change (FS-028, Property 23) |
| Poison or invalid consumed message | Routed to the dead-letter queue, no state change (FS-029, Property 27) |

### Risks

- **Two independent call paths must agree on reservability.** The public read path (for the donor's own view) and the Internal_API reservability snapshot both ultimately need to answer "can this be reserved," and a drift between them (one computing from a cached field, the other recomputing) would let Reservation accept a donation the donor-facing UI already shows as unavailable, or vice versa. Mitigated by routing both through the single pure `evaluateReservable` function (Property 28) rather than two separate implementations.
- **The reservation saga has no second chance.** Once `ReservationRejectedByDonation` is emitted, Reservation is expected to release the reservation on its own side; if Reservation does not consume that event, the two services disagree about whether a reservation exists. This is a cross-spec coordination risk inherent to choreography-with-compensation (`architecture.md`), not something PL-004 alone can close; PL-004's obligation is only to emit the event reliably (Property 34) and never to silently accept an un-reservable state.
- **Quantity and date fields use `Decimal`/`Timestamptz` columns without application-level encryption.** This matches PL-003's own acceptance of plain-column storage for non-address fields; nothing here is more sensitive than a declared food quantity or date, so no new encryption risk is introduced beyond what PL-003 already accepted for comparable non-address fields.
- **The expiration sweeper is a polling job, not an event.** `FR-068` requires immediate non-reservability regardless of sweeper timing (closed by `evaluateReservable` checking the deadline directly, Property 21's first half), but the actual `EXPIRED` status transition and `DonationExpired` event lag behind the deadline by up to the sweep interval. A consumer that reads only `listingStatus` (not calling the reservability snapshot) could be briefly stale; this is accepted because `architecture.md` already treats projections as eventually consistent and instructs consumers to use the authoritative reservability call at reserve time, not a cached status.
- **PL-002's `OrganizationServiceClient`/`AuthProvider` and PL-003's real Internal_API are themselves only partially implemented.** PL-004 tasks that depend on them are explicitly marked blocked in `tasks.md` and use `StubOrganizationContextClient` and the existing in-memory auth test doubles for development until the real pieces land, the same precedent PL-003 set for its own PL-002 dependencies.
- **Storage/database two-step without a saga (image upload).** A crash between `putObject` and the metadata commit leaves an orphaned object. Mitigated by FS-027's compensating delete, run by a startup reconciliation task that lists objects with no matching metadata row older than a short grace period and removes them, the same best-effort (not distributed-transaction) pattern PL-003 uses for verification documents.
- **`DonationHold`'s partial unique index (one active hold per kind per donation) depends on raw SQL**, because Prisma cannot declare a `WHERE released_at IS NULL` partial unique index portably; this must be tested against the real PostgreSQL container, not assumed from the Prisma schema, mirroring the risk PL-003 already flagged for its membership uniqueness index.

## Testing Strategy

### Unit tests (domain layer, no I/O)

- Listing_Status machine: every `(status, availability, action)` triple, including every illegal combination.
- `evaluateReservable`: every combination of Hold presence, deadline relative to now, Availability_Status and quantity sign.
- `canEditContentFields`: every `(listingStatus, availabilityStatus)` pair.
- Publication completeness: every single-field-missing case and the fully-complete case.
- Quantity, date and allergen-mode validators: boundary values (zero, negative, non-finite quantity; prepared-after-now; useBy-before-prepared; deadline-after-useBy; LISTED with empty codes; NONE_DECLARED with codes).
- Coordinate approximation and public-label guard: known input/output pairs, zero/negative precision edge cases (rejected at the boundary, not silently clamped), label containing/not containing the address line.
- Reservation saga decision function: reservable-and-matching-version, reservable-but-stale-version, not-reservable-and-matching-version, not-reservable-and-stale-version.
- Idempotency payload-hash comparison: identical payload, semantically-identical-but-differently-ordered JSON, and a changed field.

### Integration tests (real PostgreSQL container, per `testing.md`)

- Partial unique index on `donation_hold (donation_id, kind) WHERE released_at IS NULL`: two concurrent inserts of the same active hold kind; exactly one succeeds.
- `donation_rt` cannot run DDL; cannot read another service's schema; cannot UPDATE/DELETE `audit_event`, `donation_status_history`, `donation_quantity_history`, `donation_revision`, `donor_declaration`. `donation_mig` cannot read another service's schema.
- Outbox/inbox: event written in the same transaction, rolled-back transaction leaves no event row; inbox records each `(eventId, consumer)` exactly once.
- Row-lock behavior (`SELECT ... FOR UPDATE`) under two concurrent writers against the real database, not just the in-memory test double.
- Storage integration (against `InMemoryImageStorage` by default, and against a real Supabase Storage test bucket only in a separately gated suite per `tech.md`'s "no cloud resource provisioned by this spec"): upload, signed URL issuance and expiry, delete.
- `HttpOrganizationContextClient` against a stub PL-003 HTTP server fixture, including the unavailable/timeout case producing `UPSTREAM_UNAVAILABLE`.

### Contract tests

- Runtime responses of every route in `openapi.yaml` validate against the OpenAPI schemas (`API-006`).
- Every emitted event payload validates against its `libs/contracts/events/<EventType>.v1.schema.json` and passes `findPrivateData` with zero findings outside the documented exceptions.
- The consumed-event fixtures for `DonationReserved`, `ReservationCancelled`, `ReservationExpired`, `DonationCompleted`, `OrganizationSuspended`, `OrganizationReactivated`, `IncidentOpened` and `IncidentResolved` are version-pinned fixtures; a later Reservation/Fulfillment/Organization spec that changes a payload shape is a documented contract change request against this spec, not a silent adaptation here.

### Concurrency tests (`testing.md`: "two simultaneous reservations for one donation, only one succeeds" pattern)

- Two simultaneous edit requests at the same `expectedVersion` (Property 3).
- An edit request racing a `DonationReserved` consumption on the same Donation (Property 23).
- Two simultaneous expiration sweeper runs over the same eligible Donation (Property 21).
- Two simultaneous Hold-placement requests of the same kind on the same Donation (partial unique index test above).

### Privacy tests (mandatory, per `testing.md`)

- Marketplace/public view never returns the exact address (Property 31).
- NGO A member cannot read Donor_Organization B's private location, non-published donations, or history (Property 30, Property 15).
- Unassigned caller cannot read image access or private-location data (Property 15, Property 18).
- Removed member loses access immediately (same live-membership-check mechanism as PL-003's Property 6; every protected request re-checks membership, so there is no cache window to test beyond "the next request after removal fails").
- Cancelled or completed Donation exposes nothing beyond its declared fields (Property 25).
- Disclosure (private-location read, ADR-0002-gated internal read) is audited and responses are `no-store`.
- No event, log, audit payload or API response outside the authorized shapes carries a private address, phone, email or coordinate (Property 31).

### Lifecycle tests (mandatory, per `testing.md`)

- Invalid actor/state/deadline transitions fail with stable errors (Property 20).
- Replayed `DonationReserved`/`ReservationCancelled`/`ReservationExpired`/`DonationCompleted` events create no duplicate effect (Property 27).
- A reservation-only event (`DonationReserved` alone, with no later `DonationCompleted`) never marks the Donation `COMPLETED` (Property 25, by construction: completion only follows `DonationCompleted`).

### Messaging tests (mandatory, per `testing.md`)

- Correlation ID set at the gateway appears in this service's logs for every `/api/v1` request.
- Correlation ID carried in a consumed event's `correlationId` field appears in this service's logs and in any event it emits as a result (`DonationUpdated` from an edit, `ReservationRejectedByDonation` from a rejected `DonationReserved`).
- Poison messages reach the dead-letter queue (Property 27).

### Database tests (mandatory, per `testing.md`)

- `donation_rt` cannot read `organization`, `reservation`, `fulfillment`, `matching`, `notification` or `impact` schemas.
- `donation_mig` cannot read another service's schema.
- Audit tables reject update and delete from `donation_rt`.

### Property-based tests

Each Correctness Property above is implemented as a single property-based test using `fast-check` (already a workspace dependency, consistent with the PL-002 and PL-003 precedent and with `testing.md`'s "property-based: score range, eligibility, lifecycle invariants"). Minimum 100 iterations per test. Each test is tagged:

```
// Feature: pl-004-donation-management, Property 20: Listing_Status transitions are exactly the declared set
```

Generators: random `(listingStatus, availabilityStatus, action)` triples over the finite enums (Properties 5, 20); random Hold-kind subsets and deadline offsets (Properties 21, 26, 28); random quantity and date tuples including boundary and invalid values (Properties 8, 9, 11); random catalog configurations and codes (Property 7); random coordinate pairs and precision values (Property 12); random label strings with and without an embedded address fragment (Property 13); random byte buffers with a controllable magic-byte/declared-type mismatch (Property 16); random JSON payload shapes for private-data scanning (Property 31); random service-token audience/scope combinations (Property 33); random event sequences (ordered and out-of-order, duplicated and not) for the inbox-idempotence and reservation-saga properties (Properties 23, 24, 27). None of these calls a real database, real Supabase Storage or real network; domain-layer properties run against pure functions, and application-layer properties run against in-memory repository/storage/organization-context test doubles, keeping them fast and deterministic.

### Dual testing approach

Unit tests cover one example per boundary (a specific illegal transition, a specific malformed upload, a specific incomplete draft) and the non-concurrent happy path; property tests cover the full input space of each universally-quantified behavior (every status triple, every catalog/code pair, arbitrary coordinate and precision values, arbitrary event orderings). Concurrency, privacy, lifecycle, messaging and database tests are a distinct, mandatory layer per `testing.md` and are not folded into the property-test count, since they assert about the system under a specific adversarial, racing or infrastructure condition rather than about a pure function's input/output relationship.

## Deployment considerations

No new deployable is introduced; `apps/services/donation-service` already has a `Dockerfile`, `project.json` and is already a member of `docker-compose.yml`'s service set from PL-000. PL-004 adds: the `db:migrate` target runs the new baseline-delta migration through `donation_mig`; new environment variables (policy values, Supabase Storage bucket name, Organization Service base URL and Service_Token signing material) are added to `.env.example` as placeholders only, with no value and no default for any policy field; the expiration sweeper runs as an in-process scheduled job inside the existing service process (no new deployable), consistent with "avoid Kubernetes, more services than the defined domains" in `tech.md`; no change to the Dockerfile, no cloud resource provisioned by this spec (Out of scope).

## Service boundaries and database ownership

| Concern | Owner | Boundary rule |
|---|---|---|
| Credentials, sessions, access tokens | Supabase Auth | Donation_Service stores only the Supabase `sub` as an opaque `user_id` (UUID text) in actor fields. No password or token (DO-008). |
| Organization, membership, verification, organization status | Organization_Service, schema `organization` | Donation_Service reads it only through `/internal/v1` (`HttpOrganizationContextClient`) or through `OrganizationSuspended`/`OrganizationReactivated` events; never a direct schema read (DO-004, DO-006). |
| Donation, locations, images, holds, history, declarations, provenance, idempotency, outbox, inbox, audit | Donation_Service, schema `donation` | Single writer (DO-001). Other services read only through `/internal/v1` or events (DO-006). |
| Donation image bytes | Donation_Service, one private Storage bucket | No client access. Signed URLs only (PRV-005, DO-003). |
| Reservation existence, deadlines, cancellation, release, donor approval | Reservation service (later spec) | Donation_Service stores only the reservation identifier it was told about and reacts to Reservation's events; it never decides reservation outcome itself beyond the single accept/reject saga step (FR-080). |
| Handover, receipt, reconciliation, verified impact | Fulfillment, Impact (later specs) | Donation_Service exposes only the Donation_Snapshot and the ADR-0002-gated private-location read; it owns no fulfillment or impact data (DO-004). |
| Eligibility decision, scoring, marketplace discovery | Matching (later spec) | Donation_Service serves facts only (the Reservability_Snapshot and Donation_Snapshot); Matching's copies are projections that never authorize a state change (DO-007). |
| Private-location grants, consent for disclosure to a collector/operator | Fulfillment (ADR-0002, Proposed) | Donation_Service exposes only the owner-side read behind scope `location:read-private` (FR-093); it never decides who may see it beyond checking the Service_Token. |

Database facts that PL-004 relies on and must not change:

- Schema `donation`, runtime role `donation_rt` (DML, no DDL), migration role `donation_mig` (DDL on its own schema). The PL-000 baseline migration already created `outbox`, `inbox` and `audit_event` for this service. A PL-000-style event trigger must trim `donation_rt` to SELECT and INSERT on `audit_event`, `donation_status_history`, `donation_quantity_history`, `donation_revision` and `donor_declaration`, and the task list must verify how that trigger is configured before relying on it (same open item PL-003 flagged for its own append-only tables). Bootstrap SQL stays in `database/donation/`. Prisma migrations stay in `apps/services/donation-service/prisma/`.
- Append-only tables never receive UPDATE or DELETE from the runtime role. State that must change (Listing_Status, Availability_Status, Hold active/released) lives in mutable tables, and each change appends a history row in the same transaction.
- Identifiers referring to users and organizations are opaque UUID text with no foreign key to another schema.
- `DonationHold`'s partial unique index and any future spatial query (none in PL-004, per assumption A-12) use raw SQL tested against the real PostgreSQL container (`tech.md`).

## API contracts

The authoritative route inventory is in `requirements.md` (section "API requirements"). It is the single list. This section records the contract rules the OpenAPI file must encode.

- **Base paths.** Public `/api/v1/donations/**` (the only prefix the Gateway routes to this service). Internal `/internal/v1/**`, never routed by the Gateway.
- **Headers.** Request: `Authorization: Bearer`, `x-correlation-id` (generated when absent), `Idempotency-Key` (required on create/publish/pause/resume/cancel/image-upload, accepted on other creating POSTs), `X-Active-Organization-Id` (forwarded by the Gateway, revalidated live against the caller's own Memberships), `Accept-Language` (passed through). Response: `x-correlation-id` always. `Cache-Control: no-store` on every response that carries a Private_Location, a Signed_URL or image access data (SEC-011).
- **Concurrency.** `expectedVersion` in the body of edit, publish, pause, resume and cancel. Mismatch returns `VERSION_CONFLICT`.
- **Pagination.** Cursor pagination with opaque `cursor` and `limit`, following section 18 of `docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md`. Defaults come from `listDefaultLimit` and `listMaxLimit`.
- **Errors.** One Safe_Error_Envelope with the stable codes of FS-001 to FS-029. Validation details list field paths and rule names, never submitted values.
- **Response shapes.** Each resource has a separate public shape and private shape (for example `DonationPublicView`, `DonationOwnerView`, `LocationPublicView`, `LocationPrivateView`). No shape contains both public and private location fields. Zod response schemas are the source for the OpenAPI components, so documentation and runtime cannot drift (API-006).
- **Multipart upload.** `POST .../images` accepts a single file part. The route overrides the default body limit with the configured maximum image size (OD-16 for the Gateway side, OD-06 for the value). Without the configured value the route returns `POLICY_NOT_CONFIGURED`.
- **Internal contract.** `ReservabilitySnapshot` and `DonationSnapshot` as defined in Components and Interfaces. A later Reservation/Matching spec's consumer fixture must validate against this service's real response (contract test). A mismatch is raised as a change request against this spec, not silently patched in the consumer.
- **Versioning.** New optional fields are additive within `v1`. Removing or renaming a field requires `v2` and a Product Owner decision.

## Event contracts

Producer: `donation-service`. Exchange and routing follow ADR-0007 (Proposed) and the PL-000 design. Each produced event uses the PL-000 envelope (EVT-001) and a JSON Schema at `libs/contracts/events/<EventType>.v1.schema.json`. Payload fields are listed under "Event payloads" in Data Models.

| Event | Direction | Known or likely counterpart | Required behavior |
|---|---|---|---|
| `DonationPublished` | produced | Matching, Impact, Notification | Consumer updates its projection using `aggregateVersion`, ignores stale/duplicate. Impact records the listed quantity from this event only. |
| `DonationUpdated` | produced | Matching, Reservation | Consumer replaces its cached `reservable`/public fields when `aggregateVersion` is newer; never authorizes a reservation from this event alone. |
| `DonationPaused` | produced | Matching, Reservation, Fulfillment, Notification | Consumer marks the donation not reservable in its projection. |
| `DonationCancelled` | produced | Matching, Reservation, Fulfillment, Notification | Consumer releases any pending work tied to the donation. |
| `DonationExpired` | produced | Matching, Reservation | Consumer marks the donation not reservable and stops offering it. |
| `ReservationRejectedByDonation` | produced | Reservation | Reservation cancels and releases the reservation with the carried reason code (compensation step of the PL-000 reserve saga). |
| `AuditEventRecorded` | produced | Consolidated audit read model (host open, PL-003 OD-16) | Idempotent through the inbox. |
| `DonationReserved` | consumed | Reservation (producer) | Donation_Service applies the saga decision (Property 23) under a row lock. |
| `ReservationCancelled`, `ReservationExpired` | consumed | Reservation (producer) | Donation_Service releases the reservation if the identifier matches (Property 24). |
| `DonationCompleted` | consumed | Fulfillment (producer) | Donation_Service marks the Donation terminally `COMPLETED` (Property 25). |
| `OrganizationSuspended`, `OrganizationReactivated` | consumed | Organization_Service (producer, PL-003) | Donation_Service places or releases the `ORGANIZATION_SUSPENDED` Hold on every affected Donation (FR-083, FR-084). |
| `IncidentOpened`, `IncidentResolved` | consumed | Fulfillment (producer) | Donation_Service places a `FOOD_SAFETY_CONCERN` Hold on open, and records resolution in history without auto-releasing (FR-085, FR-087). |

Rules: produced payloads carry no private data (EVT-005, enforced by `findPrivateData` in contract tests); the Outbox row is written in the state-change transaction; the relay publishes at-least-once, so consumers deduplicate on `eventId`; `correlationId` travels in the envelope and the AMQP header, propagated from the originating request or the triggering consumed event; poison messages go to the dead-letter queue configured in PL-000. The consumed-event shapes (`DonationReserved`'s `validatedDonationVersion`, `OrganizationReactivated`'s existence at all) are contract expectations this spec states but does not implement the producer side of; a mismatch at integration time is a documented cross-spec contract issue, not a silent adaptation (OD-15).
