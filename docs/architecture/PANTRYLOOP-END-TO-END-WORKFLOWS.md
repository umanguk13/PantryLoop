# PantryLoop End-to-End Workflows

Status: documentation only. Nothing here changes a spec, an ADR or code. Every spec referenced below is Proposed, and ADR-0002 to ADR-0007 are Proposed, so every flow is the intended behavior, not shipped behavior.

Companion documents in this folder: `PANTRYLOOP-SPECIFICATION-DEPENDENCY-MAP.md` (what must be built and decided first) and `PANTRYLOOP-REQUIREMENTS-TRACEABILITY.md` (requirement to task to verification, gaps and open decisions). The folder also contains `PANTRYLOOP-EVENT-CATALOG.md`, `PANTRYLOOP-API-CONTRACT-CATALOG.md`, the two ownership matrices and `PANTRYLOOP-CROSS-SERVICE-INTEGRATION-MAP.md`, which appeared while this document was being written. They were not reviewed here. This document does not list event payloads or routes beyond what each workflow step needs, so use those for reference lists. If they disagree with a spec, the spec and PL-012 prevail.

## 1. Sources, notation and how to read this document

Sources read: `.kiro/steering/*`, ADR-0001 to ADR-0010, and `requirements.md`, `design.md`, `tasks.md` of `pl-000-foundation` to `pl-014-mobile-desktop-packaging`. PL-012 (cross-service integration) is the integration authority: its Findings register F-01 to F-26 lists the points where the specs disagree, and its `design.md` holds the canonical event catalog, the internal API register and the four sagas. PL-002 Amendment A1 section A1.8 holds the gateway conflicts C-01 to C-20.

Existing documents checked for duplicates: `docs/architecture/` holds only the PL-000 and PL-001/PL-002 review reports, the PL-001/PL-002 integration contract (authentication, headers, errors, pagination), `frontend.md` and the ADRs. None describes the domain workflows, a spec dependency graph or requirement traceability. `docs/workflows/` does not exist, so the workflow document lives here as requested.

Notation:

- **[F-nn]** is a finding in the PL-012 Findings register. The flow is shown as the owning specs write it, and the finding is named where they disagree. The PL-012 recommended resolution is not applied until its OD-01 is accepted.
- **[C-nn]** is a conflict in PL-002 A1.8.
- **[N-nn]** is a disagreement found while preparing this document that is not in either register. They are listed in section 6.
- **[OD]** marks a value or decision the specs deliberately leave open. The code is meant to fail closed with `POLICY_NOT_CONFIGURED` until the Product Owner supplies it. This document sets no timeout, TTL, OTP format, threshold or retention value.
- Spec names: PL-002 Gateway and auth, PL-003 Organization, PL-004 Donation, PL-005 AI, PL-006 Matching, PL-007 Reservation, PL-008 Fulfillment, PL-009 Notification, PL-010 Impact, PL-011 admin audit and incidents, PL-012 integration and reliability.
- Task state: PL-003 to PL-014 tasks are all unchecked, and the services under `apps/services` hold only the PL-000 skeleton (health, readiness, metrics, correlation, error envelope, outbox, inbox, audit baseline).

Status names used: organization `PENDING`, `VERIFIED`, `REJECTED`, `SUSPENDED`. Donation listing `DRAFT`, `PUBLISHED`, `PAUSED`, `CANCELLED`, `EXPIRED`, with availability `AVAILABLE`, `RESERVED`, `COMPLETED`. Reservation `RESERVED`, `ACCEPTED`, `REJECTED`, `CANCELLED`, `EXPIRED`, `NO_SHOW` (plus `COMPLETED` only if PL-012 CR-007-A is accepted). Fulfillment `CREATED`, `COLLECTOR_DESIGNATED`, `TASK_OPEN`, `TASK_ASSIGNED`, `OPERATOR_ACCEPTED`, `PICKUP_CONFIRMED`, `HANDED_OVER`, `PICKED_UP`, `DELIVERED`, `RECEIPT_CONFIRMED`, `COMPLETED`, `CANCELLED`, `FAILED_PICKUP`, `FAILED_DELIVERY`.

### Service and spec ownership

| Service | Spec | Owns |
|---|---|---|
| api-gateway | PL-002 | token validation, routing, rate and body classes, correlation ID, safe error envelope. No domain data |
| organization-service | PL-003 | organizations, profiles, private contacts and locations, memberships, verification, status, service areas, capabilities, account status |
| donation-service | PL-004 | donations, images, listing and availability status, holds, public and private pickup location |
| ai-intelligence-service | PL-005 | suggestions and analysis records only. No donation truth |
| matching-service | PL-006 | eligibility policy, deterministic scoring, discovery projections |
| reservation-service | PL-007 | reservations, active-reservation integrity, donor approval, expiry, no-show and appeal |
| fulfillment-service | PL-008 | fulfillment, delivery tasks, assignment, OTP, grants, handover, receipt, reconciliation, incidents, completion |
| notification-service | PL-009 | notifications, activity feed, preferences, delivery attempts |
| impact-service | PL-010, PL-011 | impact projections, and (if D9 is accepted) the consolidated audit and admin read models |
| all Node services | PL-012 | outbox, inbox, catalog, topology, sagas, reconciliation |

## 2. Cross-cutting rules every step obeys

These are not repeated in every diagram.

1. Every `/api/v1` call passes the Gateway (PL-002), which validates the token, sets `x-correlation-id`, applies the route policy and forwards `X-Active-Organization-Id`. The owning service validates the token again and enforces its own authorization (`security.md`). `/internal/v1` is never routed by the Gateway (PL-002 R2).
2. Creating `POST` calls carry `Idempotency-Key`. A replay returns the original response and creates no second row, event or notification.
3. A state change and its event commit in one transaction through the outbox. Consumers record `(eventId, consumer)` in the inbox in the same transaction as their effect (ADR-0007). The current shared library does not do this [F-07], so PL-012 task 3 must land before any consumer.
4. Projections (Matching, Notification, Impact, admin read model) are eventually consistent and never authorize a change.
5. Every service writes its own append-only audit row and emits `AuditEventRecorded` without private data. The consolidated audit read model host is open decision D9.
6. Events, logs, notifications and URLs never carry exact addresses, phone numbers or emails.

## 3. Main lifecycle

The sequence is: donor organization registers, verification, donation creation, image upload, optional AI suggestions, donor confirmation, publish, matching, NGO discovery, whole-donation reservation, atomic confirmation, fulfillment mode, self-collection or delivery, authorized pickup disclosure, pickup confirmed, delivery or collection completed, recipient receipt, quantity reconciliation, verified fulfillment, impact, notifications and audit.

### 3.1 Organization registration and verification (PL-002, PL-003)

```mermaid
sequenceDiagram
    autonumber
    actor DA as Donor admin
    participant GW as Gateway (PL-002)
    participant ORG as Organization (PL-003)
    participant ST as Supabase Storage
    actor PA as Platform admin
    participant MQ as RabbitMQ
    DA->>GW: POST /api/v1/auth/session (RT-01, PL-002)
    DA->>GW: POST /api/v1/organizations with Idempotency-Key
    GW->>ORG: forward with trusted context headers
    ORG->>ORG: create organization PENDING, registrant becomes admin member
    ORG-->>MQ: OrganizationRegistered (no consumer, F-24)
    DA->>ORG: PATCH profile, POST locations (public and private split), POST contacts
    DA->>ORG: POST /organizations/{id}/verification-cases
    DA->>ORG: POST .../verification-cases/{caseId}/documents
    ORG->>ST: validate type, size and magic bytes, strip EXIF, store in private bucket
    DA->>ORG: POST .../verification-cases/{caseId}/submit
    ORG-->>MQ: VerificationSubmitted
    PA->>ORG: GET /organizations/verification-cases (queue)
    PA->>ORG: POST .../verification-cases/{caseId}/start-review
    PA->>ORG: GET .../private-contacts (no-store, audited)
    PA->>ORG: POST .../verification-cases/{caseId}/approve
    ORG->>ORG: organization VERIFIED, status history, audit row
    ORG-->>MQ: OrganizationVerified (to Matching and Notification)
    ORG-->>MQ: AuditEventRecorded
```

Owner of every step: PL-003, except routing and rate class (PL-002, entries RT-04 to RT-09). The reviewer cannot review an organization in which the reviewer is an active member (PL-003 FR-082). Document type, size, requirements and the signed-URL expiry are open (PL-003 OD-01, OD-12) and fail closed. NGO and delivery-partner organizations use the same flow with their own service areas and capabilities (PL-003 FR-030 to FR-037).

### 3.2 Donation creation, image upload, AI suggestions, confirmation and publish (PL-004, PL-005, PL-003)

```mermaid
sequenceDiagram
    autonumber
    actor DO as Donor staff
    participant GW as Gateway
    participant DON as Donation (PL-004)
    participant ORG as Organization (PL-003)
    participant ST as Supabase Storage
    participant AI as AI service (PL-005)
    participant MQ as RabbitMQ
    DO->>GW: POST /api/v1/donations with Idempotency-Key and food name
    GW->>DON: forward
    DON->>ORG: GET /internal/v1/organizations/{id}/memberships/{userId} (organization:read-membership)
    DON->>DON: create DRAFT, quantity and fields validated at the boundary
    DO->>DON: PUT /donations/{id}/pickup-location (private row and public row, public-label guard)
    DO->>DON: POST /donations/{id}/images (RT-12, upload-image body class)
    DON->>ST: validate magic bytes, re-encode to strip EXIF and GPS, store privately
    opt donor chooses AI help
        DO->>GW: POST /api/v1/ai/analyze-food-image or suggest-listing (RT-34, sensitive, ai timeout)
        GW->>AI: forward
        AI->>AI: provider chain, timeout, retry, quota, injection guard
        AI-->>DO: Listing_Suggestion with confidence, uncertainty, isSuggestionOnly true
    end
    DO->>DON: PATCH /donations/{id} with the donor's own values
    DON->>DON: store donor value, field provenance DONOR_CONFIRMED, discard the suggestion
    opt record the confirmation in the AI service
        DO->>AI: POST /api/v1/ai/analyses/{analysisId}/confirmation
    end
    DO->>DON: POST /donations/{id}/publish with expectedVersion and declaration policy version
    DON->>ORG: check organization is VERIFIED and not SUSPENDED
    DON->>DON: DRAFT to PUBLISHED, availability AVAILABLE
    DON-->>MQ: DonationPublished (publicView block per F-10)
    DON-->>MQ: AuditEventRecorded
```

Points that matter:

- A draft needs only a food name (PL-004 FR-008). Publication needs the full set in PL-004 FR-061, a verified donor organization (FR-062) and a configured declaration policy version (FR-063, open).
- The AI service never writes to Donation. The client carries the suggestion into a normal donor request (PL-004 A-15, FR-031). Donor-confirmed values override AI (`business-rules.md`).
- AI output never contains a food-safety, expiry, temperature or quantity claim. Response models that would carry one are rejected at the schema boundary (PL-005 FR-006).
- **Conflict [F-18]:** PL-005 FR-090 expects Donation to issue a signed `Image_Reference` the AI service can validate. PL-004 defines no such route or token. Until PL-012 OD-16 is decided every real reference fails with `IMAGE_REFERENCE_INVALID`, so image analysis does not work end to end. Text-only suggestions are not affected.
- **Observation [N-10]:** PL-005 stores its own `Donor_Confirmation` and PL-004 stores `Field_Provenance`. They are separate records with no link. This does not break a rule but the UI must not present either as the donation's authority.
- **Open [OD]:** donation image limits and signed-URL expiry (PL-004 OD-06, OD-07), coordinate precision (OD-04), declaration policy version (OD-05), food categories and tag catalogs (PL-004, PL-006).

### 3.3 Matching and NGO discovery (PL-006)

```mermaid
sequenceDiagram
    autonumber
    participant MQ as RabbitMQ
    participant MAT as Matching (PL-006)
    actor NGO as NGO staff
    participant GW as Gateway
    MQ-->>MAT: DonationPublished, DonationUpdated, DonationPaused, DonationCancelled, DonationExpired
    MQ-->>MAT: OrganizationVerified, OrganizationSuspended, NgoCapabilitiesChanged, OrganizationServiceAreaChanged
    MAT->>MAT: inbox row and projection write in one transaction, version-guarded
    NGO->>GW: GET /api/v1/marketplace (RT-16, NGO roles of a verified organization)
    GW->>MAT: forward
    MAT->>MAT: filter in PostGIS, run six mandatory checks, score eligible rows only
    MAT-->>NGO: public listing, approximate locality and distance, eligibility result, score 0 to 100, reasons
    NGO->>GW: GET /api/v1/marketplace/{donationId} or /api/v1/matches/for-ngo
```

The six checks are service area, food category, quantity and capacity, handling and storage, collection readiness and collection deadline. Any failure is `INELIGIBLE` with a stable reason code. Scoring runs only on eligible rows, is deterministic and uses versioned weights (PL-006 FR-020 to FR-035). A recommendation is not a reservation. The marketplace payload carries no exact address, private coordinates or contact.

Conflicts that change this flow:

- **[F-04, F-05]** Matching currently merges `DonationReserved` and `DonationCompleted` (foreign version spaces) into `listingStatus`, and Donation emits nothing when availability changes. PL-012 recommends that Donation emits `DonationUpdated{AVAILABILITY_STATUS}` and Matching ignores Reservation and Fulfillment events. Until accepted, a reserved donation may remain visible in discovery.
- **[F-10]** `DonationPublished` lacks the locality, tags and window Matching needs. PL-012 recommends a `publicView` block.
- **[F-17]** Matching does not consume `OrganizationReactivated`, so a reactivated NGO stays suspended in discovery.
- **Open [OD]:** scoring weights, distance rules, category and tag catalogs (PL-006 OD-01 to OD-04). No policy exists until supplied, so no ranking can run.

### 3.4 Whole-donation reservation and atomic confirmation (PL-007, PL-004, PL-003, PL-006, PL-012)

```mermaid
sequenceDiagram
    autonumber
    actor NGO as NGO staff
    participant GW as Gateway
    participant RES as Reservation (PL-007)
    participant DON as Donation (PL-004)
    participant ORG as Organization (PL-003)
    participant MAT as Matching (PL-006)
    participant MQ as RabbitMQ
    NGO->>GW: POST /api/v1/reservations with Idempotency-Key, donationId, fulfillmentMode (RT-20)
    GW->>RES: forward
    RES->>DON: GET /internal/v1/donations/{id}/reservability (donation:read-reservability)
    RES->>ORG: GET /internal/v1/organizations/{id}/eligibility-snapshot (organization:read-snapshot)
    RES->>MAT: POST /internal/v1/eligibility/evaluate (matching:evaluate)
    Note over RES: any dependency failure gives UPSTREAM_UNAVAILABLE or TIMEOUT, nothing written
    RES->>RES: one transaction: insert RESERVED under partial unique index, outbox DonationReserved, audit row
    alt second concurrent request for the same donation
        RES-->>NGO: 409 DONATION_ALREADY_RESERVED
    end
    RES-->>NGO: 201 reservation RESERVED
    RES-->>MQ: DonationReserved
    MQ-->>DON: DonationReserved
    alt Donation can comply
        DON->>DON: availability RESERVED, store reservationId
        DON-->>MQ: DonationUpdated (AVAILABILITY_STATUS) [F-05, proposed]
    else version mismatch, hold, deadline passed or not reservable
        DON-->>MQ: ReservationRejectedByDonation
        MQ-->>RES: ReservationRejectedByDonation
        RES->>RES: RESERVED to REJECTED, active slot freed
    end
```

The "atomic confirmation" is the single reservation and outbox transaction. The unique index on active reservations (`RESERVED`, `ACCEPTED`) is the final safeguard. The mandatory concurrency test is two simultaneous reservations for one donation, one succeeds (PL-007 AC-002, PL-012 task 16.1).

Conflicts that change this flow:

- **[F-02]** PL-004 FR-080 needs `validatedDonationVersion` in `DonationReserved`. PL-007's payload has no such field. Without the fix Donation rejects every reservation or skips the check.
- **[F-08]** The reservability, eligibility and evaluate request and response shapes differ between PL-004, PL-003, PL-006 and PL-007. PL-012 defines one canonical shape per call and recommends one Donation call that returns a superset.
- **[F-03]** ADR-0006 says Reservation "cancels and releases" on rejection. PL-007 sets `REJECTED` and emits nothing, so Impact never clears `reservedQuantity`.
- **[F-06]** A `ReservationCancelled` can be processed before a retried `DonationReserved`, leaving the donation `RESERVED` for a cancelled reservation. PL-012 adds a terminal marker (FR-053) and prefetch 1 on order-sensitive queues meanwhile.
- **[C-08]** Scope names differ (`matching:evaluate` against `matching:evaluate-eligibility`, `donation:read-reservability` against `donation:read-snapshot`). PL-002 A1.5 fixes the catalog, pending PL-002 OD-16.
- **[N-03]** The only reservation timer is the collection-deadline expiry (PL-007 FR-050). No spec defines an acceptance timeout or a donor-approval timeout (ADR-0002 lists it as open).

### 3.5 Fulfillment mode and self-collection with authorized pickup disclosure (PL-007, PL-008, ADR-0002)

Exactly one mode per reservation, chosen at reserve time and immutable in Phase 1 (PL-007 OD-05). Donor approval is required by default before the exact pickup address is released for self-collection (`business-rules.md`).

```mermaid
sequenceDiagram
    autonumber
    actor DOA as Donor staff
    actor NGO as NGO staff
    actor COL as Collector (NGO member)
    participant RES as Reservation (PL-007)
    participant FUL as Fulfillment (PL-008)
    participant DON as Donation (PL-004)
    participant MQ as RabbitMQ
    DOA->>RES: POST /api/v1/reservations/{id}/donor-approval
    RES->>RES: RESERVED to ACCEPTED, consent record PICKUP_ADDRESS_DISCLOSURE_APPROVAL
    RES-->>MQ: ReservationAccepted
    RES-->>MQ: PickupDetailsAuthorized (no address, consent reference)
    MQ-->>FUL: ReservationAccepted
    FUL->>DON: GET /internal/v1/donations/{id}/snapshot (donation:read-snapshot)
    FUL->>FUL: create Fulfillment CREATED, one per reservation (unique constraint)
    MQ-->>FUL: PickupDetailsAuthorized
    FUL->>FUL: store pickup authorization, either arrival order
    NGO->>FUL: POST /api/v1/fulfillments/{id}/collector
    FUL->>FUL: CREATED to COLLECTOR_DESIGNATED, grant SELF_PICKUP_ADDRESS with consent reference, expiry from policy
    COL->>FUL: GET /api/v1/reservations/{id}/pickup-details (RT-21, routed to Fulfillment)
    FUL->>FUL: revalidate token, account, membership, role, org status, reservation status, grant, expiry
    FUL->>DON: GET /internal/v1/donations/{id}/private-location?purposeRef=grantId (location:read-private)
    FUL-->>COL: exact address, Cache-Control no-store
    FUL->>FUL: audit row DISCLOSED, owner service audits the internal read
    COL->>FUL: POST /api/v1/fulfillments/{id}/otp (PICKUP)
    DOA->>FUL: POST /api/v1/fulfillments/{id}/pickup-confirmation (verifies OTP)
    FUL->>FUL: COLLECTOR_DESIGNATED to PICKUP_CONFIRMED
    DOA->>FUL: POST /api/v1/fulfillments/{id}/handover with quantity
    FUL->>FUL: PICKUP_CONFIRMED to HANDED_OVER, revoke grant
    FUL-->>MQ: FulfillmentPickedUp (custodyKind DONOR_HANDOVER)
    FUL-->>MQ: PickupDetailsRevoked
```

Rules enforced on every disclosure request: the caller must be a party (otherwise `NOT_FOUND`), hold a valid grant (otherwise `ACCESS_GRANT_INVALID`), and only the designated collector sees the self-pickup address (PL-008 FR-093 to FR-101). If the owner service is down the request fails closed with `UPSTREAM_UNAVAILABLE` and nothing is served from a cache (FR-099). Reassignment, removal, cancellation, suspension, expiry or revocation end access on the next request.

Conflicts and open items:

- **ADR-0002 is Proposed.** It must be Accepted before PL-007 or PL-008 implementation starts, and PL-003 task 13.2 and PL-004 task 15.3 (owner-side private-location reads) are BLOCKED on it.
- **[C-06]** The disclosure path sits under `/reservations` but belongs to Fulfillment. PL-002 R45 gives the exact path precedence over the `/reservations` prefix.
- **[F-21]** The internal route naming for active reservation by donation differs (`/reservations/{donationId}/active`).
- **[N-04]** PL-008 FR-051 emits `FulfillmentPickedUp` (`DONOR_HANDOVER`) at handover in both modes. The PL-012 lifecycle table lists the event only at the partner pickup step for delivery. See section 6.
- **Open [OD]:** OTP format, lifetime and attempts (PL-008 OD-01), grant lifetime (OD-02), consent model (OD-03), donor-approval timeout (ADR-0002), rate limits for disclosure (OD-12).

### 3.6 Delivery through a delivery partner (PL-007, PL-008)

```mermaid
sequenceDiagram
    autonumber
    actor NGO as NGO staff
    actor PA as Platform admin or Delivery admin
    actor OP as Delivery operator
    actor DOA as Donor staff
    participant RES as Reservation (PL-007)
    participant FUL as Fulfillment (PL-008)
    participant DON as Donation (PL-004)
    participant MQ as RabbitMQ
    NGO->>RES: POST /api/v1/reservations/{id}/accept
    RES->>RES: RESERVED to ACCEPTED
    RES-->>MQ: ReservationAccepted
    MQ-->>FUL: ReservationAccepted
    FUL->>FUL: create Fulfillment TASK_OPEN and one delivery task
    FUL-->>MQ: DeliveryTaskCreated (no consumer, F-24)
    PA->>FUL: POST /api/v1/delivery-tasks/{id}/assign (or claim then assign if self-assignment is enabled)
    FUL->>FUL: TASK_OPEN to TASK_ASSIGNED, one current assignment (partial unique index)
    FUL-->>MQ: DeliveryTaskAssigned
    DOA->>FUL: POST /api/v1/fulfillments/{id}/consents (DONOR_PICKUP_CONSENT)
    OP->>FUL: POST /api/v1/delivery-tasks/{id}/accept
    FUL->>FUL: TASK_ASSIGNED to OPERATOR_ACCEPTED, grant DELIVERY_PICKUP_ADDRESS
    OP->>FUL: GET /api/v1/delivery-tasks/{id}/route-details (RT-26)
    FUL->>DON: GET /internal/v1/donations/{id}/private-location?purposeRef=grantId
    FUL-->>OP: pickup address for this stage only, no-store
    OP->>FUL: POST /api/v1/fulfillments/{id}/otp (PICKUP)
    DOA->>FUL: POST .../pickup-confirmation then POST .../handover
    FUL-->>MQ: FulfillmentPickedUp (DONOR_HANDOVER)
    OP->>FUL: POST /api/v1/delivery-tasks/{id}/pickup
    FUL->>FUL: HANDED_OVER to PICKED_UP, grant DELIVERY_DROPOFF_ADDRESS if NGO_DROPOFF_CONSENT exists
    FUL-->>MQ: FulfillmentPickedUp (PARTNER_PICKUP)
    OP->>FUL: POST /api/v1/delivery-tasks/{id}/deliver with DROPOFF OTP and quantity
    FUL->>FUL: PICKED_UP to DELIVERED, revoke grant
    FUL-->>MQ: FulfillmentDelivered
```

Delivery confirmation never completes a donation and adds nothing to impact (PL-008 FR-053). Phase 1 allows admin-assisted assignment. Self-assignment by a delivery admin works only when `deliverySelfAssignmentEnabled` is set (PL-008 OD-05, open). The operator sees the pickup address only from `OPERATOR_ACCEPTED` and the drop-off address only from `PICKED_UP` (FR-100).

### 3.7 Recipient receipt, quantity reconciliation, verified fulfillment and impact (PL-008, PL-010, PL-004, PL-007)

```mermaid
sequenceDiagram
    autonumber
    actor NGO as NGO staff (recipient organization)
    participant FUL as Fulfillment (PL-008)
    participant MQ as RabbitMQ
    participant RES as Reservation (PL-007)
    participant DON as Donation (PL-004)
    participant IMP as Impact (PL-010)
    participant NOT as Notification (PL-009)
    NGO->>FUL: POST /api/v1/fulfillments/{id}/receipt with received quantity and reason if different
    FUL->>FUL: HANDED_OVER or DELIVERED to RECEIPT_CONFIRMED, verifiedCompletedQuantity = received quantity
    FUL-->>MQ: RecipientReceiptConfirmed
    opt quantity differs from the previous stage
        FUL-->>MQ: QuantityDiscrepancyReported (reason code, no free text)
    end
    alt no Hold and every required reconciliation reason exists
        FUL->>FUL: RECEIPT_CONFIRMED to COMPLETED in the same transaction, unique per fulfillment
        FUL-->>MQ: DonationCompleted (verifiedQuantity)
    else Hold set or reason missing
        FUL-->>NGO: stays RECEIPT_CONFIRMED until the incident is resolved with RESUME
    end
    MQ-->>IMP: RecipientReceiptConfirmed (recipient-confirmed quantity set, first point impact may count)
    MQ-->>IMP: DonationCompleted (verified quantity, estimates labelled)
    MQ-->>DON: DonationCompleted (availability COMPLETED, terminal)
    MQ-->>RES: DonationCompleted (reservation COMPLETED, proposed CR-007-A, F-01)
    MQ-->>NOT: RecipientReceiptConfirmed and DonationCompleted
```

Rules (`business-rules.md`, PL-008, PL-010): listed, reserved, handed-over, partner-collected, delivered, recipient-received and verified-completed quantities stay in separate fields. Only recipient-confirmed quantity counts toward primary impact. A replayed completion event does not double count. A discrepancy needs a reason, and any correction is audited (`VerifiedQuantityCorrected`).

Conflicts:

- **[F-01, S1]** No service moves a Reservation to a completed state, and PL-007 consumes neither `RecipientReceiptConfirmed` nor `DonationCompleted`. The finished reservation keeps the active slot and the expiry sweep later emits `ReservationExpired` for a completed donation. PL-012 proposes `COMPLETED`, plus `custodyStartedAt` from `FulfillmentPickedUp`, as change requests CR-007-A and CR-007-B.
- **[F-09]** Fulfillment events lack `donationId`, `reservationId` and organization ids that Impact, Donation and Notification read, and field names differ (`recipientReceivedQuantity` against `confirmedQuantity`).
- **[F-14]** PL-010 ends the funnel on `ReservationCancelled`, although the donation returns to `AVAILABLE`.
- **Open [OD]:** material discrepancy threshold and reason categories (PL-008 OD-09), impact estimate assumptions (PL-010).

### 3.8 Notifications and audit (PL-009, PL-011, per-service audit)

```mermaid
sequenceDiagram
    autonumber
    participant SVC as Any domain service
    participant MQ as RabbitMQ
    participant NOT as Notification (PL-009)
    participant IMP as Impact service admin read model (PL-011, if D9 accepted)
    actor U as Organization member
    actor PA as Platform admin
    SVC->>SVC: state change, audit row and outbox rows in one transaction
    SVC-->>MQ: domain event and AuditEventRecorded (no private data)
    MQ-->>NOT: domain event
    NOT->>NOT: inbox, resolve recipients from payload only, render template, apply preferences
    U->>NOT: GET /api/v1/notifications and /api/v1/activity (RT-27)
    MQ-->>IMP: AuditEventRecorded
    IMP->>IMP: idempotent on source audit reference
    PA->>IMP: GET /api/v1/audit/events (RT-31, Platform admin only)
    PA->>IMP: POST /api/v1/admin/read-models/backfill
    IMP->>SVC: GET /internal/v1/audit-events (audit:read-bulk, CR-ALL-1)
```

Conflicts:

- **[F-15]** A notification recipient is a (user, organization) pair but no event carries user ids, and PL-009 FR-004 forbids a synchronous lookup. PL-012 recommends organization-addressed notifications with per-user read state created at read time (PL-012 OD-07).
- **[F-16, C-10]** PL-011 needs `GET /internal/v1/audit-events` in every service. PL-009 and PL-010 define none.
- **[F-19, C-05]** `/api/v1/audit` and `/api/v1/admin` are absent from the PL-002 route list, and PL-010 exposes `GET /api/v1/impact/audit-events`, which overlaps PL-011.
- **[C-11]** PL-011 lists the Gateway as an `AuditEventRecorded` producer but PL-002 has no RabbitMQ publisher.
- **D9 is open** (PL-011 OD-01, PL-012 OD-08): hosting the audit read model in the Impact service widens its blueprint responsibility and needs change control.
- **Open [OD]:** notification scope and channels (`business-rules.md`), push provider, retention.

## 4. Exception workflows

Each entry names the trigger, the owner of the transition, the events, the end state and the spec disagreements. Diagrams are given where more than two services interact.

### 4.1 Verification rejection (PL-003)

| Item | Detail |
|---|---|
| Trigger | Platform admin rejects an `IN_REVIEW` case with a reason: `POST /api/v1/organizations/verification-cases/{caseId}/reject` (FR-079, FR-080) |
| Owner | Organization service |
| Result | Case `REJECTED`, organization `REJECTED`, status history, audit row. The reason is visible to the organization's admins and to Platform admins and is excluded from events (FR-087) |
| Event | `OrganizationRejected` (no verification detail). Notification should consume it, but PL-009 lists it only as mentioned and the topology has no binding [F-11, F-16] |
| Effect elsewhere | A `REJECTED` donor cannot create, edit, publish or resume (`ORGANIZATION_NOT_VERIFIED`, PL-004 FR-007). A `REJECTED` NGO cannot reserve because the eligibility snapshot is not `VERIFIED` |
| Recovery | Admin opens a new case, uploads documents, submits. `REJECTED` returns to `PENDING` on submission (FR-070, FR-074) |
| Concurrency | Two simultaneous decisions: one wins, the other gets `409 INVALID_STATE_TRANSITION` (FR-081) |

### 4.2 Organization suspension (PL-003 with PL-004, PL-006, PL-007, PL-008, PL-002)

```mermaid
sequenceDiagram
    autonumber
    actor PA as Platform admin
    participant ORG as Organization (PL-003)
    participant MQ as RabbitMQ
    participant DON as Donation (PL-004)
    participant MAT as Matching (PL-006)
    participant FUL as Fulfillment (PL-008)
    participant RES as Reservation (PL-007)
    PA->>ORG: POST /api/v1/organizations/{id}/suspend with reason
    ORG->>ORG: store previous status, set SUSPENDED, audit row
    ORG-->>MQ: OrganizationSuspended (organizationType missing today, F-17)
    MQ-->>DON: place ORGANIZATION_SUSPENDED hold on every published or paused donation
    DON-->>MQ: DonationPaused (pause kind HOLD)
    MQ-->>MAT: NGO projection suspended or donation projection hidden
    MQ-->>FUL: revoke grants of the affected users or organization, end assignments, set hold
    MQ-->>RES: bound by the topology but no PL-007 handler [F-12]
    PA->>ORG: POST /api/v1/organizations/{id}/reactivate
    ORG-->>MQ: OrganizationReactivated
    MQ-->>DON: release the suspension holds, emit DonationUpdated
```

- Suspended organizations cannot create donations, reserve or fulfil new work (`business-rules.md`). Members' writes fail with `ORGANIZATION_SUSPENDED`. Whether reads are also blocked is [C-02], decided by PL-002 OD-11. The Gateway default blocks every route, which hides the suspension reason from the affected members.
- **[F-12, PL-012 OD-06]** Reservation consumes nothing on suspension, so an active reservation of a suspended NGO stays active until its deadline. System-initiated cancellation is documented in PL-012 but deliberately not applied until the Product Owner decides.
- **[F-17]** The event lacks `organizationType`, and Matching never consumes `OrganizationReactivated`.
- Decision reasons never appear in events.

### 4.3 Donation cancellation (PL-004, PL-007, PL-008, PL-010)

Trigger: donor member `POST /api/v1/donations/{id}/cancel` with a reason code on a `DRAFT`, `PUBLISHED` or `PAUSED` donation that is not availability `COMPLETED` (PL-004 FR-066). `DonationCancelled` is emitted only if the donation was published at least once.

| Consumer | Effect |
|---|---|
| Matching | removes the donation from discovery |
| Fulfillment | before custody left the donor: `CANCELLED`, grants revoked, OTP invalidated. After custody: hold plus `UPSTREAM_CANCELLED_AFTER_CUSTODY` incident for a Platform admin (PL-008 FR-005, FR-006) |
| Reservation | records the event for display only (PL-007 FR-080). The reservation stays active until its deadline [F-12] |
| Impact | proposed: ends the funnel [F-14] |
| Notification | notifies the affected organizations |

**Conflict [F-12]:** a donor can cancel a donation that has an active reservation, but nothing ends the reservation. PL-012 proposes CR-007-E (Reservation cancels with actor `system:donation-service`) and keeps it unapplied pending PL-012 OD-06. Material edits after reservation need controlled approval, cancellation or release (`business-rules.md`), and PL-004 applies an edit lock while availability is `RESERVED` (FR-013, `EDIT_LOCKED_BY_RESERVATION`).

### 4.4 Donation expiration (PL-004, PL-007)

- Trigger: the collection deadline passes while the donation is `PUBLISHED` or `PAUSED` and availability is `AVAILABLE`. The Donation sweeper sets `EXPIRED` and emits `DonationExpired` (PL-004 FR-068, FR-070). From the deadline onward every snapshot reports not reservable even before the sweeper runs (FR-069).
- A donation that is `RESERVED` is not expired by Donation. When the reservation expires or is cancelled, availability returns to `AVAILABLE` and the next sweep expires it [F-20]. The sequence is intentional and must be tested.
- Consumers: Matching removes it, Reservation records it for display, Impact ends the funnel (proposed [F-14]).
- **Open [OD]:** sweeper interval, grace period (PL-004 and PL-007 OD).

### 4.5 Reservation timeout (PL-007, PL-012 Expire saga)

```mermaid
sequenceDiagram
    autonumber
    participant SCH as Reservation scheduler (PL-007)
    participant RES as Reservation
    participant MQ as RabbitMQ
    participant DON as Donation (PL-004)
    participant FUL as Fulfillment (PL-008)
    participant IMP as Impact (PL-010)
    SCH->>RES: sweep RESERVED or ACCEPTED rows whose collection deadline has passed
    RES->>RES: skip if custody started or COMPLETED (proposed, F-01), else set EXPIRED, actor system:reservation-scheduler
    RES-->>MQ: ReservationExpired (priorStatus)
    MQ-->>DON: release if reservationId matches, availability AVAILABLE
    DON-->>MQ: DonationUpdated (AVAILABILITY_STATUS, proposed F-05)
    MQ-->>FUL: before HANDED_OVER: CANCELLED and grants revoked. After custody: incident
    MQ-->>IMP: clear reserved quantity, funnel ended without completion (proposed F-03, F-14)
```

- The scheduler does not run until `RESERVATION_EXPIRY_POLL_INTERVAL_MS` is set, and `/ready` reports it degraded meanwhile (PL-007 FR-051, OD-02).
- **[F-01]** As written the sweep ignores custody and completion, so a reservation whose food is already picked up can expire. This is the highest severity workflow defect (S1).
- **[N-03]** There is no separate timeout for a reservation waiting on acceptance or donor approval.
- Timeouts, reminders and cancellation windows are not decided (`business-rules.md`).

### 4.6 Reservation cancellation (PL-007, PL-012 Cancel saga)

Trigger: NGO member of the reserving organization or donor member of the donating organization `POST /api/v1/reservations/{id}/cancel` with a reason, from `RESERVED` or `ACCEPTED` (PL-007 FR-040, FR-041). Two concurrent cancels: one wins, the other gets `409 INVALID_STATE_TRANSITION` (FR-044). An explicit donor denial of approval cancels with reason `DONOR_APPROVAL_DENIED` (FR-033).

Sequence of effects: `ReservationCancelled{cancelledBy, noShow}` goes to Donation (release if the reservation id matches), Fulfillment (cancel before `HANDED_OVER`, otherwise hold and incident), Notification and, proposed, Impact. Reservation never writes donation data directly (FR-045). Release is never silent: every release has a reason and an actor (FR-043).

**[F-06]** A release processed before a retried reserve event leaves the donation `RESERVED`. The proposed terminal marker (PL-012 FR-053) and the property test P5 cover it.

### 4.7 No-show (PL-007)

- Trigger: an NGO or donor member records that a confirmed pickup did not occur within the pickup window, for an `ACCEPTED` reservation (FR-060). The status becomes `NO_SHOW` and the event is `ReservationCancelled` with `noShow` true (PL-012 catalog).
- The record is a fact only. No automatic penalty or exclusion (FR-061, `business-rules.md`). The organization recorded against can appeal (`POST /reservations/{id}/no-show/appeal`) and a Platform admin resolves it (`.../no-show/resolve`) to `UPHELD` or `OVERTURNED`. Overturning does not change the terminal reservation status (FR-063).
- Repeated patterns are visible to Platform admins for manual review only (FR-065).
- Without `RESERVATION_PICKUP_WINDOW_MINUTES` and the appeal window the routes fail with `POLICY_NOT_CONFIGURED` (FR-064, PL-007 OD-03).
- **[F-16]** PL-011 needs `NoShowAppealSubmitted` and `NoShowAppealResolved`, which PL-007 does not emit.
- **[N-02]** `NO_SHOW` (Reservation) and `FAILED_PICKUP` (Fulfillment) describe the same real event from two services and are not linked.

### 4.8 Failed pickup (PL-008)

Trigger: a donor member, the collector or the assigned operator reports a failed pickup before `HANDED_OVER`, with a reason (`POST /api/v1/fulfillments/{id}/failure`, FR-081).

- Fulfillment sets `FAILED_PICKUP`, ends operator and collector access, revokes every grant, invalidates OTPs, opens an incident `FAILED_PICKUP`, sets a Hold and emits `IncidentOpened` and `PickupDetailsRevoked`.
- Self-pickup: terminal. Delivery: a Platform admin may reopen to `TASK_OPEN` (`POST /delivery-tasks/{id}/reopen`, FR-084).
- No automatic penalty, exclusion or reputation change (FR-085).
- The effect on the Reservation and the Donation is undecided (PL-008 OD-10, FR-086): Fulfillment emits `IncidentOpened` only. The reservation stays `ACCEPTED` until it expires.
- **[N-01]** Donation consumes any `IncidentOpened` that names a donation and places a `FOOD_SAFETY_CONCERN` hold that only a Platform admin can release (PL-004 FR-085, FR-087). A failed pickup therefore holds the donation as a food-safety concern. Also, `IncidentOpened` does not name a donation until [F-09] is applied.

### 4.9 Failed delivery (PL-008)

Trigger: the assigned operator reports failure in `PICKED_UP` (FR-081). Status `FAILED_DELIVERY` is terminal and cannot be reopened in Phase 1 (PL-008 OD-13). Custody has already left the donor, so the food's status is an incident for a Platform admin to resolve with `RESUME` or `TERMINATE` (FR-082). Same grant, OTP and event effects as 4.8, same [N-01] and OD-10 gaps. Nothing is reported to Impact as completed, and the partner-collected quantity stays separate from the recipient-confirmed quantity.

### 4.10 Delivery reassignment (PL-008)

```mermaid
sequenceDiagram
    autonumber
    actor PA as Platform admin or Delivery admin
    participant FUL as Fulfillment (PL-008)
    participant MQ as RabbitMQ
    actor OLD as Previous operator
    actor NEW as New operator
    PA->>FUL: POST /api/v1/delivery-tasks/{id}/reassign
    FUL->>FUL: one transaction: end assignment with reason, revoke old grants and OTPs, create new assignment
    FUL-->>MQ: DeliveryTaskReassigned
    FUL-->>MQ: PickupDetailsRevoked
    OLD->>FUL: GET /api/v1/delivery-tasks/{id}/route-details
    FUL-->>OLD: 403 or 404, access ended on the next request
    NEW->>FUL: POST /delivery-tasks/{id}/accept then GET route-details
```

Allowed only in `TASK_ASSIGNED` and `OPERATOR_ACCEPTED`. From `PICKUP_CONFIRMED` onward the request fails with `INVALID_STATE_TRANSITION`, because a mid-route hand-off is not modeled (FR-028, PL-008 OD-13). A decline by the operator sets `TASK_OPEN`. A removed or suspended operator is handled the same way (FR-007, FR-027). **Gap:** Notification does not claim `DeliveryTaskReassigned` (F-15).

### 4.11 Receipt dispute

No spec defines a receipt dispute workflow. What exists:

- The recipient confirms the quantity actually received (FR-054). If it differs, a non-empty reconciliation reason is required (`DISCREPANCY_REASON_REQUIRED`, FR-058).
- An incident can be opened by a party (`POST /fulfillments/{id}/incidents`, FR-080). Above `materialDiscrepancyThreshold`, if configured, an incident `QUANTITY_DISCREPANCY` opens automatically (FR-083). A Hold blocks completion.
- A Platform admin resolves the incident or corrects the verified quantity (`POST /fulfillments/{id}/quantity-correction`, `VerifiedQuantityCorrected`, audited). Impact then adjusts to the corrected recipient-confirmed amount (PL-010).
- Disputes visible to admins are a read-only mirror (PL-011 FR-048). The `Disputed` state of the lifecycle in `business-rules.md` has no owning rule: PL-011 OD-21 assumes Fulfillment sets it and PL-008 has no such status. **[N-12]**
- If the receipt is confirmed with no Hold, the Fulfillment completes in the same transaction (FR-060), so a dispute raised afterwards can only be handled through correction, not by stopping completion.

### 4.12 Quantity discrepancy (PL-008, PL-010)

At any custody step the declared quantity is compared with the previous stage (handed over against reserved, partner-collected against handed over, delivered against partner-collected, received against the last custody quantity). A difference needs a reason in the Fulfillment schema and emits `QuantityDiscrepancyReported` with quantities and a coded reason, never free text (FR-058, FR-059). No tolerance applies until PL-008 OD-09 is decided. Impact defers the adjustment if the fulfillment is not complete, and applies it immediately with an audited `QuantityDiscrepancyAdjustment` if it already is (PL-010). **[F-09]** The reason code and the correlation block are missing from the payload today.

### 4.13 AI provider failure (PL-005, PL-002, PL-004)

```mermaid
sequenceDiagram
    autonumber
    actor DO as Donor staff
    participant GW as Gateway
    participant AI as AI service (PL-005)
    participant PR as Provider chain
    participant DON as Donation (PL-004)
    DO->>GW: POST /api/v1/ai/suggest-listing (ai timeout class)
    GW->>AI: forward
    AI->>PR: call provider 1 with hard timeout
    PR--xAI: timeout or error
    AI->>PR: retry up to the configured count, then next provider in the chain
    alt chain exhausted or provider unavailable
        AI-->>DO: AI_PROVIDER_UNAVAILABLE or AI_PROVIDER_TIMEOUT (stable error)
    else quota exceeded
        AI-->>DO: 429 AI_QUOTA_EXCEEDED with Retry-After
    else stub provider or low confidence
        AI-->>DO: empty or low-confidence suggestion, uncertainty set, confidence 0 for the stub
    end
    DO->>DON: POST /api/v1/donations (manual entry, no AI value required)
    DO->>DON: publish as normal
```

- Every analysis operation is independently optional. Listing creation never requires a successful AI call (PL-005 FR-080 to FR-082). Unknown or low-confidence items return uncertainty, not a guess (FR-011 to FR-013).
- **[C-13]** One `UPSTREAM_TIMEOUT_MS` would cut a retrying chain short, so the client could see `UPSTREAM_TIMEOUT` instead of the AI code. PL-002 adds a separate `ai` timeout class, value from PL-005, still unset.
- **[F-18]** Image analysis cannot validate its image reference until the issuance contract exists.
- **[C-09]** PL-005 expects a trusted membership claim in an unspecified header. PL-002 resolves it as live membership check through `organization:read-membership` (PL-002 OD-14).
- The manual fallback must be proven by the end-to-end test required in `testing.md` (PL-005 acceptance, PL-012 task 17.3).
- No provider is chosen, installed or provisioned (PL-005 OD-01, OD-02).

### 4.14 RabbitMQ failure (PL-000, PL-012, ADR-0007)

| Phase | Behavior |
|---|---|
| Broker down while a service writes | The state change commits with its outbox row. The relay retries with backoff. `/ready` reports `degraded` once the oldest unpublished row passes `OUTBOX_LAG_DEGRADED_MS` (PL-012 FR-101) |
| Reserve during the outage | The reservation commits (the synchronous dependencies are REST). Donation applies `RESERVED` late, and the unique index prevents double booking in the lag window (ADR-0006) |
| Broker returns | Rows publish in order of creation. Consumers see duplicates and reordering, and rely on the inbox, version guards and terminal markers |
| Consumer crash mid-handler | The transaction rolls back, the message stays unacked and is redelivered (Property 3). **[F-07]** the current shared inbox is not transaction-bound and can lose an event, and `emit` publishes directly to the broker. PL-012 task 3 fixes it, pending OD-19 |
| Poison or schema-invalid message | Dead-lettered at once, no retry. After bounded retries with full-jitter backoff, dead-lettered (FR-043, FR-044) |
| Event with no binding | Goes to `unroutable.events` through the alternate exchange, reported unless `expectedUnroutable` (FR-024, FR-026). **[F-11]** Seven catalog events are dropped silently today |
| Drift after an outage | Reconciliation jobs RJ-01 to RJ-07 detect and republish or rebuild, and never mutate business status (Property 13) |
| Ordering gap | **[F-26]** the baseline outbox has no sequence, aggregate id or attempt count, and `fetchUnsent` has no lock. PL-012 FR-030 to FR-038 describe the fix, but **no task in PL-012 tasks.md cites them** (see traceability gaps) |

Retry counts, backoff, polling interval and DLQ retention are proposals (PL-012 OD-02, OD-04). No alerting infrastructure exists, so DLQ depth is exposed but pages nobody (PL-012 OD-11).

### 4.15 Downstream outage (all services)

| Outage | Behavior |
|---|---|
| Donation, Organization or Matching during reserve | No reservation, no outbox row, no audit row. `503 UPSTREAM_UNAVAILABLE` or `UPSTREAM_TIMEOUT` naming the dependency. The client retries with the same idempotency key (PL-007 FR-005, PL-012 Property 12) |
| Donation or Organization during pickup disclosure | `503 UPSTREAM_UNAVAILABLE`. Nothing is served from a cache (PL-008 FR-099, ADR-0002 item 8) |
| Organization during donation write or publish | `503 UPSTREAM_UNAVAILABLE`. No unverified publish (PL-004 FS-021) |
| Gateway cannot reach a service | `UPSTREAM_UNAVAILABLE`, `UPSTREAM_TIMEOUT`, or `UPSTREAM_INVALID_RESPONSE` if the body is not a safe envelope (PL-002 R55, OD-13) |
| Redis down | `/ready` degraded. Rate-limit behavior is a PL-002 decision |
| Supabase Storage down | `STORAGE_UNAVAILABLE` on upload and document or image access. An object stored before a failed commit is deleted by compensation (PL-004 FR-058) |
| PostgreSQL down | `/ready` fails. Writes return `UPSTREAM_UNAVAILABLE` |
| Membership cache stale at the Gateway | Coarse decisions can be stale for the TTL. Services re-check live, so no domain action is unprotected **[C-14]** |

## 5. Open decisions that gate workflow steps

| Step | Open decision |
|---|---|
| All cross-service flows | PL-012 OD-01 (accept the Findings register resolutions and the catalog), OD-19 (shared inbox and outbox change) |
| Disclosure | ADR-0002 acceptance, PL-008 OD-01 to OD-03, OD-12 |
| Reserve and discovery | PL-006 OD-01 to OD-04 (weights, catalogs), PL-007 OD-01 to OD-03 |
| Admin read model | D9 (PL-011 OD-01, PL-012 OD-08), PL-011 OD-10 |
| Notification | PL-012 OD-07, PL-009 OD-01 to OD-03 |
| System-initiated cancellation | PL-012 OD-06 |
| Gateway classes | PL-002 OD-6, OD-11, OD-12, OD-16 |
| Image analysis | PL-012 OD-16, PL-005 OD-01, OD-02, OD-08 |

The full list with IDs is in the traceability document, section 8.

## 6. Disagreements found that are not in the PL-012 or PL-002 registers

These were found by reading the specs side by side. They are reported, not resolved, and no spec was edited.

| ID | Where | Disagreement | Effect on workflows |
|---|---|---|---|
| N-01 | PL-004 FR-085, FR-087 against PL-008 FR-080, FR-081, FR-083 | Donation places an admin-release-only `FOOD_SAFETY_CONCERN` hold on every `IncidentOpened` that names a donation, whatever the incident type. Fulfillment opens incidents for failed pickup, failed delivery, discrepancy and upstream cancellation | A failed pickup or a quantity discrepancy holds the donation as a food-safety concern until a Platform admin releases it |
| N-02 | PL-007 FR-060 against PL-008 FR-081 | `NO_SHOW` and `FAILED_PICKUP` are not linked by any event or route, and PL-008 has no pickup-window timer (OD-11) | The same missed pickup can be recorded twice with different consequences, or only once |
| N-03 | PL-007 FR-050, ADR-0002 open points | No timeout exists for acceptance or donor approval. Only the collection deadline expires a reservation | A self-pickup reservation can wait on donor approval until the deadline |
| N-04 | PL-012 design lifecycle table against PL-008 FR-051 | The table emits `FulfillmentPickedUp` only for `PARTNER_PICKUP` in delivery mode. PL-008 emits `DONOR_HANDOVER` at handover in both modes | `custodyStartedAt` (F-01 CR-007-B) must be set at donor handover for both modes, or two events carry one event type with two custody kinds |
| N-05 | PL-012 design RJ-07 against F-23 | RJ-07 still names `admin_inbox` after F-23 resolved to the baseline `inbox` table | Documentation only |
| N-06 | PL-012 tasks.md | No task cites FR-030 to FR-038 (outbox additions, advisory-lock relay, CR-000-B), so the F-26 resolution is not scheduled | Event ordering and relay safety are specified but unplanned |
| N-07 | PL-007, PL-008, PL-011, PL-013 text against repository state | Specs call PL-003 "delivered", while every PL-003 task is unchecked and `apps/services/organization-service` holds only the skeleton | Doubles are required for every PL-003 dependency until it is built |
| N-08 | PL-010 text against PL-008 | PL-010 says Fulfillment is "not yet specced" and marks tasks 5.4 and 5.5 BLOCKED on that | Stale blocker. PL-008 and PL-012 now define the schemas |
| N-09 | PL-001 scope against PL-003 to PL-010 | No spec owns the Angular feature libraries for donor, NGO, delivery, marketplace, reservation, fulfillment, notification or impact screens. Only PL-011 plans `libs/frontend/features/admin` | No user can complete the workflows in the UI. The Playwright lifecycle tests in `testing.md` have no UI to drive (PL-012 A-10 substitutes API-level tests) |
| N-10 | PL-005 against PL-004 | Two unlinked confirmation records (AI `Donor_Confirmation` and Donation `Field_Provenance`) | Low. UI wording only |
| N-11 | PL-007 PL-008 text | Some PL-007 text names the Donation spec as PL-005. PL-004 is Donation and PL-005 is the AI service (also [F-25], [C-15]) | Documentation only |
| N-12 | `business-rules.md` against PL-008, PL-011 | The `Disputed` exception state has no owning rule (PL-011 OD-21) | Receipt dispute has no defined state |
| N-13 | PL-012 design catalog table against its own prose | The table still lists Matching as a consumer of `DonationReserved`, `ReservationExpired` and `ReservationCancelled`. The prose below it says the recommended F-04 resolution removes those bindings | The topology generated from the catalog (PL-012 task 2) would bind them unless the table is corrected first |
