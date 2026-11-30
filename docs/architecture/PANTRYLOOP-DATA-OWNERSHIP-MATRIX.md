# PantryLoop Data Ownership Matrix

Status: Proposed. Documentation only, derived from specs PL-000 to PL-014, ADRs 0001 to 0010, steering files and the PL-001/PL-002 Integration Contract. No spec is edited. Contradictions are findings in section 8.

Companion documents: `PANTRYLOOP-SERVICE-OWNERSHIP-MATRIX.md` (who owns what), `PANTRYLOOP-API-CONTRACT-CATALOG.md`, `PANTRYLOOP-EVENT-CATALOG.md`, `PANTRYLOOP-CROSS-SERVICE-INTEGRATION-MAP.md`.

## 1. Scope and method

Every persistent data entity named in a spec data model is listed with one owner. Entity names are the Prisma model names (Node services) or SQL table names (AI service, `ai.*`) used in each spec's Data Models section. Physical table names may differ after migration. Entities in `design.md` data models: PL-003, PL-004, PL-005, PL-006, PL-007, PL-008, PL-009, PL-010, PL-011. PL-002 (Gateway), PL-001 and PL-014 define no database entity. PL-012 defines column contracts that owning services must add (section 5).

Rules every row obeys (`architecture.md`, ADR-0005, PL-000 Property 1):

1. One schema per service, one runtime role (`<service>_rt`, DML on own schema, no DDL) and one migration role (`<service>_mig`, DDL on own schema).
2. A service never reads or writes another service's schema. Cross-service data moves through the owner's `/api/v1` or `/internal/v1` routes, or through events and local projections.
3. User references are opaque UUID text with no foreign key to any other schema (PL-003 design "Database facts").
4. Clients never reach PostgreSQL or the Supabase Data API.

## 2. Sensitivity scale used in this document

No spec defines a data classification scale (finding DM-01). This document assigns one, derived from the cited requirement for each row.

| Class | Meaning | Rule source |
|---|---|---|
| PUBLIC | Safe in marketplace and public views: approximate locality and coordinates, public label, public organization profile of a `VERIFIED` organization, public donation fields | `security.md` "Location privacy"; PL-003 PRV-007; PL-004 route `GET /donations/{id}/public` |
| INTERNAL | Business state with no personal or private-location content: statuses, quantities, codes, versions, policy values | |
| CONFIDENTIAL | Personal identifiers (user IDs), legal names, decision reasons, free-text reasons and statements, document metadata, rendered notification content | PL-003 PRV-006; PL-007 EVT-006 |
| SECRET | Keyed hashes of one-time codes, signed-URL material, service keys | `security.md` "OTP"; PL-003 SEC-006; PL-008 OTP design |
| PRIVATE-P0 | Exact address, exact coordinates, pickup instructions, contact person, phone, email | `security.md` P0 location privacy; PL-003 PRV-001; PL-004 PRV-001, PRV-010 |

PRIVATE-P0 never appears in events, logs, audit rows, notifications, URLs, error messages, idempotency records (PL-008 FR-095) or caches. Responses carrying PRIVATE-P0, SECRET or signed URLs set `Cache-Control: no-store`.

## 3. Access mode vocabulary

| Mode | Meaning |
|---|---|
| Public API | `/api/v1` through the Gateway, user token, Gateway role policy (PL-002 A1.4 RT-nn), service-side authorization |
| Internal API | `/internal/v1`, Service_Token with audience and scope, private network only, never routed by the Gateway |
| Event | Published through the transactional outbox. Payload carries no PRIVATE-P0. |
| Owner only | No route or event exposes the entity. The owning service reads it. |
| Projection | A read-only copy in another service, rebuilt from the owner, never authorizing |

## 4. Entity ownership tables

### 4.1 Organization Service (schema `organization`, roles `organization_rt`, `organization_mig`) PL-003

| Entity | Owner | Sensitivity | Who may read, and how | Writers | Source IDs |
|---|---|---|---|---|---|
| Organization | Organization | INTERNAL | Members (`GET /organizations/{id}`). `PLATFORM_ADMIN` (`?scope=all`). Internal eligibility snapshot (reservation, matching). Status events. | Organization use cases | PL-003 DO-001, routes |
| PublicProfile | Organization | PUBLIC | Any authenticated user for a `VERIFIED` organization (`GET .../public-profile`). Display name in `OrganizationPublicProfileChanged`. | Admin_Role | PL-003 PRV-007, EVT-003 |
| PrivateProfile (`legalName`) | Organization | CONFIDENTIAL | Members per role. `no-store`. Never in events, logs, notifications. | Admin_Role | PL-003 PRV-006, SEC-012 |
| PrivateContact (`name`, `phone`, `email`) | Organization | PRIVATE-P0 | `GET/POST .../contacts` for Admin_Role. `PLATFORM_ADMIN` through `.../verification-cases/{caseId}/private-contacts`. `no-store`. Sensitive rate class (candidate). | Admin_Role | PL-003 PRV-001, SEC-012, SEC-011 |
| LocationPublic (`approxLat`, `approxLng`, `publicLabel`, `storefrontAddress`) | Organization | PUBLIC (storefront address only when a designation consent exists) | Members and public-profile readers. `storefrontAddress` shown only under `StorefrontDesignation`. | Admin_Role | PL-003 PRV-003, design models |
| LocationPrivate (`exactAddress`, `exactLat`, `exactLng`) | Organization | PRIVATE-P0 | Admin_Role route. Internal `GET /internal/v1/organizations/{id}/private-location?purposeRef=` for Fulfillment, scope `location:read-private`, blocked until ADR-0002 is Accepted. `no-store`. | Admin_Role | PL-003 PRV-002, SEC-012; ADR-0002 |
| Location (container) | Organization | INTERNAL | Joins the two parts above. A payload never mixes public and private parts. | Admin_Role | PL-003 API contracts "Response shapes" |
| StorefrontDesignation | Organization | INTERNAL | Owner only. Separate consent from private disclosure. | Admin_Role | `security.md` "Consent records"; PL-003 PRV-003 |
| ConsentRecord | Organization | CONFIDENTIAL (user ID) | No read route in the PL-003 inventory (DM-08). Append-only. | Organization | PL-003 PRV-003, SEC-010 |
| ServiceArea | Organization | INTERNAL | Members read. Matching through `OrganizationServiceAreaChanged` and `organizations/snapshots`. | Admin_Role | PL-003 routes, EVT-003 |
| CapabilityVersion | Organization | INTERNAL | Members read, `GET .../capabilities/versions`. Matching through `NgoCapabilitiesChanged`. Append-only. | Admin_Role | PL-003 SEC-010 |
| Membership | Organization | CONFIDENTIAL | Members (`GET .../members`). Internal membership checks and snapshots. `MembershipChanged` carries `userId`, `role`, `action`. | Admin_Role, self leave | PL-003 routes, EVT-003 |
| MembershipHistory | Organization | CONFIDENTIAL | Owner only. Append-only. | Organization | PL-003 SEC-010 |
| Invitation (`codeHash`) | Organization | SECRET | Admin_Role lists. The plaintext code is returned once at creation and never stored. | Admin_Role, accepting user | PL-003 SEC-006, SEC-012 |
| VerificationCase (`decisionReason`) | Organization | CONFIDENTIAL | Admin_Role (own organization). `PLATFORM_ADMIN` queue. Decision notes stay out of events, logs, notifications. | Admin_Role, `PLATFORM_ADMIN` | PL-003 PRV-006 |
| VerificationDocument (metadata, `storageKey`) | Organization | CONFIDENTIAL | Owner. Bytes in a private Storage bucket. Access only through a signed URL from `GET .../documents/{documentId}/access`. `no-store`. Sensitive rate class. | Admin_Role | PL-003 DO-003, PRV-005, SEC-011, SEC-012 |
| StatusHistory | Organization | CONFIDENTIAL | `GET .../status-history` (Admin_Role, `PLATFORM_ADMIN`). Append-only. | Organization | PL-003 routes, SEC-010 |
| AccountStatus | Organization | CONFIDENTIAL | Gateway and services through the membership snapshot. `PLATFORM_ADMIN` writes. | `PLATFORM_ADMIN` | PL-003 routes; PL-002 R31 |
| PlatformRoleAssignment | Organization | INTERNAL | Snapshot field `platformRoles`. | Organization | PL-003 A-04 (cited by PL-002 C-18) |
| IdempotencyRecord | Organization | see DM-02 | Owner only. | Organization | PL-003 API-003 |
| outbox, inbox, audit_event | Organization | INTERNAL (audit and outbox must hold no PRIVATE-P0) | Owner only. Audit through `GET /organizations/{id}/audit-events` and, if D9 accepted, `GET /internal/v1/audit-events`. | Organization | PL-000 baseline; PL-003 SEC-010 |

### 4.2 Donation Service (schema `donation`) PL-004

| Entity | Owner | Sensitivity | Who may read, and how | Writers | Source IDs |
|---|---|---|---|---|---|
| Donation (food details, statuses, quantities, `createdByUserId`, `reservationId`) | Donation | INTERNAL (`createdByUserId` CONFIDENTIAL, hidden from NGO members) | Donor_Role of owner, `PLATFORM_ADMIN`. Public view for members of a `VERIFIED` NGO (`PUBLISHED` only). Internal reservability and snapshot routes. Events. | Donor_Role | PL-004 DO-001, PRV-007 |
| DonationLocationPublic | Donation | PUBLIC | Public view. `DonationPublished` public block (proposed F-10). Matching projection. | Donor_Role | PL-004 PRV-001; PL-012 F-10 |
| DonationLocationPrivate (`exactAddress`, `exactLat`, `exactLng`, `pickupInstructions`) | Donation | PRIVATE-P0 | `GET /donations/{id}/pickup-location` for Donor_Role only (`no-store`, sensitive class). Internal `GET /internal/v1/donations/{id}/private-location?purposeRef=` for Fulfillment under a grant. | Donor_Role | PL-004 PRV-001, PRV-002, PRV-010, SEC-011 |
| DonationImage (metadata) | Donation | INTERNAL | Donor_Role, listing readers. Bytes in a private bucket. Access through `GET .../images/{imageId}/access` (signed URL, `no-store`). | Donor_Role | PL-004 DO-003, PRV-005, SEC-011 |
| DonationHold | Donation | INTERNAL | Donor_Role (visible effect), `PLATFORM_ADMIN` places and releases. Events `DonationPaused`, `DonationUpdated`. | `PLATFORM_ADMIN`, system on consumed events | PL-004 FR-084 to FR-087 (cited by PL-012 F-13) |
| DonationStatusHistory | Donation | CONFIDENTIAL (`actorUserId`) | `GET /donations/{id}/history`. Append-only. | Donation | PL-004 SEC-009 |
| DonationQuantityHistory | Donation | INTERNAL | Same. Append-only. Original quantity is immutable. | Donation | PL-004 DO-005, SEC-009 |
| DonationRevision | Donation | CONFIDENTIAL | Owner. Append-only. | Donation | PL-004 SEC-009 |
| DonorDeclaration | Donation | CONFIDENTIAL | Owner. Append-only. Declaration text never in events. | Donor_Role | PL-004 PRV-003, EVT-005 |
| FieldProvenance | Donation | INTERNAL | Owner. Marks donor-confirmed over AI values. | Donation | PL-004 design models |
| DonationIdempotencyRecord | Donation | see DM-02 | Owner only. | Donation | PL-004 API-003 |
| outbox, inbox, audit_event | Donation | INTERNAL | Owner only. Audit through `GET /donations/{id}/audit-events`. | Donation | PL-000 baseline |

### 4.3 AI Intelligence Service (schema `ai`, roles `ai_rt`, `ai_mig`, plain SQL migrations) PL-005

| Entity | Owner | Sensitivity | Who may read, and how | Writers | Source IDs |
|---|---|---|---|---|---|
| `ai.ai_analysis_record` (suggestion payload, confidence, uncertainty, provider and model metadata, idempotency key, correlation ID) | AI | CONFIDENTIAL (derived from donor drafts, holds no image bytes or signed reference) | `GET /api/v1/ai/analyses`, `.../{analysisId}` for own organization and `PLATFORM_ADMIN`. `no-store`. Append-only. | AI service | PL-005 DO-001, SEC-006, SEC-008 |
| `ai.analysis_confirmation` | AI | CONFIDENTIAL | Same. Append-only. Field names only, never values. | Donor confirmation route | PL-005 DO-001 |
| `ai.quota_counter` | AI | INTERNAL | Owner only. Mutable counter. | AI service | PL-005 design Data Models |

### 4.4 Matching Service (schema `matching`) PL-006

| Entity | Owner | Sensitivity | Who may read, and how | Writers | Source IDs |
|---|---|---|---|---|---|
| DonationProjection (status, category, quantity, deadline, pickup window, tags, approximate coordinates and precision) | Matching (non-authoritative copy of Donation) | PUBLIC | Marketplace routes for NGO roles of a `VERIFIED` organization. | Events and rebuild from `donations/snapshots` | PL-006 DO-001, DO-003 |
| NgoProjection, NgoProjectionServiceArea | Matching (copy of Organization) | INTERNAL | Evaluate and recommendation logic. | Events and rebuild from `organizations/snapshots` | PL-006 DO-001, DO-003 |
| PolicyVersion (parameters, weights, tie-breakers, reason-code catalog, activation) | Matching (authoritative) | INTERNAL | `GET /match-policies`. Internal `GET /internal/v1/match-policies/active`. | `PLATFORM_ADMIN` | PL-006 DO-001, routes |
| Recommendation cache (if any) | Matching | INTERNAL | Owner only. | Matching | PL-006 DO-001 |
| outbox, inbox, audit_event | Matching | INTERNAL | Owner only. | Matching | PL-006 DO-001 |

### 4.5 Reservation Service (schema `reservation`) PL-007

| Entity | Owner | Sensitivity | Who may read, and how | Writers | Source IDs |
|---|---|---|---|---|---|
| Reservation | Reservation | INTERNAL | NGO of the reservation, donor of the donation, `PLATFORM_ADMIN`. Internal `GET /internal/v1/reservations/{donationId}/active`. Events. | Reservation use cases | PL-007 DO-001, routes |
| StatusHistory | Reservation | CONFIDENTIAL (actor) | `GET /reservations/{id}/status-history`. | Reservation | PL-007 routes |
| NoShowRecord (`appealStatement`, `reportedBy`) | Reservation | CONFIDENTIAL (free text never in events) | Parties and `PLATFORM_ADMIN`. | Parties, `PLATFORM_ADMIN` | PL-007 FR-060 to FR-065, EVT-006 |
| ConsentRecord (donor approval, purpose `PICKUP_ADDRESS_DISCLOSURE_APPROVAL`) | Reservation | CONFIDENTIAL | Owner. Referenced by Fulfillment (SO-07). | Reservation | PL-007 FR-032 |
| IdempotencyRecord | Reservation | see DM-02 | Owner only. | Reservation | PL-007 API-003 |
| DonationProjectionCheckpoint (`donationId`, `aggregateVersion`) | Reservation (version marker only) | INTERNAL | Owner only. | Reservation | PL-007 FR-023 |
| outbox, inbox, audit_event | Reservation | INTERNAL | Owner only. Audit through PL-007 FR-072 route. | Reservation | PL-000 baseline |

### 4.6 Fulfillment Service (schema `fulfillment`) PL-008

| Entity | Owner | Sensitivity | Who may read, and how | Writers | Source IDs |
|---|---|---|---|---|---|
| Fulfillment (status, `isHeld`, quantity ledger: reserved, handed over, partner collected, delivered, recipient received, verified completed) | Fulfillment | INTERNAL | Parties and `PLATFORM_ADMIN`. Internal `by-reservation` and `snapshots` routes. Events. | Fulfillment use cases | PL-008 DO-001, glossary |
| PickupAuthorization | Fulfillment | INTERNAL | Owner only. Created from `PickupDetailsAuthorized`, no address. | Event consumer | PL-008 FR-004 |
| DeliveryTask | Fulfillment | INTERNAL | `PLATFORM_ADMIN`, `DELIVERY_ADMIN`, assigned `DELIVERY_OPERATOR`. Open tasks show public-safe fields only. | Fulfillment | PL-008 FR-020 |
| Assignment | Fulfillment | CONFIDENTIAL (operator user ID) | Same. | `PLATFORM_ADMIN`, `DELIVERY_ADMIN` | PL-008 FR-021 to FR-028 |
| ConsentRecord (kinds `DONOR_PICKUP_CONSENT`, `NGO_DROPOFF_CONSENT`, `DONOR_APPROVAL_REFERENCE`) | Fulfillment | CONFIDENTIAL | Owner only. Append-only. | Fulfillment | PL-008 FR-030, FR-031 |
| LocationAccessGrant (stores no address) | Fulfillment | CONFIDENTIAL | Owner only. Checked live on every disclosure. | Fulfillment | PL-008 FR-090 to FR-102; ADR-0002 |
| Otp (`codeHash`, attempts, expiry) | Fulfillment | SECRET | Owner only. Plaintext never stored or returned except once to the issuing user. | Fulfillment | PL-008 OTP design; `security.md` OTP |
| EvidenceItem (metadata, hash, `storageKey`) | Fulfillment | CONFIDENTIAL | Parties and `PLATFORM_ADMIN` through `GET .../evidence`. Bytes in a private bucket, EXIF stripped. | Parties | PL-008 FR-070, SEC-007 |
| Incident (`reason` free text) | Fulfillment | CONFIDENTIAL | Parties read. `PLATFORM_ADMIN` resolves. Events carry type and identifiers only. | Parties, `PLATFORM_ADMIN` | PL-008 FR-080 to FR-082, EVT-006 |
| QuantityAdjustment | Fulfillment | INTERNAL (`reason` CONFIDENTIAL) | Owner. Append-only. `PLATFORM_ADMIN` writes via `quantity-correction`. | `PLATFORM_ADMIN` | PL-008 FR-083; PL-012 F-09 |
| FulfillmentStatusHistory | Fulfillment | CONFIDENTIAL (actor) | `GET /fulfillments/{id}/history`. | Fulfillment | PL-008 routes |
| IdempotencyRecord | Fulfillment | see DM-02. Must hold no disclosure (PL-008 FR-095). | Owner only. | Fulfillment | PL-008 API-003, FR-095 |
| outbox, inbox, audit_event | Fulfillment | INTERNAL. Disclosure audit rows carry no address (FR-096). | Owner only. | Fulfillment | PL-000 baseline; PL-008 FR-096 |

### 4.7 Notification Service (schema `notification`) PL-009

| Entity | Owner | Sensitivity | Who may read, and how | Writers | Source IDs |
|---|---|---|---|---|---|
| Template (type, locale, version, patterns, `isActive`) | Notification | INTERNAL | Owner only. No route in the PL-009 inventory (see API finding ACC-04). | Owner (mechanism unspecified) | PL-009 FR-020 to FR-024 |
| Preference (user and organization level, channel, enabled) | Notification | CONFIDENTIAL | `GET/PUT /preferences/me`, `GET/PUT /preferences/organizations/{organizationId}` (Admin_Role). | Recipient, Admin_Role | PL-009 FR-040 to FR-045 |
| Notification (`userId`, `organizationId`, rendered title and body, deep link, read state, `sourceEventId`) | Notification | CONFIDENTIAL (content must hold no private address or contact) | Own recipient only (`GET /notifications`, `/activity`). | Event consumer, recipient (read state) | PL-009 FR-030 to FR-036; `security.md` |
| DeliveryAttempt | Notification | INTERNAL | Owner only. | Notification | PL-009 FR-050 to FR-052 |
| outbox, inbox, audit_event | Notification | INTERNAL | Owner only. | Notification | PL-009 DO-001 |

### 4.8 Impact Service (schema `impact`) PL-010 and PL-011

| Entity | Owner | Sensitivity | Who may read, and how | Writers | Source IDs |
|---|---|---|---|---|---|
| DonationImpactState (separate columns: listed, reserved, handed over, partner collected, delivered, recipient confirmed, verified completed; locality label, grid cell, organization IDs) | Impact (projection of verified events) | INTERNAL (locality is coarse) | Role-scoped dashboards and reports. `PLATFORM_ADMIN` unrestricted. | Event consumer | PL-010 DO-001, DO-003, FR-003 |
| QuantityDiscrepancyAdjustment | Impact (projection record). Authority is Fulfillment. | INTERNAL | `PLATFORM_ADMIN` exceptions route. | Event consumer | PL-010 FR-008; SO-06 |
| DashboardAggregateDaily | Impact | INTERNAL | `GET /dashboards/*`, `GET /impact/*`. | Event consumer | PL-010 DO-001 |
| EstimationAssumption (versioned factor, citation, effective range) | Impact | INTERNAL | Used for labelled estimates only. No default value. | Product Owner approved input | PL-010 glossary, FR-041 |
| outbox, inbox, audit_event (Impact's own) | Impact | INTERNAL | `GET /impact/audit-events` (`PLATFORM_ADMIN`). | Impact | PL-010 API-002; SO-02 |
| AdminAuditEvent (consolidated, `metadata`) | Impact `admin-read-models` (conditional on D9) | INTERNAL (must hold no PRIVATE-P0, see DM-06) | `GET /audit/events`, `.../{id}`, `.../sources` (`PLATFORM_ADMIN`, `no-store`). | Event consumer, Backfill | PL-011 DO-001, SEC-006 |
| AdminCaseView | Impact `admin-read-models` (derived) | INTERNAL | `GET /admin/cases`. No write. | Event consumer | PL-011 DO-001, FR-040 |
| AdminRestrictionView | Impact `admin-read-models` (derived) | INTERNAL | `GET /admin/restrictions`. | Event consumer | PL-011 DO-001 |
| AdminProjectionState | Impact `admin-read-models` | INTERNAL | `GET /audit/sources`. | Module | PL-011 DO-001 |
| AdminBackfillRun | Impact `admin-read-models` | INTERNAL | Owner. Written by `POST /admin/read-models/backfill`. | `PLATFORM_ADMIN` | PL-011 DO-001, API-002 |

### 4.9 Gateway, frontend, external stores (no PostgreSQL entity)

| Store | Owner | Sensitivity | Who may read | Source IDs |
|---|---|---|---|---|
| Supabase Auth user records, passwords, sessions, refresh tokens | Supabase Auth | SECRET | Gateway (proxy). No service. | PL-003 DO-004; Integration Contract section 13 |
| Redis: rate-limit counters | Gateway | INTERNAL | Gateway | PL-002 R21, N6 |
| Redis or memory: JWKS cache, membership snapshot cache (short TTL) | Gateway | CONFIDENTIAL (roles, membership) | Gateway. Never authorizes a domain action. | PL-002 N6, R60, C-14 |
| Supabase Storage: verification documents, donation images, evidence | Organization, Donation, Fulfillment (private buckets) | CONFIDENTIAL | Owner. Signed URLs only. EXIF and GPS stripped. | PL-003 DO-003; PL-004 DO-003; PL-008 FR-070; `security.md` Storage |
| RabbitMQ: exchange `pantryloop.events`, per-consumer queues, DLQs, `unroutable.events` | Infrastructure. Message content owned by the producer. | INTERNAL. Content holds no PRIVATE-P0. | Consumers named in the catalog | ADR-0007; PL-012 FR-020 to FR-027 |
| Angular, Capacitor, Electron: access token (memory only), refresh credential (platform secure storage), `/me` context | Frontend adapters | SECRET | The app only | Integration Contract section 13; ADR-0008, ADR-0010 |
| Docker Compose PostgreSQL, Redis, RabbitMQ local volumes | Developer environment | synthetic data only | | PL-000 design |

## 5. Columns and tables required by PL-012 that no owning data model contains yet

PL-012 defines these as contracts that each owning service adds in its own `prisma/` folder when it implements the matching saga step (PL-012 design "Catalog and topology"). They are not in the PL-004, PL-007 or PL-008 data models today.

| Addition | Owner | Source IDs |
|---|---|---|
| `outbox.seq`, `outbox.aggregateId`, `outbox.attemptCount`, `outbox.lastErrorCode` in every service | Each service | PL-012 F-26, FR-031 |
| `ReservationTerminalMarkerRow` | Reservation | PL-012 F-06, FR-053 |
| `DonationTerminalMarkerRow` | Donation | PL-012 F-06, FR-053 |
| `FulfillmentTerminalMarkerRow` | Fulfillment | PL-012 F-06, FR-053 |
| `Reservation.custodyStartedAt`, status `COMPLETED` | Reservation | PL-012 F-01 |
| `ReconciliationRunRow`, `ReplayCounterRow` | Each service that runs a job or a replay tool | PL-012 FR-090 to FR-095, design Data Models |
| `holdKind` (field name) in `DonationPaused`, `DonationUpdated` | Donation (PL-011 names it `holdType`) | PL-012 F-16 |

## 6. Foreign references, projections and copies

Every row is non-authoritative. None may authorize a state change (`architecture.md` "Projection consistency").

| Holder | Copy | Source of truth | Update path | Guard | Source IDs |
|---|---|---|---|---|---|
| Matching `DonationProjection` | Donation public fields, status, tags, approximate location | Donation | Events, rebuild from `/internal/v1/donations/snapshots` | `aggregateVersion` strictly greater | PL-006 FR-001 to FR-007 |
| Matching `NgoProjection` | NGO status, capabilities, service areas | Organization | Events, rebuild from `/internal/v1/organizations/snapshots` | same | PL-006 FR-001 |
| Reservation `DonationProjectionCheckpoint` | Donation ID and version only | Donation | Events | version compare | PL-007 FR-023 |
| Donation `reservationId` | Reference to the current Reservation | Reservation | `DonationReserved`, release events | Terminal_Marker (proposed) | PL-004 model; PL-012 F-06 |
| Fulfillment `reservedQuantity`, donor and NGO IDs, `PickupAuthorization` | Donation snapshot, Reservation events | Donation, Reservation | `ReservationAccepted`, `PickupDetailsAuthorized`, snapshot call | unique `reservationId` | PL-008 FR-001, FR-002, FR-004 |
| Impact `DonationImpactState` | Quantities and statuses from events | Donation, Reservation, Fulfillment | Events only | per-source version, inbox | PL-010 DO-003, FR-001 to FR-011 |
| Notification `Notification` | Rendered text from event fields | Producing service | Events | inbox, private-data guard | PL-009 FR-001 to FR-005 |
| Impact admin views | Audit rows, case status, restrictions | Each owner | `AuditEventRecorded`, status events, Backfill | `sourceAuditEventId` uniqueness, source version | PL-011 DO-003, FR-050 to FR-059 |
| Gateway membership cache | Membership and roles | Organization | Short TTL | fail closed on dependency failure | PL-002 N6, OD-5 |
| Frontend `/me` context | Memberships | Organization via Gateway | `GET /api/v1/me` | re-derived server side per request | Integration Contract section 8 |

## 7. Database role map

| Service | Schema | Runtime role | Migration role | Append-only tables (runtime role has INSERT and SELECT only) | Source IDs |
|---|---|---|---|---|---|
| Organization | `organization` | `organization_rt` | `organization_mig` | `audit_event`, `status_history`, `membership_history`, `consent_record`, `capability_version` | PL-003 SEC-009, SEC-010 |
| Donation | `donation` | `donation_rt` | `donation_mig` | `audit_event`, `donation_status_history`, `donation_quantity_history`, `donation_revision`, `donor_declaration` | PL-004 SEC-008, SEC-009 |
| Matching | `matching` | `matching_rt` | `matching_mig` | `audit_event` | PL-000 baseline; PL-006 DO-002 |
| Reservation | `reservation` | `reservation_rt` | `reservation_mig` | `audit_event` and others per PL-007 design | PL-007 DO-002 |
| Fulfillment | `fulfillment` | `fulfillment_rt` | `fulfillment_mig` | `audit_event` and others per PL-008 design | PL-008 DO-002 |
| Notification | `notification` | `notification_rt` | `notification_mig` | `audit_event` | PL-009 DO-002 |
| Impact | `impact` | `impact_rt` | `impact_mig` | `audit_event` | PL-010 DO-002; PL-011 DO-002 |
| AI Intelligence | `ai` | `ai_rt` | `ai_mig` | `ai.ai_analysis_record`, `ai.analysis_confirmation` | PL-005 SEC-007, SEC-008 |
| API Gateway | none | none | none | none | PL-000 design; PL-002 R60 |

## 8. Findings

Severity scale: S1 breaks a critical invariant or can lose state. S2 an integration or ownership cannot work as written. S3 naming, documentation, hygiene. All findings are OPEN. No spec is edited.

| ID | Sev | Finding | Source spec IDs | Proposed resolution (not applied) |
|---|---|---|---|---|
| DM-01 | S3 | No spec defines a data classification scale. The scale in section 2 is assigned by this document from each cited requirement. | `security.md`; PL-003 PRV-001 to PRV-009; PL-004 PRV-001 to PRV-010 | Product Owner accepts or replaces the scale. |
| DM-02 | S2 | `IdempotencyRecord.responseBody` is an unclassified JSON store in Organization, Donation, Reservation and Fulfillment. PL-003 API-003 and PL-004 API-003 allow the key on other creating `POST` routes. Responses of `POST .../contacts`, `POST .../invitations` (plaintext Invitation_Code returned once) and `POST .../locations` contain PRIVATE-P0 or SECRET data. Only PL-008 FR-095 states that an idempotency record must hold no disclosure. | PL-003 API-003, SEC-006, PRV-001, design `IdempotencyRecord`; PL-004 API-003, design `DonationIdempotencyRecord`; PL-007 design `IdempotencyRecord`; PL-008 FR-095 | Each owning spec states which routes store a response and stores a redacted or hash-only record for routes that return PRIVATE-P0 or SECRET data. |
| DM-03 | S2 | Columns and tables that PL-012 requires (section 5) are absent from PL-004, PL-007 and PL-008 data models. Implementing those specs as written leaves the release-before-reserve race (F-06) and outbox ordering (F-26) open. | PL-012 F-06, F-26, FR-031, FR-053, design Data Models; PL-004, PL-007, PL-008 data models | Apply PL-012 change requests CR-004-C, CR-007-A, CR-008-B, CR-000-B after Product Owner acceptance (PL-012 OD-01). |
| DM-04 | S3 | Retention and deletion are undefined for every entity above (audit, history, idempotency, outbox, inbox, DLQ, notifications, AI records, evidence, documents). `security.md` marks retention "DESIGN IN SPEC". PL-012 assumes no deletion. | `business-rules.md` "Not decided yet"; `security.md` "Data"; PL-012 OD-04, A-04 | Product Owner decides retention per entity class. |
| DM-05 | S2 | Per-service database roles on Supabase PostgreSQL are unvalidated. The PL-001/PL-002 review states ADR-0001 validation "did not pass in full". ADR-0005 depends on per-service roles. Fallback is Amazon RDS PostgreSQL. | ADR-0001; ADR-0005 consequences; `tech.md`; PL-001-PL-002-REVIEW-REPORT section 10 | Complete the ADR-0001 validation before any schema is created on Supabase. |
| DM-06 | S3 | `audit_event.metadata` and `admin_audit_event.metadata` are free-form JSON. Protection against PRIVATE-P0 rests on tests using `findPrivateData`, not on a typed shape. | PL-000 design "audit_event ... metadata without private data"; PL-003 design event payloads ("never free-text metadata"); PL-011 `AdminAuditEvent`, FS-012 | Type the audit metadata per action code and run the private-data guard on every write. |
| DM-07 | S3 | Server-side secrets for keyed hashing of Invitation_Codes (PL-003 SEC-006) have no name in the PL-000 environment inventory, which lists `OTP_HASH_SECRET` only. | PL-003 SEC-006; PL-000 design env inventory; PL-008 NFR-009 | Add a variable name in PL-003 tasks. No value is set. |
| DM-08 | S3 | PL-003 defines `ConsentRecord` with no read route. `security.md` requires a consent record for every grant, and `testing.md` requires a test that one exists. A test can read the table, but no actor can retrieve it. | PL-003 PRV-003, route inventory; `testing.md` privacy tests | State the read path (owner-only plus audit) in PL-003. |
| DM-09 | S3 | PL-010 `DonationImpactState` stores `deliveryOrganizationId`, `localityLabel` and `approxGridCell`. The PL-008 and PL-004 events do not carry these fields. | PL-010 design models, A-02, A-03, OD-02, OD-03; PL-012 F-09, F-10 | Resolved by PL-012 CR-008-C and CR-004-E when accepted. |

### 8.1 Inherited findings that touch data

| PL-012 ID | Effect on data ownership |
|---|---|
| F-01 (S1) | Reservation has no completed status or `custodyStartedAt` column. |
| F-02 (S1) | `DonationReserved` lacks `validatedDonationVersion`, so Donation cannot match its own version. |
| F-07 (S1) | The shared `Inbox` writes its row outside the effect transaction. |
| F-09, F-10 (S2) | Event payloads lack keys that Impact and Matching store. |
| F-15 (S2) | Notification has no data source for recipient resolution. |
| F-23 (S3) | `admin_inbox` against baseline `inbox`. |
