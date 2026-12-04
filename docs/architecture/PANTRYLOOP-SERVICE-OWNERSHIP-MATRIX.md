# PantryLoop Service Ownership Matrix

Status: Proposed. This is a documentation-only consolidation of the specs `.kiro/specs/pl-000-foundation` to `pl-014-mobile-desktop-packaging`, ADRs 0001 to 0010, the steering files and `docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md`. It edits no spec. Every contradiction found is recorded as a finding (section 6) with the source spec IDs. Nothing here is a Product Owner decision unless the "Basis" column says LOCKED.

Companion documents: `PANTRYLOOP-DATA-OWNERSHIP-MATRIX.md`, `PANTRYLOOP-API-CONTRACT-CATALOG.md`, `PANTRYLOOP-EVENT-CATALOG.md`, `PANTRYLOOP-CROSS-SERVICE-INTEGRATION-MAP.md`.

## 1. How to read this document

### 1.1 Relationship to existing documents

| Existing document | What this matrix does with it |
|---|---|
| `PL-001-PL-002-INTEGRATION-CONTRACT.md` section 16 (responsibility table for PL-001, PL-002, PL-003) | Treated as authoritative for the split between frontend, Gateway and Organization on authentication, active-organization context, token storage, CORS and header handling. This matrix repeats those rows in short form (rows 1 to 6) and does not restate their detail. One contradiction with PL-002 is recorded as SO-03. |
| `docs/architecture/adr/0005-microservice-boundaries-and-data-ownership.md` | Source of the service boundary list. Rows 7 to 18 follow it. ADR-0005 is Proposed. |
| `.kiro/specs/pl-000-foundation/design.md` "Service ownership matrix (proposal)" | Superseded in detail by this matrix for rows where a later spec defines more. Differences are findings or inherited findings. |
| `.kiro/specs/pl-002-api-gateway-auth-authorization/requirements.md` Amendment A1 (route registry RT-01 to RT-34, scope catalog SC-01 to SC-10, conflicts C-01 to C-20) | Used as the route and scope authority. Cited as "PL-002 A1 RT-nn", "SC-nn", "C-nn". |
| `.kiro/specs/pl-012-cross-service-integration-reliability/requirements.md` Findings register F-01 to F-26 | Used as the inherited findings register. Cited as "PL-012 F-nn". All 26 are `OPEN` at authoring time in PL-012 (FR-013). They are not repeated here unless this matrix needs them. |

### 1.2 Basis values

| Basis | Meaning |
|---|---|
| LOCKED | Fixed by `.kiro/steering/*.md` (blueprint baseline). Change needs the change-control process in `architecture.md`. |
| Spec | Defined by one or more specs PL-002 to PL-011 that are Proposed or DRAFT. Not yet accepted. |
| Open | The owner is undecided or two specs disagree. See the finding. |

### 1.3 ID conventions

Spec requirement IDs are cited as `PL-nnn <ID>` (for example `PL-004 DO-001`). Findings in this document use `SO-nn` with severity S1 (breaks a critical invariant or can lose state), S2 (an integration or ownership cannot work as written), S3 (naming, documentation, hygiene), the same scale as PL-012.

## 2. Authoritative domain to owner table

"Owner" means the single party that may write the data or decide the status. "Consumers" read through the owner's API or events only. No service reads another service's schema (`architecture.md`, PL-000 A6).

| # | Domain | Owner | Basis | Consumers and non-owners | Source IDs |
|---|---|---|---|---|---|
| 1 | Credentials, passwords, sessions, access and refresh tokens, email verification | Supabase Auth (external) | LOCKED | Gateway proxies sign-in, refresh and logout (ADR-0008 default, OD-3). No service stores credentials. Frontend stores tokens per platform (memory for access token). | `tech.md`; PL-003 DO-004; PL-004 DO-008; PL-002 R35 to R37; Integration Contract sections 1, 13, 16 |
| 2 | Edge enforcement: JWT verification (JWKS, issuer, audience, algorithm, skew), routing, request and correlation IDs, rate limits, CORS, body and timeout classes, versioning, safe error envelope | API Gateway | LOCKED (responsibilities), Spec (details) | Every domain service re-validates the user token itself and enforces its own authorization. The Gateway holds no domain data. | `architecture.md`; PL-002 R1 to R38, R60; PL-002 A1.7 |
| 3 | Active-organization context validation against the caller's memberships | API Gateway validates, Organization Service is the source of truth for memberships | Spec | Resource ownership stays with each owning service (client organization ID is never trusted alone). | PL-002 R12, R13; Integration Contract section 8; `security.md` |
| 4 | Per-resource authorization (role, active account, membership, organization status, ownership, assignment, purpose) | Each owning service for its own resources | LOCKED | Gateway applies only coarse role policy per route prefix (PL-002 A1.4 "policy granularity rule"). | `security.md`; PL-002 A1.7 G-1; PL-003 SEC-002; PL-004 SEC-002; PL-007 SEC-002; PL-008 SEC-001 |
| 5 | Service-to-service tokens (signer, verifier, scope catalog) | PL-002 delivers implementation; interface and test doubles in `libs/backend/common`; each service validates on its own `/internal/v1` | Spec (proposal) | Gateway never receives or routes a service token. | `architecture.md`; ADR-0003 section 5; PL-002 R20, R56, A1.5 |
| 6 | Rate-limit counters, JWKS cache, short-TTL membership snapshot cache | API Gateway (Redis), transient and non-authoritative | Spec | No domain action is authorized from the cache. | PL-002 N6, R60; PL-002 C-14 |
| 7 | Organizations, public profile, private profile (legal name), private contacts, organization locations (public and private parts), storefront designation, service areas, NGO capability versions | Organization Service | LOCKED | Matching holds projections. Fulfillment reads the private organization address only through Organization's owner-side internal read under a Fulfillment grant. | `architecture.md`; PL-003 DO-001, DO-005, DO-007; PRV-002 |
| 8 | Memberships and history, invitations, roles, platform role assignments, account status (`ACTIVE` or `DISABLED`) | Organization Service | LOCKED (memberships, roles), Spec (account status, platform roles) | Gateway reads a membership snapshot. Services read membership checks. | PL-003 DO-001; PL-002 R11, R31 |
| 9 | Organization verification (cases, documents, decision), suspension and reactivation, status history | Organization Service, decided by `PLATFORM_ADMIN` | LOCKED | PL-011 console calls Organization routes and mirrors results. | `business-rules.md`; PL-003 DO-001; PL-011 FR-010 to FR-013, DUP rows |
| 10 | Donations: listing status, availability status, declarations, food details, original and current quantity, quantity history, revisions, field provenance | Donation Service | LOCKED | Matching, Reservation, Impact hold projections or per-request snapshots. | `architecture.md`; PL-004 DO-001, DO-005, DO-007 |
| 11 | Donation exact pickup location and pickup instructions (private), approximate public location | Donation Service (two separate tables) | LOCKED (P0 privacy) | Released only to Fulfillment on `/internal/v1` under a grant (ADR-0002). | `security.md`; PL-004 PRV-001, PRV-002, PRV-010 |
| 12 | Donation images and image bytes (private bucket) | Donation Service | Spec | AI service fetches only through a validated Image_Reference whose issuer is undecided (SO-09). | PL-004 DO-003; PL-005 DO-003, FR-040, FR-090 |
| 13 | Moderation holds on donations (`ORGANIZATION_SUSPENDED`, `FOOD_SAFETY_CONCERN`, `ADMIN_MODERATION`) | Donation Service | Spec | `PLATFORM_ADMIN` places and releases through Donation routes. PL-011 mirrors. | PL-004 glossary "Hold", routes; PL-011 FR-060 |
| 14 | AI suggestions, confidence and uncertainty, provider chain metadata, donor confirmation record, quota counters | AI Intelligence Service (schema `ai`) | LOCKED | Owns no donation truth, eligibility or food-safety claim. | `architecture.md`; PL-005 DO-001 to DO-005 |
| 15 | Eligibility policy versions, deterministic scoring, explanations, marketplace discovery projections (donation and NGO) | Matching Service | LOCKED | Reservation calls `eligibility/evaluate` (pure function over supplied snapshots). Projections never authorize. | `architecture.md`; PL-006 DO-001 to DO-004 |
| 16 | Reservation status, active-reservation uniqueness, deadlines, cancellation, release, no-show records and appeals, donor approval and its consent record | Reservation Service | LOCKED | Donation applies availability after consuming events. Fulfillment consumes `ReservationAccepted` and `PickupDetailsAuthorized`. | `architecture.md`; ADR-0006; PL-007 DO-001, FR-032, FR-060 to FR-065 |
| 17 | Fulfillment mode, tasks, assignments, collector designation, OTP, evidence, handover, partner pickup, delivery, receipt, quantity ledger, reconciliation, verified completion, `DonationCompleted` emission | Fulfillment Service | LOCKED | Reservation, Donation, Impact react to events. | `architecture.md`; PL-008 DO-001, EVT-003; PL-012 FR-087 |
| 18 | Location access grants and the consent record each grant references | Fulfillment Service (grant). Consent for self-pickup approval is written by Reservation and referenced by Fulfillment. | LOCKED (grant owner), Open (ADR-0002 Proposed) | Disclosure routes live in Fulfillment. Owners of the address serve it under scope `location:read-private`. | `security.md`; ADR-0002; PL-008 FR-031, FR-090 to FR-102; SO-07 |
| 19 | Incidents (aggregate, lifecycle, resolution, events) and quantity discrepancy records | Fulfillment Service | LOCKED | PL-011 holds a read-only Case_View. See section 3. | `architecture.md`; PL-008 FR-080 to FR-086; PL-011 DUP-02, DO-004 |
| 20 | Notification templates, preferences, notifications (in-app), read state, delivery attempts | Notification Service | LOCKED | Event-driven only. Owns no organization, membership or domain data. | `architecture.md`; PL-009 DO-001 to DO-005 |
| 21 | Impact projections from verified events: quantity funnel per donation, dashboards, estimation assumptions, impact audit history | Impact Service | LOCKED | Read and report only. Estimates are labelled and use configurable assumptions. | `architecture.md`; PL-010 DO-001 to DO-005, API-007 |
| 22 | Source audit events (append-only) | Each owning Node service in its own schema. Gateway has no table and emits events best effort. | LOCKED (per-service table), Open (Gateway, AI) | Runtime role has insert and select only. | `security.md`; PL-000 design baseline objects; PL-002 R59, R60; SO-03, SO-11 |
| 23 | Consolidated audit read model and admin read models (`admin_audit_event`, `admin_case_view`, `admin_restriction_view`, `admin_projection_state`, `admin_backfill_run`) | Impact Service, module `admin-read-models`. Conditional on D9. | **Open (D9 undecided)** | Derived, rebuildable from owners. Never an authority. | PL-000 requirements D9; PL-011 DO-001 to DO-005; PL-012 A-05, OD-08; SO-01 |
| 24 | Platform admin console UI (verification, status, accounts, holds, appeals, incidents, audit, policy registry views) | Frontend feature library `libs/frontend/features/admin` (PL-011). No data. | Spec | Calls Gateway only. Executes every action as an Owner_Action on the owning service. | PL-011 FR-007 to FR-060, NFR-011, DO-006 |
| 25 | Transactional outbox, inbox, idempotency records | Each service in its own schema | LOCKED | | `architecture.md`; ADR-0007 |
| 26 | Event contracts, event catalog, topology generator, OpenAPI shared components | `libs/contracts` (shared library, no runtime owner). Catalog accepted by the Product Owner (PL-012 OD-01). | Spec | Producers implement. Consumers read. | PL-012 FR-001 to FR-027, EVT-001 |
| 27 | Private file storage buckets: organization verification documents, donation images, fulfillment evidence | Organization, Donation and Fulfillment respectively, each in a private Supabase Storage bucket | Spec | Clients get signed URLs from the owner. | PL-003 DO-003; PL-004 DO-003; PL-008 FR-070; SO-10 |
| 28 | Per-service policy configuration values (timeouts, thresholds, catalogs) | The owning service. Unset values fail closed with `POLICY_NOT_CONFIGURED`. | LOCKED (no invented values) | | `business-rules.md` "Not decided yet"; PL-003 to PL-010 policy sections |
| 29 | Frontend session state and per-platform token storage | Angular app, Capacitor and Electron adapters | LOCKED | Holds no domain data and no secrets. | `tech.md`; PL-001; PL-014; ADR-0008, ADR-0010 |
| 30 | Maps and routing provider adapter (Leaflet, OSM, OSRM or OpenRouteService) | **No owner in any reviewed spec** | Open | | `tech.md`; SO-12 |

## 3. Platform administration and incident boundary (PL-011 against PL-008)

PL-011 is a coordination spec. It owns no business state machine. Every administrator state change is an Owner_Action on the owning service (PL-011 FR-060).

| Capability | Owner of state | What PL-011 owns | Boundary rule | Source IDs |
|---|---|---|---|---|
| Incident aggregate, status, resolution, `IncidentOpened` and `IncidentResolved` | Fulfillment | `admin_case_view` row (type `INCIDENT`) mirroring owner status as an opaque string with `sourceVersion` | Case_View accepts no write. It changes only after the owner's event is consumed. | PL-011 DUP-02, FR-040 to FR-046, DO-004; PL-008 FR-080 to FR-086 |
| Quantity discrepancy and verified-quantity correction | Fulfillment (ledger, `QuantityAdjustment`, route `POST /fulfillments/{id}/quantity-correction`) | Case_View type `QUANTITY_DISCREPANCY` | See SO-06 for the duplicate record in Impact. | PL-008 FR-083; PL-011 FR-040 |
| No-show record and appeal | Reservation | Case_View type `NO_SHOW_APPEAL` | Admin resolves through PL-007 `POST /reservations/{id}/no-show/resolve`. Needs events `NoShowAppealSubmitted` and `NoShowAppealResolved` (CR-RES-1, no producer spec yet). | PL-007 FR-062, FR-063; PL-011 CR-RES-1 |
| Food-safety or admin moderation hold on a donation | Donation (`DonationHold`) | Case_View types `FOOD_SAFETY_HOLD`, `ADMIN_HOLD`; `admin_restriction_view` | Fulfillment's `Hold` flag is a separate flag on a Fulfillment, set by incidents or `DonationPaused`. The word "Hold" names two different things (SO-13). | PL-004 glossary; PL-008 glossary "Hold"; PL-011 FR-040 |
| Verification queue, organization suspend and reactivate, account disable and enable, member removal | Organization | Case_View type `VERIFICATION` | CR-ORG-1 to CR-ORG-3 add routes and an event that Organization does not yet define. | PL-003 routes; PL-011 CR-ORG-1 to CR-ORG-3 |
| Matching policy activation | Matching | Policy registry view only | | PL-006 `POST /match-policies/{id}/activate`; PL-011 FR-060 |
| Consolidated audit search and backfill | Impact `admin-read-models` (conditional, D9). Source audit rows remain with each owner. | `admin_audit_event`, `admin_backfill_run`, `admin_projection_state` | Per-service table is authoritative. Read model is rebuilt by Backfill from each owner's `GET /internal/v1/audit-events`. | PL-011 DUP-06, FR-050 to FR-059, CR-ALL-1 |
| Lifecycle state `Disputed` | **Undefined** | none | No spec defines a `DISPUTED` status. PL-011 OD-21 assumes Fulfillment. | SO-05 |
| Platform-wide incident and discrepancy list, read, resolve routes | Fulfillment (requested) | Admin Console screens | PL-008 defines per-fulfillment incident routes only (CR-FUL-1 not applied). | SO-04 |

If D9 is rejected, PL-011 runs in "Mode B": no cross-service audit search, no Case_View, no counts. The console reads each owner's own `PLATFORM_ADMIN` audit route (PL-003 FR-112, PL-004 FR-122, PL-007 FR-072). PL-011 design rejects Gateway fan-out because the Gateway must not combine responses (PL-002 R60).

## 4. Status ownership

| Status or state | Values (from the specs) | Owner | Source IDs |
|---|---|---|---|
| Organization verification status | `PENDING`, `VERIFIED`, `REJECTED`, `SUSPENDED` | Organization | `business-rules.md`; PL-003 enum `OrganizationStatus` |
| Membership status | `ACTIVE`, `REMOVED` | Organization | PL-003 enum `MembershipStatus` |
| Account status | `ACTIVE`, `DISABLED` | Organization | PL-003 `AccountStatus`; PL-012 catalog `AccountStatusChanged` |
| Verification case status | `DRAFT`, `SUBMITTED`, `IN_REVIEW`, `APPROVED`, `REJECTED` | Organization | PL-003 enum |
| Donation listing status | `DRAFT`, `PUBLISHED`, `PAUSED`, `CANCELLED`, `EXPIRED` | Donation | PL-004 enum `ListingStatus`; PL-012 `ReservabilitySnapshot` |
| Donation availability status | `AVAILABLE`, `RESERVED`, `COMPLETED` | Donation (after consuming events) | PL-004 enum `AvailabilityStatus`; ADR-0003 section 1 |
| Reservation status | `RESERVED`, `ACCEPTED`, `REJECTED`, `EXPIRED`, `CANCELLED`, `NO_SHOW`. `COMPLETED` is proposed by PL-012 F-01 and is not in PL-007. | Reservation | PL-007 FR-021 to FR-065; PL-012 F-01 |
| Fulfillment, task, handover, delivery, receipt, completion status | PL-008 status set (for example `CREATED`, `COLLECTOR_DESIGNATED`, `TASK_OPEN`, `TASK_ASSIGNED`, `OPERATOR_ACCEPTED`, `PICKUP_CONFIRMED`, `HANDED_OVER`, `PICKED_UP`, `DELIVERED`, `RECEIPT_CONFIRMED`, `COMPLETED`, `CANCELLED`, `FAILED_PICKUP`, `FAILED_DELIVERY`) | Fulfillment | PL-008 FR-001 to FR-086 |
| Incident status | open or resolved with outcome `RESUME` or `TERMINATE` | Fulfillment | PL-008 FR-080, FR-082 |
| No-show appeal state | `APPEALED`, `UPHELD`, `OVERTURNED` | Reservation | PL-007 FR-062, FR-063 |
| Match policy active flag | `isActive` per `PolicyVersion` | Matching | PL-006 `PolicyVersion` |
| Read state of a notification | `UNREAD`, `READ` | Notification | PL-009 FR-005, FR-032 |
| `Disputed` | not defined | none | SO-05 |

## 5. Duplicate and overlapping ownership check

| # | Candidate overlap | Verdict | Detail | Finding |
|---|---|---|---|---|
| 1 | Audit read surface: PL-010 `GET /api/v1/impact/audit-events` and PL-011 `GET /api/v1/audit/events` both in Impact Service | **Overlap** | Two audit read routes, two audit consumers and potentially two audit tables in one service. | SO-02 |
| 2 | Verified quantity correction: Fulfillment `QuantityAdjustment` and Impact `QuantityDiscrepancyAdjustment` | **Overlap** | Two records of one correction. | SO-06 |
| 3 | Consent records: Organization (storefront, document review), Donation (`DonorDeclaration`), Reservation (donor approval), Fulfillment (delivery consents and approval reference) | Not duplicated | One owner per purpose. The reference between Reservation and Fulfillment uses reservation ID and policy version only. | SO-07 |
| 4 | Hold: Donation `DonationHold`, Fulfillment `Hold` flag, PL-011 `admin_restriction_view` | Naming collision | Different objects with one name. Only Donation owns donation holds. | SO-13 |
| 5 | Gateway audit "source of record" (Integration Contract section 16) against no Gateway table (PL-002 R59, R60) | **Conflict** | The two documents disagree. | SO-03 |
| 6 | Public location: Organization `LocationPublic` and Donation `DonationLocationPublic` | Not duplicated | One describes an organization site, the other a donation pickup point. PL-003 DO-005 states Organization does not own a donation pickup location. | none |
| 7 | Private address: Organization `LocationPrivate`, Donation `DonationLocationPrivate` | Not duplicated | Fulfillment stores no address (PL-008 DO-004). | none |
| 8 | Availability status: Donation owns it, Matching and Impact project it | Single owner, projection defect | PL-006 applies `DonationReserved` (Reservation version) and `DonationCompleted` (Fulfillment version) to the Donation projection. | PL-012 F-04, F-05 |
| 9 | Completion: Fulfillment emits `DonationCompleted`, Reservation must reach `COMPLETED` | Ownership gap | No service moves the Reservation to a completed state in PL-007. | PL-012 F-01 |
| 10 | Membership data: Organization owns it, Notification needs recipients | Ownership gap | Notification must not copy membership. The mechanism is open. | PL-012 F-15 |
| 11 | Impact quantities against the Fulfillment `Quantity_Ledger` | Single owner | Fulfillment is the owner. Impact is a projection (PL-010 DO-003). A second adjustment record exists. | SO-06 |
| 12 | Image reference issuance | **No owner** | No spec defines the issuer. | SO-09 |
| 13 | Idempotency, outbox, inbox, audit tables | Not duplicated | One per service schema, not shared. | none |
| 14 | Policy configuration | Not duplicated | Each service owns its own values. No service reads another's. | none |
| 15 | Service-token scope names | Open | Scope names disagree between specs. The register owner is open. | PL-002 C-08, PL-012 F-22 |

## 6. Findings

Severity scale is in section 1.3. Status of every finding is OPEN. None changes a spec.

| ID | Sev | Finding | Source spec IDs | Proposed resolution (not applied) |
|---|---|---|---|---|
| SO-01 | S2 | The host of the consolidated audit and admin read models is undecided. PL-000 records D9 as a proposal (Impact Service) that "widens the blueprint's Impact Service responsibility, so it needs approval". No file read records an acceptance. This matrix shows Impact `admin-read-models` as the conditional owner of row 23. Until accepted, `/api/v1/audit` and `/api/v1/admin` are denied by default. | PL-000 requirements D9; ADR-0003 section 6; ADR-0005; PL-003 OD-16; PL-010 OD-01, A-01; PL-011 OD-01, API-007, AC-023; PL-012 A-05, OD-08; PL-002 A1 RT-31 to RT-33, GCR-13 | Product Owner decides D9. If rejected, PL-011 Mode B applies. |
| SO-02 | S2 | Two audit read routes and two audit consumers are planned inside Impact Service. PL-010 keeps `GET /api/v1/impact/audit-events` and its own audit history. PL-011 CR-IMP-1 says PL-010 must not create an audit table, audit consumer or `/audit` route. | PL-010 API-002, A-01, RT-30; PL-011 CR-IMP-1, API-001; PL-002 C-05; PL-012 F-19, F-23, OD-17 | Keep `/api/v1/audit/events` (PL-011) as the single admin audit route. Treat PL-010's route as an own-service view or drop it. Needs Product Owner decision (PL-012 OD-17). |
| SO-03 | S2 | The Integration Contract says the Gateway "owns the gateway-side source of record pending D9". PL-002 says the Gateway stores no audit record (R60) and publishes `AuditEventRecorded` best effort (R59) with no local outbox (OD-8). The Gateway has no schema. A 401 or admin-action audit fact therefore has no durable source row if RabbitMQ is down. | Integration Contract section 16 row "Audit of auth failures and admin actions", section 12.8, OD-8; PL-002 R28, R59, R60, C-11 | Decide whether Gateway audit is a best-effort event only (PL-002 position) and amend the Integration Contract wording, or give the Gateway a durable store (needs change control: the Gateway holds no domain data). |
| SO-04 | S2 | PL-011 CR-FUL-1 needs `PLATFORM_ADMIN` routes to list, read and resolve incidents and quantity discrepancies across fulfillments without a disclosure grant. PL-008 defines `GET /fulfillments/{id}/incidents`, `POST .../incidents/{incidentId}/resolve` and `POST .../quantity-correction` per fulfillment, with no cross-fulfillment list and no discrepancy resolve route. | PL-011 CR-FUL-1, FR-046, FS-014; PL-008 public route inventory, FR-082 | Owner spec PL-008 adds the routes (CR-FUL-1) or PL-011 limits Phase 1 to Case_View plus per-fulfillment links. |
| SO-05 | S2 | The lifecycle exception `Disputed` (`business-rules.md`) has no owner and no definition. PL-011 OD-21 assumes Fulfillment. PL-008, PL-007 and PL-004 define no `DISPUTED` status or event. | `business-rules.md` "Lifecycle"; PL-011 OD-21; PL-008 FR-080 to FR-086; PL-004 and PL-007 status sets | Product Owner or PL-008 defines the owner, trigger and events. |
| SO-06 | S2 | Verified-quantity corrections are recorded twice. Fulfillment owns the ledger, `QuantityAdjustment` and the `VerifiedQuantityCorrected` event (PL-008, proposed). Impact applies its own `QuantityDiscrepancyAdjustment` when it consumes `QuantityDiscrepancyReported` and sets the verified quantity to "the reported corrected amount". PL-008's `QuantityDiscrepancyReported` payload carries `previousQuantity` and `declaredQuantity`, not a corrected amount. Impact can diverge from the owner. | PL-008 glossary "Quantity_Ledger", FR-083, EVT-003, DO-001; PL-010 glossary "Quantity_Discrepancy_Adjustment", FR-008, FR-009, DO-003; PL-012 F-09 | Fulfillment is the owner (PL-008 DO-001). Impact derives its adjustment from `VerifiedQuantityCorrected` (PL-012 F-09 CR-010-C). Product Owner accepts. |
| SO-07 | S3 | Consent concepts have four writers. Each writes its own purpose, so ownership is not duplicated. PL-008 references the Reservation-owned approval through "reservation identifier and policy version", not a consent record identifier. `security.md` requires a consent record for every grant. | PL-003 PRV-003; PL-004 PRV-003; PL-007 FR-032; PL-008 FR-030, FR-031, FR-090; ADR-0002 decision 3 | Spec PL-008 and PL-007 agree on the reference key (consent record ID or reservation ID plus policy version). |
| SO-08 | S2 | Callers of Organization's membership and eligibility internal routes are incomplete in the scope catalog. SC-01 lists gateway, reservation, fulfillment, donation. PL-010 needs a membership fact on every report request. PL-011 calls `membership-snapshot` with scope `organization:read-membership`. PL-006 authorizes on the caller's active NGO membership and states no mechanism. PL-005 authorizes on live membership (PL-002 C-09). PL-012's Internal_API register lists only gateway for `getMembershipSnapshot`. | PL-002 A1.5 SC-01, C-08, C-09; PL-010 design (Role_Scope, MembershipSnapshotFacts), SEC-002; PL-011 design authorization step 2, FR-001; PL-006 SEC-002; PL-005 SEC-002; PL-012 design Internal API register | Scope catalog adds impact-service, matching-service (if it calls), ai-intelligence-service as callers, or those specs state the Gateway-forwarded alternative. |
| SO-09 | S2 | No owner defines Image_Reference issuance. PL-005 expects Donation to issue a signed reference with a published mechanism. PL-004 defines no such route or token. | PL-005 FR-040, FR-041, FR-090, DO-005; PL-004 (no definition); PL-012 F-18, OD-16 | Donation owns issuance (CR-004-F). Product Owner decides the contract. Until then PL-005 returns `IMAGE_REFERENCE_INVALID`. |
| SO-10 | S3 | Three services own private Storage buckets (Organization verification documents, Donation images, Fulfillment evidence). The PL-000 environment inventory names only `STORAGE_BUCKET_DONATION_IMAGES`. | PL-003 DO-003, PRV-005; PL-004 DO-003; PL-008 FR-070, SEC-007; PL-000 design "Environment variable inventory" | Add bucket variable names per owning spec. No bucket is created here. |
| SO-11 | S3 | PL-005 keeps append-only record tables but defines no `audit_event` table and no `AuditEventRecorded` emission. PL-000 gives every service a baseline audit table. PL-011 CR-ALL-1 asks only "every Node service" for the bulk audit route. AI actions cannot reach admin audit search. | PL-005 DO-001, SEC-003, SEC-008; PL-000 design "Baseline database objects per service"; PL-011 CR-ALL-1, EVT-001 | Decide whether AI audit is in scope for Phase 1 admin audit. |
| SO-12 | S3 | `tech.md` locks "OSRM or OpenRouteService behind an adapter". No spec from PL-003 to PL-011 owns a routing adapter. PL-008 `route-details` returns disclosed addresses, not routes. | `tech.md` "Maps"; PL-008 FR-093, FR-094; PL-000 env inventory `ROUTING_PROVIDER` | Name an owner (likely Fulfillment) when route display is specified. |
| SO-13 | S3 | The word "Hold" names three things: Donation `DonationHold`, Fulfillment `Hold` flag, admin `restrictions`. PL-008 FR-008 sets a Hold on any `DonationPaused`, including a donor pause (PL-012 F-13). | PL-004 glossary; PL-008 glossary, FR-008; PL-011 FR-040; PL-012 F-13 | Use distinct names in contracts: `donationHold`, `fulfillmentHold`. |
| SO-14 | S3 | PL-010 FR-011 says Impact never calls Donation, Reservation or Fulfillment synchronously. PL-004 FR-091 and PL-008's internal inventory name Impact as a consumer of their snapshot routes, and PL-012 reconciliation RJ-05 reads both from Impact. | PL-010 FR-011, design L55; PL-004 FR-091; PL-008 internal inventory; PL-012 RJ-05; PL-002 A1.5 SC-05, SC-09 | Clarify that FR-011 bars computing reported figures synchronously but allows snapshot reads for rebuild and reconciliation. |

### 6.1 Inherited findings that change ownership

These are in the PL-012 Findings register (all `OPEN`). They are referenced, not restated.

| PL-012 ID | Ownership effect |
|---|---|
| F-01 (S1) | No service moves a Reservation to a completed state. Proposed: Reservation owns `COMPLETED`, consuming `DonationCompleted`. |
| F-03, F-04, F-05 (S1) | Donation is the only source of availability for downstream projections. Reservation `REJECTED` must reach Impact. |
| F-12 (S2) | No service ends a Reservation when a Donation is cancelled or an organization is suspended (OD-06). |
| F-15 (S2) | Notification recipient resolution has no data source (OD-07). |
| F-17 (S2) | Organization status events lack `organizationType`. |
| F-18 (S2) | See SO-09. |
| F-19 (S2) | See SO-02. |
| F-22 (S3) | Scope register owner. |
| F-23 (S3) | PL-011 `admin_inbox` against baseline `inbox`. |

## 7. Source index

Steering: `architecture.md`, `security.md`, `business-rules.md`, `tech.md`, `structure.md`, `testing.md`, `coding-standards.md`.
ADRs: 0001 to 0010 in `docs/architecture/adr/` (all Proposed per `adr/README.md`).
Specs: `.kiro/specs/pl-000-foundation` to `pl-014-mobile-desktop-packaging` (requirements, design). PL-013 and PL-014 define no service ownership beyond tests (PL-013 FR-011, FR-012) and packaging (PL-014 design: "no server-side component").
