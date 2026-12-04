# PantryLoop Cross-Service Integration Map

Status: Proposed. Documentation only. This map lists every integration between clients, the Gateway, the domain services, the AI service and external providers that the specs PL-001 to PL-012 define or require. It edits no spec. Each integration names producer, consumer, contract, schema, version, authentication, authorization, idempotency, error behavior, retry policy, data sensitivity and audit. Identifiers `GW-`, `ORG-`, `DON-`, `AI-`, `MAT-`, `RES-`, `FUL-`, `NTF-`, `IMP-`, `ADM-`, `INT-` refer to `PANTRYLOOP-API-CONTRACT-CATALOG.md`. Event names refer to `PANTRYLOOP-EVENT-CATALOG.md`. Entities refer to `PANTRYLOOP-DATA-OWNERSHIP-MATRIX.md`. Owners refer to `PANTRYLOOP-SERVICE-OWNERSHIP-MATRIX.md`.

Contract sources for authentication and headers: `docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md` (authoritative for frontend to Gateway), PL-002 Amendment A1, ADR-0002, ADR-0003, ADR-0007, PL-012.

## 1. Topology

```mermaid
flowchart LR
    subgraph Clients
        WEB["Angular PWA"]
        CAP["Capacitor app"]
        ELE["Electron app"]
    end
    subgraph Edge
        GW["API Gateway PL-002"]
        RDS[("Redis")]
    end
    SBA["Supabase Auth"]
    SBS["Supabase Storage"]
    subgraph Services["Domain services, one schema each"]
        ORG["Organization PL-003"]
        DON["Donation PL-004"]
        MAT["Matching PL-006"]
        RES["Reservation PL-007"]
        FUL["Fulfillment PL-008"]
        NTF["Notification PL-009"]
        IMP["Impact PL-010 and PL-011 admin read models, D9 open"]
    end
    AIS["AI Intelligence PL-005, Python"]
    LLM["External AI providers"]
    MQ{{"RabbitMQ pantryloop.events"}}

    WEB -->|"HTTPS /api/v1"| GW
    CAP -->|"HTTPS /api/v1"| GW
    ELE -->|"HTTPS /api/v1"| GW
    GW --> RDS
    GW -->|"sign-in, refresh, logout proxy, JWKS"| SBA
    GW -->|"membership snapshot, INT-01"| ORG
    GW -->|"proxy, user token, trusted context headers"| ORG
    GW --> DON
    GW --> MAT
    GW --> RES
    GW --> FUL
    GW --> NTF
    GW --> IMP
    GW --> AIS
    RES -->|"reservability INT-06"| DON
    RES -->|"eligibility INT-03"| ORG
    RES -->|"evaluate INT-10, policy INT-11"| MAT
    FUL -->|"snapshot INT-07, private location INT-09"| DON
    FUL -->|"private location INT-05, membership INT-02"| ORG
    FUL -->|"live status INT-12"| RES
    MAT -.->|"rebuild INT-04, INT-08"| ORG
    MAT -.->|"rebuild"| DON
    IMP -.->|"snapshots INT-14, INT-07, membership INT-01"| FUL
    IMP -.->|"bulk audit INT-15, conditional"| ORG
    AIS -->|"membership INT-02"| ORG
    AIS -.->|"image reference, contract missing"| DON
    AIS --> LLM
    ORG --> SBS
    DON --> SBS
    FUL --> SBS
    ORG ==>|"events via outbox"| MQ
    DON ==> MQ
    RES ==> MQ
    FUL ==> MQ
    GW -.->|"AuditEventRecorded, best effort"| MQ
    MQ ==>|"queue per consumer"| MAT
    MQ ==> DON
    MQ ==> RES
    MQ ==> FUL
    MQ ==> NTF
    MQ ==> IMP
```

Solid arrows are synchronous HTTP. Dotted arrows are conditional, missing or reconciliation-only. Thick arrows are RabbitMQ events through each service's transactional outbox. The Gateway never routes `/internal/v1`.

### 1.1 Reserve saga (PL-012 design, Proposed; ADR-0006)

```mermaid
sequenceDiagram
    participant NGO as NGO member
    participant GW as Gateway
    participant RES as Reservation
    participant DON as Donation
    participant ORG as Organization
    participant MAT as Matching
    participant MQ as RabbitMQ
    NGO->>GW: POST /api/v1/reservations with Idempotency-Key RES-01
    GW->>RES: forward with user token
    RES->>DON: GET reservability INT-06
    RES->>ORG: GET eligibility snapshot INT-03
    RES->>MAT: POST evaluate INT-10
    Note over RES: any failure gives 503 or 504 and writes nothing
    RES->>RES: one transaction, unique index on active reservation, outbox row DonationReserved
    RES-->>NGO: 201
    RES->>MQ: DonationReserved
    MQ->>DON: apply availability RESERVED
    alt Donation cannot comply
        DON->>MQ: ReservationRejectedByDonation
        MQ->>RES: status REJECTED
    else Donation complies
        DON->>MQ: DonationUpdated availabilityStatus RESERVED
        MQ->>MAT: projection updated
    end
```

### 1.2 Address disclosure (ADR-0002, Proposed, must be Accepted before PL-007 or PL-008 implementation)

```mermaid
sequenceDiagram
    participant U as Collector or assigned operator
    participant GW as Gateway
    participant FUL as Fulfillment
    participant RES as Reservation
    participant ORG as Organization
    participant DON as Donation
    U->>GW: GET /api/v1/reservations/id/pickup-details FUL-28
    GW->>FUL: routed to Fulfillment, sensitive rate class
    FUL->>ORG: live membership INT-02
    FUL->>RES: live reservation status INT-12
    FUL->>FUL: check hold, assignment, grant, expiry, consent
    FUL->>DON: GET private-location INT-09, scope location:read-private
    DON-->>FUL: address, owner writes its own audit row
    FUL-->>U: address with Cache-Control no-store
    Note over FUL: no cache, no log, no event, audit row has no address
```

## 2. Integration register

Columns: **Producer** is the party that serves or publishes. **Consumer** is the caller or subscriber. **Contract** names the route or event. **Auth** is authentication. **Authz** is authorization. Retry values marked (P) are PL-012 proposals under OD-02 and are not accepted. Sensitivity classes are defined in the Data Ownership Matrix section 2.

### 2.1 Client and Gateway integrations

| ID | Producer | Consumer | Contract | Schema and version | Auth | Authz | Idempotency | Error behavior | Retry policy | Sensitivity | Audit | Source IDs |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| IM-01 | Gateway | Angular API client (web, Capacitor, Electron) | All `/api/v1` routes. Base URL from runtime config. Client rejects any path containing `/internal`. | OpenAPI per service, `v1`. Error envelope schema. | Bearer access token, memory only | Gateway role policy per RT-nn, then service rules | Client sends `Idempotency-Key` on every mutating call, one value per user submission | `UNAUTHENTICATED` redirects to login. `TOKEN_EXPIRED` triggers one single-flight refresh and one replay. `FORBIDDEN` and `ORGANIZATION_SUSPENDED` show in-place state. | One refresh and replay only. No automatic retry of non-idempotent writes. | Varies by route | Gateway emits auth-failure audit (best effort) | Integration Contract sections 5 to 7, 11, 17; PL-001 requirements 16, 19 |
| IM-02 | Gateway | Supabase Auth | Sign-in, refresh, logout proxy (GW-01 to GW-03) | Supabase Auth API. Gateway response shape in Integration Contract section 13.1 | Anon key server-side only. Service-role key never leaves the server. | none (identity provider) | Not stated | `AUTH_PROVIDER_UNAVAILABLE`, `UNAUTHENTICATED`. Refresh credential reuse is rejected. | Not stated. Client single-flight refresh. | SECRET (tokens) | Auth failures on sensitive routes audited | PL-002 R35 to R39; ADR-0008; Integration Contract section 13 |
| IM-03 | Supabase Auth | Gateway and every domain service | JWKS | JWT with `sub`, `role=authenticated`, issuer, audience, algorithm allowlist | Signature verification | Only `role=authenticated` with non-empty `sub`. Anon-key and service-role-key JWTs are rejected. | n/a | `UNAUTHENTICATED`. JWKS check is `fail` only with no cached key. | Cached keys keep verification working | none | none | PL-002 R4 to R9, R27, R32; PL-003 SEC-001 |
| IM-04 | Organization | Gateway | INT-01 `GET /internal/v1/users/{userId}/membership-snapshot` | `MembershipSnapshot`, v1 (shape for `PLATFORM_ADMIN` and disabled account open, PL-002 OD-9) | Service_Token with caller `api-gateway`, scope `organization:read-membership`. The Gateway itself never receives a service token (PL-002 R20). | Gateway applies account-active gate (R31), active-organization validation (R13), coarse role policy | n/a (read) | Dependency down: fail closed `UPSTREAM_UNAVAILABLE` 503. Disabled account: `FORBIDDEN` 403. | Short-TTL cache with fail-closed on miss and dependency down. TTL undecided (OD-5). | CONFIDENTIAL | none | PL-002 R11, R31, N6, C-14; PL-003 inventory |
| IM-05 | Domain services | Gateway | Proxy to the owning prefix per RT-nn. Gateway strips client `X-User-Id`, `X-User-Roles`, `X-Active-Organization-Id` and sets validated values. | HTTP | User token forwarded. Services re-validate. | Each service authorizes independently. Headers are hints, never proof. | `Idempotency-Key` forwarded unchanged | `UPSTREAM_UNAVAILABLE` 503, `UPSTREAM_TIMEOUT` 504, `UPSTREAM_INVALID_RESPONSE` (proposed). Owner codes pass through with status and `Retry-After`. | Gateway does not retry. Timeout classes unset. | Varies. Responses with upstream `no-store` are not logged or cached (R30). | Gateway audit for 401 on sensitive routes and `PLATFORM_ADMIN` actions | PL-002 R1, R18, R26, R30, R34, R54, R55, R68; A1.4, A1.6 |
| IM-06 | Redis | Gateway | Rate-limit counters, `general` and `sensitive` classes | Redis keys, internal | `REDIS_URL` | n/a | n/a | Redis down: `/ready` degraded. `sensitive` class still limited (R40). | Fail behavior defined by PL-002 | INTERNAL | none | PL-002 R21, R22, R27, R40 |
| IM-07 | Gateway | RabbitMQ then admin read model | `AuditEventRecorded` | `AuditEventRecorded.v1` (schema file not yet created) | `RABBITMQ_URL` | n/a | Best effort, no local outbox (PL-002 OD-8) | Publication failure never fails or delays the client response | None. A lost event is not recovered (SO-03). | INTERNAL, no private data | This is the audit | PL-002 R28, R59, C-11 |
| IM-08 | Gateway | Admin console routes (D9 conditional) | `/api/v1/audit/**`, `/api/v1/admin/**` to Impact | OpenAPI of Impact `admin-read-models` | User token | `PLATFORM_ADMIN` only. Denied by default until D9 and OD-11 are approved. | Backfill requires a key | 403 `FORBIDDEN` plus `DENIED` audit | none | INTERNAL. NS. | `AUDIT_SEARCHED`, `READ_MODEL_BACKFILL_REQUESTED` | PL-002 RT-31 to RT-33; PL-011 API-007, FR-001, FR-002 |

### 2.2 Synchronous internal integrations (`/internal/v1`)

All use a Service_Token with the provider as audience and exactly the listed scopes, plus `x-correlation-id` (PL-012 FR-062). A user token alone gets 403 `FORBIDDEN`. An expired or malformed token gets 401 `UNAUTHENTICATED` (PL-003 SEC-005; PL-004 FS-023, FS-024). Providers compute snapshots from authoritative rows with no cache (PL-012 FR-066). Timeout classes FAST 2000 ms and STANDARD 5000 ms are proposals (P). A state-changing caller that hits a timeout or outage fails closed with `UPSTREAM_TIMEOUT` 504 or `UPSTREAM_UNAVAILABLE` 503, writes nothing and does not retry inside the request (PL-012 FR-063). The client retries with the same `Idempotency-Key`.

| ID | Producer | Consumer | Contract | Schema and version | Authz and scope | Idempotency | Error behavior | Retry and timeout | Sensitivity | Audit | Source IDs |
|---|---|---|---|---|---|---|---|---|---|---|---|
| IM-10 | Donation | Reservation | INT-06 reservability | `ReservabilitySnapshot` canonical (PL-012), v1. Differs from PL-007 expectation (ACC-06). | `donation:read-reservability` | n/a (read) | Not reservable: 409 `DONATION_NOT_RESERVABLE` mapped by Reservation. Outage: 503. | FAST (P). No in-request retry. | INTERNAL | Reservation audit on create | PL-004 FR-090; PL-007 FR-001, FR-005; PL-012 FR-064 |
| IM-11 | Organization | Reservation, Matching | INT-03 eligibility snapshot | `EligibilitySnapshot` canonical, v1 | `organization:read-snapshot` | n/a | Not eligible: `NOT_ELIGIBLE` 422 mapped by Reservation | FAST (P) | INTERNAL | none | PL-003 inventory; PL-007 FR-013; PL-012 F-08 |
| IM-12 | Matching | Reservation | INT-10 evaluate, INT-11 active policy | Request is the two snapshots plus `policyVersionId?`. Response `{result, failedChecks, score?, policyVersionId}`. A pure function. | `matching:evaluate`, `matching:read-policy` | n/a | `NOT_ELIGIBLE` with stable failed-check codes. `POLICY_NOT_CONFIGURED` 503. | FAST (P) | INTERNAL | none | PL-006 inventory, FR; PL-007 FR-006; PL-012 F-08 |
| IM-13 | Organization | Reservation, Fulfillment, Donation, AI (PL-005), Impact (PL-010, PL-011) | INT-02 membership check, INT-01 snapshot | `MembershipSnapshot` or membership row | `organization:read-membership`. Catalog lists gateway, reservation, fulfillment, donation only (SO-08). | n/a | Not a member: caller returns `FORBIDDEN` or `NOT_FOUND` per spec. Outage: 503. | FAST (P) | CONFIDENTIAL | none | PL-003; PL-002 A1.5 SC-01 |
| IM-14 | Reservation | Donation, Matching, Fulfillment | INT-12 active reservation by donation | `ReservationSnapshot` (renamed route proposed, F-21) | `reservation:read-snapshot` | n/a | Outage: Fulfillment disclosure fails closed `UPSTREAM_UNAVAILABLE` (PL-008 FR-099) | FAST (P) | INTERNAL | none | PL-007 inventory; PL-008 FR-093, FR-099 |
| IM-15 | Donation | Fulfillment | INT-07 snapshot on `ReservationAccepted` | Donation snapshot, v1 | `donation:read-snapshot` | n/a | Snapshot failure: create nothing, write no Inbox row, retry then dead-letter (PL-008 FR-003) | FAST (P) | INTERNAL | Fulfillment audit | PL-004 FR-091; PL-008 FR-001, FR-003 |
| IM-16 | Donation, Organization | Fulfillment | INT-09 and INT-05 private location | `PrivateLocation` (exact address, coordinates, instructions), v1 | `location:read-private` (PL-002 SC-03). PL-012 renames per provider (ACC-07). Grant identifier is the opaque `purposeRef`. | n/a | Owner unavailable: `UPSTREAM_UNAVAILABLE`, nothing from cache | FAST (P). No cache. | **PRIVATE-P0. `no-store`.** Never logged, never in URL, event, notification, audit or idempotency record. | Owner writes an audit row for every internal read. Fulfillment writes `DISCLOSED` or `DENIED` with no address. | ADR-0002; PL-004 FR-093; PL-008 FR-094 to FR-099 |
| IM-17 | Donation, Organization | Matching | INT-08 and INT-04 paged snapshots for projection rebuild | Snapshot pages, cursor | `donation:read-snapshot`, `organization:read-snapshot` | n/a | Interrupted rebuild resumes from the last cursor with no partial state shown as final (PL-006 FS-015) | STANDARD (P) | PUBLIC or INTERNAL | none | PL-006 FR-007, FS-015; PL-012 FR-095 |
| IM-18 | Donation, Fulfillment | Impact | INT-07, INT-14 snapshots for rebuild and reconciliation RJ-05 | Snapshot pages | `donation:read-snapshot`, `fulfillment:read-snapshot` | n/a | See reconciliation rules | STANDARD (P) | INTERNAL | Reconciliation audit | PL-012 RJ-05; conflicts with PL-010 FR-011 (SO-14) |
| IM-19 | Fulfillment | Reservation | INT-13 by reservation (reconciliation RJ-01) | Fulfillment snapshot | `fulfillment:read-snapshot` | n/a | Drift reported, repair is republish only | STANDARD (P) | INTERNAL | System-actor `AuditEventRecorded` on unrepairable drift | PL-012 RJ-01, FR-091, FR-092 |
| IM-20 | Each Node service | Impact admin read model (D9 conditional) | INT-15 `GET /internal/v1/audit-events` | Audit page, no private data | `audit:read-bulk` | Backfill is idempotent on `sourceAuditEventId` | `SOURCE_NOT_AVAILABLE` 422 when a source has no route. `UPSTREAM_UNAVAILABLE` 503. | STANDARD (P). Backfill is safe to repeat. | INTERNAL | `READ_MODEL_BACKFILL_REQUESTED` | PL-011 FR-058, CR-ALL-1, FS-008, FS-011 |
| IM-21 | Organization | Impact | INT-01 membership snapshot for Role_Scope on every report request | `MembershipSnapshot` | `organization:read-membership` (not in catalog callers, SO-08) | n/a | Unavailable: `UPSTREAM_UNAVAILABLE` 503 | FAST (P) | CONFIDENTIAL | none | PL-010 SEC-002, design L55; PL-011 FR-001, FR-008 |

### 2.3 AI integrations (PL-005)

| ID | Producer | Consumer | Contract | Schema and version | Auth and authz | Idempotency | Error behavior | Retry and timeout | Sensitivity | Audit | Source IDs |
|---|---|---|---|---|---|---|---|---|---|---|---|
| IM-30 | AI Intelligence | Gateway then donor client | AI-01 to AI-07 | Pydantic response models with confidence, uncertainty and explicit suggestion markers. OpenAPI `services/ai-intelligence-service/openapi.yaml`. | User token re-validated in Python. Live membership in `DONOR_ADMIN` or `DONOR_STAFF`. Gateway `sensitive` class, timeout class `ai`. | Required on every analysis `POST` | Low confidence and unknown item return uncertainty, not a guess. Provider failure returns stable `AI_PROVIDER_*`. The donor can still create a listing manually (manual fallback). | Provider chain with retry and fallback inside the service. Gateway `ai` timeout must exceed the chain's worst case (C-13), value unset. | CONFIDENTIAL. NS. | Append-only `ai_analysis_record`. No `AuditEventRecorded` (SO-11). | PL-005 FR-021 to FR-025, SEC-001 to SEC-006; PL-002 C-13 |
| IM-31 | Organization | AI Intelligence | INT-02 membership check | Membership row | Service_Token `organization:read-membership`, which needs a Python-side signer (PL-002 R56, C-09). The header contract in PL-005 (Gateway-forwarded claim) is rejected by PL-002. | n/a | `FORBIDDEN` or `NOT_FOUND` | FAST (P) | CONFIDENTIAL | none | PL-005 SEC-002, OD-06, OD-08; PL-002 C-09 (ACC-12) |
| IM-32 | Donation | AI Intelligence | Image_Reference issuance and image fetch | **No contract defined** | Signed reference with signature, expiry, donor and organization binding (PL-005 FR-041, FR-090) | n/a | Until defined, `IMAGE_REFERENCE_INVALID` 422 | n/a | CONFIDENTIAL image bytes, transient, never stored by AI | none | PL-005 FR-040, FR-041, FR-090; PL-012 F-18, OD-16 (SO-09) |
| IM-33 | External AI providers | AI Intelligence | Provider chain behind an adapter | Provider API | `AI_API_KEY` server-side only | n/a | `AI_PROVIDER_TIMEOUT`, `AI_PROVIDER_UNAVAILABLE`. Raw provider error content never returned. | Per-provider timeout (`AI_TIMEOUT_MS`), bounded retries, next provider | Donor-derived content leaves the platform to the provider (no spec states a data-processing term) | Provider name and model metadata in the record | PL-005 FR-021 to FR-025, SEC-004 |

### 2.4 Storage integrations

| ID | Producer | Consumer | Contract | Auth and authz | Error behavior | Sensitivity | Audit | Source IDs |
|---|---|---|---|---|---|---|---|---|
| IM-40 | Supabase Storage (private buckets) | Organization (verification documents, ORG-33, ORG-36), Donation (images, DON-08, DON-11), Fulfillment (evidence, FUL-12, FUL-13) | Server-side upload after content-type, size and magic-byte checks and EXIF and GPS stripping. Clients receive signed URLs with expiry `STORAGE_SIGNED_URL_TTL_SECONDS` (value set in the owning spec). | Service-role key server-side only. Object keys generated by the service, never client-supplied. | `STORAGE_UNAVAILABLE` 503 (Organization, Donation). Fulfillment returns `UPSTREAM_UNAVAILABLE` 503 (FS-019). Upload succeeded but commit failed: compensating delete (PL-004 FS-027). | CONFIDENTIAL | Audit event per access | PL-003 DO-003, SEC-008, PRV-004, PRV-005; PL-004 SEC-007, SEC-013, FS-027; PL-008 FR-070, FS-019; `security.md` |

### 2.5 Asynchronous integrations (RabbitMQ)

Common mechanics for every row: producer writes the event to its outbox in the same transaction as the state change. A relay publishes at least once with publisher confirms. The consumer writes `(eventId, consumer)` in the Inbox in the same transaction as the effect. Duplicates are acknowledged without effect. Transient failures are retried with bounded exponential backoff and full jitter, then dead-lettered. Schema-invalid, forbidden-field or unsupported-version messages are dead-lettered at once with no Inbox row. Broker credentials come from environment configuration (PL-012 SEC-004). Payloads carry no PRIVATE-P0. Schemas: `libs/contracts/events/<EventType>.v1.schema.json` (none created yet). Retry numbers are in the Event Catalog section 1.

| ID | Producer | Consumer | Events | Authorization and ordering | Idempotency and effect | Failure behavior | Audit | Source IDs |
|---|---|---|---|---|---|---|---|---|
| IM-50 Reserve | Reservation, Donation | Donation, Reservation, Matching, Impact, Notification | `DonationReserved`, `DonationUpdated`, `ReservationRejectedByDonation` | CROSS_AGGREGATE_GUARDED. Donation applies only if `validatedDonationVersion` matches and the donation is reservable. Terminal_Marker handles release-before-reserve (proposed). | One active reservation per donation by partial unique index. Replayed key returns the original result. | Donation cannot comply: emits `ReservationRejectedByDonation`, Reservation becomes `REJECTED`, which frees the slot. Impact must clear the reserved quantity (F-03). | Audit rows in both services | ADR-0006; PL-004 FR-080, FR-081; PL-007 FR-020, FR-021; PL-012 FR-070 to FR-074 |
| IM-51 Cancel and expire | Reservation, Donation | Donation, Fulfillment, Impact, Notification | `ReservationCancelled`, `ReservationExpired`, `DonationUpdated`, `PickupDetailsRevoked`, `IncidentOpened` | Donation releases only when `reservationId` equals the stored one. Fulfillment cancels before `HANDED_OVER`, otherwise opens an incident `UPSTREAM_CANCELLED_AFTER_CUSTODY`. | Release is idempotent. Sweep excludes custody and completed reservations (needs F-01). | System-initiated release on `DonationCancelled`, `OrganizationSuspended` or terminal Fulfillment failure is **not applied** until the Product Owner decides OD-06. | Reason and actor audited | PL-007 FR-040, FR-050; PL-008 FR-005, FR-006; PL-012 FR-074, FR-075, FR-079, F-12 |
| IM-52 Collect and complete | Reservation, Fulfillment | Fulfillment, Reservation, Donation, Impact, Notification | `ReservationAccepted`, `PickupDetailsAuthorized`, `FulfillmentPickedUp`, `FulfillmentDelivered`, `RecipientReceiptConfirmed`, `DonationCompleted` | Only Fulfillment emits `DonationCompleted`, once per fulfillment (unique constraint), only after receipt and reconciliation. Delivery alone never completes or counts as impact. | `ReservationAccepted` creates one Fulfillment per reservation (unique `reservationId`). | `PickupDetailsAuthorized` may arrive before `ReservationAccepted`. Fulfillment stores it independent of order. | Fulfillment audit | PL-008 FR-001 to FR-004, FR-060; PL-012 FR-076 to FR-078, FR-085, FR-087 |
| IM-53 Organization status and membership | Organization | Matching, Donation, Reservation, Fulfillment, Notification, Impact | `OrganizationVerified`, `OrganizationRejected`, `OrganizationSuspended`, `OrganizationReactivated`, `NgoCapabilitiesChanged`, `OrganizationServiceAreaChanged`, `MembershipChanged` | OWNER_VERSION projections. Projections never authorize. | Version-guarded apply. Fulfillment revokes grants at once on suspension or member removal. | Matching misses `OrganizationReactivated` today (F-17). Payloads lack `organizationType` (F-17). | Organization audit | PL-003 EVT-001 to EVT-008; PL-004 FR-087; PL-006 EVT-001; PL-008 FR-007 |
| IM-54 Discovery feed | Donation | Matching | `DonationPublished`, `DonationUpdated`, `DonationPaused`, `DonationCancelled`, `DonationExpired` | OWNER_VERSION. Availability comes only from Donation events (F-04, F-05). | Rebuild from `donations/snapshots` | Stale or duplicate event is a no-op. | none | PL-006 FR-001 to FR-007; PL-012 F-04, F-05, F-10 |
| IM-55 Notification fan-out | All domain producers | Notification | 14 events declared by PL-009, nine Fulfillment events deferred | Recipients resolved from payload and local preferences only, no synchronous call | Inbox dedup. Mark-read idempotent. | Template missing: `TEMPLATE_MISSING` attempt, no notification. Recipient source missing for users (F-15). | `AuditEventRecorded` informational | PL-009 FR-001 to FR-009; PL-012 F-15 |
| IM-56 Impact feed | Donation, Reservation, Fulfillment, Organization | Impact | See Event Catalog consumer view | Impact counts only recipient-confirmed quantity. Quantities stay in separate columns. Replayed completion does not double count. | Per-source watermarks (must be per source aggregate, F-14). | Event with no prerequisite is retried, then dead-lettered. | Impact audit | PL-010 FR-001 to FR-011, EVT-005; `testing.md` Impact tests |
| IM-57 Audit feed (D9 conditional) | Every producer of `AuditEventRecorded` and status events | Impact admin read model | `AuditEventRecorded` and 15 other events (Event Catalog section 4) | Derived tables only | Idempotent on `sourceAuditEventId`. Rebuild by Backfill (IM-20). | Dead-letter on schema or guard failure. Read routes keep working with aging freshness. | Per-service audit remains authoritative | PL-011 EVT-001 to EVT-006, FS-012, FS-015, DUP-06 |
| IM-58 Reconciliation and DLQ | Each service | Same service | Republish of unchanged outbox rows, rebuild from owner snapshot, DLQ replay with `x-replay-count` | Operator credentials, private network. Repairs never change a business status. | Replay keeps `eventId` and `correlationId`. Capped at the replay maximum (P). | Refused above the cap | Every invocation audited | PL-012 FR-090 to FR-095, SEC-003, RJ-01 to RJ-07 |

### 2.6 Console and platform integrations

| ID | Producer | Consumer | Contract | Auth and authz | Idempotency and errors | Sensitivity | Source IDs |
|---|---|---|---|---|---|---|---|
| IM-60 | Owning services (Organization, Donation, Reservation, Fulfillment, Matching, Impact) | Admin console (`libs/frontend/features/admin`) | Owner routes ORG-37 to ORG-46, DON-16, DON-17, RES-10, FUL-11, FUL-16, MAT-07, MAT-08, IMP-04, IMP-09 | `PLATFORM_ADMIN` through the Gateway only. The console never calls `/internal/v1`. | A new key per action. On `INVALID_STATE_TRANSITION`, `ORGANIZATION_SUSPENDED`, `VERSION_CONFLICT` or `FORBIDDEN` the console shows the stable code, reloads owner state and does not retry with a new key. A route not yet delivered shows `FEATURE_NOT_AVAILABLE`. | Varies | PL-011 FR-010 to FR-014, FR-060, FS-013, FS-014, NFR-011 |
| IM-61 | Gateway | Capacitor and Electron clients | CORS origins `capacitor://<hostname>`, `https://<hostname>`, `app://pantryloop`. Body-mode credential delivery with `X-Client-Platform`. | Refresh credential in OS secure storage (Capacitor) or `safeStorage` in the main process (Electron). Access token in memory. | `Origin` allowlist, never `*`. | SECRET | Integration Contract sections 13, 14; ADR-0008; ADR-0010; PL-014 |
| IM-62 | Each Node service | PostgreSQL (own schema) | Prisma over `<service>_rt`. Migrations over `<service>_mig` on a direct connection. PostGIS through explicit SQL. | Per-service roles. No cross-schema rights. | Database unavailable: `/ready` fails, `UPSTREAM_UNAVAILABLE` 503. | Varies | PL-000 design "Data access"; ADR-0005 |

## 3. Findings

Severity: S1 breaks a critical invariant or can lose state. S2 an integration cannot work as written. S3 naming, documentation, hygiene. All OPEN. No spec is edited. Findings in the other four documents apply here and are cross-referenced by ID rather than repeated: SO-01 to SO-14, DM-01 to DM-09, ACC-01 to ACC-16, EC-01 to EC-11.

| ID | Sev | Finding | Source spec IDs | Proposed resolution (not applied) |
|---|---|---|---|---|
| CSI-01 | S2 | ADR-0002, ADR-0003, ADR-0005, ADR-0006 and ADR-0007 are Proposed. ADR-0002 must be Accepted before PL-007 or PL-008 implementation starts. Integrations IM-16 and the disclosure routes FUL-28 and FUL-29 are blocked until then. Every integration in sections 2.2 and 2.5 relies on these ADRs. | `adr/README.md`; ADR-0002; PL-003 inventory ("blocked until ADR-0002 Accepted"); PL-004 FR-093; PL-008 deps | Product Owner accepts or amends the ADRs. |
| CSI-02 | S2 | The service-token mechanism is a proposal. The signer, verifier, key distribution, scope catalog (SC-01 to SC-10) and a language-neutral token format for the Python service are not accepted. PL-000 delivers only the interface and a non-cryptographic test double. | ADR-0003 section 5; PL-002 R19, R20, R56, A1.5, OD-7; Baseline Inspection (service-identity item) | Accept the PL-002 mechanism before any `/internal/v1` route is built. |
| CSI-03 | S2 | The canonical event catalog and the PL-000 library change are not accepted. PL-012 changes the semantics of `Inbox`, `AmqpConsumer.emit` and `OutboxStore`, which PL-000 accepted. Change control applies. No consumer should be written against the old two-argument `Inbox.process`. | PL-012 F-07, F-26, OD-01, OD-19, Risks | Product Owner approves PL-012 OD-01 and OD-19 first. |
| CSI-04 | S2 | The Reserve path has three synchronous dependencies, all fail closed. The Gateway does not rate-limit the internal evaluate route. Timeout values and the Gateway `ai` and `upload` timeout classes are unset. | PL-012 FR-063, OD-02; PL-006 SEC-005; PL-002 C-07, C-13, R25 | Product Owner accepts the timeout classes. |
| CSI-05 | S2 | Gateway authorization uses a cached membership snapshot. A removed member or reassigned operator can be accepted by the Gateway until the TTL ends, although `testing.md` requires immediate loss of access. Services re-check live, so no domain action is unprotected. The suspended-organization rule blocks reads that PL-003 and PL-004 want to leave open. | PL-002 N6, C-02, C-14, OD-5, OD-11; `testing.md` privacy tests | Decide TTL and the `BLOCK_UNSAFE_METHODS` mode. |
| CSI-06 | S2 | The admin read-model integrations (IM-08, IM-20, IM-57) depend on four unbuilt pieces: the D9 decision, the `AuditEventRecorded` schema, `audit:read-bulk` in every service, and Gateway entries. | PL-011 CR-ALL-1, CR-CON-1, CR-GW-1, API-007; PL-002 C-10, C-11, GCR-13 | Resolve D9 first. |
| CSI-07 | S3 | No spec authenticates the producer of an event beyond broker credentials. The specs read do not define per-service publish permissions on the shared exchange `pantryloop.events`. Consumers treat content as data and validate the schema (PL-012 SEC-006). | PL-012 SEC-004, SEC-006; ADR-0007 | State whether broker users and permissions are per service. |
| CSI-08 | S3 | Frontend platform integrations rest on open decisions: session storage model (OD-1), Gateway-proxied auth (OD-3, default applied), Electron origin `app://pantryloop` (PL-001 OD-F9), clock-skew and cache TTL values. | Integration Contract section 15, OD-1 to OD-10; ADR-0008; ADR-0010; PL-001 OD-F9 | Product Owner decisions. |
| CSI-09 | S3 | Signed-URL expiry (`STORAGE_SIGNED_URL_TTL_SECONDS`) is set "in the owning spec". PL-008 leaves it open (OD-06). The other two owners' values were not verified in this review. | `security.md` Storage; PL-008 OD-06 | Each owner sets the value or defers it explicitly. |
| CSI-10 | S3 | Notification channels beyond in-app (email, WhatsApp, push, SMS) are stored-but-inactive toggles with a `ChannelSender` port and no external integration. No integration exists to document. | PL-009 FR-044, FR-051, FR-052 | none |
| CSI-11 | S3 | External AI providers receive donor-derived content. No spec states a data-processing or retention condition for the provider. | PL-005 FR-021 to FR-025, SEC-004 | Product Owner decides provider terms before real use. Demo data is synthetic (`product.md`). |

### 3.1 Inherited findings that shape integrations (PL-012 Findings register, all OPEN)

| PL-012 ID | Sev | Integration affected |
|---|---|---|
| F-01 | S1 | IM-52, IM-51: Reservation never completes and can expire a custody reservation. |
| F-02 | S1 | IM-50: `DonationReserved` lacks `validatedDonationVersion`. |
| F-03 | S1 | IM-50, IM-56: rejected reservation stays counted in Impact. |
| F-04, F-05 | S1 | IM-54: version-space collision and missing availability event. |
| F-06 | S1 | IM-50, IM-51: release-before-reserve race. |
| F-07 | S1 | IM-50 to IM-57: Inbox outside the effect transaction. |
| F-08 | S2 | IM-10 to IM-12: reserve-time contract mismatch. |
| F-09, F-10 | S2 | IM-52, IM-54, IM-56: payload keys. |
| F-11, F-16, F-17 | S2 | IM-53, IM-57: topology and payload gaps. |
| F-12, F-13, F-14 | S2 | IM-51, IM-56: system-initiated release, Hold release, funnel end. |
| F-15 | S2 | IM-55: Notification recipients. |
| F-18 | S2 | IM-32: Image_Reference. |
| F-19 | S2 | IM-08: Gateway prefixes. |
| F-20 to F-26 | S3 | Documentation and naming. |

## 4. Source index

Steering: `architecture.md`, `security.md`, `business-rules.md`, `tech.md`, `testing.md`, `coding-standards.md`, `structure.md`, `product.md`.
Docs: `docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md`, `PL-001-PL-002-BASELINE-INSPECTION.md`, `PL-001-PL-002-REVIEW-REPORT.md`, `PL-000-REVIEW-REPORT.md`, ADRs 0001 to 0010.
Specs: `.kiro/specs/pl-000-foundation` to `pl-014-mobile-desktop-packaging` (PL-013 defines tests and release gates only, PL-014 defines packaging with no server-side component).
