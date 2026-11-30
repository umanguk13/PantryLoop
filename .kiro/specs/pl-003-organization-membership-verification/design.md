# PL-003 Design

Status: Proposed, waiting for Product Owner approval of `requirements.md`, this file and `tasks.md`, and specifically of the open decisions OD-01 through OD-24 in `requirements.md`. Depends on PL-000 (`apps/services/organization-service` skeleton, `libs/backend/common`, `libs/contracts`, baseline migration) and PL-002 (`AuthProvider`/user-token middleware, `JwtServiceIdentityVerifier`, route policy, rate-limit classes, `OrganizationServiceClient` consumer contract). Several PL-002 pieces are themselves only Proposed/partially implemented; tasks that need them are marked blocked in `tasks.md`. Items marked (proposal) are not yet Product Owner decisions.

## Overview

PL-003 turns the `organization-service` skeleton into the authoritative source of organization, membership and verification data for PantryLoop. It is the Gateway's dependency for the canonical request context (`/api/v1/me`) and the service every other domain spec calls, through `/internal/v1`, to find out whether an organization is verified, who belongs to it, what it can handle, and where it is (publicly). It owns no credentials (Supabase Auth owns those) and makes no eligibility or matching decision (Matching owns that); it is the system of record that those decisions read from.

Three design choices shape everything below:

1. **Public and private data are different tables from day one.** Profile, contact and location data each split into a public table and a private table, per `security.md`'s P0 rule. No code path can accidentally join them into one response shape, because there is no shared table to over-select from.
2. **Tenant isolation is a repository-layer contract, not a per-handler habit.** Every repository method that reads or writes an organization-owned row takes a `TenantScope` (the organization id derived from the caller's own membership) as a mandatory first argument. A handler cannot "forget" to scope a query, because the method signature does not compile without it.
3. **Every policy-dependent behavior fails closed, not with an invented default.** `business-rules.md` forbids inventing values for items under "Not decided yet." Where PL-003 needs a value nobody has set (document requirements, invitation lifetime, coordinate precision, consent policy version, signed-URL TTL, service-area limits), the dependent write or read returns `503 POLICY_NOT_CONFIGURED` instead of silently applying a guessed number.

## Architecture

### Position in the system

```mermaid
flowchart LR
    subgraph Clients
        Web[Angular PWA / Capacitor / Electron]
    end
    subgraph GW[API Gateway - PL-002]
        AUTHN[AuthN/AuthZ]
        OSC[OrganizationServiceClient]
    end
    subgraph ORGSVC[Organization Service - PL-003]
        PUB[Public API /api/v1/organizations]
        INT[Internal API /internal/v1]
        DOM[Domain layer: status machines, role rules, coordinate approximation]
        REPO[Repositories - TenantScope required]
        OUTBOX[(outbox)]
    end
    PG[(PostgreSQL schema organization)]
    STORE[(Supabase Storage - private bucket)]
    SUPA[Supabase Auth - JWKS]
    MQ[(RabbitMQ)]
    OTHERS[Matching / Reservation / Fulfillment / Donation]

    Web --> AUTHN --> PUB
    OSC -. membership snapshot .-> INT
    OTHERS -. service token .-> INT
    PUB --> DOM --> REPO --> PG
    INT --> DOM
    PUB -. verify user token again .-> SUPA
    PUB -- signed URL --> STORE
    REPO --> OUTBOX --> MQ
```

PL-003 re-validates the user token itself (`SEC-001`) rather than trusting the Gateway's prior check, consistent with `security.md`. The Gateway's `OrganizationServiceClient` (PL-002 task 8.1) is the consumer of `GET /internal/v1/users/{userId}/membership-snapshot`; until that task's `HttpOrganizationServiceClient` is wired to call this service, the Gateway uses its own `StubOrganizationServiceClient`, and `/api/v1/me` returns stub data for any user who has not also been registered in this service during a given test run. That wiring swap happens on the PL-002 side per its own task notes, not in PL-003.

### Component responsibilities

| Component | Responsibility |
|---|---|
| Public router (`/api/v1/organizations/**`) | Registration, profile, contacts, locations, service areas, capabilities, members, invitations, verification (organization and admin side), status, accounts, audit history |
| Internal router (`/internal/v1/**`) | Membership snapshot, membership check, eligibility snapshot, bulk snapshots, private-location read (ADR-0002-gated) |
| AuthN (shared middleware) | Re-validates the user token (`AuthProvider` from `libs/backend/common`, PL-002 task 3.2) |
| Internal AuthN | Verifies `Service_Token` audience and scopes (`requireServiceIdentity`, PL-002 task 13) |
| Tenant resolver | Derives `TenantScope` from the caller's own active membership and the route's organization id; rejects any mismatch before a handler runs |
| Domain layer (`src/modules/organization/domain`) | Pure status machines (Organization lifecycle, Verification_Case lifecycle, Invitation lifecycle), role-compatibility rules, last-admin protection, coordinate approximation function. No framework or ORM import |
| Application layer (`src/modules/organization/application`) | Use cases: orchestrate domain + repositories + outbox + audit inside one transaction |
| Infrastructure layer (`src/modules/organization/infrastructure`) | Prisma repositories (tenant-scoped), Supabase Storage client, policy/config port, idempotency store |
| Presentation layer (`src/modules/organization/presentation`) | Express routers, Zod schemas, response shaping (never one object with both public and private fields) |
| Outbox relay | Existing PL-000 mechanism, reused unchanged; publishes `organization.events` with `correlationId` |
| Audit writer | Appends to `audit_event` in the same transaction as the state change; emits `AuditEventRecorded` |

### Project structure (delta within `apps/services/organization-service/src`)

```
apps/services/organization-service/src/
  app.ts                                   # extended: mounts public + internal routers
  config/config.ts                         # extended: policy values (see Data Models), Supabase Storage, invitation secret
  modules/organization/
    domain/
      organization-status.ts               # status machine: PENDING/VERIFIED/REJECTED/SUSPENDED
      verification-case-status.ts           # status machine: DRAFT/SUBMITTED/IN_REVIEW/APPROVED/REJECTED
      invitation-status.ts                  # status machine: PENDING/ACCEPTED/REVOKED/EXPIRED
      role-compatibility.ts                 # Organization_Type x Organization_Role table, last-admin rule
      location-approximation.ts             # deterministic exact -> approximate coordinate function
      tenant-scope.ts                       # TenantScope value type
    application/
      register-organization.ts
      update-profile.ts / manage-contacts.ts / manage-locations.ts / manage-storefront-designation.ts
      manage-service-areas.ts / manage-capabilities.ts
      manage-members.ts / manage-invitations.ts
      verification-workflow.ts              # open case, upload/delete document, submit, start review, approve, reject
      manage-organization-status.ts         # suspend, reactivate
      manage-accounts.ts                    # disable/enable, platform role read
      read-models.ts                        # membership snapshot, eligibility snapshot, bulk snapshots, membership check
      audit-history.ts
    infrastructure/
      prisma/*.repository.ts                # one repository per aggregate, every method takes TenantScope (or is explicitly internal-only)
      storage/document-storage.ts           # Supabase Storage port + HTTP implementation + in-memory test double
      policy/policy-config.ts               # typed accessors over config, returning `undefined` when unset (never a guessed default)
      idempotency/idempotency-store.ts       # keyed by (userId, Idempotency-Key), stores response + payload hash
    presentation/
      routes/organizations.router.ts        # registration, profile, listing, read
      routes/contacts.router.ts
      routes/locations.router.ts
      routes/service-areas.router.ts
      routes/capabilities.router.ts
      routes/members.router.ts
      routes/invitations.router.ts
      routes/verification.router.ts         # organization-side + admin-side
      routes/status.router.ts                # suspend/reactivate/status-history
      routes/accounts.router.ts
      routes/audit.router.ts
      routes/internal.router.ts              # /internal/v1
      schemas/*.schema.ts                    # Zod request/response schemas
      middleware/tenant-scope.middleware.ts  # resolves TenantScope, 404s on cross-tenant
      middleware/require-admin-role.middleware.ts
      middleware/require-platform-admin.middleware.ts
  messaging/
    events.ts                                # event payload builders + JSON Schema references
```

No change to `libs/backend/common`'s public surface is required beyond what PL-002 already adds (`AuthProvider`, user-token middleware, `JwtServiceIdentityVerifier`, `requireServiceIdentity`). PL-003 adds its own Zod schemas and policy port inside its own `src`, consistent with "no framework or ORM import in the domain layer" and "services never import another service's code."

### Dependency map

`organization-service` stays tagged `scope:organization`, depending only on `type:lib` libraries (`libs/backend/common`, `libs/contracts`) per the existing Nx boundary rule. New third-party dependencies this spec needs (reported for Product Owner approval per OD-20, none installed by this document): a Prisma driver adapter for the chosen PostgreSQL/PostGIS connection, a multipart body parser (e.g. `busybody`-class middleware) for document upload, and an image-metadata-stripping library for EXIF/GPS removal. `zod`, `prisma`, `pg` and `fast-check` are already workspace dependencies (`package.json`) and need no new approval.

## Components and Interfaces

### Domain layer: status machines

```ts
type OrganizationStatus = "PENDING" | "VERIFIED" | "REJECTED" | "SUSPENDED";

/** Pure function. No I/O. Mirrors FR-086. */
function nextOrganizationStatus(
  current: OrganizationStatus,
  action: "approve" | "reject" | "resubmit" | "suspend" | "reactivate",
  statusBeforeSuspension?: OrganizationStatus,
): OrganizationStatus | InvalidTransition;

type VerificationCaseStatus =
  | "DRAFT" | "SUBMITTED" | "IN_REVIEW" | "APPROVED" | "REJECTED";

function nextCaseStatus(
  current: VerificationCaseStatus,
  action: "submit" | "startReview" | "approve" | "reject",
): VerificationCaseStatus | InvalidTransition;

type InvitationStatus = "PENDING" | "ACCEPTED" | "REVOKED" | "EXPIRED";

/** Role compatibility (FR-040/FR-041). Pure lookup table, no I/O. */
function isRoleCompatible(role: OrganizationRole, type: OrganizationType): boolean;

/** Last-admin protection (FR-053). Pure function over the current admin count. */
function wouldRemoveLastAdmin(activeAdminCount: number, targetIsAdmin: boolean): boolean;

/** Deterministic coordinate approximation (FR-021). Pure function, same input -> same output. */
function approximateCoordinates(
  exact: { lat: number; lng: number },
  precisionMeters: number,
): { lat: number; lng: number };
```

All five are unit-tested with no database, no Express and no Prisma import, per `NFR-002` and `coding-standards.md` ("domain layer has no framework or ORM imports").

### Tenant isolation

```ts
interface TenantScope {
  readonly organizationId: string;
  readonly callerUserId: string;
  readonly callerRole: OrganizationRole;
}

/** Express middleware. Resolves TenantScope from the route's :id and the caller's own
 *  ACTIVE membership (read through the membership repository). 404s (not 403) on mismatch,
 *  so a caller cannot distinguish "not a member" from "does not exist" (SEC-004). */
function resolveTenantScope(route: { paramName: string }): RequestHandler;

/** Every organization-owned repository method requires TenantScope as its first argument.
 *  Example shape, repeated across every repository in infrastructure/prisma: */
interface OrganizationProfileRepository {
  // Illustrative constraint: no organization-owned read or write exists without a TenantScope,
  // except the explicitly public read below.
  readPublicProfile(organizationId: string): Promise<PublicProfile>; // allowed: public data, no tenant check needed
  readPrivateProfile(scope: TenantScope): Promise<PrivateProfile>;
  updatePrivateProfile(scope: TenantScope, patch: ProfilePatch, expectedVersion: number): Promise<void>;
}
```

The only repository methods that take an organization id without a `TenantScope` are the ones serving a route that is intentionally non-tenant-scoped: the public-profile read of a `VERIFIED` organization (`FR-013`), and the Internal_API reads, which are scoped by `Service_Token` audience/scope instead (`SEC-005`). Every other organization-owned repository method signature requires `TenantScope`, enforced by code review and by a lint-level contract test (task-level) that scans `infrastructure/prisma/*.repository.ts` for a stray identifier-only overload.

### Idempotency

```ts
interface IdempotencyRecord {
  readonly key: string;            // Idempotency-Key header value
  readonly userId: string;
  readonly payloadHash: string;    // SHA-256 of the normalized request body
  readonly responseStatus: number;
  readonly responseBody: unknown;
  readonly createdAt: Date;
}
```

`POST /api/v1/organizations` requires the header (`API-003`, `FR-002`). On a repeat with the same `(userId, key)` and matching `payloadHash`, the stored response is replayed and no new write happens (`FR-003`, `AC-002`). A mismatched hash is `422 IDEMPOTENCY_KEY_REUSED` (`FR-004`). The record is written in the same transaction as the state change, so a crash between them cannot create a Membership without a replayable record, or vice versa.

### Verification workflow sequence

```mermaid
sequenceDiagram
    participant Admin as Org admin
    participant Svc as Organization_Service
    participant Store as Supabase Storage
    participant PA as Platform_Admin

    Admin->>Svc: POST .../verification-cases (status PENDING/REJECTED, no open case)
    Svc-->>Admin: 201 case DRAFT, attempt N
    Admin->>Svc: POST .../documents (multipart)
    Svc->>Svc: validate type/size/magic bytes, strip EXIF/GPS
    Svc->>Store: upload sanitized bytes (private bucket)
    Svc-->>Admin: 201 document metadata (no URL)
    Admin->>Svc: POST .../submit
    Svc->>Svc: check configured document requirements
    Svc-->>Admin: 200 case SUBMITTED, org PENDING, event VerificationSubmitted
    PA->>Svc: GET verification-cases (queue)
    PA->>Svc: POST .../start-review
    Svc-->>PA: 200 case IN_REVIEW, reviewer = PA
    alt approve
        PA->>Svc: POST .../approve
        Svc-->>PA: 200 case APPROVED, org VERIFIED, event OrganizationVerified
    else reject
        PA->>Svc: POST .../reject {reason}
        Svc-->>PA: 200 case REJECTED, org REJECTED, event OrganizationRejected
    end
```

Conflict-of-interest (`FR-082`): `start-review`, `approve` and `reject` all re-check that the acting Platform_Admin holds no `ACTIVE` membership in the organization under review, on every call (not only at `start-review`), since membership state can change between calls.

### Organization context (Internal_API)

```ts
interface MembershipSnapshot {
  readonly accountStatus: "ACTIVE" | "DISABLED";
  readonly memberships: readonly {
    readonly organizationId: string;
    readonly organizationType: "DONOR" | "NGO" | "DELIVERY_PARTNER";
    readonly role: OrganizationRole;
    readonly organizationStatus: OrganizationStatus;
  }[];
  readonly platformRoles: readonly "PLATFORM_ADMIN"[];
}

interface EligibilitySnapshot {
  readonly organizationId: string;
  readonly organizationType: "DONOR" | "NGO" | "DELIVERY_PARTNER";
  readonly status: OrganizationStatus;
  readonly aggregateVersion: number;
  readonly callerMembership?: { readonly role: OrganizationRole; readonly status: "ACTIVE" };
  readonly capabilityVersion: number;
  readonly serviceAreas: readonly ServiceAreaSummary[];
}
```

Both carry no `Private_Profile`, `Private_Contact` or `Private_Location` field (`FR-063`, `PRV-001`). `GET /internal/v1/organizations/snapshots?cursor=&limit=` returns `EligibilitySnapshot[]` with `nextCursor`, for Matching's projection rebuild (`FR-065`), following the pagination convention of integration-contract section 18.

### Verification document access

```ts
interface DocumentStoragePort {
  upload(bucket: "verification-documents", key: string, bytes: Buffer, contentType: string): Promise<void>;
  createSignedUrl(bucket: "verification-documents", key: string, ttlSeconds: number): Promise<string>;
  delete(bucket: "verification-documents", key: string): Promise<void>;
}
```

`HttpSupabaseStorage` (real, server-side service-role key only, never sent to a client) and `InMemoryDocumentStorage` (test double) both implement this port. A signed URL is never logged (`NFR-004`) and every response carrying one sets `Cache-Control: no-store` (`SEC-012`). If `STORAGE_SIGNED_URL_TTL_SECONDS` is unset, access requests fail with `POLICY_NOT_CONFIGURED` (`FR-089`) rather than using an invented expiry.

### Error handling building blocks

Reused from PL-000/PL-002 without modification: `AppError`, `errorHandler`, `buildErrorEnvelope`, `badRequest`/`unauthorized`/`forbidden`/`notFound` helpers (`libs/backend/common/src/errors.ts`). New `AppError` factory functions added in this spec (not in `libs/backend/common`, because they are PL-003-specific stable codes): `versionConflict`, `invalidStateTransition`, `lastAdminProtected`, `invitationInvalid`, `membershipAlreadyExists`, `documentRejected`, `verificationRequirementsNotMet`, `consentRequired`, `policyNotConfigured`, `idempotencyKeyRequired`, `idempotencyKeyReused`, `roleIncompatible`, `organizationTypeNotAllowed`, `organizationSuspended`.

## Data Models

### Prisma schema additions (schema `organization`, delta over the PL-000 baseline)

```prisma
model Organization {
  id                String   @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  organizationType  OrganizationType
  status            OrganizationStatus @default(PENDING)
  statusBeforeSuspension OrganizationStatus?
  aggregateVersion  Int      @default(1)
  createdAt         DateTime @default(now()) @db.Timestamptz(3)
  updatedAt         DateTime @updatedAt @db.Timestamptz(3)

  publicProfile     PublicProfile?
  privateProfile    PrivateProfile?
  contacts          PrivateContact[]
  locations         Location[]
  serviceAreas      ServiceArea[]
  capabilityVersions CapabilityVersion[]
  memberships       Membership[]
  invitations       Invitation[]
  verificationCases VerificationCase[]
  statusHistory     StatusHistory[]
}

enum OrganizationType { DONOR NGO DELIVERY_PARTNER }
enum OrganizationStatus { PENDING VERIFIED REJECTED SUSPENDED }

model PublicProfile {
  organizationId String @id @db.Uuid
  displayName    String
  publicLabel    String?
  description    String?
  organization   Organization @relation(fields: [organizationId], references: [id])
}

model PrivateProfile {
  organizationId String @id @db.Uuid
  legalName      String
  organization   Organization @relation(fields: [organizationId], references: [id])
}

/// FR-015/FR-016/PRV-001: never selected into a public or list response.
model PrivateContact {
  id             String @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  organizationId String @db.Uuid
  name           String
  phone          String?
  email          String?
  createdAt      DateTime @default(now()) @db.Timestamptz(3)
  organization   Organization @relation(fields: [organizationId], references: [id])

  @@index([organizationId])
}

/// FR-020/FR-021: public and private location are separate rows, joined only by locationId
/// inside the service, never in one response shape.
model LocationPublic {
  locationId        String @id @db.Uuid
  organizationId    String @db.Uuid
  approxLat         Float
  approxLng         Float
  publicLabel       String?
  storefrontAddress String?  // set only when a StorefrontDesignation is active (FR-024)
  location          Location @relation(fields: [locationId], references: [id])

  @@index([organizationId])
}

model LocationPrivate {
  locationId     String @id @db.Uuid
  organizationId String @db.Uuid
  exactAddress   String
  exactLat       Float
  exactLng       Float
  location       Location @relation(fields: [locationId], references: [id])

  @@index([organizationId])
}

model Location {
  id             String @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  organizationId String @db.Uuid
  createdAt      DateTime @default(now()) @db.Timestamptz(3)
  organization   Organization @relation(fields: [organizationId], references: [id])
  publicPart     LocationPublic?
  privatePart    LocationPrivate?

  @@index([organizationId])
}

/// FR-024/PRV-003. Consent is independent of private-address disclosure consent (FR-027).
model StorefrontDesignation {
  locationId      String   @id @db.Uuid
  consentRecordId String   @db.Uuid
  activatedAt     DateTime @default(now()) @db.Timestamptz(3)
  revokedAt       DateTime? @db.Timestamptz(3)
}

model ConsentRecord {
  id             String   @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  organizationId String   @db.Uuid
  userId         String
  purpose        String   // e.g. STOREFRONT_ADDRESS_PUBLIC_DESIGNATION, VERIFICATION_DOCUMENT_SUBMISSION
  policyVersion  String
  action         String   // GRANTED | REVOKED
  occurredAt     DateTime @default(now()) @db.Timestamptz(3)

  @@index([organizationId])
}

/// FR-032: radius-or-polygon geometry, PostGIS geography column, explicit SQL per tech.md.
model ServiceArea {
  id             String   @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  organizationId String   @db.Uuid
  kind           String   // RADIUS | POLYGON
  centerLat      Float?
  centerLng      Float?
  radiusMeters   Float?
  // polygon geometry stored via raw SQL migration as `geography(Polygon,4326)`, not expressible
  // directly in the Prisma schema; accessed through tested raw SQL in the repository (tech.md).
  active         Boolean  @default(true)
  createdAt      DateTime @default(now()) @db.Timestamptz(3)
  organization   Organization @relation(fields: [organizationId], references: [id])

  @@index([organizationId])
}

/// FR-034/FR-037: immutable, versioned. Never updated in place.
model CapabilityVersion {
  id             String   @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  organizationId String   @db.Uuid
  version        Int
  codes          String[] // validated against the catalog port; well-formed-only until OD-09
  createdAt      DateTime @default(now()) @db.Timestamptz(3)
  organization   Organization @relation(fields: [organizationId], references: [id])

  @@unique([organizationId, version])
}

enum OrganizationRole {
  DONOR_ADMIN DONOR_STAFF NGO_ADMIN NGO_STAFF DELIVERY_ADMIN DELIVERY_OPERATOR
}
enum MembershipStatus { ACTIVE REMOVED }

model Membership {
  id             String   @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  organizationId String   @db.Uuid
  userId         String
  role           OrganizationRole
  status         MembershipStatus @default(ACTIVE)
  createdAt      DateTime @default(now()) @db.Timestamptz(3)
  organization   Organization @relation(fields: [organizationId], references: [id])

  /// FR-042: at most one ACTIVE membership per (organizationId, userId).
  @@index([userId])
  @@index([organizationId])
}
// Partial unique index added via raw SQL in the migration (Prisma cannot express a partial
// unique index declaratively for every provider): CREATE UNIQUE INDEX ... WHERE status = 'ACTIVE'.

model MembershipHistory {
  id             String   @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  membershipId   String   @db.Uuid
  organizationId String   @db.Uuid
  userId         String
  role           OrganizationRole
  action         String   // ROLE_CHANGED | REMOVED | LEFT
  actorUserId    String
  occurredAt     DateTime @default(now()) @db.Timestamptz(3)

  @@index([organizationId])
}

enum InvitationStatus { PENDING ACCEPTED REVOKED EXPIRED }

model Invitation {
  id             String   @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  organizationId String   @db.Uuid
  role           OrganizationRole
  codeHash       String   // keyed hash (SEC-006), never the plaintext code
  status         InvitationStatus @default(PENDING)
  createdByUserId String
  expiresAt      DateTime @db.Timestamptz(3)
  acceptedByUserId String?
  createdAt      DateTime @default(now()) @db.Timestamptz(3)
  organization   Organization @relation(fields: [organizationId], references: [id])

  @@index([organizationId])
  @@index([codeHash])
}

enum VerificationCaseStatus { DRAFT SUBMITTED IN_REVIEW APPROVED REJECTED }

model VerificationCase {
  id             String   @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  organizationId String   @db.Uuid
  attemptNumber  Int
  status         VerificationCaseStatus @default(DRAFT)
  reviewerUserId String?
  decisionReason String?
  createdAt      DateTime @default(now()) @db.Timestamptz(3)
  decidedAt      DateTime? @db.Timestamptz(3)
  organization   Organization @relation(fields: [organizationId], references: [id])
  documents      VerificationDocument[]

  @@unique([organizationId, attemptNumber])
}

model VerificationDocument {
  id                  String   @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  verificationCaseId  String   @db.Uuid
  documentType        String
  storageKey          String   // Supabase Storage object key, never a public URL
  contentType          String
  sizeBytes            Int
  uploadedByUserId      String
  deletedAt             DateTime? @db.Timestamptz(3)
  createdAt             DateTime @default(now()) @db.Timestamptz(3)
  verificationCase      VerificationCase @relation(fields: [verificationCaseId], references: [id])

  @@index([verificationCaseId])
}

model StatusHistory {
  id             String   @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  organizationId String   @db.Uuid
  fromStatus     String
  toStatus       String
  reason         String?
  actorUserId    String
  occurredAt     DateTime @default(now()) @db.Timestamptz(3)

  @@index([organizationId])
}

model AccountStatus {
  userId   String  @id
  status   String  // ACTIVE is implicit absence of a row; a row here means DISABLED
  reason   String?
  changedByUserId String
  changedAt DateTime @default(now()) @db.Timestamptz(3)
}

model PlatformRoleAssignment {
  userId String @id
  role   String @default("PLATFORM_ADMIN")
}

model IdempotencyRecord {
  key            String
  userId         String
  payloadHash    String
  responseStatus Int
  responseBody   Json
  createdAt      DateTime @default(now()) @db.Timestamptz(3)

  @@id([userId, key])
}
```

`Outbox`, `Inbox` and `AuditEvent` are the existing PL-000 baseline models and are not redefined here. Database roles stay `organization_rt` (DML on schema `organization`, no DDL; `SELECT`/`INSERT` only on `audit_event`, `status_history`, `membership_history`, `consent_record` and `capability_version` per `SEC-010`, enforced by the existing `pl_admin` event-trigger mechanism referenced in the baseline migration's header comment) and `organization_mig` (DDL on schema `organization` only). No change to `database/organization/bootstrap.sql` is anticipated; the per-table privilege trim for the new append-only tables reuses the same mechanism already applied to `audit_event`.

### Policy configuration (fails closed when unset)

```ts
interface OrganizationPolicyConfig {
  readonly publicCoordinatePrecisionMeters?: number;        // OD-10
  readonly invitationLifetimeSeconds?: number;               // OD-03
  readonly invitationFailedAttemptLimit?: number;            // OD-03
  readonly serviceAreaMaxRadiusMeters?: number;               // OD-08
  readonly serviceAreaMaxVertices?: number;                   // OD-08
  readonly serviceAreaMaxPerOrganization?: number;            // OD-08
  readonly verificationDocumentRequirements?: Readonly<Record<OrganizationType, readonly string[]>>; // OD-01
  readonly verificationAllowedContentTypes?: readonly string[]; // OD-01
  readonly verificationMaxDocumentBytes?: number;             // OD-01
  readonly consentPolicyVersions?: Readonly<Record<string, string>>; // OD-11
  readonly storageSignedUrlTtlSeconds?: number;               // OD-12, shared name with other services
  readonly listDefaultLimit?: number;
  readonly listMaxLimit?: number;
}
```

Every field is optional at the type level on purpose: a missing field is a real, representable state (`POLICY_NOT_CONFIGURED`), not an implementation accident. `listDefaultLimit`/`listMaxLimit` are engineering values (assumption `A-08`) and may ship with a sensible default; every other field has no default anywhere in code.

### Event payloads (schema `libs/contracts/events/<EventType>.v1.schema.json`)

| Event | Key payload fields (no private data) |
|---|---|
| `OrganizationRegistered` | organizationId, organizationType, aggregateVersion, registeredByUserId |
| `OrganizationPublicProfileChanged` | organizationId, aggregateVersion, displayName |
| `OrganizationVerified` | organizationId, aggregateVersion |
| `OrganizationRejected` | organizationId, aggregateVersion, verificationCaseId |
| `OrganizationSuspended` | organizationId, aggregateVersion, previousStatus |
| `OrganizationReactivated` | organizationId, aggregateVersion, restoredStatus |
| `VerificationSubmitted` | organizationId, verificationCaseId, aggregateVersion, attemptNumber |
| `NgoCapabilitiesChanged` | organizationId, aggregateVersion, capabilityVersion, codes |
| `OrganizationServiceAreaChanged` | organizationId, aggregateVersion, activeServiceAreaIds |
| `MembershipChanged` | organizationId, userId, role, action (`ADDED`\|`ROLE_CHANGED`\|`REMOVED`\|`LEFT`) |
| `AuditEventRecorded` | actor, action, resource, outcome, occurredAt, correlationId (mirrors `audit_event`, never free-text metadata that could carry private data) |

`decisionReason`, `legalName`, `documentType`/file names, `Invitation_Code`, contact fields and address fields never appear in any payload (`EVT-005`), enforced in tests by running `libs/contracts/src/private-data-guard.ts`'s `findPrivateData` over every emitted payload fixture.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Registration is idempotent by key
For any user, any valid registration payload and any Idempotency_Key, submitting the same `(userId, key, payload)` any number of times SHALL create exactly one Organization, one Membership, one `OrganizationRegistered` event and one Audit_Event, and SHALL return the same response body every time; submitting the same `(userId, key)` with a different payload SHALL be rejected with `IDEMPOTENCY_KEY_REUSED` and SHALL create nothing.
**Validates: Requirements FR-001, FR-002, FR-003, FR-004, AC-001, AC-002, AC-003**

### Property 2: Public profile visibility is status-gated
For any Organization and any non-member caller, the public-profile read SHALL succeed and return exactly the Public_Profile fields if and only if the Organization's status is `VERIFIED`, and SHALL respond `NOT_FOUND` for every other status; the response SHALL never contain a Private_Profile, Private_Contact or Private_Location field.
**Validates: Requirements FR-013, FR-014, PRV-001, PRV-007, AC-004, AC-005**

### Property 3: Tenant isolation holds for every organization-owned resource
For any two distinct Organizations A and B, any resource owned by B (profile, contact, location, service area, capability, membership, invitation, verification case or document), and any caller whose only `ACTIVE` membership is in A, a request for that resource through A's route context SHALL respond `NOT_FOUND` and SHALL write a `DENIED` Audit_Event, regardless of the resource's own identifier being supplied correctly.
**Validates: Requirements SEC-003, SEC-004, FR-067, FR-111, AC-006**

### Property 4: Role compatibility is exactly the declared table
For any Organization_Type and any Organization_Role, an invitation, acceptance or role change assigning that role SHALL succeed if and only if the pair appears in the FR-040 compatibility table, and SHALL be rejected with `ROLE_INCOMPATIBLE_WITH_ORGANIZATION_TYPE` for every other pair; no Membership with `PLATFORM_ADMIN` SHALL ever be created.
**Validates: Requirements FR-040, FR-041, FR-043, AC-008**

### Property 5: Last-admin protection holds under concurrency
For any Organization with exactly one `ACTIVE` Admin_Role member, any attempt to demote, remove or have that member leave SHALL be rejected with `LAST_ADMIN_PROTECTED`; for any two such attempts submitted concurrently against an Organization with exactly one `ACTIVE` Admin_Role member, at most zero of them SHALL succeed, and the Organization SHALL retain at least one `ACTIVE` Admin_Role member afterward.
**Validates: Requirements FR-053, AC-009**

### Property 6: Membership changes take effect immediately
For any Membership transition (role change, removal or leave), the next Membership_Snapshot request and the next authorization decision for that user and Organization SHALL reflect the new state, with no stale cache or token window in which the old state is still honored.
**Validates: Requirements FR-054, FR-062, PRV-008, AC-010**

### Property 7: Invitation acceptance is exactly-once and uniform on failure
For any Invitation_Code accepted twice sequentially or concurrently, at most one Membership SHALL be created; for any code that is unknown, expired, revoked or already used, the response status and stable code SHALL be identical (`404 INVITATION_INVALID`) regardless of which condition applies.
**Validates: Requirements FR-046, FR-047, FR-048, FR-050, AC-011, AC-012**

### Property 8: Invitation codes are never stored or returned in plaintext after creation
For any created Invitation, the creation response SHALL contain the plaintext code exactly once, the stored record SHALL contain only its keyed hash, and every later read of that Invitation (by any caller, including the creating Admin_Role member) SHALL contain no code field.
**Validates: Requirements FR-044, SEC-006, AC-013**

### Property 9: Verification status transitions are exactly the declared set
For any Verification_Status and any action (approve, reject, resubmit, suspend, reactivate), the resulting status SHALL equal the FR-086 table's outcome when the pair is listed there, and the action SHALL be rejected with `INVALID_STATE_TRANSITION` for every pair not listed there.
**Validates: Requirements FR-086, AC-017**

### Property 10: Verification decisions are exactly-once under a race
For any Verification_Case in status `IN_REVIEW`, when two decision requests (any combination of approve/reject) are submitted concurrently, exactly one SHALL commit and the other SHALL be rejected with `INVALID_STATE_TRANSITION`.
**Validates: Requirements FR-081, AC-016**

### Property 11: Suspension and reactivation round-trip the prior status
For any Organization in status `VERIFIED` or `PENDING`, suspending then reactivating SHALL return the Organization to exactly its status before suspension, with two Status_History rows and two emitted events, and no other field of the Organization changed by the round trip.
**Validates: Requirements FR-083, FR-084, AC-018**

### Property 12: Suspended organizations block member writes uniformly
For any Organization with status `SUSPENDED` and any write attempted by one of its members other than leaving, the request SHALL be rejected with `ORGANIZATION_SUSPENDED`, regardless of which write endpoint is called or which role the member holds.
**Validates: Requirements FR-056, AC-019**

### Property 13: Reviewer conflict of interest is always blocked
For any Platform_Admin who holds an `ACTIVE` Membership in an Organization, every review action (start-review, approve, reject) on that Organization's Verification_Case SHALL be rejected with `FORBIDDEN`, regardless of when the membership was created relative to the case.
**Validates: Requirements FR-082, AC-034**

### Property 14: Document validation rejects before any byte is stored
For any uploaded file whose declared content type, actual magic bytes or size does not satisfy the configured policy, the Organization_Service SHALL reject it with `DOCUMENT_REJECTED` or `PAYLOAD_TOO_LARGE` and SHALL store no object in Supabase Storage and no document metadata row.
**Validates: Requirements FR-071, FR-072, AC-020**

### Property 15: Image metadata stripping is total
For any uploaded image carrying EXIF or GPS metadata, the stored object SHALL contain no EXIF or GPS metadata, regardless of the original metadata's content or size.
**Validates: Requirements FR-071, PRV-004, AC-021**

### Property 16: Coordinate approximation is deterministic and never finer than configured precision
For any exact coordinate and any configured precision, applying the approximation function any number of times to the same input SHALL yield the same approximate coordinate, and the distance between the approximate and exact coordinate SHALL never be smaller than the configured precision allows.
**Validates: Requirements FR-021, AC-027**

### Property 17: Private fields never appear outside an authorized read
For any response body, event payload, log line or Audit_Event metadata produced by any operation in the test suite, running the private-data guard over it SHALL find no email value, no phone value and no forbidden key name, except in the one authorized response shape for an Admin_Role member's own private read, a Reviewer's purpose-bound read, or the ADR-0002-gated internal private-location read.
**Validates: Requirements PRV-001, PRV-002, PRV-006, PRV-009, NFR-004, EVT-005, AC-029**

### Property 18: Policy-dependent operations fail closed when unconfigured
For any operation whose behavior depends on a policy value (coordinate precision, invitation lifetime, service-area limits, document requirements, consent policy version, signed-URL TTL), when that value is absent from configuration, the operation SHALL respond `503 POLICY_NOT_CONFIGURED` and SHALL make no partial write.
**Validates: Requirements FR-022, FR-033, FR-045, FR-073, FR-089, AC-023**

### Property 19: Internal API requires a valid, correctly scoped service token
For any Internal_API request, it SHALL succeed only when it carries a Service_Token whose audience matches this service and whose scopes include every scope the endpoint requires; a request carrying only a user token, a wrong-audience token, a missing-scope token or an expired token SHALL be rejected with the status/code pair of FS-025/FS-026, and no such rejected request SHALL return any Membership_Snapshot, Eligibility_Snapshot or private-location data.
**Validates: Requirements SEC-005, FR-060, FR-063, FR-120, AC-024, AC-025**

### Property 20: Outbox events are transactional with the state change
For any state-changing operation, when the database transaction commits, the Outbox SHALL contain exactly the events that operation defines, each carrying the `correlationId` of the originating request and the Organization's resulting `aggregateVersion`; when the transaction rolls back, the Outbox SHALL contain none of them.
**Validates: Requirements EVT-001, EVT-002, EVT-006, AC-031**

### Property 21: Audit and runtime-role write protection hold together
For any sensitive operation listed in FR-110, an Audit_Event SHALL be written in the same transaction as the change; for any attempt by the `organization_rt` role to UPDATE or DELETE a row in `audit_event`, `status_history`, `membership_history`, `consent_record` or `capability_version`, the database SHALL reject it.
**Validates: Requirements FR-110, SEC-010, AC-030**

### Reflection on property coverage

`FR-053`'s single-request and concurrent-request cases collapsed into Property 5, since the concurrent case is the single-request property applied twice at once; a model that satisfies the concurrent property satisfies the sequential one. `FR-078`/`FR-079` (approve/reject outcomes) did not get their own property because they are two branches of the same transition table already covered exhaustively by Property 9; `AC-014`/`AC-015` are exercised as unit/integration examples of that same property rather than duplicated as properties. `SEC-009` (role DDL/cross-schema isolation) is a database/infrastructure configuration check, not a property over varying input, so it is listed as an integration test in Testing Strategy rather than Property 21, which instead targets the input-varying append-only behavior (the specific rows and operations that must be rejected). `FR-071`'s content-validation and metadata-stripping halves split into Properties 14 and 15 because they are independently falsifiable: a service could pass one and fail the other (e.g., validate type correctly but forget to strip GPS data), so collapsing them would hide a real gap. `A5`-equivalent acceptance criteria that only restate a requirement already covered by a property (`AC-014`, `AC-015`, `AC-022`, `AC-026`, `AC-028`, `AC-032`, `AC-033`, `AC-035`, `AC-036`, `AC-037`) are covered as unit/integration/contract tests in Testing Strategy, not as additional properties, since none introduces a new universally-quantified behavior beyond Properties 1–21.

## Error Handling

### Failure modes

| Failure | Behavior |
|---|---|
| Missing/invalid/wrong-role/expired user token | `UNAUTHENTICATED` (401) or `TOKEN_EXPIRED` (401), via the shared `AuthProvider` (FS-001, FS-002) |
| Disabled account | `FORBIDDEN` (403) before any role check (FS-003) |
| Cross-tenant resource reference | `NOT_FOUND` (404), Audit_Event `DENIED` written (FS-005, Property 3) |
| Insufficient role inside own organization | `FORBIDDEN` (403) (FS-004) |
| Organization suspended, member write | `ORGANIZATION_SUSPENDED` (403) (FS-006, Property 12) |
| Invalid request body/query | `VALIDATION_FAILED` (400) with field-level `details.issues`, no echoed value (FS-007) |
| Missing or reused Idempotency-Key | `IDEMPOTENCY_KEY_REQUIRED` (400) / `IDEMPOTENCY_KEY_REUSED` (422) (FS-008, FS-009, Property 1) |
| Stale `expectedVersion` | `VERSION_CONFLICT` (409) (FS-010) |
| Illegal status/case transition or lost race | `INVALID_STATE_TRANSITION` (409) (FS-011, Properties 9, 10) |
| Role/organization-type incompatibility | `ROLE_INCOMPATIBLE_WITH_ORGANIZATION_TYPE` (422) / `ORGANIZATION_TYPE_NOT_ALLOWED` (422) (FS-012, FS-013, Property 4) |
| Last admin would be lost | `LAST_ADMIN_PROTECTED` (409) (FS-014, Property 5) |
| Invalid invitation code | `INVITATION_INVALID` (404), uniform regardless of cause (FS-015, Property 7) |
| Duplicate membership on acceptance | `MEMBERSHIP_ALREADY_EXISTS` (409) (FS-016) |
| Too many failed acceptance attempts | `RATE_LIMITED` (429) (FS-017) |
| Document fails validation | `DOCUMENT_REJECTED` (422) (FS-018, Property 14) |
| Body exceeds limit | `PAYLOAD_TOO_LARGE` (413) (FS-019) |
| Verification requirements not met | `VERIFICATION_REQUIREMENTS_NOT_MET` (422) (FS-020) |
| Consent missing | `CONSENT_REQUIRED` (422) (FS-021) |
| Policy value unset | `POLICY_NOT_CONFIGURED` (503), no partial write (FS-022, Property 18) |
| Supabase Storage unavailable | `STORAGE_UNAVAILABLE` (503); the database write that depends on it does not commit (FS-023) |
| Database unavailable | `UPSTREAM_UNAVAILABLE` (503) (FS-024) |
| Internal call missing/mis-scoped service token | `FORBIDDEN` (403) (FS-025, Property 19) |
| Internal call expired/malformed service token | `UNAUTHENTICATED` (401) (FS-026, Property 19) |
| RabbitMQ unavailable | Write still commits; Outbox rows stay unpublished; `/ready` reports `degraded` (existing PL-000 mechanism) (FS-027) |
| Storage upload succeeds, DB commit fails | Compensating delete of the orphaned Storage object; no metadata row created (FS-028) |

### Risks

- **Storage/database two-step without a saga.** Document upload writes to Supabase Storage first, then commits metadata. A crash between the two leaves an orphaned object. Mitigated by FS-028's compensating delete, run by a startup reconciliation task (task-level detail) that lists objects with no matching metadata row older than a short grace period and removes them; this is a best-effort cleanup, not a distributed transaction, consistent with the Phase 1 "no distributed transactions" baseline.
- **Partial unique index semantics differ slightly by database.** `FR-042`'s "at most one ACTIVE membership" is enforced by a `WHERE status = 'ACTIVE'` partial unique index, written as raw SQL in the migration because Prisma's schema DSL cannot declare a partial index portably. The raw SQL must be tested against the real PostGIS container, not assumed from the Prisma schema.
- **Coordinate approximation precision is a privacy control, not just a display rule.** Property 16's guarantee only holds if `publicCoordinatePrecisionMeters` is set to a value the Product Owner actually intends as privacy-preserving (OD-10); PL-003 enforces whatever value is configured, but cannot itself judge whether that value is privacy-adequate.
- **Keyed hash secret for invitation codes is a new secret, not yet named in the PL-000 environment inventory.** A new environment variable (name proposed at task level, e.g. `INVITATION_CODE_HASH_SECRET`) is required; until it exists in `.env.example`, invitation creation cannot be implemented. This is flagged, not resolved, here.
- **Eligibility_Snapshot and Membership_Snapshot are read synchronously by Reservation, Matching and the Gateway.** A PL-003 outage therefore fails closed for every caller of those reads (per ADR-0003's reservation-time validation design), which is the intended behavior but concentrates availability risk on this service.
- **PL-002's `OrganizationServiceClient`, `AuthProvider`/user-token middleware and `JwtServiceIdentityVerifier` are themselves only partially implemented** (PL-002 tasks 2, 3, 8 and 13 are marked in-progress or not started in that spec's own `tasks.md`). PL-003 tasks that depend on them are explicitly marked blocked in `tasks.md` and use the existing `InMemoryServiceIdentityVerifier`/`TestAuthProvider` test doubles for development until the real PL-002 pieces land.

## Testing Strategy

### Unit tests (domain layer, no I/O)

- Organization/Verification_Case/Invitation status machines: every transition in and out of the declared tables, including every illegal pair.
- Role compatibility table: every `(role, type)` pair.
- Last-admin protection: 1-admin, 2-admin, 0-other-member and N-member fixtures.
- Coordinate approximation: known input/output pairs, zero and negative precision edge cases (rejected at the boundary, not silently clamped).
- Idempotency payload-hash comparison: identical payload, semantically-identical-but-differently-ordered JSON (must hash the same after normalization), and a changed field.

### Integration tests (real PostgreSQL/PostGIS container, per `testing.md`)

- Partial unique index: two concurrent inserts of an `ACTIVE` membership for the same `(organizationId, userId)`; exactly one succeeds.
- `organization_rt` cannot run DDL; cannot read another service's schema; cannot UPDATE/DELETE `audit_event`, `status_history`, `membership_history`, `consent_record`, `capability_version`. `organization_mig` cannot read another service's schema.
- Outbox/inbox: event written in the same transaction, rolled-back transaction leaves no event row; this service's `Inbox` is wired but not consumed from in PL-003 (EVT-007), so only the write-side is exercised.
- Service-area raw SQL (radius and polygon) against real PostGIS: containment and intersection queries used by the repository.
- Storage integration (against `InMemoryDocumentStorage` by default, and against a real Supabase Storage test bucket only in a separately gated suite per `tech.md`'s "no cloud resource provisioned by this spec" and `testing.md`): upload, signed URL issuance and expiry, delete.

### Contract tests

- Runtime responses of every route in `openapi.yaml` validate against the OpenAPI schemas (`API-006`).
- Every emitted event payload validates against its `libs/contracts/events/<EventType>.v1.schema.json` and passes `findPrivateData` with zero findings outside the documented exceptions.
- The `StubOrganizationServiceClient` contract fixture from PL-002 task 8.1 is satisfied by this service's real `/internal/v1/users/{userId}/membership-snapshot` response shape; a mismatch is reported as a PL-002 change request, not silently patched in PL-002.

### Concurrency tests (`testing.md`: "two simultaneous reservations ... only one succeeds" pattern, applied to this service's own concurrency-sensitive writes)

- Two simultaneous invitation acceptances with the same code (Property 7).
- Two simultaneous last-admin-removal attempts (Property 5).
- Two simultaneous verification decisions on one case (Property 10).

### Privacy tests (mandatory, per `testing.md`)

- Non-member cannot read a `PENDING`/`REJECTED`/`SUSPENDED` organization's profile.
- NGO A cannot read NGO B's contacts, locations, members, invitations or verification data (Property 3).
- Removed member loses access immediately (Property 6).
- Disclosure (document access, private-location read) is audited and responses are `no-store`.
- Consent record exists for every Storefront_Designation grant and revocation.
- No event, log, audit payload or API response outside the authorized shapes carries a private address, phone, email or Invitation_Code (Property 17).

### Property-based tests

Each Correctness Property above is implemented as a single property-based test using `fast-check` (already a workspace dependency, consistent with the PL-002 precedent and with `testing.md`'s "property-based: score range, eligibility, lifecycle invariants"). Minimum 100 iterations per test. Each test is tagged:

```
// Feature: pl-003-organization-membership-verification, Property 9: Verification status transitions are exactly the declared set
```

Generators: random `(status, action)` pairs over the finite status/action enums (Properties 4, 9, 12); random membership-count and admin-count fixtures (Property 5); random coordinate pairs and precision values (Property 16); random byte buffers with a controllable magic-byte/declared-type mismatch (Property 14); random JSON payload shapes for private-data scanning (Property 17); random service-token audience/scope combinations (Property 19). None of these calls a real database, real Supabase Storage or real network; domain-layer properties run against pure functions, and application-layer properties run against in-memory repository/storage test doubles, keeping them fast and deterministic.

### Dual testing approach

Unit tests cover one example per boundary (a specific illegal transition, a specific malformed upload) and the non-concurrent happy path; property tests cover the full input space of each universally-quantified behavior (every status pair, every role/type pair, arbitrary coordinate and precision values, arbitrary byte content). Concurrency and privacy tests are a distinct, mandatory layer per `testing.md` and are not folded into the property-test count, since they assert about the system under a specific adversarial or racing condition rather than about a pure function's input/output relationship.

## Deployment considerations

No new deployable is introduced; `apps/services/organization-service` already has a `Dockerfile`, `project.json` (`serve`, `test`, `db:migrate`, `docker-build` targets) and is already a member of `docker-compose.yml`'s service set from PL-000. PL-003 adds: the `db:migrate` target runs the new baseline-delta migration through `organization_mig`; new environment variables (policy values, invitation hash secret, Supabase Storage bucket name) are added to `.env.example` as placeholders only, with no value and no default for any policy field; no change to the Dockerfile, no new deployable, no cloud resource provisioned by this spec (`tech.md`, Out of scope).

## Service boundaries and database ownership

| Concern | Owner | Boundary rule |
|---|---|---|
| Credentials, sessions, access tokens, email verification | Supabase Auth | Organization_Service stores only the Supabase `sub` as an opaque `user_id` (UUID text). No password, token or email verification state (DO-004). |
| Organization, profiles, contacts, locations, service areas, capabilities, memberships, invitations, verification, consent, account status, platform roles, idempotency, outbox, inbox, audit | Organization_Service, schema `organization` | Single writer (DO-001). Other services read only through `/internal/v1` or events (DO-006). |
| Verification document bytes | Organization_Service, one private Storage bucket | No client access. Signed URLs only (PRV-005). |
| Donation pickup location | Donation service | Not stored here (DO-005). The organization location here is the organization's own site, for storefront designation and Fulfillment's owner-side read. |
| Eligibility decision and scoring | Matching | Organization_Service serves facts only (DO-007). |
| Private-location grants, consent for disclosure | Fulfillment (ADR-0002, Proposed) | Organization_Service exposes only the owner-side read behind scope `location:read-private`. |

Database facts that PL-003 relies on and must not change:

- Schema `organization`, runtime role `organization_rt` (DML, no DDL), migration role `organization_mig` (DDL on its own schema). The PL-000 baseline migration `20261125000000_baseline` already created `outbox`, `inbox` and `audit_event`. A PL-000 event trigger trims `organization_rt` to SELECT and INSERT on `audit_event`. PL-003 extends the same mechanism to the other append-only tables (`status_history`, `membership_history`, `consent_record`, `capability_version`), and the task list must verify how the trigger is configured before relying on it. Bootstrap SQL stays in `database/organization/`. Prisma migrations stay in `apps/services/organization-service/prisma/`.
- Append-only tables never receive UPDATE or DELETE from the runtime role. State that must change (Organization status, Membership status, Invitation status) lives in mutable tables, and each change appends a history row in the same transaction.
- Identifiers referring to users are opaque UUID text with no foreign key to any other schema.
- Raw SQL is used for partial unique indexes and PostGIS geometry, and is tested against the real PostGIS container (`tech.md`).

## API contracts

The authoritative route inventory is in `requirements.md` (section "API requirements"). It is the single list. This section records the contract rules the OpenAPI file must encode.

- **Base paths.** Public `/api/v1/organizations/**` (the only prefix the Gateway routes to this service, A-07). Internal `/internal/v1/**`, never routed by the Gateway.
- **Headers.** Request: `Authorization: Bearer`, `x-correlation-id` (generated when absent), `Idempotency-Key` (required on registration, accepted on other creating POSTs), `Accept-Language` (passed through). Response: `x-correlation-id` always. `Cache-Control: no-store` on every response that carries Private_Profile, Private_Contact, Private_Location, Invitation_Code, signed URL or document metadata (SEC-012).
- **Concurrency.** `expectedVersion` in the body of profile, capability and service-area updates. Mismatch returns `VERSION_CONFLICT`.
- **Pagination.** Cursor pagination with opaque `cursor` and `limit`, following section 18 of `docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md`. Defaults come from `listDefaultLimit` and `listMaxLimit`.
- **Errors.** One Safe_Error_Envelope with the stable codes of FS-001 to FS-028. Validation details list field paths and rule names, never submitted values.
- **Response shapes.** Each resource has a separate public shape and private shape (for example `OrganizationPublicView`, `OrganizationMemberView`, `OrganizationAdminView`, `LocationPublicView`, `LocationPrivateView`). No shape contains both public and private location fields. Zod response schemas are the source for the OpenAPI components, so documentation and runtime cannot drift (API-006).
- **Multipart upload.** `POST .../documents` accepts a single file part plus a document-type code. The route overrides the default body limit with the configured maximum (OD-18 for the Gateway side, OD-01 for the value). Without the configured value the route returns `POLICY_NOT_CONFIGURED`.
- **Internal contract.** `MembershipSnapshot` and `EligibilitySnapshot` as defined above. The Gateway's `StubOrganizationServiceClient` fixture must validate against the real response (contract test). A mismatch is raised as a PL-002 change request.
- **Versioning.** New optional fields are additive within `v1`. Removing or renaming a field requires `v2` and a Product Owner decision.

## Event contracts

Producer: `organization-service`. Exchange and routing follow ADR-0007 (Proposed) and the PL-000 design. Each event uses the PL-000 envelope (EVT-001) and a JSON Schema at `libs/contracts/events/<EventType>.v1.schema.json`. Payload fields are listed under "Event payloads" in Data Models.

| Event | Emitted by | Known or likely consumers | Consumer behavior required |
|---|---|---|---|
| `OrganizationVerified`, `OrganizationSuspended`, `OrganizationRejected`, `OrganizationReactivated` | status use cases | Matching, Donation, Reservation, Notification | Update local status projection using `aggregateVersion`, ignore stale or duplicate. Never authorize from the projection. |
| `NgoCapabilitiesChanged`, `OrganizationServiceAreaChanged` | capability and service-area use cases | Matching | Replace the stored capability or area set when `aggregateVersion` is newer. |
| `MembershipChanged` | membership use cases | Notification, Gateway cache invalidation (later) | Gateway authorization never depends on the event (FR-054). |
| `OrganizationRegistered`, `VerificationSubmitted`, `OrganizationPublicProfileChanged` | registration, verification, profile use cases | Notification, Matching (display name) | Idempotent through the inbox. |
| `AuditEventRecorded` | every audit write | Consolidated audit read model (host open, OD-16) | Idempotent through the inbox. |

Rules: payloads carry no private data (EVT-005, enforced by `findPrivateData` in contract tests); the Outbox row is written in the state-change transaction; the relay publishes at-least-once, so consumers deduplicate on `eventId`; `correlationId` travels in the envelope and the AMQP header; poison messages go to the dead-letter queue configured in PL-000. The new event types, scopes and codes are contract additions that need Product Owner acceptance (OD-17).

## Additional sequence diagrams

### Registration

```mermaid
sequenceDiagram
    participant U as Registrant
    participant GW as Gateway
    participant S as Organization_Service
    participant DB as PostgreSQL organization
    U->>GW: POST /api/v1/organizations (Idempotency-Key)
    GW->>S: forward with user token and correlation ID
    S->>S: verify token, account status, Zod validation
    S->>DB: BEGIN
    S->>DB: look up (userId, key)
    alt same key and same payload hash
        S-->>U: 201 original response (no new rows)
    else same key and different payload
        S-->>U: 422 IDEMPOTENCY_KEY_REUSED
    else new key
        S->>DB: insert organization PENDING, profile rows, ADMIN membership
        S->>DB: insert idempotency record, audit_event, outbox OrganizationRegistered
        S->>DB: COMMIT
        S-->>U: 201 organization PENDING
    end
```

### Invitation acceptance

```mermaid
sequenceDiagram
    participant I as Invitee
    participant S as Organization_Service
    participant DB as PostgreSQL organization
    I->>S: POST /api/v1/organizations/invitations/accept {code}
    S->>S: verify token, account status, failed-attempt limit
    S->>S: keyed hash of code
    S->>DB: BEGIN, SELECT invitation by hash FOR UPDATE
    alt unknown, expired, revoked or used
        S->>DB: audit DENIED, COMMIT
        S-->>I: 404 INVITATION_INVALID
    else active membership already exists
        S-->>I: 409 MEMBERSHIP_ALREADY_EXISTS (invitation stays unused)
    else valid
        S->>DB: insert ACTIVE membership, mark invitation ACCEPTED
        S->>DB: membership_history, audit_event, outbox MembershipChanged
        S->>DB: COMMIT
        S-->>I: 200 membership
    end
```

### Membership snapshot for the Gateway

```mermaid
sequenceDiagram
    participant GW as Gateway
    participant S as Organization_Service
    participant DB as PostgreSQL organization
    GW->>S: GET /internal/v1/users/{userId}/membership-snapshot (service token)
    S->>S: verify service token, audience, scope organization:read-membership
    S->>DB: account status, ACTIVE memberships joined to organization status, platform roles
    S-->>GW: 200 MembershipSnapshot (no private data)
```

### Suspension and effect on members

```mermaid
sequenceDiagram
    participant PA as Platform_Admin
    participant S as Organization_Service
    participant DB as PostgreSQL organization
    participant MQ as RabbitMQ
    participant M as Matching and others
    PA->>S: POST /api/v1/organizations/{id}/suspend {reason}
    S->>DB: BEGIN, lock organization row, check transition
    S->>DB: set SUSPENDED, store previous status, status_history, audit_event, outbox
    S->>DB: COMMIT
    S-->>PA: 200
    DB-->>MQ: relay publishes OrganizationSuspended
    MQ-->>M: update projection (never authoritative)
    Note over S: Next member write returns ORGANIZATION_SUSPENDED from the database state
```

## Authentication and authorization

Order of checks on every `/api/v1` request, enforced by middleware before any handler:

1. Correlation ID set or generated.
2. User token verified through the shared `AuthProvider` (SEC-001). Failures: `UNAUTHENTICATED` or `TOKEN_EXPIRED`.
3. Account status read. `DISABLED` returns `FORBIDDEN`.
4. Route class decides next steps: public read of a `VERIFIED` organization (no tenant check), tenant-scoped route (`resolveTenantScope`), Platform_Admin route (`requirePlatformAdmin`), or self-service route (registration, own organizations list, invitation acceptance).
5. Tenant-scoped routes: caller's `ACTIVE` Membership in the route organization, else `NOT_FOUND` plus `DENIED` audit.
6. Role requirement (Admin_Role or member) then Organization status (`SUSPENDED` blocks writes).
7. Resource ownership: the repository query includes the `TenantScope` organization id, so a child resource id from another tenant is simply not found.
8. Purpose, for the two purpose-bound reads (contacts during review, private location).

`/internal/v1` requests run only `requireServiceIdentity` with audience `organization-service` and the scope in the internal route inventory (SEC-005). A user token alone is rejected.

| Capability | Member (staff) | Admin_Role | Platform_Admin | Other authenticated |
|---|---|---|---|---|
| Read own organization public and member fields | yes | yes | yes (any) | public profile of VERIFIED only |
| Read Private_Profile, contacts, exact locations | no | yes | contacts only during review, with purpose | no |
| Write profile, contacts, locations, areas, capabilities | no | yes (not when SUSPENDED) | no | no |
| Invite, change role, remove | no | yes (not when SUSPENDED) | no | no |
| Open case, upload, submit | no | yes | no | no |
| Review, approve, reject, suspend, reactivate | no | no | yes, not if member of that organization | no |
| Disable or enable account | no | no | yes | no |
| Read audit history | no | limited action set | all of that organization | no |

Platform_Admin identity is a platform role record, never a Membership (FR-043, A-10). The Platform_Admin bootstrap is OD-07.

## Security and privacy

- **Public and private separation** is structural: separate tables, separate Zod response shapes, separate repositories for public and private reads (Overview, point 1).
- **No-store.** A shared response helper sets `Cache-Control: no-store` for private shapes, and a contract test fails any route that returns a private shape without it (SEC-012).
- **Secrets.** `INVITATION_CODE_HASH_SECRET` (name proposed) and the Supabase service-role key are read only from environment, listed in `.env.example` as empty placeholders, and registered with the logger redaction list.
- **Invitation code** is generated from a cryptographically secure source, returned once, stored as a keyed hash, compared in constant time, and attempts are limited per user (SEC-006, SEC-007). Failure responses are identical for every cause (Property 7).
- **Document handling.** Content type, size and magic bytes are checked before any byte is stored. Images are re-encoded to drop EXIF and GPS data. Bucket is private. Access is by short-lived signed URL, audited, and `no-store` (FR-071 to FR-090).
- **Consent.** Every storefront grant, revocation and document-review consent writes an append-only `consent_record` with user, purpose, policy version, timestamp and subject.
- **Audit content.** Audit rows hold actor, action, resource identifier, outcome and correlation ID. The `metadata` JSON is built from an allowlist of keys per action, so free text from a request cannot reach it.
- **Logging.** No log line contains token, code, signed URL, address, phone or email. A test captures logs across the whole suite and scans them (AC-029).
- **Reviewer scope.** A Platform_Admin sees contacts only for a case `IN_REVIEW`, with a stated purpose, each read audited (FR-097). Admins have no impersonation (FR-102).
- **Field encryption** beyond database encryption at rest is not designed here (OD-19).

## Reliability

- **Transactions.** Every use case runs one transaction covering the state change, history row, audit row, idempotency record and Outbox rows (EVT-001).
- **Concurrency.** Row locks (`SELECT ... FOR UPDATE`) on the organization row for status changes and last-admin checks, on the invitation row for acceptance, and on the case row for decisions. The partial unique index on `ACTIVE` memberships is the backstop. A serialization or lock failure is retried a bounded number of times inside the use case, then returns `UPSTREAM_UNAVAILABLE`.
- **Idempotency.** Registration by `(userId, Idempotency-Key)`. Other writes by natural keys or state checks (a repeated approve returns `INVALID_STATE_TRANSITION`, not a second event).
- **Outbox.** Relay is the PL-000 mechanism, at-least-once, bounded retries with backoff (ADR-0007). A RabbitMQ outage does not fail writes (FS-027).
- **Storage two-step.** Upload then commit, with compensating delete on commit failure and a reconciliation job for orphans (Risks, FS-028).
- **Fail closed.** Unset policy returns `POLICY_NOT_CONFIGURED`. Dependency outage returns a stable 503. Consumers of the Eligibility_Snapshot fail closed as well (ADR-0003).
- **Rebuild.** Matching can rebuild its projection from the bulk snapshot endpoint (FR-065).
- **Availability targets** are not set, because SLOs are undecided (OD-24).

## Observability

- **Logs.** Structured JSON via `createLogger`, with `correlationId`, route, status, duration and actor `userId` (never email). Domain events log the event type and `aggregateId` only.
- **Metrics** through the existing `createMetricsRegistry` (proposed names): `organization_requests_total{route,status}`, `organization_request_duration_seconds{route}`, `organization_status_transitions_total{from,to}`, `organization_invitation_failures_total`, `organization_document_rejections_total{reason}`, `organization_outbox_unpublished` (gauge), `organization_denied_total{reason}` (tenant and role denials), `organization_policy_unconfigured_total{policy}`. Labels never include organization names, user identifiers or free text.
- **Health.** `/health`, `/ready` and `/metrics` stay as in PL-000. `/ready` adds the Storage dependency as non-critical (degraded, not down) and keeps the database as critical. RabbitMQ stays non-critical (FS-027).
- **Tracing.** `x-correlation-id` HTTP and `correlationId` AMQP header propagate to logs and emitted events (`testing.md`, Messaging tests).
- **Alerts and dashboards** are not defined here because thresholds are SLO-dependent (OD-24).

## Alternatives considered

- **Single `Organization` table with nullable private columns**, instead of separate `PublicProfile`/`PrivateProfile`/`LocationPublic`/`LocationPrivate` tables. Rejected: `security.md`'s P0 rule requires public and private location (and, by the same logic, contact and profile) data to be structurally separate, not merely access-controlled within one row, so that a careless `SELECT *` cannot leak a private field.
- **Gateway-trusted tenant scoping** (reading an organization id the Gateway asserts, instead of re-deriving it from the caller's own membership). Rejected: `security.md` requires every service to validate the user token itself and never derive ownership from a client-supplied id alone; PL-002's own design explicitly expects every downstream service to re-check.
- **Soft eligibility check inside Matching instead of an owner-side Eligibility_Snapshot.** Rejected: `architecture.md`'s reservation-time validation design requires Reservation (and Matching) to read authoritative, not cached-forever, data from the owning service; PL-003 is that owner for status/capability/service-area facts.
- **Allow invented default policy values (e.g., a hardcoded invitation lifetime) to unblock early development.** Rejected: `business-rules.md` explicitly forbids inventing values for items under "Not decided yet"; the fail-closed `POLICY_NOT_CONFIGURED` design keeps the service honest about what is and is not a real decision, at the cost of local/demo environments needing seeded configuration before those flows work end to end.
- **Store Invitation codes in reversible encrypted form instead of a keyed hash**, to allow an admin to "resend" a lost code. Rejected: a one-way keyed hash (`SEC-006`) is the standard control for a single-use secret and matches the OTP-hashing pattern already mandated elsewhere in `security.md`; losing the code means issuing a new invitation, which is an acceptable UX cost for a stronger security property.
- **Signed upload URLs direct from client to Supabase Storage**, instead of server-mediated multipart upload. Rejected for PL-003: `security.md` requires the server to validate content type, size and magic bytes and strip EXIF/GPS before storage, which is not possible if the client uploads directly; server-mediated upload is slower but is the only way to enforce that control.

## Accepted and open decisions

**Accepted in this design** (consistent with approved steering and prior specs, not requiring a new Product Owner decision): public/private data table separation; tenant isolation via mandatory `TenantScope`; fail-closed policy configuration; Prisma + raw SQL for PostGIS; reuse of PL-000's outbox/inbox/audit baseline and PL-002's `AuthProvider`/`ServiceIdentityVerifier` ports; route nesting under `/api/v1/organizations` (per PL-002's existing route table, which routes only that prefix to this service).

**Open, listed in full in `requirements.md`'s "Open decisions for Product Owner"**: OD-01 through OD-24, covering verification evidence rules, decision-reason policy, invitation lifetime/delivery, donor publish-while-pending, suspension policy detail, re-verification triggers, Platform_Admin bootstrap, service-area limits, capability/category catalogs, coordinate precision, consent policy versions, signed-URL TTL, membership limits, retention/deletion, ADR-0002 acceptance, audit read-model host, new event/scope/code contract acceptance, Gateway route/body-size/rate-limit change requests, field-level encryption, new dependency approval, naming/duplicate rules and notification scope. No task in `tasks.md` invents a value for any of these; each blocked task names the specific OD it waits on.
