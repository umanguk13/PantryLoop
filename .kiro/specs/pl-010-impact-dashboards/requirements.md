# Requirements Document

## Introduction

PL-010 delivers the Impact Service domain: donor, NGO, delivery-partner and platform-admin dashboards; donation, reservation, pickup and delivery statistics; verified rescued quantities and completed-donation counts; time-based and geographic reporting; organization-level reporting; filters; and the aggregated, role-scoped read models the Impact Service owns, built entirely from verified events it consumes. It builds on the `apps/services/impact-service` skeleton delivered in PL-000 (health, readiness, metrics, correlation, error envelope, baseline `outbox`, `inbox` and `audit_event` tables).

The Impact Service owns no donation, reservation or fulfillment truth. It is a projection consumer: every number it reports is derived from events produced by Donation, Reservation and Fulfillment, and it never authorizes a state change (`architecture.md`, "Projection consistency"). Its central responsibility is keeping the six tracked quantities — listed, reserved, handed-over, partner-collected, delivered and recipient-received/verified-completed — separate at all times, and counting only recipient-confirmed quantity toward primary impact (`business-rules.md` "Quantity and impact", `testing.md` "Impact acceptance tests").

Status: DRAFT, waiting for Product Owner review. Items that need a Product Owner decision proceed on a documented assumption (section "Assumptions") and are listed in "Open decisions for Product Owner". No undecided value from `business-rules.md` ("Not decided yet") is invented in this document. No environmental conversion factor (CO2, meals-per-kg or similar) is invented; every such factor is a named, versioned, configurable assumption that needs Product Owner evidence and approval before use, and every value computed with one is labelled an estimate.

This spec is specification-only. It defines requirements, design and tasks; it does not implement application code, install packages, run migrations, or provision cloud resources. PL-010 does not create or reference any PL-015 artifact.

Depends on `.kiro/specs/pl-000-foundation` (skeleton, outbox/inbox, audit table, contracts, the `AuditEventRecorded` event, and open decision D9 on the consolidated audit read model host), `.kiro/specs/pl-002-api-gateway-auth-authorization` (user-token middleware, service-identity verifier, route policy — partially implemented; this spec's tasks mark the dependent work blocked, following the PL-003 precedent), and `.kiro/specs/pl-003-organization-membership-verification` (Membership_Snapshot, Eligibility_Snapshot shape, for role and organization-scoping facts). It assumes, but does not define, the event payloads of Donation (`DonationPublished`), Reservation (`DonationReserved`), and Fulfillment (`FulfillmentPickedUp`, `FulfillmentDelivered`, `RecipientReceiptConfirmed`, `QuantityDiscrepancyReported`, `DonationCompleted`); the Fulfillment Service itself is not yet specced (planned PL-008), so this spec treats its event payload field names as an assumption that is revisited as a contract change when PL-008 is written.

ID namespaces in this document are local to PL-010: `FR` functional, `NFR` non-functional, `SEC` security, `PRV` privacy, `DO` data ownership, `API` API, `EVT` event, `FS` failure scenario, `A` assumption, `OD` open decision, `AC` acceptance criterion. IDs are stable and are never renumbered or reused.

## Glossary

- **Impact_Service**: The Node.js/Express/TypeScript service at `apps/services/impact-service`, owning PostgreSQL schema `impact`, runtime role `impact_rt` and migration role `impact_mig`.
- **Gateway**: The `apps/api-gateway` application. It authenticates, routes and rate-limits, and holds no domain data.
- **Donation_Service, Reservation_Service, Fulfillment_Service, Organization_Service**: The owning services of donation listing, reservation, fulfillment/handover/receipt, and organization/membership data respectively. Impact_Service never reads their schemas or calls their internal APIs for truth; it only consumes their events.
- **Source_Event**: Any event this spec names in "Event requirements" as consumed. Impact_Service treats the Source_Event payload as the only input to its projections; it never re-derives a quantity from another projection's output.
- **Listed_Quantity**: The donor-declared original quantity and unit of a donation, taken from `DonationPublished`.
- **Reserved_Quantity**: The whole-donation quantity claimed by an Active Reservation, taken from `DonationReserved`. Equal to Listed_Quantity for that donation because reservation is for the whole quantity (`business-rules.md`).
- **Handed_Over_Quantity**: The quantity the donor physically hands over at a self-pickup, taken from `FulfillmentPickedUp` when `Fulfillment_Mode` is `NGO_SELF_PICKUP`.
- **Partner_Collected_Quantity**: The quantity a delivery partner collects from the donor, taken from `FulfillmentPickedUp` when `Fulfillment_Mode` is `DELIVERY_PARTNER`.
- **Delivered_Quantity**: The quantity a delivery partner reports as delivered to the NGO, taken from `FulfillmentDelivered`. Delivery confirmation alone is not impact and does not change Recipient_Confirmed_Quantity (`business-rules.md`, `testing.md`).
- **Recipient_Confirmed_Quantity**: The quantity the receiving NGO confirms as received, taken from `RecipientReceiptConfirmed`. The only quantity that increases Primary_Impact.
- **Verified_Completed_Quantity**: The Recipient_Confirmed_Quantity of a donation whose fulfillment reaches `DonationCompleted`. Equal to Recipient_Confirmed_Quantity for a completed donation unless a later Quantity_Discrepancy_Adjustment changes it.
- **Primary_Impact**: The headline rescued-quantity figure reported on every dashboard, computed only from Verified_Completed_Quantity across donations in scope. No other tracked quantity contributes to Primary_Impact.
- **Quantity_Discrepancy_Adjustment**: A correction to Verified_Completed_Quantity triggered by a `QuantityDiscrepancyReported` event, carrying a reason, which Impact_Service applies and audits; it never silently overwrites history.
- **Estimate**: A derived figure (for example meals-equivalent or CO2-avoided) computed from a tracked quantity and one or more Estimation_Assumptions. Always labelled as an estimate in every response shape that carries it.
- **Estimation_Assumption**: A named, versioned, configurable conversion factor (for example kilograms-per-meal) with a source citation and an effective date range, supplied only after Product Owner approval. Never hardcoded and never invented by Impact_Service.
- **Dashboard_Projection**: A read-model table or view, owned and rebuilt solely by Impact_Service, that aggregates Source_Events for one dashboard audience (donor, NGO, delivery partner, platform admin).
- **Report_Scope**: The combination of organization identifier(s), time range, geography and fulfillment mode that bounds a report or dashboard query.
- **Role_Scope**: The set of Organization_Ids and/or platform-admin status derived from the caller's Membership_Snapshot (PL-003) that determines which Dashboard_Projection rows the caller may read.
- **Time_Bucket**: A calendar-aligned aggregation unit (day, week, month) used for time-based reporting, computed in Asia/Kolkata local time from a UTC-stored event timestamp (`coding-standards.md`).
- **Geographic_Bucket**: An aggregation unit derived only from Public_Location data (approximate locality, coordinate grid cell) already published by Donation_Service events; Impact_Service never receives or stores an exact address or exact coordinate (`security.md`).
- **Replay_Safe_Projection**: A projection update rule that, when applied twice to the same event (same `eventId`), produces the same stored state as applying it once, enforced through the Inbox.
- **Audit_Event**: A row in the append-only `audit_event` table of the `impact` schema. Carries no private address or contact data. Distinct from the diagnostic logs of this service (`security.md`).
- **Consolidated_Audit_Read_Model**: The cross-service admin audit search capability referenced as open decision D9 in `.kiro/specs/pl-000-foundation/requirements.md`. Hosting it in Impact_Service is not decided by this spec (see "Open decisions for Product Owner").
- **Internal_API**: Routes under `/internal/v1`, reachable only on the private network and protected by service tokens. Impact_Service exposes none in this spec's scope beyond what "API requirements" lists.
- **Service_Token**: A short-lived signed token carrying caller, audience and scopes, verified through `ServiceIdentityVerifier` from `libs/backend/common`.
- **Safe_Error_Envelope**: The `{ error: { code, message, correlationId, details? } }` response shape with a stable code.

## Requirements

### Objective

Provide role-scoped, privacy-preserving donor, NGO, delivery-partner and platform-admin dashboards and reports, built entirely from verified events, that keep listed, reserved, handed-over, partner-collected, delivered and recipient-confirmed/verified-completed quantities separate, count only recipient-confirmed quantity toward Primary_Impact, apply audited discrepancy adjustments, and never double-count a replayed event.

### Business context

PantryLoop's core workflow ends in "verified completion" and "impact" (`product.md`). The platform must never overstate impact: delivery confirmation alone adds nothing, and only the NGO's confirmed receipt counts (`business-rules.md`). Impact estimates (meals, waste avoided, CO2 avoided) are labelled estimates and PantryLoop never claims real NGO partnerships, meals delivered or food rescued without evidence (`product.md`). Launch context is India-first, Gujarat-first, demo in Ahmedabad, with synthetic labelled demo data only.

### Scope

In PL-010:

- Dashboard_Projection tables for four audiences: donor (own donations and their fulfillment outcomes), NGO (own reservations and receipts), delivery partner (own assigned tasks and collection/delivery outcomes), platform admin (cross-organization aggregates).
- Consumption of verified events from Donation, Reservation, Fulfillment and Organization through the Inbox, maintaining the six separated quantities per donation and their aggregate rollups.
- Primary_Impact computation from Verified_Completed_Quantity only, with Quantity_Discrepancy_Adjustment handling.
- Time-based reporting (daily/weekly/monthly buckets, Asia/Kolkata-aligned), geographic reporting (locality/grid-cell buckets from already-public location data), organization-level reporting, fulfillment-mode breakdown (self-pickup vs. delivery), and filters (time range, organization, geography, fulfillment mode, category where published by Donation events).
- Completed-donation counts and verified rescued quantity, separate from every intermediate quantity.
- Labelled Estimate computation from configurable, approved Estimation_Assumptions, with the assumption version recorded alongside every estimate.
- Read-only `/api/v1/impact` and `/api/v1/dashboards` routes, role- and organization-scoped.
- Impact_Service's own append-only audit table, `AuditEventRecorded` emission for sensitive reads and discrepancy adjustments, Replay_Safe_Projection handling for every consumed event.
- OpenAPI for the public routes, event-consumption contracts, Prisma schema and migration delta, bootstrap SQL review, tests per `testing.md`.

### Out of scope

- Donation, Reservation, Fulfillment and Organization domain behavior, including the transactions that produce the Source_Events. PL-010 only consumes their events.
- Hosting the Consolidated_Audit_Read_Model (open decision D9 of `pl-000-foundation`). PL-010 writes and exposes only its own service's audit history; whether Impact_Service also hosts the cross-service admin search model is a separate, undecided widening of scope (see "Open decisions for Product Owner").
- Defining or sourcing Estimation_Assumption values (conversion factors). PL-010 defines the mechanism (configurable, versioned, cited, approved) and never a default number.
- Any write path that changes donation, reservation or fulfillment state. Impact_Service is read/report-only; its only writes are to its own projections, audit table and Quantity_Discrepancy_Adjustment records.
- Notification delivery of dashboard alerts or report digests (notification scope is undecided per `business-rules.md`).
- Angular, Capacitor and Electron dashboard screens (PL-001 and later feature specs). This spec defines the API the screens will call.
- Retention and deletion policy values, SLOs for dashboard freshness, and any other value listed under "Not decided yet" in `business-rules.md`.
- Provisioning of any cloud resource, database host, or message broker. Nothing is provisioned by this spec.
- PL-015. This spec does not create or reference any PL-015 artifact.

### Actors

- **Donor staff/admin** (`DONOR_STAFF`, `DONOR_ADMIN`): Reads the donor dashboard scoped to their own organization's donations.
- **NGO staff/admin** (`NGO_STAFF`, `NGO_ADMIN`): Reads the NGO dashboard scoped to their own organization's reservations and receipts.
- **Delivery staff/admin** (`DELIVERY_OPERATOR`, `DELIVERY_ADMIN`): Reads the delivery-partner dashboard scoped to their own organization's assigned tasks.
- **Platform_Admin**: Reads the platform-wide dashboard and cross-organization reports, and the service's own audit history.
- **Gateway**: Routes `/api/v1/impact` and `/api/v1/dashboards`, forwards the active-organization header, never exposes `/internal`.
- **Donation_Service, Reservation_Service, Fulfillment_Service, Organization_Service**: Event producers Impact_Service consumes. Impact_Service never calls their internal APIs synchronously for truth.
- **Product Owner**: Decides the open decisions below.

### Functional requirements

#### Event consumption and projection integrity

- FR-001. THE Impact_Service SHALL consume `DonationPublished`, `DonationReserved`, `FulfillmentPickedUp`, `FulfillmentDelivered`, `RecipientReceiptConfirmed`, `QuantityDiscrepancyReported`, `DonationCompleted`, `ReservationCancelled`, `ReservationExpired`, `DonationCancelled` and `DonationExpired` through the Inbox, and SHALL process each event at most once per consumer using `eventId`.
- FR-002. WHEN an already-processed `eventId` is delivered again to the same consumer, THE Impact_Service SHALL apply no change to any Dashboard_Projection, quantity total or Audit_Event beyond the first processing.
- FR-003. THE Impact_Service SHALL store Listed_Quantity, Reserved_Quantity, Handed_Over_Quantity, Partner_Collected_Quantity, Delivered_Quantity, Recipient_Confirmed_Quantity and Verified_Completed_Quantity in separate columns or rows per donation, and SHALL never merge two of them into one stored or reported value.
- FR-004. WHEN `FulfillmentDelivered` is consumed, THE Impact_Service SHALL update Delivered_Quantity and SHALL NOT change Recipient_Confirmed_Quantity or Primary_Impact.
- FR-005. WHEN `RecipientReceiptConfirmed` is consumed, THE Impact_Service SHALL set Recipient_Confirmed_Quantity for that donation to the confirmed amount in the event payload.
- FR-006. WHEN `DonationCompleted` is consumed for a donation whose Recipient_Confirmed_Quantity is set, THE Impact_Service SHALL set Verified_Completed_Quantity to that Recipient_Confirmed_Quantity and SHALL add it to every Dashboard_Projection and aggregate that includes that donation's organizations and Time_Bucket.
- FR-007. IF `DonationCompleted` is consumed for a donation whose Recipient_Confirmed_Quantity is not set, THEN THE Impact_Service SHALL record the donation as an unreconciled completion, SHALL NOT add any quantity to Primary_Impact for it, and SHALL make it visible to Platform_Admin as an exception.
- FR-008. WHEN `QuantityDiscrepancyReported` is consumed for a donation whose Verified_Completed_Quantity is already set, THE Impact_Service SHALL create a Quantity_Discrepancy_Adjustment that changes Verified_Completed_Quantity to the reported corrected amount, SHALL record the previous amount, the new amount and the carried reason code, and SHALL write an Audit_Event for the adjustment.
- FR-009. WHEN `QuantityDiscrepancyReported` is consumed for a donation whose Verified_Completed_Quantity is not yet set, THE Impact_Service SHALL record the discrepancy against the donation and SHALL apply it when `DonationCompleted` is later consumed.
- FR-010. WHEN `ReservationCancelled`, `ReservationExpired`, `DonationCancelled` or `DonationExpired` is consumed for a donation with no Verified_Completed_Quantity set, THE Impact_Service SHALL mark that donation's funnel as not completed and SHALL exclude it from completed-donation counts and Primary_Impact.
- FR-011. THE Impact_Service SHALL derive every Dashboard_Projection and report figure only from consumed Source_Events and from Organization_Service's role and organization facts (via Membership_Snapshot/Eligibility_Snapshot shapes), and SHALL never call Donation_Service, Reservation_Service or Fulfillment_Service synchronously to compute a reported quantity.
- FR-012. THE Impact_Service SHALL record, for each Dashboard_Projection row, the source event's `occurredAt` and `aggregateVersion` (or `eventId` where no aggregate version applies), and SHALL ignore a consumed event that is older than the version already applied to that row, consistent with `architecture.md`'s projection-consistency rule.
- FR-013. IF a message fails schema validation or exhausts bounded retries, THEN THE Impact_Service SHALL route it to the dead-letter queue and SHALL NOT apply a partial projection update.

#### Dashboards

- FR-020. THE Impact_Service SHALL serve a donor dashboard limited to donations whose `donorOrganizationId` is in the caller's Role_Scope, showing per-organization totals of Listed_Quantity, Reserved_Quantity, Handed_Over_Quantity, Verified_Completed_Quantity and completed-donation count.
- FR-021. THE Impact_Service SHALL serve an NGO dashboard limited to reservations whose `ngoOrganizationId` is in the caller's Role_Scope, showing per-organization totals of Reserved_Quantity, Recipient_Confirmed_Quantity, Verified_Completed_Quantity and completed-donation count.
- FR-022. THE Impact_Service SHALL serve a delivery-partner dashboard limited to fulfillment tasks whose assigned delivery organization is in the caller's Role_Scope, showing per-organization totals of Partner_Collected_Quantity, Delivered_Quantity and a count of tasks by outcome.
- FR-023. THE Impact_Service SHALL serve a platform-admin dashboard showing cross-organization totals of every tracked quantity, completed-donation counts, and the count of unreconciled completions (FR-007), visible only to Platform_Admin.
- FR-024. WHERE the caller holds an Admin_Role or Platform_Admin role, THE Impact_Service SHALL include the labelled Estimate fields (with Estimation_Assumption version) alongside Primary_Impact on the dashboard response.
- FR-025. THE Impact_Service SHALL apply Report_Scope filters (time range, geography, fulfillment mode, category where published) identically across the donor, NGO, delivery and platform-admin dashboards, so that the same filter semantics produce comparable figures across audiences.

#### Reporting and filters

- FR-030. THE Impact_Service SHALL aggregate every tracked quantity and completed-donation count by Time_Bucket (day, week, month), computed from the UTC-stored event timestamp converted to Asia/Kolkata for bucket boundaries.
- FR-031. THE Impact_Service SHALL aggregate every tracked quantity and completed-donation count by Geographic_Bucket derived only from Public_Location fields already published by Donation_Service events, and SHALL never request, store or expose an exact address or exact coordinate.
- FR-032. THE Impact_Service SHALL aggregate every tracked quantity and completed-donation count by organization, for the organizations within the caller's Role_Scope, and additionally without an organization filter for Platform_Admin.
- FR-033. THE Impact_Service SHALL aggregate by Fulfillment_Mode (`NGO_SELF_PICKUP` or `DELIVERY_PARTNER`) wherever Handed_Over_Quantity, Partner_Collected_Quantity or Delivered_Quantity is reported.
- FR-034. WHEN a report request combines a time range, organization, geography and fulfillment-mode filter, THE Impact_Service SHALL return only rows matching every supplied filter, and SHALL treat an omitted filter as unrestricted on that dimension.
- FR-035. IF a report request's time range exceeds the configured maximum range, THEN THE Impact_Service SHALL reject it with `VALIDATION_FAILED` and SHALL compute no partial result.

#### Estimates

- FR-040. THE Impact_Service SHALL compute an Estimate only by applying a stored, versioned Estimation_Assumption to a tracked quantity, and SHALL label every Estimate field with its Estimation_Assumption identifier and version in the response.
- FR-041. IF no Estimation_Assumption is configured for the requested estimate type, THEN THE Impact_Service SHALL omit that Estimate field from the response rather than compute it with an invented factor.
- FR-042. THE Impact_Service SHALL never present an Estimate field as equal to, or visually indistinguishable from, a verified tracked quantity; every Estimate field name and description SHALL state that it is an estimate.

#### Role scoping and access

- FR-050. THE Impact_Service SHALL derive the caller's Role_Scope from the authenticated user's Membership_Snapshot/Eligibility_Snapshot facts and SHALL never accept a client-supplied organization identifier as authorization for a dashboard or report outside that scope.
- FR-051. IF a caller requests a dashboard or report for an organization not in their Role_Scope, THEN THE Impact_Service SHALL respond `FORBIDDEN` or `NOT_FOUND` without confirming whether data exists for that organization.
- FR-052. THE Impact_Service SHALL restrict the platform-admin dashboard and cross-organization reports to callers holding `PLATFORM_ADMIN`.

#### Audit

- FR-060. THE Impact_Service SHALL write an Audit_Event for every Quantity_Discrepancy_Adjustment, every unreconciled-completion determination (FR-007), and every platform-admin cross-organization report read.
- FR-061. THE Impact_Service SHALL expose its own audit history to Platform_Admin only, through a dedicated route, and SHALL carry no private address or contact data in any audit record or response.

### Non-functional requirements

- NFR-001. THE Impact_Service SHALL compile under the workspace's strict TypeScript configuration with no `any` lacking a justified comment.
- NFR-002. THE Impact_Service's domain and projection logic SHALL contain no framework or ORM import, and SHALL be unit-tested as pure functions wherever possible.
- NFR-003. THE Impact_Service SHALL return the Safe_Error_Envelope for every error, with no stack trace or private data in the response.
- NFR-004. WHEN any Dashboard_Projection, report response, Audit_Event, event payload, log line or error body of this service is inspected after any test in the suite, THE inspection SHALL find no phone number, email address, street address, exact coordinate or other private-data pattern recognised by `libs/contracts/src/private-data-guard.ts`.
- NFR-005. THE Impact_Service SHALL process a consumed event and a retried report request idempotently, per FR-002 and the Idempotency_Key rule on any Impact_Service-originated write (Quantity_Discrepancy_Adjustment review actions, if any exist).
- NFR-006. THE Impact_Service SHALL start with technical configuration (database, JWKS, issuer, audience, RabbitMQ) validated and SHALL refuse to start on invalid technical configuration, while policy values (Estimation_Assumptions, report range limits) left unset SHALL fail only the dependent endpoint or omit only the dependent field, never block startup.

### Security requirements

- SEC-001. THE Impact_Service SHALL authenticate every `/api/v1` request through the shared user-token middleware, accepting only a token with a non-empty `sub` and `role` equal to `authenticated`, and SHALL re-validate the token itself rather than trusting the Gateway's prior check.
- SEC-002. THE Impact_Service SHALL re-derive Role_Scope from the Organization_Service-backed membership facts on every request and SHALL never cache a role or organization membership beyond the lifetime of a single request's authorization check.
- SEC-003. THE Impact_Service SHALL enforce that every dashboard and report route requires authentication and an in-scope Role_Scope; no route in this spec is reachable without authentication.
- SEC-004. THE database runtime role `impact_rt` SHALL have INSERT and SELECT only on `audit_event`, and SHALL have no UPDATE or DELETE privilege on it or on any other append-only table this spec defines.
- SEC-005. THE Impact_Service SHALL set `Cache-Control: no-store` on every response from the audit-history route (SEC-012-equivalent discipline from `security.md`), consistent with disclosure-response handling elsewhere in the platform.

### Privacy requirements

- PRV-001. THE Impact_Service SHALL never store, project or return an exact address, exact coordinate, phone number, email address or contact-person name in any Dashboard_Projection, report, event payload it emits, Audit_Event, log line or error body.
- PRV-002. THE Impact_Service SHALL derive Geographic_Bucket aggregation only from Public_Location fields already published in a Source_Event, and SHALL never request a finer-grained location from another service to improve geographic reporting.
- PRV-003. THE Impact_Service SHALL scope every dashboard and report response to the caller's Role_Scope before any aggregation is returned, so that one organization's data is never visible to another organization's staff through this service.

### Data ownership requirements

- DO-001. THE Impact_Service SHALL own and be the only writer of the data of schema `impact`: Dashboard_Projection tables, quantity-tracking tables, Quantity_Discrepancy_Adjustment records, Estimation_Assumption configuration, idempotency/inbox records, outbox and audit events.
- DO-002. THE Impact_Service SHALL use only schema `impact`, through roles `impact_rt` (runtime) and `impact_mig` (migration), and SHALL never read another service's schema.
- DO-003. THE Impact_Service SHALL treat every quantity and status field it stores as a non-authoritative projection of the owning service's event stream; Donation_Service, Reservation_Service and Fulfillment_Service remain the sole source of truth for their respective domain state.
- DO-004. THE Impact_Service SHALL NOT own donation, reservation, membership, verification, fulfillment, handover, receipt, OTP, LocationAccessGrant or notification data.
- DO-005. THE Impact_Service SHALL serve other services, if ever needed, only through its own Internal_API and events, and SHALL NOT import or share ORM models with another service.

### API requirements

- API-001. THE Impact_Service SHALL serve all public routes under `/api/v1/impact` and `/api/v1/dashboards`, because the Gateway routes only those prefixes to this service (per the PL-000 design's route table), and SHALL document them in `apps/services/impact-service/openapi.yaml` (OpenAPI 3.x).
- API-002. THE Impact_Service SHALL serve the audit-history route under `/api/v1/impact/audit-events`, restricted to Platform_Admin, and SHALL list it in the route inventory below.
- API-003. THE Impact_Service SHALL return the Safe_Error_Envelope for every error and SHALL use stable codes in UPPER_SNAKE_CASE.
- API-004. THE Impact_Service SHALL validate its runtime responses against the OpenAPI document in contract tests.
- API-005. THE Impact_Service SHALL list the route set in section "API route inventory" below and SHALL add no undocumented route.
- API-006. THE Impact_Service SHALL use cursor pagination with opaque `cursor` and `limit` on every list-shaped report route, following section 18 of `docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md`.
- API-007. THE Impact_Service SHALL expose no write route that changes donation, reservation or fulfillment state; its only state-changing routes, if any, act on its own Quantity_Discrepancy_Adjustment review records.

**API route inventory** (public, behind the Gateway; every route is authenticated):

| Area | Method and path | Allowed actors |
|---|---|---|
| Donor dashboard | `GET /api/v1/dashboards/donor` | Donor staff/admin, scoped to own organization |
| NGO dashboard | `GET /api/v1/dashboards/ngo` | NGO staff/admin, scoped to own organization |
| Delivery dashboard | `GET /api/v1/dashboards/delivery` | Delivery staff/admin, scoped to own organization |
| Platform dashboard | `GET /api/v1/dashboards/platform` | Platform_Admin |
| Impact summary | `GET /api/v1/impact/summary` (filters: time range, organization, geography, fulfillment mode, category) | Role-scoped per organization; Platform_Admin unrestricted |
| Impact time series | `GET /api/v1/impact/time-series` | Role-scoped per organization; Platform_Admin unrestricted |
| Impact geography | `GET /api/v1/impact/geography` | Role-scoped per organization; Platform_Admin unrestricted |
| Completed donations | `GET /api/v1/impact/completed-donations` | Role-scoped per organization; Platform_Admin unrestricted |
| Unreconciled completions | `GET /api/v1/impact/exceptions` | Platform_Admin |
| Audit history | `GET /api/v1/impact/audit-events` | Platform_Admin |

**Internal route inventory** (`/internal/v1`, Service_Token required, scopes are proposals): none in this spec's scope. Impact_Service consumes events only; it exposes no internal read route to other services in PL-010.

### Event requirements

- EVT-001. THE Impact_Service SHALL process every consumed event idempotently through the Inbox keyed by `(eventId, consumer)`, following the PL-000 envelope (`eventId`, `eventType`, `schemaVersion`, `occurredAt`, `correlationId`, `causationId`, `producer`, `aggregateId`, `payload`).
- EVT-002. THE Impact_Service SHALL consume `DonationPublished`, `DonationReserved`, `FulfillmentPickedUp`, `FulfillmentDelivered`, `RecipientReceiptConfirmed`, `QuantityDiscrepancyReported`, `DonationCompleted`, `ReservationCancelled`, `ReservationExpired`, `DonationCancelled`, `DonationExpired`, `OrganizationSuspended` and `OrganizationReactivated`, and SHALL define a JSON Schema reference for each at `libs/contracts/events/<EventType>.v1.schema.json`, reusing the schema owned by the producing service rather than redefining it.
- EVT-003. THE Impact_Service SHALL emit `AuditEventRecorded` for every Audit_Event it writes, carrying no private data, and MAY emit no other event in PL-010's scope.
- EVT-004. THE Impact_Service SHALL propagate the `correlationId` of the originating event into its own logs and into the `AuditEventRecorded` event it emits.
- EVT-005. IF a consumed event fails schema validation, references a donation or organization the service has not yet seen a prerequisite event for, or exhausts bounded retries, THEN THE Impact_Service SHALL route it to the dead-letter queue and SHALL NOT apply a partial projection update.
- EVT-006. THE Impact_Service SHALL keep private addresses, contact details and any other forbidden field out of every event payload it emits, consistent with `libs/contracts/src/private-data-guard.ts`.

### Failure scenarios

| ID | Scenario | Stable code | HTTP status |
|---|---|---|---|
| FS-001 | Missing, malformed or wrong-role token | `UNAUTHENTICATED` | 401 |
| FS-002 | Expired token | `TOKEN_EXPIRED` | 401 |
| FS-003 | Account disabled (per Organization_Service facts) | `FORBIDDEN` | 403 |
| FS-004 | Caller requests a dashboard or report outside their Role_Scope | `FORBIDDEN` | 403 |
| FS-005 | Caller requests the platform dashboard, cross-organization report, exceptions or audit route without `PLATFORM_ADMIN` | `FORBIDDEN` | 403 |
| FS-006 | Resource (e.g., a specific organization's report) does not exist or belongs to another tenant | `NOT_FOUND` | 404 |
| FS-007 | Invalid query parameters (bad filter value, bad cursor) | `VALIDATION_FAILED` | 400 |
| FS-008 | Requested time range exceeds the configured maximum | `VALIDATION_FAILED` | 400 |
| FS-009 | Requested Estimate type has no configured Estimation_Assumption | not an error; field omitted (FR-041) | 200 |
| FS-010 | Policy value needed (e.g., report range limit) not configured | `POLICY_NOT_CONFIGURED` | 503 |
| FS-011 | Database unavailable | `UPSTREAM_UNAVAILABLE` | 503 |
| FS-012 | Consumed event fails schema validation | routed to dead-letter queue, no HTTP status (async path) | not applicable |
| FS-013 | Consumed event references a donation/organization with no prerequisite event yet applied | event retried with bounded backoff, then dead-letter queue if exhausted | not applicable |

### Dependencies

- PL-000: skeleton, `libs/backend/common` (errors, logger, correlation, outbox, inbox, health, service identity interface), `libs/contracts` (envelopes, private-data guard), Docker Compose PostgreSQL/PostGIS, Redis and RabbitMQ, baseline migration, `database/impact/bootstrap.sql`.
- PL-002: shared `AuthProvider` and user-token middleware, `JwtServiceIdentityVerifier`, route policy, rate-limit classes. Several are not yet implemented, so the PL-010 tasks that need them are marked blocked, following the PL-003 precedent.
- PL-003: Membership_Snapshot and Eligibility_Snapshot shapes, consumed as the source of Role_Scope facts. PL-010 calls no PL-003 internal route for impact numbers; it reads only role/membership facts needed for authorization, the same pattern the Gateway uses.
- Donation, Reservation and Fulfillment Services: producers of the Source_Events this spec consumes. Donation (PL-004) and Reservation (PL-007) are specced; Fulfillment (planned PL-008) is not yet specced, so `FulfillmentPickedUp`, `FulfillmentDelivered`, `RecipientReceiptConfirmed`, `QuantityDiscrepancyReported` and `DonationCompleted` payload shapes are an assumption of this spec (A-07) until PL-008 defines them, at which point a contract review is needed.
- `docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md` for header names, pagination and error codes.
- ADR-0003 (Proposed) for projection consistency and cross-service interaction rules this spec follows.

### Assumptions

- A-01. Impact_Service hosts only its own service's audit history in PL-010. Whether it also hosts the Consolidated_Audit_Read_Model (D9) is not decided by this spec; the route inventory above names only the Impact_Service's own audit route (OD-01).
- A-02. The Fulfillment Service's event payloads (`FulfillmentPickedUp`, `FulfillmentDelivered`, `RecipientReceiptConfirmed`, `QuantityDiscrepancyReported`, `DonationCompleted`) carry at minimum: `donationId`, `reservationId`, `aggregateVersion`, a quantity amount and unit code, and (for pickup/delivery events) the `fulfillmentMode`. This is an assumption pending PL-008; tasks that consume these payloads are marked blocked on the exact field names (OD-02).
- A-03. Geographic_Bucket granularity (locality string vs. coordinate grid cell, and grid cell size) uses whatever Public_Location shape Donation_Service's events already publish; PL-010 adds no new coarsening step beyond what the producing event already applies (OD-03).
- A-04. Time_Bucket boundaries use Asia/Kolkata for day/week/month alignment, consistent with `coding-standards.md`'s proposal to display local time for the demo (OD-04 if the Product Owner wants a different zone or per-tenant zones later).
- A-05. No Estimation_Assumption (meals-per-kg, CO2-per-kg or similar) is seeded or defaulted by this spec. Every Estimate field is omitted until the Product Owner supplies and approves a cited, versioned factor (OD-05).
- A-06. The maximum report time range and dashboard default time range are configuration values with no default; until configured, range-bounded routes fail closed with `POLICY_NOT_CONFIGURED` rather than allowing an unbounded query (OD-06).
- A-07. An "unreconciled completion" (FR-007) is a data-quality exception surfaced to Platform_Admin, not an incident in the Fulfillment Service's own incident model; this spec does not create or call Fulfillment's incident workflow (OD-07).
- A-08. Prisma client and driver adapter are used for runtime access, consistent with `tech.md`, with no new raw-SQL geometry requirement beyond what Donation's events already publish as Public_Location (no PostGIS write access needed by this service, since it only aggregates donor-published public coordinates, not its own geometry).
- A-09. Dashboard and report routes are read-only aside from the Quantity_Discrepancy_Adjustment projection updates triggered by consumed events (not by a direct API write); no user-facing "adjust impact" button exists in this spec's scope (OD-08).

### Open decisions for Product Owner

Each item names the assumption used meanwhile and stays undecided until the Product Owner rules on it. None of these values is set in this document.

- OD-01. Whether Impact_Service hosts the Consolidated_Audit_Read_Model (D9 of `pl-000-foundation`) in addition to its own audit history, widening this service's blueprint responsibility. Assumption: own-service audit only in PL-010.
- OD-02. Confirmation of the Fulfillment Service's event payload field names once PL-008 is written. Assumption: the minimal field set of A-02. Gates every task that parses a Fulfillment-originated event payload.
- OD-03. Geographic_Bucket granularity and whether a coarser bucket than Donation's own Public_Location precision is ever needed for small-sample privacy protection (e.g., suppressing a bucket with only one donor). Assumption: no additional coarsening or suppression in PL-010.
- OD-04. Timezone handling: fixed Asia/Kolkata vs. per-organization timezone for Time_Bucket alignment. Assumption: fixed Asia/Kolkata.
- OD-05. Estimation_Assumption values and their evidence sources (meals-per-kg, CO2-per-kg, any other conversion factor), including which estimate types are offered at all. Assumption: no Estimate field is populated until supplied.
- OD-06. Maximum and default report time ranges, and dashboard refresh/freshness expectations (SLOs). Assumption: fails closed with `POLICY_NOT_CONFIGURED` until configured; no SLO is set here.
- OD-07. Whether an unreconciled completion (FR-007) should open a Fulfillment incident automatically, or remain an Impact_Service-only exception list. Assumption: exception list only, no cross-service call.
- OD-08. Whether any user-facing action in Impact_Service (beyond consuming `QuantityDiscrepancyReported`) should trigger or request a discrepancy adjustment. Assumption: adjustments are event-driven only, no direct API write.
- OD-09. Retention and deletion for Dashboard_Projection rows, Quantity_Discrepancy_Adjustment history and audit events. Assumption: nothing is deleted in PL-010.
- OD-10. Acceptance of the new stable error codes, routes and event-consumption contract of this spec as additions to the platform contract set.
- OD-11. Small-aggregate privacy: whether a dashboard or report cell representing very few donations/organizations (e.g., one donor in a locality) must be suppressed or merged to avoid re-identifying an organization through a public-facing aggregate. Assumption: no suppression rule in PL-010; all aggregates shown are already scoped to the caller's own Role_Scope or to Platform_Admin.

### Acceptance criteria

- AC-001. WHEN `DonationPublished`, `DonationReserved`, `FulfillmentPickedUp` (self-pickup), `FulfillmentPickedUp` (partner collection), `FulfillmentDelivered`, `RecipientReceiptConfirmed` and `DonationCompleted` are each consumed once for one donation, THE Impact_Service SHALL show six distinct, independently queryable values for Listed_Quantity, Reserved_Quantity, Handed_Over_Quantity or Partner_Collected_Quantity, Delivered_Quantity, Recipient_Confirmed_Quantity and Verified_Completed_Quantity for that donation (FR-003, FR-004, FR-005, FR-006).
- AC-002. WHEN `FulfillmentDelivered` is consumed alone, without a following `RecipientReceiptConfirmed`, THE Impact_Service SHALL report Primary_Impact for that donation as unchanged (FR-004).
- AC-003. WHEN `DonationCompleted` is consumed before `RecipientReceiptConfirmed` has ever been consumed for that donation, THE Impact_Service SHALL record an unreconciled completion visible to Platform_Admin and SHALL add nothing to Primary_Impact for that donation (FR-007).
- AC-004. WHEN `QuantityDiscrepancyReported` is consumed after `DonationCompleted` for a donation, THE Impact_Service SHALL change Verified_Completed_Quantity to the corrected amount, SHALL retain the previous amount in an auditable record, and SHALL write an Audit_Event carrying the reason code (FR-008).
- AC-005. WHEN the same event `eventId` is delivered twice to the Impact_Service consumer, THE Impact_Service SHALL apply its effect exactly once, leaving every tracked quantity, Dashboard_Projection row and Audit_Event count unchanged by the second delivery (FR-002, EVT-001).
- AC-006. WHEN a donor-organization staff member requests the donor dashboard, THE Impact_Service SHALL return only data for donations whose `donorOrganizationId` is in that caller's Role_Scope, and WHEN the same caller requests another organization's dashboard, THE Impact_Service SHALL respond `FORBIDDEN` or `NOT_FOUND` (FR-020, FR-050, FR-051).
- AC-007. WHEN a caller without `PLATFORM_ADMIN` requests the platform dashboard, cross-organization report, exceptions route or audit-history route, THE Impact_Service SHALL respond `FORBIDDEN` (FR-023, FR-052, FR-061).
- AC-008. WHEN a report request supplies a time range, organization, geography and fulfillment-mode filter together, THE Impact_Service SHALL return only rows matching all four, and WHEN one filter is omitted, THE Impact_Service SHALL treat that dimension as unrestricted (FR-034).
- AC-009. WHEN a report request's time range exceeds the configured maximum, THE Impact_Service SHALL respond `VALIDATION_FAILED` and SHALL compute no partial result (FR-035).
- AC-010. WHEN no Estimation_Assumption is configured for a requested estimate type, THE Impact_Service SHALL omit that field from the response rather than compute a guessed value (FR-041).
- AC-011. WHEN an Estimate field is present in a response, THE field name or an adjacent metadata field SHALL state it is an estimate and SHALL name the Estimation_Assumption identifier and version used (FR-040, FR-042).
- AC-012. WHEN any Dashboard_Projection, report response, Audit_Event, event payload, log line or error body of this service is inspected after any test in the suite, THE inspection SHALL find no phone number, email address, street address, exact coordinate or other forbidden pattern (NFR-004, PRV-001).
- AC-013. WHEN the runtime role `impact_rt` attempts UPDATE or DELETE on `audit_event`, THE database SHALL reject it (SEC-004).
- AC-014. WHEN `ReservationCancelled`, `ReservationExpired`, `DonationCancelled` or `DonationExpired` is consumed for a donation with no Verified_Completed_Quantity set, THE Impact_Service SHALL exclude that donation from completed-donation counts and Primary_Impact in every dashboard and report (FR-010).
- AC-015. WHEN every route of `openapi.yaml` is exercised in contract tests, THE responses SHALL validate against the OpenAPI schemas, and every consumed event SHALL validate against its referenced JSON Schema (API-004, EVT-002).
- AC-016. WHEN PL-010 implementation completes, THE repository and its automated tests SHALL have provisioned no cloud resource and SHALL contain no real secret (`tech.md`, `security.md`).
