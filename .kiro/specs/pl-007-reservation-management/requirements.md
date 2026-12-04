# Requirements Document

## Introduction

PL-007 delivers the Reservation Service domain: reservation creation with an atomic, concurrency-safe claim of a donation's whole quantity; synchronous re-validation against authoritative data from the Donation and Organization internal APIs and Matching's pure eligibility function; idempotent writes; acceptance and donor approval; cancellation and release; expiry on a configured deadline; no-show recording with appeal; status history; the reserve, cancel and expire sagas with their compensating steps; and the events and audit trail those flows produce. It builds on the `apps/services/reservation-service` skeleton delivered in PL-000 (health, readiness, metrics, correlation, error envelope, baseline `outbox`, `inbox` and `audit_event` tables).

Reservation owns reservation status only. It never owns donation listing status (Donation Service), fulfillment task or handover status (Fulfillment Service), or exact pickup address (Donation and Organization Services). Reservation is the one service that enforces "at most one active reservation per donation, for the whole quantity" (`business-rules.md`, `architecture.md` critical invariant 1), and it is the only service that re-validates eligibility against authoritative data at the moment of reservation.

Status: DRAFT, waiting for Product Owner review. Items that need a Product Owner decision proceed on a documented assumption (section "Assumptions") and are listed in "Open decisions for Product Owner". No undecided value from `business-rules.md` ("Not decided yet") is invented in this document: timeout, reminder, cancellation-window, no-show and OTP-adjacent values are not set here.

Depends on `.kiro/specs/pl-000-foundation` (skeleton, outbox/inbox, audit table, contracts), `.kiro/specs/pl-002-api-gateway-auth-authorization` (user-token middleware, service-identity verifier, route policy), `.kiro/specs/pl-003-organization-membership-verification` (Eligibility_Snapshot, membership check internal routes) and ADR-0002, ADR-0003, ADR-0006 and ADR-0007 (all Proposed). It assumes, but does not define, the Donation Service's reservability snapshot internal route and Matching's `eligibility/evaluate` pure function; both are named here as dependencies to be delivered by their own specs (PL-005 Donation, PL-006 Matching) and are stubbed in this spec's tests until they exist.

ID namespaces in this document are local to PL-007: `FR` functional, `NFR` non-functional, `SEC` security, `PRV` privacy, `DO` data ownership, `API` API, `EVT` event, `FS` failure scenario, `A` assumption, `OD` open decision, `AC` acceptance criterion. IDs are stable and are never renumbered or reused.

## Glossary

- **Reservation_Service**: The Node.js/Express/TypeScript service at `apps/services/reservation-service`, owning PostgreSQL schema `reservation`, runtime role `reservation_rt` and migration role `reservation_mig`.
- **Gateway**: The `apps/api-gateway` application. It authenticates, routes and rate-limits, and holds no domain data.
- **Donation_Service**: The service owning donation listing lifecycle, public and private pickup location and quantity. Reservation calls its `/internal/v1` reservability snapshot.
- **Organization_Service**: The service owning organizations, memberships and verification. Reservation calls its `/internal/v1` eligibility snapshot and membership-check routes (PL-003).
- **Matching_Service**: The service owning deterministic eligibility and scoring. Reservation calls its `eligibility/evaluate` pure function over supplied snapshots.
- **Fulfillment_Service**: The service owning fulfillment mode, tasks, handover, receipt and `LocationAccessGrant`. Consumes Reservation's events; Reservation never calls it synchronously.
- **Reservation**: The aggregate owned by this service: one donation, one requesting NGO, one Reservation_Status, one Fulfillment_Mode, timestamps and a version.
- **Reservation_Status**: One of `RESERVED`, `ACCEPTED`, `REJECTED`, `EXPIRED`, `CANCELLED`, `NO_SHOW`. Exactly one is current at a time, held with an aggregate version for optimistic concurrency.
- **Active_Reservation**: A Reservation whose Reservation_Status is in the Active_Status_Set defined by this spec (section "Lifecycle"). At most one Active_Reservation exists per donation at any time.
- **Reservability_Snapshot**: The authoritative view of a donation fetched synchronously from Donation_Service at reservation time: donation status, collection deadline, quantity, unit and aggregate version. Contains no exact pickup address.
- **Eligibility_Snapshot**: The authoritative view of an organization fetched synchronously from Organization_Service at reservation time: verification status, organization type, caller membership state, capability set version and active service areas, as defined in PL-003. Contains no private contact or location data.
- **Eligibility_Evaluation**: The deterministic, versioned result of Matching_Service's pure `eligibility/evaluate` function over a Reservability_Snapshot and an Eligibility_Snapshot: `eligible: boolean`, a `policyVersion`, and, when ineligible, a stable reason code drawn from the six mandatory checks of `business-rules.md`.
- **Fulfillment_Mode**: Exactly one of `NGO_SELF_PICKUP` or `DELIVERY_PARTNER`, chosen at reservation time and immutable afterward within this spec's scope.
- **Donor_Approval**: The donor's explicit confirmation, required by default before an NGO's self-collection reservation is accepted, distinct from Fulfillment's exact-address disclosure grant (ADR-0002).
- **Idempotency_Key**: A client-supplied `Idempotency-Key` header value on the reserve request that makes a retried write safe (ADR-0006 section 4).
- **Status_History**: Append-only record of Reservation_Status transitions, with actor, reason and timestamp.
- **No_Show_Record**: A fact record that a confirmed collection or delivery did not happen as expected, with an appeal state, created without accusing a party of fault.
- **Reserve_Saga**: The choreography that creates a Reservation, notifies Donation_Service through an event, and compensates if Donation_Service rejects the change (ADR-0006 section 6, ADR-0003 section 2).
- **Cancel_Saga**: The choreography that ends an Active_Reservation by cancellation (by the NGO or the donor, within rules this spec defines) and notifies dependent services.
- **Expire_Saga**: The choreography that ends an Active_Reservation whose deadline has passed, driven by a scheduled process internal to this service.
- **Outbox**: The transactional table that records an event in the same transaction as the state change.
- **Inbox**: The table that records a consumed event's identifier per consumer, so a replay has no second effect.
- **Internal_API**: Routes under `/internal/v1`, reachable only on the private network and protected by service tokens.
- **Service_Token**: A short-lived signed token carrying caller, audience and scopes, verified through `ServiceIdentityVerifier` from `libs/backend/common`.
- **Safe_Error_Envelope**: The `{ error: { code, message, correlationId, details? } }` response shape with a stable code.

## Requirements

### Objective

Provide a concurrency-safe, idempotent Reservation Service that lets a verified NGO claim the whole remaining quantity of a reservable donation, re-validates every mandatory eligibility check against authoritative data at the moment of claim, and owns the complete reservation lifecycle from creation through acceptance, cancellation, release, expiry and no-show, without ever deciding food safety, eligibility scoring or completion.

### Business context

PantryLoop connects donors with surplus food to verified NGOs through a matching recommendation that is never itself a reservation (`business-rules.md`). The reservation step is where a recommendation becomes a commitment: it must be exclusive (no split allocation, one reservation per donation), safe under concurrent requests, and re-checked against current truth rather than a possibly stale projection. The critical invariants (`architecture.md`) require the backend to own every state transition, completion to require recipient receipt (owned by Fulfillment, out of this scope), and exact addresses to be released only through purpose-bound grants (owned by Fulfillment, out of this scope — Reservation's donor-approval step only produces the consent event Fulfillment consumes). This spec implements the reservation half of that chain.

### Scope

In PL-007:

- Reservation creation (`reserve`) with Idempotency_Key, synchronous reservability and eligibility re-validation, and atomic claim under a partial unique index plus a transaction.
- The full Reservation_Status lifecycle: `RESERVED`, `ACCEPTED`, `REJECTED`, `EXPIRED`, `CANCELLED`, `NO_SHOW`, with a defined transition table and Status_History.
- Donor_Approval capture for `NGO_SELF_PICKUP` reservations, and the consent event Fulfillment needs to create its disclosure grant (ADR-0002 step 3), without Reservation reading or storing any address.
- Cancellation by the reserving NGO and the donor, and release, each with reason and actor, audited.
- Expiry of an Active_Reservation whose configured deadline has passed, driven by an internal scheduled process.
- No-show recording with an appeal state, as a fact, not an automatic penalty (`business-rules.md`).
- The Reserve_Saga, Cancel_Saga and Expire_Saga, including the compensating step when Donation_Service rejects a reservation it cannot honor (`ReservationRejectedByDonation`).
- Reservation Outbox events: `DonationReserved`, `ReservationAccepted`, `ReservationExpired`, `ReservationCancelled`, `PickupDetailsAuthorized`, `AuditEventRecorded`, and consumption of `ReservationRejectedByDonation`, `DonationUpdated`, `DonationCancelled`, `DonationExpired`.
- Fail-closed behavior when Donation_Service, Organization_Service or Matching_Service is unavailable at reserve time.
- Status history and reservation read endpoints for the reserving NGO, the donor and Platform_Admin.
- Audit_Event writing for every state transition and every denied cross-tenant or unauthorized attempt.
- OpenAPI for the public and internal routes, event schemas, Prisma schema and migration, bootstrap SQL review, tests per `testing.md`, including the mandatory concurrency test (two simultaneous reservations for one donation, only one succeeds).

### Out of scope

- Donation listing lifecycle, pickup location storage and the Reservability_Snapshot's internal implementation (Donation Service, PL-005). PL-007 only calls the snapshot route and reacts to its events.
- Organization verification, membership and the Eligibility_Snapshot's internal implementation (Organization Service, PL-003, already delivered).
- Eligibility scoring, the mandatory-check pure function's internal implementation, and the marketplace discovery projection (Matching Service, PL-006). PL-007 only calls `eligibility/evaluate`.
- Fulfillment mode execution: task assignment, OTP, handover, receipt, `LocationAccessGrant`, exact-address release, reconciliation, incidents and verified completion (Fulfillment Service, PL-008). PL-007 chooses and stores `Fulfillment_Mode` as a value and emits the events Fulfillment consumes; it performs none of Fulfillment's work.
- Impact calculation and reporting (Impact Service).
- Notification delivery content and channel (Notification Service; scope undecided, `business-rules.md`).
- Angular, Capacitor and Electron behavior (PL-001 and later feature specs).
- Setting any numeric timeout, reminder interval, cancellation window, no-show threshold, OTP value or retention value. These are listed as open decisions and the code fails closed until the Product Owner supplies them.
- Provisioning of any cloud resource. Nothing is provisioned by this spec.
- PL-015. This spec does not create or reference any PL-015 artifact.

### Actors

- **NGO_Admin, NGO_Staff**: Create a reservation for their organization, view their organization's reservations and status history, cancel their organization's Active_Reservation, respond to a no-show appeal.
- **Donor_Admin, Donor_Staff**: View reservations against their organization's donations, grant or withhold Donor_Approval, cancel a reservation for cause within the rules this spec defines.
- **Platform_Admin**: Reads reservation status history and audit trail across organizations for moderation; does not create, accept or cancel reservations as a normal action.
- **Donation_Service, Organization_Service, Matching_Service**: Synchronous dependencies at reserve time, called through `/internal/v1`.
- **Fulfillment_Service**: Downstream event consumer; never called synchronously by Reservation.
- **Scheduled process**: An internal timer/worker inside Reservation_Service that finds and expires Active_Reservations past deadline.
- **Product Owner**: Decides the open decisions below.

### Lifecycle

Active_Status_Set = `{ RESERVED, ACCEPTED }`. A donation has at most one Reservation whose status is in the Active_Status_Set at any time (the invariant this spec enforces with a partial unique index).

Permitted transitions:

| From | To | Trigger |
|---|---|---|
| (none) | `RESERVED` | Reserve_Saga succeeds (FR-001) |
| `RESERVED` | `ACCEPTED` | Acceptance recorded, Donor_Approval satisfied where required (FR-030) |
| `RESERVED` | `REJECTED` | Donation_Service cannot honor the claim; Reserve_Saga compensation (FR-005) |
| `RESERVED` | `CANCELLED` | NGO or donor cancels before acceptance (FR-040) |
| `RESERVED` | `EXPIRED` | Deadline passes before acceptance (FR-050) |
| `ACCEPTED` | `CANCELLED` | NGO or donor cancels after acceptance, before fulfillment completion (FR-041) |
| `ACCEPTED` | `EXPIRED` | Deadline passes after acceptance but before collection is confirmed by Fulfillment (FR-051) |
| `ACCEPTED` | `NO_SHOW` | Collection or delivery pickup window closes without confirmed pickup (FR-060) |

Every other transition is rejected with `INVALID_STATE_TRANSITION`. `ACCEPTED` is a terminal success handoff to Fulfillment only in the sense that Reservation stops changing status for that reservation once Fulfillment reports pickup; Reservation does not model post-pickup states (handover, delivery, receipt, completion), which belong to Fulfillment (`architecture.md` lifecycle ownership).

### Functional requirements

#### Reservation creation

- FR-001. WHEN an authenticated `NGO_Admin` or `NGO_Staff` of a Membership in `ACTIVE` state submits a reserve request for a donation with a valid Idempotency_Key and a chosen Fulfillment_Mode, THE Reservation_Service SHALL fetch a Reservability_Snapshot from Donation_Service, an Eligibility_Snapshot from Organization_Service, evaluate `eligibility/evaluate` through Matching_Service, and, when every mandatory check passes, insert one Reservation in status `RESERVED` and one Outbox row for `DonationReserved` in a single database transaction.
- FR-002. THE Reservation_Service SHALL enforce at most one Active_Reservation per donation through a partial unique index on donation identifier scoped to the Active_Status_Set, in addition to any application-level check, so that the database is the final safeguard (ADR-0006 section 1).
- FR-003. WHEN two reserve requests for the same donation are submitted concurrently, THE Reservation_Service SHALL commit exactly one Reservation in status `RESERVED` and SHALL reject the other with HTTP 409 and the stable code `DONATION_ALREADY_RESERVED`.
- FR-004. THE Reservation_Service SHALL claim the whole quantity stated in the Reservability_Snapshot; no reservation request SHALL specify a lesser quantity, and the Reservation_Service SHALL reject a request that includes a quantity field with `VALIDATION_FAILED`.
- FR-005. IF Donation_Service, Organization_Service or Matching_Service is unavailable, times out, or returns an error when called during FR-001, THEN THE Reservation_Service SHALL create no Reservation, no Outbox row and no Audit_Event, and SHALL respond with HTTP 503 and the stable code `UPSTREAM_UNAVAILABLE`, naming which dependency failed in `details.dependency` without exposing the dependency's error body.
- FR-006. IF any of the six mandatory eligibility checks (service-area eligibility, food category acceptance, quantity and capacity compatibility, handling and storage compatibility, collection readiness, collection deadline suitability) fails, THEN THE Reservation_Service SHALL create no Reservation and SHALL respond with HTTP 422 and the stable code `NOT_ELIGIBLE`, including the failing check's reason code from the Eligibility_Evaluation in `details.reasonCode`.
- FR-007. IF the Reservability_Snapshot reports a donation status other than reservable (not published, expired, cancelled, paused, or already carrying an Active_Reservation), THEN THE Reservation_Service SHALL respond with HTTP 409 and the stable code `DONATION_NOT_RESERVABLE`.
- FR-008. IF a reserve request carries no Idempotency_Key, THEN THE Reservation_Service SHALL reject it with HTTP 400 and the stable code `IDEMPOTENCY_KEY_REQUIRED`.
- FR-009. WHEN a reserve request repeats an earlier Idempotency_Key from the same user with an identical payload, THE Reservation_Service SHALL return the original response and SHALL create no second Reservation, Outbox row or Audit_Event.
- FR-010. IF a reserve request reuses an Idempotency_Key from the same user with a different payload, THEN THE Reservation_Service SHALL reject it with HTTP 422 and the stable code `IDEMPOTENCY_KEY_REUSED`.
- FR-011. IF the Fulfillment_Mode field is missing or not one of `NGO_SELF_PICKUP` or `DELIVERY_PARTNER`, THEN THE Reservation_Service SHALL reject the request with `VALIDATION_FAILED`.
- FR-012. WHEN a Reservation is created, THE Reservation_Service SHALL record an Audit_Event and a Status_History row of type "created" in the same transaction as FR-001.
- FR-013. IF the caller's organization is not `VERIFIED` or the caller's Membership is not `ACTIVE` according to the Eligibility_Snapshot, THEN THE Reservation_Service SHALL reject the request with `NOT_ELIGIBLE` before evaluating the mandatory checks, naming reason code `ORGANIZATION_NOT_ELIGIBLE`.

#### Reserve saga and compensation

- FR-020. WHEN the Reserve_Saga's `DonationReserved` event is consumed and accepted by Donation_Service, THE Reservation_Service SHALL take no further action for that step; Donation_Service applies reserved availability on its own side (ADR-0003 section 1).
- FR-021. WHEN the Reservation_Service consumes a `ReservationRejectedByDonation` event referencing one of its own Reservations in status `RESERVED`, THE Reservation_Service SHALL set that Reservation to `REJECTED`, record Status_History with the reason carried in the event and the actor `system:donation-service`, write an Audit_Event, and create no new Outbox event beyond the Audit trail (the compensation is silent toward the NGO's reservation state machine, consistent with ADR-0006 section 6).
- FR-022. THE Reservation_Service SHALL record `eventId` of every consumed event in its Inbox, in the same transaction as the event's effect, and SHALL apply no second effect for a replayed `eventId`.
- FR-023. IF a consumed event's `aggregateVersion` for a donation is older than or equal to a version the Reservation_Service has already applied for that donation's compensation handling, THEN THE Reservation_Service SHALL discard the event without effect.

#### Acceptance and donor approval

- FR-030. WHEN an `NGO_Admin` or `NGO_Staff` of the reserving organization confirms acceptance of a `RESERVED` reservation whose Fulfillment_Mode is `DELIVERY_PARTNER`, THE Reservation_Service SHALL set the Reservation to `ACCEPTED`, record Status_History, write an Audit_Event and emit `ReservationAccepted`.
- FR-031. WHILE a `RESERVED` reservation's Fulfillment_Mode is `NGO_SELF_PICKUP` and donor approval is required by default (`business-rules.md`), THE Reservation_Service SHALL NOT transition that reservation to `ACCEPTED` until a `Donor_Admin` or `Donor_Staff` of the donating organization records Donor_Approval.
- FR-032. WHEN a `Donor_Admin` or `Donor_Staff` records Donor_Approval for a `RESERVED`, `NGO_SELF_PICKUP` reservation, THE Reservation_Service SHALL set the Reservation to `ACCEPTED`, record a Consent_Record of purpose `PICKUP_ADDRESS_DISCLOSURE_APPROVAL`, record Status_History, write an Audit_Event and emit both `ReservationAccepted` and `PickupDetailsAuthorized`, neither carrying any address field.
- FR-033. IF a `Donor_Admin` or `Donor_Staff` withholds Donor_Approval (explicit denial, not mere inaction), THEN THE Reservation_Service SHALL set the Reservation to `CANCELLED` with reason `DONOR_APPROVAL_DENIED`, record Status_History, write an Audit_Event and emit `ReservationCancelled`.
- FR-034. IF an acceptance or Donor_Approval action targets a Reservation not in status `RESERVED`, THEN THE Reservation_Service SHALL reject it with HTTP 409 and the stable code `INVALID_STATE_TRANSITION`.
- FR-035. THE Reservation_Service SHALL NOT read, store or forward any exact pickup address or exact organization address at any point in the acceptance or Donor_Approval flow.

#### Cancellation and release

- FR-040. WHEN an `NGO_Admin` or `NGO_Staff` of the reserving organization cancels a Reservation in status `RESERVED` or `ACCEPTED` with a reason, THE Reservation_Service SHALL set it to `CANCELLED`, record Status_History with actor and reason, write an Audit_Event and emit `ReservationCancelled`.
- FR-041. WHEN a `Donor_Admin` or `Donor_Staff` of the donating organization cancels a Reservation in status `RESERVED` or `ACCEPTED` with a reason, under the same rule as FR-040, THE Reservation_Service SHALL apply the same effect with that actor recorded.
- FR-042. IF a cancellation targets a Reservation not in status `RESERVED` or `ACCEPTED`, THEN THE Reservation_Service SHALL reject it with HTTP 409 and the stable code `INVALID_STATE_TRANSITION`.
- FR-043. THE Reservation_Service SHALL NOT silently release or cancel a Reservation outside the transitions and triggers named in the Lifecycle table; every release carries a reason and an actor, including the system actor used by the Expire_Saga.
- FR-044. WHEN two cancellation requests for the same Reservation are submitted concurrently, THE Reservation_Service SHALL apply exactly one effective transition and SHALL respond to the other with HTTP 409 and the stable code `INVALID_STATE_TRANSITION`.
- FR-045. WHEN a Reservation is cancelled, THE Reservation_Service SHALL make the donation reservable again only indirectly, by emitting `ReservationCancelled` for Donation_Service to consume; Reservation_Service never writes to donation data directly.

#### Expiry

- FR-050. WHILE a Reservation is in status `RESERVED` or `ACCEPTED` and the configured collection deadline for that donation has passed without a terminal transition, THE Reservation_Service's scheduled process SHALL set the Reservation to `EXPIRED`, record Status_History with actor `system:reservation-scheduler`, write an Audit_Event and emit `ReservationExpired`.
- FR-051. IF the configured deadline-check interval is not set, THEN THE Reservation_Service SHALL NOT run the scheduled expiry process and SHALL report this condition on `/ready` as a degraded optional dependency rather than failing silently.
- FR-052. WHEN the scheduled process evaluates two Reservations whose deadlines have both passed, THE Reservation_Service SHALL expire both independently and SHALL NOT let one donation's expiry affect another's.
- FR-053. THE Reservation_Service SHALL run the expiry check idempotently, such that running it twice in immediate succession produces no duplicate `ReservationExpired` event and no duplicate Status_History row for the same transition.

#### No-show

- FR-060. WHEN an `NGO_Admin`, `NGO_Staff`, `Donor_Admin` or `Donor_Staff` with a role permitted to report it records that a confirmed collection or delivery pickup did not occur within the configured pickup window for an `ACCEPTED` Reservation, THE Reservation_Service SHALL set the Reservation to `NO_SHOW`, record Status_History with actor and reason, write an Audit_Event and emit `ReservationCancelled` with a `noShow: true` payload flag for downstream consumers that treat it as a release.
- FR-061. THE Reservation_Service SHALL record a No_Show_Record as a fact only, with no automatic penalty, consequence or exclusion applied to the organization that failed to collect or deliver (`business-rules.md`: "No-show is recorded as fact with appeal").
- FR-062. WHEN the organization recorded against a No_Show_Record submits an appeal with a statement within the configured appeal window, THE Reservation_Service SHALL record the appeal, set the No_Show_Record's appeal state to `APPEALED`, and make it visible to Platform_Admin.
- FR-063. WHEN a Platform_Admin resolves an appeal by upholding or overturning the No_Show_Record, THE Reservation_Service SHALL set the appeal state to `UPHELD` or `OVERTURNED`, record the decision and actor, and write an Audit_Event; overturning a No_Show_Record SHALL NOT change the Reservation's terminal status.
- FR-064. IF the configured appeal window or configured pickup window is not set, THEN THE Reservation_Service SHALL reject no-show recording and appeal submission with HTTP 503 and the stable code `POLICY_NOT_CONFIGURED`.
- FR-065. THE Reservation_Service SHALL make repeated no-show patterns visible to Platform_Admin for manual review only; it SHALL NOT automatically exclude an organization from future matching or reservation (`business-rules.md`).

#### Status, history and reads

- FR-070. WHEN an `NGO_Admin` or `NGO_Staff` requests their organization's reservations, THE Reservation_Service SHALL return only Reservations where that organization is the reserving NGO.
- FR-071. WHEN a `Donor_Admin` or `Donor_Staff` requests reservations against their organization's donations, THE Reservation_Service SHALL return only Reservations whose donation belongs to that organization.
- FR-072. WHEN a Platform_Admin requests a Reservation or its Status_History, THE Reservation_Service SHALL return it regardless of organization.
- FR-073. THE Reservation_Service SHALL return Status_History ordered chronologically with actor, from-status, to-status, reason and timestamp for every transition of a Reservation the caller is authorized to view.
- FR-074. THE Reservation_Service SHALL apply cursor pagination to every list endpoint using the convention of `docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md` section 18.

#### Consumed projection events

- FR-080. WHEN the Reservation_Service consumes `DonationUpdated`, `DonationCancelled` or `DonationExpired` for a donation carrying an Active_Reservation, THE Reservation_Service SHALL record the event for display purposes only and SHALL NOT authorize any Reservation_Status change from it; only FR-021, FR-050 and the explicit actor-triggered transitions change status.
- FR-081. THE Reservation_Service SHALL ignore a consumed event whose `aggregateVersion` is stale relative to the last version it has recorded for that donation (projection consistency, `architecture.md`).

### Non-functional requirements

- NFR-001. THE Reservation_Service SHALL compile under the workspace's strict TypeScript configuration with no `any` lacking a justified comment.
- NFR-002. THE Reservation_Service SHALL keep the status machine, eligibility-evaluation orchestration decision points and reason-code mapping in the domain layer with no framework or ORM imports, and SHALL cover them with pure unit tests.
- NFR-003. THE Reservation_Service SHALL validate every external input at the boundary with Zod and SHALL return the Safe_Error_Envelope for every failure.
- NFR-004. THE Reservation_Service SHALL write all logs as structured JSON carrying the correlation ID, SHALL redact secrets through `libs/backend/common`, and SHALL never log tokens, exact pickup addresses, private contact data or signed URLs.
- NFR-005. THE Reservation_Service SHALL store timestamps in UTC.
- NFR-006. THE Reservation_Service SHALL make every retry-prone write (reserve, accept, cancel, expire, no-show, appeal) idempotent through an Idempotency_Key or a natural unique constraint plus the Inbox for consumed events.
- NFR-007. THE Reservation_Service SHALL apply cursor pagination to every list endpoint with the default and maximum `limit` set by configuration.
- NFR-008. THE Reservation_Service SHALL accept Unicode in free-text reason and appeal statement fields and SHALL return UTF-8.
- NFR-009. THE Reservation_Service SHALL expose no behavior that requires the Gateway to be trusted as the only check; it re-validates the user token itself.
- NFR-010. THE Reservation_Service SHALL start with technical configuration (database, JWKS, issuer, audience, downstream service base URLs) validated and SHALL refuse to start on invalid technical configuration, while policy values left unset SHALL fail only the dependent endpoint or process with `POLICY_NOT_CONFIGURED`.
- NFR-011. THE Reservation_Service SHALL commit the reservation insert and its Outbox row in one database transaction for every state-changing operation in this spec.

### Security requirements

- SEC-001. THE Reservation_Service SHALL authenticate every `/api/v1` request through the shared user-token middleware, accepting only a token with a non-empty `sub` and `role` equal to `authenticated`.
- SEC-002. THE Reservation_Service SHALL authorize every `/api/v1` request on account status, Membership, role, organization status, resource ownership and purpose, re-checked against the current Eligibility_Snapshot or membership check where the action is sensitive (reserve, accept, donor approval, cancel), and SHALL treat UI hiding and Gateway routing as non-authoritative.
- SEC-003. THE Reservation_Service SHALL scope every reservation-owned query by the caller's organization membership, with no repository method that fetches a reservation-owned row by identifier alone on a user-initiated path outside the Platform_Admin role.
- SEC-004. IF a caller references a Reservation that belongs to neither their organization as NGO nor their organization as donor, and the caller is not a Platform_Admin, THEN THE Reservation_Service SHALL respond `NOT_FOUND` and SHALL write a `DENIED` Audit_Event.
- SEC-005. THE Reservation_Service SHALL authenticate every `/internal/v1` request through a Service_Token verified by `ServiceIdentityVerifier`, checking audience and every required scope, and SHALL reject any `/internal/v1` request that carries only a user token.
- SEC-006. THE Reservation_Service SHALL authenticate every outbound call it makes to Donation_Service, Organization_Service and Matching_Service with its own short-lived scoped Service_Token.
- SEC-007. THE Reservation_Service SHALL configure the `reservation_rt` role with DML on its own schema and no DDL, `reservation_mig` with DDL on its own schema, and neither role with rights on another service schema.
- SEC-008. THE Reservation_Service SHALL grant `reservation_rt` only INSERT and SELECT on `audit_event` and `status_history`, so that update and delete are rejected by the database.
- SEC-009. THE Reservation_Service SHALL rate-limit the reserve, accept, cancel and no-show-appeal routes through the Gateway `sensitive` class and through its own limits.

### Privacy requirements

- PRV-001. THE Reservation_Service SHALL NOT store, log, return in an event, or return in any API response, an exact pickup address, exact organization address, private contact name, phone number or email address.
- PRV-002. THE Reservation_Service SHALL record a Consent_Record for every Donor_Approval grant (user, purpose, policy version, timestamp, reservation), separate from any Fulfillment-owned disclosure grant.
- PRV-003. THE Reservation_Service SHALL keep decision reasons and appeal statements visible only to the reservation's NGO, its donor and Platform_Admin, and SHALL exclude them from every event payload.
- PRV-004. THE Reservation_Service SHALL set `Cache-Control: no-store` on every response that contains a Status_History entry carrying a free-text reason, a No_Show_Record, or an appeal statement.

### Data ownership requirements

- DO-001. THE Reservation_Service SHALL own and be the only writer of the data of schema `reservation`: reservations, status history, no-show records and appeals, consent records for Donor_Approval, idempotency records, outbox, inbox and audit events.
- DO-002. THE Reservation_Service SHALL use only schema `reservation`, through roles `reservation_rt` (runtime) and `reservation_mig` (migration), and SHALL never read another service's schema.
- DO-003. THE Reservation_Service SHALL NOT own donation listing status, pickup location, organization verification or membership data, or fulfillment task, handover, delivery or receipt data.
- DO-004. THE Reservation_Service SHALL serve other services only through its Internal_API and events, and SHALL not import or share ORM models with another service.
- DO-005. THE Reservation_Service SHALL treat every snapshot it fetches from Donation_Service or Organization_Service as read-only input for the current request; it SHALL NOT persist a copy of pickup location or private organization data beyond the lifetime of the request that used it.

### API requirements

- API-001. THE Reservation_Service SHALL serve all public routes under `/api/v1/reservations`, because the Gateway routes only that prefix to this service (PL-002 R1), and SHALL document them in `apps/services/reservation-service/openapi.yaml` (OpenAPI 3.x).
- API-002. THE Reservation_Service SHALL serve all Internal_API routes under `/internal/v1`, documented in the same OpenAPI file under a distinct tag, and SHALL never be routed by the Gateway.
- API-003. THE Reservation_Service SHALL require `Idempotency-Key` on `POST /api/v1/reservations` and SHALL accept it on every other state-changing `POST`.
- API-004. THE Reservation_Service SHALL return the Safe_Error_Envelope for every error and SHALL use stable codes in UPPER_SNAKE_CASE.
- API-005. THE Reservation_Service SHALL validate its runtime responses against the OpenAPI document in contract tests.
- API-006. THE Reservation_Service SHALL list the route set in section "API route inventory" below and SHALL add no undocumented route.
- API-007. THE Reservation_Service SHALL pass the `Accept-Language` header through without localizing error messages.

**API route inventory** (public, behind the Gateway; every route is authenticated; `{id}` is the reservation identifier):

| Area | Method and path | Allowed actors |
|---|---|---|
| Create | `POST /api/v1/reservations` | NGO_Admin, NGO_Staff |
| Read | `GET /api/v1/reservations`, `GET /api/v1/reservations/{id}` | NGO of the reservation, donor of the donation, Platform_Admin |
| History | `GET /api/v1/reservations/{id}/status-history` | Same as read |
| Accept | `POST /api/v1/reservations/{id}/accept` | NGO_Admin, NGO_Staff of the reserving organization |
| Donor approval | `POST /api/v1/reservations/{id}/donor-approval` | Donor_Admin, Donor_Staff of the donating organization |
| Cancel | `POST /api/v1/reservations/{id}/cancel` | NGO_Admin, NGO_Staff, Donor_Admin, Donor_Staff per FR-040/FR-041 |
| No-show | `POST /api/v1/reservations/{id}/no-show` | NGO_Admin, NGO_Staff, Donor_Admin, Donor_Staff |
| No-show appeal | `POST /api/v1/reservations/{id}/no-show/appeal`, `POST .../no-show/resolve` | Appeal: organization recorded against; resolve: Platform_Admin |

**Internal route inventory** (`/internal/v1`, Service_Token required, scopes are proposals):

| Method and path | Scope | Consumer |
|---|---|---|
| `GET /internal/v1/reservations/{donationId}/active` | `reservation:read-snapshot` | Donation, Matching, Fulfillment (reservation snapshot of ADR-0003/PL-000 design) |

### Event requirements

- EVT-001. THE Reservation_Service SHALL write every event to the Outbox in the same transaction as the state change, using the PL-000 envelope (`eventId`, `eventType`, `schemaVersion`, `occurredAt`, `correlationId`, `causationId`, `producer`, `aggregateId`, `payload`).
- EVT-002. THE Reservation_Service SHALL include the Reservation aggregate version as `aggregateVersion` in every event payload, so that consumers can ignore stale and duplicate events.
- EVT-003. THE Reservation_Service SHALL publish only these events: `DonationReserved`, `ReservationAccepted`, `ReservationExpired`, `ReservationCancelled`, `PickupDetailsAuthorized` (all from the PL-000 design) and `AuditEventRecorded`.
- EVT-004. THE Reservation_Service SHALL consume `ReservationRejectedByDonation`, `DonationUpdated`, `DonationCancelled` and `DonationExpired`, recording each in its Inbox before applying any effect.
- EVT-005. THE Reservation_Service SHALL define one JSON Schema per event payload at `libs/contracts/events/<EventType>.v1.schema.json` and SHALL validate every outgoing event against it before the Outbox write.
- EVT-006. THE Reservation_Service SHALL keep exact pickup addresses, exact organization addresses, private contact details and free-text reasons or appeal statements out of every event payload.
- EVT-007. THE Reservation_Service SHALL set the `correlationId` of every event from the originating request or the originating consumed event, and SHALL carry it in the AMQP header `correlationId`.
- EVT-008. WHEN the same state change is retried with the same Idempotency_Key, THE Reservation_Service SHALL emit its events once.

### Failure scenarios

| ID | Scenario | Stable code | HTTP status |
|---|---|---|---|
| FS-001 | Missing, malformed or wrong-role token | `UNAUTHENTICATED` | 401 |
| FS-002 | Expired token | `TOKEN_EXPIRED` | 401 |
| FS-003 | Account disabled or organization not eligible | `FORBIDDEN` | 403 |
| FS-004 | Caller role insufficient for the action | `FORBIDDEN` | 403 |
| FS-005 | Reservation belongs to another tenant, or does not exist | `NOT_FOUND` | 404 |
| FS-006 | Invalid body or query | `VALIDATION_FAILED` | 400 |
| FS-007 | Reserve request without Idempotency_Key | `IDEMPOTENCY_KEY_REQUIRED` | 400 |
| FS-008 | Idempotency_Key reused with a different payload | `IDEMPOTENCY_KEY_REUSED` | 422 |
| FS-009 | Donation already carries an Active_Reservation (lost the race) | `DONATION_ALREADY_RESERVED` | 409 |
| FS-010 | Donation not in a reservable state | `DONATION_NOT_RESERVABLE` | 409 |
| FS-011 | A mandatory eligibility check fails | `NOT_ELIGIBLE` | 422 |
| FS-012 | Illegal status transition or lost transition race | `INVALID_STATE_TRANSITION` | 409 |
| FS-013 | Policy value not configured | `POLICY_NOT_CONFIGURED` | 503 |
| FS-014 | Donation_Service, Organization_Service or Matching_Service unavailable or erroring at reserve time | `UPSTREAM_UNAVAILABLE` | 503 |
| FS-015 | Internal call with user token only, wrong audience or missing scope | `FORBIDDEN` | 403 |
| FS-016 | Internal call with expired or malformed Service_Token | `UNAUTHENTICATED` | 401 |
| FS-017 | RabbitMQ unavailable | Writes succeed, Outbox rows stay unpublished, `/ready` reports `degraded` | not applicable |
| FS-018 | Scheduled expiry process disabled because deadline-check interval unset | `/ready` reports the scheduler as a degraded optional dependency | not applicable |
| FS-019 | Database unavailable | `UPSTREAM_UNAVAILABLE` | 503 |

### Dependencies

- PL-000: skeleton, `libs/backend/common` (errors, logger, correlation, outbox, inbox, health, service identity interface), `libs/contracts` (envelopes, private-data guard), Docker Compose PostgreSQL/PostGIS, Redis and RabbitMQ, baseline migration, `database/reservation/bootstrap.sql`.
- PL-002: shared `AuthProvider` and user-token middleware, `JwtServiceIdentityVerifier`, route policy, rate-limit classes.
- PL-003 (delivered): Organization Service `/internal/v1` Eligibility_Snapshot and membership-check routes, `OrganizationVerified`/`OrganizationSuspended`/`MembershipChanged` events for projection display only.
- PL-005 (Donation Service, not yet delivered): Reservability_Snapshot internal route, `DonationUpdated`, `DonationCancelled`, `DonationExpired` events, consumption of `DonationReserved` and emission of `ReservationRejectedByDonation`. Reservation tasks that need the real route use a stub/contract-test double until PL-005 ships its real implementation.
- PL-006 (Matching Service, not yet delivered): `eligibility/evaluate` pure function over supplied snapshots. Reservation tasks that need it use a stub/contract-test double until PL-006 ships.
- PL-008 (Fulfillment Service, not yet delivered): consumer of `ReservationAccepted`, `ReservationCancelled`, `PickupDetailsAuthorized`; this spec only guarantees it emits them correctly, it does not test Fulfillment's consumption.
- ADR-0002 (Proposed) for the donor-approval-to-grant handoff. ADR-0003 and ADR-0006 (Proposed) for ownership, reservation-time validation and the reserve saga. ADR-0007 (Proposed) for outbox, inbox and dead-lettering.
- `docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md` for header names, pagination and error codes.

### Assumptions

- A-01. The reserving actor is always an NGO; a DONOR organization never reserves its own or another donor's donation. Role checks use the Organization_Type carried in the Eligibility_Snapshot.
- A-02. `Fulfillment_Mode` is chosen once at reserve time and is immutable for the lifetime of the Reservation within this spec's scope; a mode change after creation, if ever allowed, is a Fulfillment_Service concern and out of scope here (OD-05).
- A-03. "Collection readiness" and "collection deadline suitability" (two of the six mandatory checks) are evaluated entirely inside Matching_Service's `eligibility/evaluate`; Reservation_Service supplies the Reservability_Snapshot and Eligibility_Snapshot as inputs and performs no independent deadline math beyond passing the snapshot through (OD-01 names the deadline configuration that the Expire_Saga separately depends on).
- A-04. Donor_Approval is required by default for `NGO_SELF_PICKUP` only; `DELIVERY_PARTNER` reservations move to `ACCEPTED` on the NGO's acceptance alone, because exact-address disclosure to a delivery operator follows Fulfillment's own grant flow rather than this spec's Donor_Approval step (`business-rules.md`: "Donor approval is required by default before exact pickup address release for NGO self-collection").
- A-05. The Expire_Saga is driven by an internal scheduled process (polling), not a per-reservation timer service or external cron, consistent with "no Kubernetes, no extra infrastructure" in Phase 1. The polling interval is a policy value (OD-02), not invented here.
- A-06. No-show may be reported by either party (NGO or donor/operator side) because either can observe a missed pickup; the specific role permitted to report it for a given Fulfillment_Mode is refined when Fulfillment's task model exists (OD-06), and until then any actor with a role on either organization of the reservation may report it.
- A-07. A Reservation's `NOT_ELIGIBLE` response intentionally does not distinguish "ineligible" from "snapshot shows the organization no longer verified" at the HTTP-status level; both are 422 with distinct `reasonCode` values, because disclosing "service down" vs "truly ineligible" at 403/404 granularity could leak organization state across tenants.
- A-08. Every policy value listed in OD-01 to OD-08 is supplied by configuration that the Product Owner provides. Unset values fail the dependent endpoint or process closed with `POLICY_NOT_CONFIGURED`.
- A-09. The reservation's aggregate version (`aggregateVersion` in events) is a monotonically increasing integer maintained by Reservation_Service itself; it is unrelated to and does not require reading Donation's or Organization's own version numbers.

### Open decisions for Product Owner

Each item names the assumption used meanwhile and the tasks that stay blocked until it is decided. None of these values is set in this document.

- OD-01. Collection deadline interpretation and any grace period before expiry. Assumption: the Reservability_Snapshot's deadline is used as-is with no grace period until configured otherwise.
- OD-02. Expiry scheduler polling interval (`RESERVATION_EXPIRY_POLL_INTERVAL_MS`, name proposed). Assumption: the scheduler does not run until this is set; `/ready` reports it as degraded meanwhile.
- OD-03. No-show pickup window and appeal window lengths (`RESERVATION_PICKUP_WINDOW_MINUTES`, `RESERVATION_NO_SHOW_APPEAL_WINDOW_HOURS`, names proposed). Assumption: no-show recording and appeal submission fail closed with `POLICY_NOT_CONFIGURED` until set.
- OD-04. Cancellation window or fee/consequence policy, if any, for a late cancellation. Assumption: cancellation is always allowed up to the lifecycle boundaries in this spec (before a terminal status), with no fee or consequence modeled.
- OD-05. Whether `Fulfillment_Mode` may ever change after reservation (for example NGO switches from self-pickup to requesting delivery). Assumption: immutable in Phase 1.
- OD-06. Exact role permission matrix for who may report a no-show once Fulfillment's task/assignment model exists. Assumption: any `ACTIVE` member of either organization on the reservation, pending refinement.
- OD-07. Rate-limit thresholds for the `sensitive` class applied to reserve, accept, cancel and no-show-appeal routes. Assumption: Gateway's existing `sensitive` class default applies; no PL-007-specific override is set.
- OD-08. Whether repeated no-show patterns should ever trigger an automated flag to Platform_Admin (versus Platform_Admin discovering them by querying), and any threshold for such a flag. Assumption: no automated flag in Phase 1; Platform_Admin queries manually.
- OD-09. Scopes and audience naming for the internal Service_Tokens this service issues when calling Donation, Organization and Matching, and the scope this service requires inbound on `/internal/v1/reservations/{donationId}/active`. Assumption: `reservation:read-snapshot`, `donation:read-snapshot`, `organization:read-snapshot`, `matching:evaluate-eligibility` as proposed names, pending PL-002/PL-005/PL-006/PL-003 cross-review.
- OD-10. Acceptance of the events, scopes and stable error codes of this spec as contract additions (consistent with PL-003 OD-17's pattern).

### Acceptance criteria

- AC-001. WHEN a reserve request with a valid Idempotency_Key, a reservable donation and a passing Eligibility_Evaluation is submitted, THE Reservation_Service SHALL respond 201 with a Reservation in status `RESERVED` and SHALL emit `DonationReserved` exactly once (FR-001, EVT-003).
- AC-002. WHEN two reserve requests for the same donation are submitted concurrently, exactly one SHALL succeed with 201 and the other SHALL receive 409 `DONATION_ALREADY_RESERVED`, and the database SHALL contain exactly one Active_Reservation for that donation (FR-002, FR-003).
- AC-003. WHEN the same reserve request is replayed with the same Idempotency_Key, THE Reservation_Service SHALL return the original response and the database SHALL contain exactly one Reservation (FR-009).
- AC-004. WHEN a reserve request omits the Idempotency_Key, THE Reservation_Service SHALL respond 400 `IDEMPOTENCY_KEY_REQUIRED` (FR-008).
- AC-005. WHEN Donation_Service is unavailable during a reserve attempt, THE Reservation_Service SHALL create no Reservation and SHALL respond 503 `UPSTREAM_UNAVAILABLE`, and a retry with the same Idempotency_Key after the dependency recovers SHALL succeed (FR-005, ADR-0006 section 3).
- AC-006. WHEN the Eligibility_Evaluation reports any one of the six mandatory checks as failed, THE Reservation_Service SHALL respond 422 `NOT_ELIGIBLE` with that check's reason code and SHALL create no Reservation (FR-006).
- AC-007. WHEN a Reservation in status `RESERVED` with Fulfillment_Mode `DELIVERY_PARTNER` is accepted by the reserving NGO, THE Reservation_Service SHALL set it to `ACCEPTED` and emit `ReservationAccepted` (FR-030).
- AC-008. WHEN a Reservation in status `RESERVED` with Fulfillment_Mode `NGO_SELF_PICKUP` is accepted by the NGO before Donor_Approval is recorded, THE Reservation_Service SHALL NOT transition it to `ACCEPTED` (FR-031).
- AC-009. WHEN Donor_Approval is recorded for such a Reservation, THE Reservation_Service SHALL set it to `ACCEPTED`, record a Consent_Record, and emit both `ReservationAccepted` and `PickupDetailsAuthorized` with no address field in either payload (FR-032, PRV-002).
- AC-010. WHEN Donor_Approval is explicitly denied, THE Reservation_Service SHALL set the Reservation to `CANCELLED` with reason `DONOR_APPROVAL_DENIED` (FR-033).
- AC-011. WHEN the Reservation_Service consumes `ReservationRejectedByDonation` for a `RESERVED` Reservation, THE Reservation_Service SHALL set it to `REJECTED` and record the compensation in Status_History (FR-021).
- AC-012. WHEN an NGO or donor cancels a Reservation in status `RESERVED` or `ACCEPTED`, THE Reservation_Service SHALL set it to `CANCELLED` with the actor and reason recorded, and SHALL emit `ReservationCancelled` (FR-040, FR-041).
- AC-013. WHEN two cancellation requests for the same Reservation race, THE Reservation_Service SHALL apply exactly one transition and reject the other with 409 `INVALID_STATE_TRANSITION` (FR-044).
- AC-014. WHEN a Reservation's configured deadline passes while it is `RESERVED` or `ACCEPTED`, THE scheduled process SHALL set it to `EXPIRED` and emit `ReservationExpired` exactly once even if the check runs twice (FR-050, FR-053).
- AC-015. WHEN a confirmed pickup does not occur within the configured pickup window for an `ACCEPTED` Reservation, THE Reservation_Service SHALL set it to `NO_SHOW` and create a No_Show_Record with no automatic penalty (FR-060, FR-061).
- AC-016. WHEN the organization recorded against a No_Show_Record appeals within the appeal window, THE Reservation_Service SHALL record the appeal and expose it to Platform_Admin, and WHEN Platform_Admin resolves it, THE Reservation_Service SHALL record the outcome without changing the Reservation's terminal status (FR-062, FR-063).
- AC-017. WHEN a user from Organization A requests a Reservation belonging to neither Organization A as NGO nor as donor, THE Reservation_Service SHALL respond 404 and write a `DENIED` Audit_Event (SEC-004).
- AC-018. WHEN every status pair is attempted, THE Reservation_Service SHALL permit exactly the transitions in the Lifecycle table and reject every other with 409 `INVALID_STATE_TRANSITION` (Lifecycle section).
- AC-019. WHEN an unset policy value is needed (expiry interval, pickup window, appeal window), THE Reservation_Service SHALL respond 503 `POLICY_NOT_CONFIGURED` and SHALL make no partial write (FR-051, FR-064).
- AC-020. WHEN any Reservation_Service response or event is inspected, it SHALL contain no exact pickup address, exact organization address, private contact name, phone number or email address (PRV-001, EVT-006).
