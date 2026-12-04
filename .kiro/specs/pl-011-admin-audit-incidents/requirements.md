# Requirements Document

## Introduction

PL-011 delivers platform administration for PantryLoop: the Platform_Admin console, the consolidated audit read model with admin audit search, the admin views over incidents, disputes, moderation holds and access restrictions, operational dashboards and the policy registry view. It is a coordination spec. Almost every state change an administrator makes (verify or suspend an organization, disable an account, hold a donation, resolve a no-show appeal, resolve an incident, activate a matching policy) is owned by an existing domain service and stays there. PL-011 gives the administrator one place to see and act, and gives the platform one place to search audit history, without moving or copying any ownership.

PL-011 introduces no new service, no new domain aggregate and no new write path into another service's data. Its backend part is a read-only module of the Impact Service (schema `impact`), subject to open decision D9. Its frontend part is the admin feature library of the Angular application (PL-001 shell). Platform_Admin acts under their own identity at all times. There is no impersonation. Every admin action is audited by the owning service that executes it. The audit store is append-only. The Platform_Admin has no unrestricted access to private organization data: exact addresses, private contacts and route details stay behind their owners' purpose-bound flows.

Status: DRAFT, waiting for Product Owner review. Items that need a Product Owner decision proceed on a documented assumption (section "Assumptions") and are listed in "Open decisions for Product Owner". No undecided value from `business-rules.md` ("Not decided yet") is invented in this document. In particular, no incident severity workflow, no retention period, no SLO, no timeout and no reason-code catalog is defined here.

Depends on `.kiro/specs/pl-000-foundation` (skeleton, outbox/inbox, `audit_event`, contracts), `pl-002-api-gateway-auth-authorization` (user-token middleware, route policy, service identity), `pl-003-organization-membership-verification` (verification, suspension, account status, membership, platform roles), `pl-004-donation-management` (moderation Holds), `pl-006-marketplace-matching` (policy versions, projection health), `pl-007-reservation-management` (no-show appeals), and on specs not yet written: PL-008 (Fulfillment incidents), PL-009 (Notification), PL-010 (Impact), PL-012 (observability and hardening). ADR-0002, ADR-0003, ADR-0005 and ADR-0007 apply (all Proposed).

ID namespaces in this document are local to PL-011: `FR` functional, `NFR` non-functional, `SEC` security, `PRV` privacy, `OWN` ownership and boundary, `DUP` ownership duplication resolved, `API` API, `EVT` event, `CR` change request to another spec, `FS` failure scenario, `A` assumption, `OD` open decision, `AC` acceptance criterion. IDs are stable and are never renumbered or reused.

## Glossary

- **Platform_Admin**: A user holding the platform role `PLATFORM_ADMIN` in the Organization Service's Membership_Snapshot. A Platform_Admin holds no Membership in any Organization (PL-003 FR-043, A-10).
- **Admin_Console**: The set of Angular screens in `libs/frontend/features/admin`, served by the one Angular application (PL-001). It holds no business rule and no copy of owner data beyond the current view.
- **Admin_Read_Model_Module**: The read-only backend module `apps/services/impact-service/src/modules/admin-read-models`, hosted in the Impact_Service under open decision D9. It consumes events and serves only `GET` queries and one backfill command.
- **Impact_Service**: The Node service at `apps/services/impact-service`, schema `impact`, roles `impact_rt` and `impact_mig`. PL-010 owns its impact projections. PL-011 owns only the `admin-read-models` module and the `admin_*` tables.
- **Owning_Service**: The service that owns an aggregate and is the only writer of its state: Organization_Service, Donation_Service, Matching_Service, Reservation_Service, Fulfillment_Service, Notification_Service.
- **Owner_Action**: A state change on an aggregate, executed by an Owning_Service through that service's own public route, with the Platform_Admin's own token.
- **Audit_Event**: A row of an Owning_Service's append-only `audit_event` table. It carries no private address or contact data.
- **Audit_Read_Model**: The derived, append-only table `admin_audit_event` that holds one copy of every consumed Audit_Event. It is a search aid, never the source of truth.
- **Source_Audit_Reference**: The pair `(sourceService, sourceAuditEventId)`, unique per Audit_Event.
- **Case_View**: A row of `admin_case_view`, a derived projection that lists one open or closed item an administrator may need to act on (incident, quantity discrepancy, no-show appeal, moderation Hold, verification submission). It mirrors the owner's status and never defines a status machine of its own.
- **Case_Key**: The stable identifier `sourceService:sourceType:sourceId` of a Case_View row.
- **Restriction_View**: A row of `admin_restriction_view`, a derived projection of a currently active or lifted access restriction owned by an Owning_Service (organization suspension, account disablement, donation Hold).
- **Source_Event**: An event published by an Owning_Service that the Admin_Read_Model_Module consumes.
- **Aggregate_Version**: The version carried in a Source_Event payload so a consumer can ignore stale and duplicate events (ADR-0003).
- **Freshness**: For each source service, the timestamp of the latest Source_Event applied and the time of that application, shown with every read-model response.
- **Backfill**: A paged, idempotent re-read of an Owning_Service's audit bulk endpoint to fill gaps in a read model.
- **Policy_Registry**: A typed catalog in the Admin_Console that lists each policy domain, its Owning_Service, the owner route that reads it and the owner route that changes it. It stores no policy value.
- **Admin_Dashboard**: The Platform_Admin view of operational counts and Freshness, built from the Case_View, Restriction_View and Owning_Service reads.
- **Private_Data_Guard**: The shared check `findPrivateData` in `libs/contracts/src/private-data-guard.ts`.
- **Safe_Error_Envelope**: The `{ error: { code, message, correlationId, details? } }` response shape with a stable code.
- **Idempotency_Key**: A client-supplied `Idempotency-Key` header value that makes a retried write safe.
- **D9**: The open PL-000 decision on where the consolidated audit read model lives (Impact_Service proposed, gateway fan-out as alternative).

## Requirements

### Objective

Give a Platform_Admin a single, safe place to moderate the platform and review what happened on it, while every rule, status and record remains owned by the service that owns it. Make audit history searchable across services without any service widening its data access and without any private address or contact reaching the read model.

### Business context

PantryLoop is a food-rescue orchestration platform. Admins moderate (`product.md`). Suspended organizations cannot create donations, reserve or fulfil new work. A food-safety concern puts the donation or fulfillment on hold. No-show is recorded as a fact with appeal, and repeated patterns trigger admin review, not automatic exclusion (`business-rules.md`). Administrators are the highest-privilege users on the platform, so the spec limits what they can see as much as what they can do: no impersonation, no unrestricted access to private organization data, every action under their own identity and audited (`security.md`). Launch context is India-first, Gujarat-first, demo in Ahmedabad, with synthetic labelled demo data only. No real NGO partnership or impact claim is made by this spec.

### Scope

In PL-011:

- The Admin_Console screens for verification review, organization status control, account status, member directory, donation, reservation and fulfillment monitoring, incident and dispute queues, moderation Holds, no-show appeal review, restriction register, audit search, operational dashboard and policy registry.
- Orchestration of Owner_Actions: each screen calls the Owning_Service's public route and shows the owner's response. No logic of the owner is repeated.
- The Admin_Read_Model_Module in the Impact_Service: consolidated Audit_Read_Model, Case_View, Restriction_View, Freshness tracking, read endpoints, Backfill.
- The canonical `AuditEventRecorded` contract (JSON Schema and the shared Private_Data_Guard check on consumption).
- A catalog of change requests to PL-002, PL-003, PL-004, PL-006, PL-007, PL-008, PL-010 and the Gateway (section "Change requests to other specs"). PL-011 records them and does not edit those specs.
- Gateway route-policy entries for the new `/api/v1/admin` and `/api/v1/audit` prefixes (a change request to PL-002).
- OpenAPI for the new read routes, event consumption contracts, Prisma schema delta for `impact`, bootstrap SQL review, tests per `testing.md`.

### Out of scope

- Verification, suspension, reactivation, account status, membership and role rules (Organization_Service, PL-003). PL-011 only calls them.
- Donation lifecycle, Holds and private locations (Donation_Service, PL-004). Platform_Admin never reads a Private_Location (PL-004 FR-045).
- Eligibility policy versions and scoring (Matching_Service, PL-006).
- Reservation, no-show record and appeal rules (Reservation_Service, PL-007).
- The incident aggregate, its lifecycle, reconciliation, task, handover, receipt, OTP, `LocationAccessGrant` and verified completion (Fulfillment_Service, PL-008). PL-011 never writes an incident and defines no incident state machine.
- Impact calculation, impact dashboards and reports (Impact_Service, PL-010). The Admin_Dashboard reuses them.
- Notification content, channel and preferences (PL-009, scope undecided). PL-011 sends no notification and offers no broadcast.
- Infrastructure monitoring: dead-letter queue depth, outbox backlog, broker health, metrics, alerting and SLOs (PL-012).
- Administrator impersonation. Any impersonation feature needs Product Owner approval and its own audit design (`security.md`).
- Bulk administrative actions, audit export, scheduled reports, runtime editing of policy values and a runtime policy store.
- Incident severity workflow, retention and deletion values, SLO targets, reason-code catalogs, timeouts and every other value listed under "Not decided yet" in `business-rules.md`.
- Provisioning of any cloud resource. Installing any package. Running any migration against a real environment.
- PL-015. This spec does not create or reference any PL-015 artifact.

### Actors

- **Platform_Admin**: The only human actor of PL-011. Acts under their own verified identity.
- **Organization admins and staff, donor, NGO and delivery roles**: Not actors of PL-011. They use their own feature screens. They are denied every PL-011 route.
- **Owning_Services**: Execute Owner_Actions, write their own audit, publish Source_Events and answer bulk audit reads.
- **Gateway**: Authenticates, routes, rate-limits. Not trusted as the only check.
- **Product Owner**: Decides the open decisions below, including D9.

### Ownership boundary

Rule OWN-00: THE PL-011 artifacts SHALL own derived read-model rows and screens only. No PL-011 artifact owns, creates or updates any aggregate listed in the table below. The table is the single list.

| Capability | Owner (writer of state) | What PL-011 does |
|---|---|---|
| Organization verification, rejection, suspension, reactivation | Organization_Service (PL-003) | Admin_Console calls PL-003 routes. Case_View and Restriction_View mirror its events |
| Account disable and enable | Organization_Service (PL-003 FR-100) | Admin_Console calls the route. Restriction_View mirrors the new `AccountStatusChanged` event (CR-ORG-3) |
| Membership list, role change, removal | Organization_Service | Admin_Console reads and acts through PL-003 routes extended by CR-ORG-1 and CR-ORG-2 |
| Platform role assignment, Platform_Admin bootstrap | Organization_Service (PL-003 FR-101, OD-07) | None. No grant flow in PL-011 |
| Donation moderation Hold place and release | Donation_Service (PL-004 FR-086, FR-087) | Admin_Console calls PL-004 routes. Case_View and Restriction_View mirror Hold events |
| Reservation status, no-show record, appeal decision | Reservation_Service (PL-007 FR-060 to FR-065) | Admin_Console lists and decides appeals through PL-007 routes. Case_View mirrors appeal events (CR-RES-1) |
| Incident aggregate, quantity discrepancy, dispute outcome, completion | Fulfillment_Service (PL-008) | Admin_Console calls PL-008 routes (CR-FUL-1). Case_View mirrors incident events. No status is stored or changed by PL-011 |
| Matching policy versions and activation | Matching_Service (PL-006 FR-050 to FR-052) | Admin_Console calls PL-006 routes. Policy_Registry lists them |
| Per-service audit history | Each Owning_Service (`audit_event`) | Audit_Read_Model holds a derived copy for search |
| Consolidated audit search | Impact_Service Admin_Read_Model_Module (D9) | Owned by PL-011 |
| Admin work queue counts, ageing, Freshness | Impact_Service Admin_Read_Model_Module | Owned by PL-011 |
| Impact figures | Impact_Service impact projections (PL-010) | Admin_Dashboard shows them as returned, labelled as estimates |
| Infrastructure health, DLQ, outbox backlog, SLOs | PL-012 | None |

### Ownership duplication found and resolved

- DUP-01. Verification, suspension and account status could be re-implemented as "admin APIs". Resolution: not duplicated. PL-011 adds no route that changes organization or account state (OWN-00, FR-010 to FR-016).
- DUP-02. Incidents appear in Fulfillment (architecture.md) and could be re-modelled as admin cases. Resolution: Fulfillment owns the incident aggregate, status, resolution and the events. PL-011 owns only a read-only Case_View that mirrors owner status as an opaque string with the source version. A Case_View never accepts a write, and an Owner_Action changes a Case_View only after the owner's event arrives (FR-040 to FR-046).
- DUP-03. The audit read model could be built twice, once in PL-010 (Impact) and once in PL-011. Resolution: PL-011 owns the consolidated Audit_Read_Model and its admin search. PL-010 must not implement any audit table, audit consumer or `/audit` route (CR-IMP-1).
- DUP-04. Dashboards exist in PL-010 (impact, role-based) and PL-012 (infrastructure). Resolution: PL-011 shows operational work counts and Freshness only. Impact tiles are read from PL-010 and infrastructure tiles are out of scope (FR-070 to FR-076).
- DUP-05. Policy management could create a central policy store that competes with owner-held policy (Matching policy versions, Reservation and Organization configuration). Resolution: PL-011 stores no policy value. The Policy_Registry only links to owner routes (FR-080 to FR-084).
- DUP-06. Per-service audit tables and the consolidated Audit_Read_Model hold the same facts. Resolution: the per-service table is authoritative. The read model is derived, idempotent on Source_Audit_Reference and rebuilt by Backfill from the owner (FR-050 to FR-059).
- DUP-07. Moderation could be modelled as an admin-owned "moderation case" aggregate. Resolution: no such aggregate exists. Moderation is an Owner_Action (Hold, suspension, account disable, appeal decision). User-reported flags and case assignment are open decisions (OD-06, OD-07) and need an owner before any data is stored.
- DUP-08. Admin member management could duplicate PL-003 membership rules (last-admin protection, role compatibility). Resolution: PL-003 enforces them for every actor. PL-011 passes the request through and displays the owner's stable error (FR-021 to FR-024).
- DUP-09. Access restrictions could be re-recorded in a PL-011 table that drifts from the owner's state. Resolution: Restriction_View is a projection ordered by Aggregate_Version and is never read to authorize any action. The owner's route is authoritative (FR-090 to FR-094).

### Functional requirements

#### Admin access and identity

- FR-001. THE Admin_Read_Model_Module SHALL authenticate every `/api/v1/admin` and `/api/v1/audit` request through the shared user-token middleware and SHALL permit the request only WHEN the Membership_Snapshot of the token's `sub` reports `accountStatus` `ACTIVE` and `platformRoles` containing `PLATFORM_ADMIN`.
- FR-002. IF an authenticated caller who is not an active Platform_Admin requests any `/api/v1/admin` or `/api/v1/audit` route, THEN THE Admin_Read_Model_Module SHALL respond HTTP 403 with the stable code `FORBIDDEN` and SHALL write a `DENIED` Audit_Event that carries no private data.
- FR-003. THE Admin_Read_Model_Module SHALL re-check the Platform_Admin role through the Organization_Service Membership_Snapshot on every request and SHALL use no cached role decision beyond the lifetime of that request.
- FR-004. THE Admin_Console SHALL send the Platform_Admin's own access token on every request and SHALL send no actor, user or organization identifier as an authorization input.
- FR-005. THE Admin_Console SHALL provide no control that acts as another user, switches into another user's session or reads another user's token, and the platform SHALL provide no impersonation capability.
- FR-006. WHEN an Owning_Service executes an Owner_Action for a Platform_Admin, THE Owning_Service SHALL record the Platform_Admin's own verified `userId` as the audit actor (PL-002 Property 20).
- FR-007. WHERE the Admin_Console is shown, THE Admin_Console SHALL show it only to a session whose `/api/v1/me` response contains `PLATFORM_ADMIN`, and SHALL treat that visibility as presentation only, never as authorization.
- FR-008. IF the Organization_Service is unavailable or returns an indeterminate answer for the Membership_Snapshot, THEN THE Admin_Read_Model_Module SHALL reject the request with HTTP 503 and the stable code `UPSTREAM_UNAVAILABLE` and SHALL use no cached role.

#### Organization verification and status orchestration

- FR-010. WHEN a Platform_Admin opens the verification queue, THE Admin_Console SHALL list cases by calling the PL-003 route `GET /api/v1/organizations/verification-cases` and SHALL display the owner's order and cursor pagination unchanged.
- FR-011. WHEN a Platform_Admin starts review, approves or rejects a case, THE Admin_Console SHALL call the corresponding PL-003 route (`start-review`, `approve`, `reject`) with a new Idempotency_Key and, for rejection, a reason, and SHALL show the Organization_Service response without deciding the outcome itself.
- FR-012. WHEN a Platform_Admin suspends or reactivates an Organization, THE Admin_Console SHALL call `POST /api/v1/organizations/{id}/suspend` or `.../reactivate` with a reason and an Idempotency_Key, after a confirmation step that names the organization and the effect stated by the owner.
- FR-013. WHEN a Platform_Admin disables or enables an account, THE Admin_Console SHALL call the PL-003 account route with a reason and an Idempotency_Key, after a confirmation step.
- FR-014. IF the Organization_Service responds `INVALID_STATE_TRANSITION`, `ORGANIZATION_SUSPENDED`, `VERSION_CONFLICT` or `FORBIDDEN` to an Owner_Action, THEN THE Admin_Console SHALL show the stable code with a translated message, SHALL reload the owner's current state, and SHALL not retry with a new Idempotency_Key.
- FR-015. WHERE a Platform_Admin needs a verification document or the Private_Contacts of an Organization under review, THE Admin_Console SHALL call the PL-003 routes (document access, `private-contacts` with purpose `VERIFICATION_REVIEW`), SHALL render the response in the current view only, and SHALL not store, cache, log or place it in a URL.
- FR-016. THE Admin_Console SHALL hold no Organization status, and THE Admin_Read_Model_Module SHALL expose no route that changes Organization or account state.

#### User and membership administration

- FR-020. WHEN a Platform_Admin opens an Organization, THE Admin_Console SHALL show the member list returned by the PL-003 route extended by CR-ORG-1, with opaque user identifier, role, status and dates, and with no contact data.
- FR-021. WHEN a Platform_Admin requests removal of a member, THE Admin_Console SHALL call the PL-003 route introduced by CR-ORG-2 with a reason and an Idempotency_Key and SHALL show the owner's result.
- FR-022. IF the owner rejects a removal with `LAST_ADMIN_PROTECTED`, THEN THE Admin_Console SHALL show that code and SHALL offer the suspension control as the available alternative.
- FR-023. THE Admin_Console SHALL identify a user by the opaque identifier and the Organization-visible role only, and SHALL show no email address, phone number or legal name of a person.
- FR-024. WHERE the Organization_Service has not delivered CR-ORG-1 or CR-ORG-2, THE Admin_Console SHALL hide the dependent controls and SHALL show a stable "not available" state, and SHALL not fall back to reading another service's data.

#### Monitoring of donations, reservations and fulfillments

- FR-030. WHEN a Platform_Admin opens the donation monitor, THE Admin_Console SHALL call the PL-004 list route with `scope=all` and SHALL show only the declared record and Public_Location that the owner returns.
- FR-031. WHEN a Platform_Admin opens the reservation monitor or one reservation, THE Admin_Console SHALL call the PL-007 routes and SHALL show status and status history as the owner returns them.
- FR-032. WHEN a Platform_Admin opens the fulfillment monitor, THE Admin_Console SHALL call the PL-008 Platform_Admin read routes (CR-FUL-1) and SHALL show only status, timestamps and quantity fields that the owner returns.
- FR-033. THE Admin_Console SHALL provide no control that reads a Private_Location, a pickup detail, a route detail or an OTP, and THE Admin_Console SHALL show no such value even if an owner response were to include it.
- FR-034. THE Admin_Console SHALL show listed, reserved, handed-over, partner-collected, delivered, recipient-received and verified-completed quantities as separate fields wherever the owner returns them, and SHALL never sum them into one figure.
- FR-035. THE Admin_Console SHALL resolve organization identifiers to public display names only through the PL-003 organization summary of `scope=all`, per view, and SHALL not store the mapping.

#### Incidents and disputes

- FR-040. THE Admin_Read_Model_Module SHALL maintain one Case_View row per Case_Key for each of these source types: `INCIDENT`, `QUANTITY_DISCREPANCY`, `NO_SHOW_APPEAL`, `FOOD_SAFETY_HOLD`, `ADMIN_HOLD`, `VERIFICATION`, where the Source_Event defines the type.
- FR-041. WHEN the Admin_Read_Model_Module consumes a Source_Event for a Case_Key with an Aggregate_Version higher than the stored `sourceVersion`, THE Admin_Read_Model_Module SHALL update the Case_View row in one transaction together with the inbox record.
- FR-042. WHEN the Admin_Read_Model_Module consumes a Source_Event for a Case_Key with an Aggregate_Version lower than or equal to the stored `sourceVersion`, or an event it already processed, THE Admin_Read_Model_Module SHALL apply no change.
- FR-043. THE Admin_Read_Model_Module SHALL store the owner's status as supplied by the Source_Event without remapping it into a PL-011 status machine, SHALL store `severity` only when the Source_Event supplies it, and SHALL leave `severity` empty otherwise.
- FR-044. WHEN a Platform_Admin requests the case list, THE Admin_Read_Model_Module SHALL return Case_View rows filtered by source service, source type, owner status, organization identifier, open or closed, and age, with cursor pagination and Freshness.
- FR-045. WHEN a Platform_Admin opens a case, THE Admin_Console SHALL fetch the live owner record through the owner's route for that source type and SHALL show the live owner status. IF the live status differs from the Case_View, THEN THE Admin_Console SHALL show the live status and a "read model behind" notice.
- FR-046. WHEN a Platform_Admin resolves an incident, a quantity discrepancy or an appeal, THE Admin_Console SHALL call the owner's resolve route (PL-008 CR-FUL-1, PL-007 FR-063) with a reason and an Idempotency_Key, and SHALL not edit the Case_View.
- FR-047. THE Admin_Read_Model_Module SHALL store in a Case_View only identifiers (case key, source identifiers, organization identifiers, donation and reservation identifiers), status strings, version, severity (when supplied), timestamps and no free text, address or contact.
- FR-048. WHERE a Platform_Admin views a case that references a disputed donation or fulfillment, THE Admin_Console SHALL display the owner's `Disputed` or `Failed delivery` state exactly as returned and SHALL not set or clear it.

#### Consolidated audit read model and search

- FR-050. WHEN the Admin_Read_Model_Module consumes `AuditEventRecorded`, THE Admin_Read_Model_Module SHALL validate the payload against `libs/contracts/events/AuditEventRecorded.v1.schema.json`, SHALL run the Private_Data_Guard, and SHALL insert one `admin_audit_event` row keyed by Source_Audit_Reference.
- FR-051. WHEN the Admin_Read_Model_Module consumes an `AuditEventRecorded` event whose Source_Audit_Reference already exists, THE Admin_Read_Model_Module SHALL insert nothing and SHALL record the event in the inbox.
- FR-052. IF an `AuditEventRecorded` payload fails schema validation or the Private_Data_Guard, THEN THE Admin_Read_Model_Module SHALL store no part of it, SHALL route the message to the dead-letter queue, and SHALL increment a counter named `admin_audit_rejected_total` labelled by source service.
- FR-053. THE Admin_Read_Model_Module SHALL accept `AuditEventRecorded` from these producers: Organization, Donation, Matching, Reservation, Fulfillment, Notification, Impact, API Gateway, and SHALL record Freshness per producer.
- FR-054. WHEN a Platform_Admin searches audit history, THE Admin_Read_Model_Module SHALL support these filters: source service, actor `userId`, actor role, organization identifier, action, resource type, resource identifier, outcome, correlation identifier, and an inclusive time range, SHALL return results in a stable order of `occurredAt` descending then Source_Audit_Reference, and SHALL paginate by an opaque cursor.
- FR-055. WHEN a Platform_Admin opens one audit result, THE Admin_Read_Model_Module SHALL return the stored fields and the per-source Freshness, and SHALL return `Cache-Control: no-store`.
- FR-056. WHEN a Platform_Admin runs an audit search, THE Admin_Read_Model_Module SHALL write an Audit_Event with action `AUDIT_SEARCHED` that records the actor, the filter names used and the result count, and SHALL record no filter value that is a `userId` or organization identifier of a third party in a form that exceeds the identifiers already in the request.
- FR-057. THE Admin_Read_Model_Module SHALL make `admin_audit_event` append-only for the runtime role: INSERT and SELECT only, with UPDATE and DELETE rejected by the database.
- FR-058. WHEN a Platform_Admin requests Backfill for a source service, THE Admin_Read_Model_Module SHALL page through that service's `/internal/v1/audit-events` bulk route (CR-ALL-1) with a Service_Token, insert missing rows by Source_Audit_Reference, and report the count read, inserted and skipped, and the Backfill SHALL be safe to repeat.
- FR-059. THE Admin_Read_Model_Module SHALL state in every audit search response that the read model is derived and may lag, SHALL return the per-source Freshness, and SHALL name the Owning_Service's own audit endpoint as the authoritative source.

#### Moderation

- FR-060. THE Admin_Console SHALL execute each moderation action only as an Owner_Action: donation Hold place and release (PL-004), organization suspend and reactivate (PL-003), account disable and enable (PL-003), member removal (PL-003, CR-ORG-2), no-show appeal decision (PL-007), incident and discrepancy resolution (PL-008, CR-FUL-1), policy version activation (PL-006).
- FR-061. WHEN a Platform_Admin submits a moderation action, THE Admin_Console SHALL require a confirmation step that names the subject and the owner-stated effect, SHALL require the reason field that the owner's route requires, and SHALL submit only after both.
- FR-062. THE Admin_Console SHALL submit exactly one request per confirmed action, SHALL reuse the same Idempotency_Key when the user retries the same pending action, and SHALL create a new key only for a new confirmed action.
- FR-063. THE Admin_Console SHALL offer no bulk action and no action on a list selection of more than one subject.
- FR-064. WHERE the food-safety concern applies, THE Admin_Console SHALL present the donation Hold as the moderation action and SHALL not present any control that marks food as safe.
- FR-065. IF the owner's reason-code catalog is not configured, THEN THE Admin_Console SHALL show the owner's `POLICY_NOT_CONFIGURED` response and SHALL not offer a free-text substitute for a coded field.

#### Operational dashboard

- FR-070. WHEN a Platform_Admin opens the Admin_Dashboard, THE Admin_Read_Model_Module SHALL return counts of Case_View rows grouped by source type, owner status and open or closed, and age counts by the bucket boundaries supplied in configuration.
- FR-071. IF the age-bucket configuration is not set, THEN THE Admin_Read_Model_Module SHALL return the counts without age buckets and `ageBuckets.configured` set to `false`.
- FR-072. THE Admin_Read_Model_Module SHALL return counts of active Restriction_View rows grouped by restriction kind.
- FR-073. THE Admin_Read_Model_Module SHALL return Freshness for every consumed source, and THE Admin_Console SHALL show a stale-data notice for any source whose latest applied event is older than the staleness threshold from configuration, and SHALL show no notice when the threshold is not configured.
- FR-074. WHERE the Admin_Dashboard shows impact figures, THE Admin_Console SHALL read them from the PL-010 Impact route as returned, SHALL show them labelled as estimates where the owner labels them, and SHALL not recompute them.
- FR-075. THE Admin_Dashboard SHALL show actionable queue items by reading the Owning_Service's live list, and SHALL use Case_View counts only as summaries with their Freshness.
- FR-076. THE Admin_Dashboard SHALL show no infrastructure metric and no SLO target.

#### Policy registry

- FR-080. THE Admin_Console SHALL provide a Policy_Registry view that lists each policy domain with its Owning_Service, the owner read route, the owner change route, and the owner-reported state `configured` or `not configured`.
- FR-081. WHEN a Platform_Admin changes a policy that has an owner change route, THE Admin_Console SHALL use that route and SHALL show the owner's response and version.
- FR-082. WHERE a policy value has no owner change route, THE Admin_Console SHALL show it as read-only and SHALL name its source (deployment configuration or seeded reference data) without showing a secret.
- FR-083. THE Admin_Console SHALL show the state `not configured` for every owner policy that returns `POLICY_NOT_CONFIGURED` and SHALL show no default value.
- FR-084. THE PL-011 artifacts SHALL create no table, file or endpoint that stores a policy value.

#### Access restrictions

- FR-090. THE Admin_Read_Model_Module SHALL maintain `admin_restriction_view` rows of kind `ORGANIZATION_SUSPENDED`, `ACCOUNT_DISABLED` and `DONATION_HOLD` from Source_Events, ordered by Aggregate_Version.
- FR-091. WHEN a Platform_Admin requests the restriction register, THE Admin_Read_Model_Module SHALL return rows filtered by kind, subject and active or lifted, with cursor pagination, Freshness and no reason text.
- FR-092. WHEN a Platform_Admin opens a restriction, THE Admin_Console SHALL fetch the owner's live record, including the reason the owner permits an administrator to see, and SHALL offer the lift action as the owner's route.
- FR-093. THE Admin_Read_Model_Module SHALL create no restriction kind other than the three listed, and SHALL provide no automatic exclusion of any organization from matching or reservation (`business-rules.md`).
- FR-094. THE Admin_Read_Model_Module SHALL never use a Restriction_View row to authorize or deny any request.

### Non-functional requirements

- NFR-001. THE Admin_Read_Model_Module and the Admin_Console SHALL compile under the workspace's strict TypeScript configuration with no `any` lacking a justified comment.
- NFR-002. THE Admin_Read_Model_Module SHALL keep projection rules (version ordering, case key construction, restriction fold, filter evaluation) in a domain layer with no framework or ORM imports, covered by pure unit tests.
- NFR-003. THE Admin_Read_Model_Module SHALL validate every external input and every consumed event at the boundary with Zod and SHALL return the Safe_Error_Envelope for every failure.
- NFR-004. THE Admin_Read_Model_Module SHALL write structured JSON logs with the correlation ID, SHALL redact secrets through `libs/backend/common`, and SHALL not log tokens, filter values that are free text, or any private address, phone number or email.
- NFR-005. THE Admin_Read_Model_Module SHALL store timestamps in UTC, and THE Admin_Console SHALL display them in the user's locale with the Asia/Kolkata default for the demo.
- NFR-006. THE Admin_Read_Model_Module SHALL make every consumer and every Backfill idempotent through the inbox and natural unique keys.
- NFR-007. THE Admin_Read_Model_Module SHALL apply cursor pagination to every list route using the convention of `docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md` section 18, with default and maximum `limit` from configuration.
- NFR-008. THE Admin_Console SHALL use translation keys for all text, SHALL be Unicode-safe, and SHALL meet the accessibility baseline of PL-001 (keyboard operation, labels, focus handling in confirmation dialogs).
- NFR-009. THE Admin_Read_Model_Module SHALL not depend on the Gateway being the only check (`security.md`).
- NFR-010. THE Admin_Read_Model_Module SHALL refuse to start on invalid technical configuration, and SHALL start with unset policy values, which affect only the dependent response as stated in the requirement.
- NFR-011. THE Admin_Console SHALL operate against the Gateway only and SHALL not call any Owning_Service directly, any `/internal/v1` route, PostgreSQL or the Supabase Data API.

### Security requirements

- SEC-001. THE Admin_Read_Model_Module SHALL treat UI hiding and Gateway routing as non-authoritative and SHALL enforce FR-001 on every request.
- SEC-002. THE Admin_Read_Model_Module SHALL authenticate every `/internal/v1` request through a Service_Token verified by `ServiceIdentityVerifier` and SHALL reject a request carrying only a user token.
- SEC-003. THE Admin_Read_Model_Module SHALL authenticate every outbound call to an Owning_Service with its own short-lived scoped Service_Token (scope `audit:read-bulk`) and SHALL use no user token for service calls.
- SEC-004. THE Admin_Read_Model_Module SHALL configure `impact_rt` with INSERT and SELECT only on `admin_audit_event`, DML on the other `admin_*` tables, and no DDL, and `impact_mig` with DDL on schema `impact` only, with neither role holding rights on another service schema.
- SEC-005. THE Admin_Read_Model_Module SHALL rate-limit audit search and Backfill through the Gateway and through its own limits, with values from configuration.
- SEC-006. THE Admin_Read_Model_Module SHALL set `Cache-Control: no-store` on every response of `/api/v1/audit` and `/api/v1/admin`.
- SEC-007. THE Admin_Console SHALL not persist any admin response beyond the current view, SHALL exclude every `/api/v1/audit` and `/api/v1/admin` response from the service worker cache, and SHALL hold no admin data in local storage.
- SEC-008. WHERE the Admin_Console runs inside Electron or Capacitor, THE Admin_Console SHALL use the same Gateway calls and the security baseline of ADR-0010 and SHALL add no native capability.
- SEC-009. THE Admin_Read_Model_Module SHALL keep the Supabase service-role key out of every response, log and event, and SHALL not use it at all.
- SEC-010. THE Admin_Read_Model_Module SHALL write the actor of every Audit_Event it creates from the verified token `sub` only.

### Privacy requirements

- PRV-001. THE Admin_Read_Model_Module SHALL never store or return an exact address, exact coordinate, private contact name, phone number, email address, route detail, OTP, Invitation_Code, signed URL, decision reason or free-text note.
- PRV-002. THE Admin_Read_Model_Module SHALL apply the Private_Data_Guard to every consumed payload before any write, and SHALL reject the whole payload when the guard finds a forbidden field name or value pattern.
- PRV-003. THE Admin_Read_Model_Module SHALL store audit `metadata` only as the allow-listed keys defined by the canonical `AuditEventRecorded` schema.
- PRV-004. THE Admin_Console SHALL give a Platform_Admin no view of a Private_Location, a Private_Contact outside the PL-003 `VERIFICATION_REVIEW` flow, a route detail or a pickup detail.
- PRV-005. THE Admin_Console SHALL keep decision reasons, appeal statements and verification documents out of lists, logs, URLs, analytics and the service worker cache.
- PRV-006. THE Admin_Read_Model_Module SHALL expose no endpoint that returns the personal identity (email, phone, legal name) behind a `userId`.
- PRV-007. THE Admin_Read_Model_Module SHALL include no private data in any `AuditEventRecorded` event it emits, and THE Admin_Console SHALL not send private data to any telemetry.

### Data ownership requirements

- DO-001. THE Admin_Read_Model_Module SHALL own and be the only writer of these tables of schema `impact`: `admin_audit_event`, `admin_case_view`, `admin_restriction_view`, `admin_projection_state`, `admin_backfill_run`.
- DO-002. THE Admin_Read_Model_Module SHALL use only schema `impact` through `impact_rt` and `impact_mig`, SHALL never read another service's schema, and SHALL reach other data only through Owning_Service internal routes and events.
- DO-003. THE Admin_Read_Model_Module SHALL treat every table in DO-001 as derived data that can be rebuilt from the Owning_Services, and SHALL never be the authority for any decision.
- DO-004. THE Admin_Read_Model_Module SHALL NOT own organization, membership, donation, reservation, fulfillment, incident, policy, notification or impact-projection data.
- DO-005. THE PL-011 artifacts SHALL NOT create a new service, a new schema, a new bucket or a new Docker Compose service.
- DO-006. THE Admin_Console SHALL import no other feature's internals and SHALL consume owner data only through the typed API client of `libs/frontend/core/api`.

### API requirements

- API-001. THE Admin_Read_Model_Module SHALL serve `/api/v1/audit` and `/api/v1/admin` routes only, documented in `apps/services/impact-service/openapi.yaml` (OpenAPI 3.x) under tags `admin` and `audit`.
- API-002. THE Admin_Read_Model_Module SHALL expose no `POST`, `PUT`, `PATCH` or `DELETE` route that changes data owned by another service, and its only write routes SHALL be the Backfill command in the route inventory.
- API-003. THE Admin_Read_Model_Module SHALL require `Idempotency-Key` on the Backfill command.
- API-004. THE Admin_Read_Model_Module SHALL return the Safe_Error_Envelope for every error with stable UPPER_SNAKE_CASE codes.
- API-005. THE Admin_Read_Model_Module SHALL validate its runtime responses against the OpenAPI document in contract tests.
- API-006. THE Admin_Read_Model_Module SHALL add no undocumented route.
- API-007. THE Gateway SHALL route `/api/v1/audit` and `/api/v1/admin` to the Impact_Service only after CR-GW-1 is applied, and SHALL deny both by default until then.

**API route inventory** (public, behind the Gateway; every route is authenticated and permits Platform_Admin only):

| Area | Method and path | Notes |
|---|---|---|
| Audit search | `GET /api/v1/audit/events` | Filters per FR-054, cursor pagination |
| Audit detail | `GET /api/v1/audit/events/{id}` | Returns stored fields and Freshness |
| Audit sources | `GET /api/v1/audit/sources` | Freshness and counts per producer |
| Cases | `GET /api/v1/admin/cases`, `GET /api/v1/admin/cases/{caseKey}` | Derived view, no write |
| Restrictions | `GET /api/v1/admin/restrictions` | Derived view, no write |
| Dashboard | `GET /api/v1/admin/dashboard/summary` | Counts and Freshness |
| Backfill | `POST /api/v1/admin/read-models/backfill` | Body names the source service. Touches derived tables only |

**Internal route inventory** (`/internal/v1`, Service_Token required, scopes are proposals): the Admin_Read_Model_Module exposes none. It calls `GET /internal/v1/audit-events?cursor=&limit=` of each Owning_Service (CR-ALL-1) with scope `audit:read-bulk`.

**Owner routes that the Admin_Console calls** (listed for traceability, owned by other specs):

| Admin function | Owner route (spec) |
|---|---|
| Verification queue and decisions | `/api/v1/organizations/verification-cases...` (PL-003) |
| Suspend, reactivate | `/api/v1/organizations/{id}/suspend`, `.../reactivate` (PL-003) |
| Account disable and enable | `/api/v1/organizations/accounts/{userId}/disable`, `.../enable` (PL-003) |
| Organization summary, members | `GET /api/v1/organizations?scope=all`, `GET /api/v1/organizations/{id}/members` (PL-003, CR-ORG-1) |
| Member removal | PL-003 route introduced by CR-ORG-2 |
| Donations, Holds | `GET /api/v1/donations?scope=all`, Hold place and release routes (PL-004) |
| Reservations, no-show appeals | `/api/v1/reservations...`, `.../no-show/resolve` (PL-007) |
| Fulfillments, incidents | Platform_Admin routes of PL-008 (CR-FUL-1) |
| Matching policies | `/api/v1/match-policies...` (PL-006) |
| Impact figures | `/api/v1/impact`, `/api/v1/dashboards` (PL-010) |

### Event requirements

- EVT-001. THE Admin_Read_Model_Module SHALL consume only these Source_Events, each through the inbox keyed by `(eventId, consumer)`: `AuditEventRecorded` (every producer); `VerificationSubmitted`, `OrganizationVerified`, `OrganizationRejected`, `OrganizationSuspended`, `OrganizationReactivated` (Organization); `AccountStatusChanged` (Organization, CR-ORG-3); `DonationPaused`, `DonationUpdated`, `DonationCancelled` (Donation); `ReservationCancelled`, `NoShowAppealSubmitted`, `NoShowAppealResolved` (Reservation, CR-RES-1); `IncidentOpened`, `IncidentResolved`, `QuantityDiscrepancyReported` (Fulfillment).
- EVT-002. THE Admin_Read_Model_Module SHALL publish no domain event other than `AuditEventRecorded` for its own Audit_Events.
- EVT-003. THE Admin_Read_Model_Module SHALL apply events by Aggregate_Version, SHALL ignore stale and duplicate events, and SHALL tolerate out-of-order delivery.
- EVT-004. WHEN a consumed event fails its registered schema, THE Admin_Read_Model_Module SHALL route it to the dead-letter queue without modifying any table.
- EVT-005. THE Admin_Read_Model_Module SHALL carry `correlationId` from a consumed message into its logs and into any event it emits (`testing.md`, messaging tests).
- EVT-006. THE Admin_Read_Model_Module SHALL treat the field names, payload shapes and status values of Fulfillment, Reservation and Donation events as an adapter mapping, and SHALL change only that adapter when the owning spec fixes them.

### Change requests to other specs

PL-011 records these and edits none of those specs. Each needs Product Owner approval (OD-10) and is owned by the named spec's author.

- CR-ORG-1. PL-003: allow a Platform_Admin to read the member list of any Organization (opaque user identifier, role, status, dates, no contact).
- CR-ORG-2. PL-003: add a Platform_Admin member-removal route with a reason, audited, subject to `LAST_ADMIN_PROTECTED` (OD-15).
- CR-ORG-3. PL-003: emit `AccountStatusChanged` (userId, status, aggregateVersion, no reason) when an account is disabled or enabled, and optionally `VerificationReviewStarted`.
- CR-DON-1. PL-004: confirm that `DonationPaused` and `DonationUpdated` payloads carry hold kind, hold type, `reservable` and `aggregateVersion` (PL-004 OD-15).
- CR-RES-1. PL-007: emit `NoShowAppealSubmitted` and `NoShowAppealResolved` (identifiers, state, aggregateVersion, no statement), and allow a Platform_Admin list filter by appeal state.
- CR-FUL-1. PL-008: provide Platform_Admin routes to list, read and resolve incidents and quantity discrepancies without any disclosure grant, publish incident events with `incidentId`, `kind`, `status`, optional `severity`, donation, reservation and organization identifiers and `aggregateVersion`, and record the Platform_Admin's own `userId` as actor.
- CR-MAT-1. PL-006: expose projection Freshness (`Refresh_Lag`) to a Platform_Admin read route.
- CR-ALL-1. Every Node service: expose `GET /internal/v1/audit-events?cursor=&limit=` (scope `audit:read-bulk`) returning its Audit_Events in stable order for Backfill.
- CR-GW-1. PL-002: add Gateway route-policy entries for `/api/v1/audit` and `/api/v1/admin` (Platform_Admin only), route them to the Impact_Service, and add `/api/v1/audit` to the `sensitive` rate-limit class.
- CR-IMP-1. PL-010 and PL-000: record that the Impact_Service hosts the `admin-read-models` module (D9), and that PL-010 must not create an audit table, audit consumer or `/audit` route.
- CR-CON-1. PL-000 contracts: add `libs/contracts/events/AuditEventRecorded.v1.schema.json` as the canonical payload for every producer.
- CR-FE-1. PL-001: create `libs/frontend/features/admin` and a `PLATFORM_ADMIN` route guard in `libs/frontend/core/permissions`, and exclude `/api/v1/audit` and `/api/v1/admin` from service-worker caching.

### Failure scenarios

| ID | Scenario | Stable code | HTTP status |
|---|---|---|---|
| FS-001 | Missing, malformed or wrong-role token | `UNAUTHENTICATED` | 401 |
| FS-002 | Expired token | `TOKEN_EXPIRED` | 401 |
| FS-003 | Caller is not an active Platform_Admin, or account disabled | `FORBIDDEN` | 403 |
| FS-004 | Invalid filter, cursor or body | `VALIDATION_FAILED` | 400 |
| FS-005 | Case or audit result not found | `NOT_FOUND` | 404 |
| FS-006 | Backfill without Idempotency_Key | `IDEMPOTENCY_KEY_REQUIRED` | 400 |
| FS-007 | Backfill key reused with different payload | `IDEMPOTENCY_KEY_REUSED` | 422 |
| FS-008 | Backfill for a source that has no bulk route yet | `SOURCE_NOT_AVAILABLE` | 422 |
| FS-009 | Rate limit exceeded | `RATE_LIMITED` | 429 |
| FS-010 | Organization_Service unavailable during role check | `UPSTREAM_UNAVAILABLE` | 503 |
| FS-011 | Owning_Service unavailable during Backfill | `UPSTREAM_UNAVAILABLE` | 503 |
| FS-012 | Consumed event fails schema or Private_Data_Guard | no HTTP, dead-letter and counter | not applicable |
| FS-013 | Owner action rejected by the owner | the owner's stable code is shown unchanged | owner's status |
| FS-014 | Owner route not delivered yet (change request open) | Admin_Console state `FEATURE_NOT_AVAILABLE`, no request sent | not applicable |
| FS-015 | RabbitMQ unavailable | Read routes keep working with Freshness aging, `/ready` reports `degraded` | not applicable |
| FS-016 | Database unavailable | `UPSTREAM_UNAVAILABLE` | 503 |
| FS-017 | Read model behind the owner | Responses carry Freshness, Admin_Console shows the live owner state | not applicable |

### Dependencies

- PL-000: Impact_Service skeleton (`apps/services/impact-service`), `libs/backend/common`, `libs/contracts` (Private_Data_Guard, envelopes), baseline migration, `database/impact/bootstrap.sql`.
- PL-002: user-token middleware, `JwtServiceIdentityVerifier`, route policy, rate-limit classes. Several are not implemented, so dependent tasks are marked BLOCKED.
- PL-003: delivered contract for Membership_Snapshot (`platformRoles`, `accountStatus`), verification, suspension and account routes. CR-ORG-1 to CR-ORG-3 are open.
- PL-004, PL-006, PL-007: delivered or proposed contracts named in the ownership table. PL-008, PL-009, PL-010, PL-012: not yet written. PL-011 builds against contract doubles for them.
- PL-001: Angular shell, `libs/frontend/core/{api,permissions,auth}`. `libs/frontend/features/admin` does not exist yet.
- D9 acceptance (open), ADR-0003 (Proposed), ADR-0005 (Proposed), ADR-0007 (Proposed), ADR-0010 (frontend security baseline).
- No new package is required by the backend module. A table and chart component for the Admin_Console may need approval (OD-19).

### Assumptions

- A-01. D9 is resolved as the PL-000 design proposes: the Impact_Service hosts the consolidated audit and admin read models. The Product Owner confirms through change control, because it widens the blueprint's Impact responsibility (OD-01). Until then, tasks that need the module are BLOCKED and the Admin_Console falls back to Mode B below.
- A-02. Mode B (D9 not accepted): no consolidated audit search and no Case_View. The Admin_Console shows one source service at a time using each Owning_Service's own Platform_Admin audit route (PL-003 FR-112, PL-004 FR-122, PL-007 FR-072), and shows the dashboard from live owner counts where an owner offers them. Gateway fan-out is rejected because it puts domain aggregation in a component that must hold no domain logic.
- A-03. Platform_Admin is the only administrative role. No read-only auditor role and no two-person approval exist in Phase 1 (OD-04).
- A-04. User-reported flags and case assignment are not in Phase 1. Admins start from owner queues, holds, incidents and appeals (OD-06, OD-07).
- A-05. Administrators identify users by opaque `userId` and by Organization public display name. No email lookup exists (OD-09).
- A-06. The Admin_Console runs in the web application and, because it shares the Angular renderer, in Electron. Whether it is exposed in Capacitor mobile is undecided (OD-18).
- A-07. Refresh of admin views is manual or by interval polling. No push channel exists (OD-23).
- A-08. Every policy-like value (age buckets, staleness threshold, list limits, rate limits) comes from configuration. Unset values fail soft as stated in FR-071 and FR-073 and never take an invented default. Only list default and maximum limits may carry engineering defaults.
- A-09. Audit and read-model retention is not defined. Nothing in `admin_*` is deleted by this spec (OD-03).
- A-10. Source events carry the Aggregate_Version in the payload (PL-000 design proposal), and the three event families of Donation, Reservation and Fulfillment are mapped by an adapter until their specs fix the shapes.
- A-11. Reads of the read model are eventually consistent with the owners, typically seconds but with no stated target (no SLO is set, OD-22). Correctness never depends on the read model.
- A-12. The runtime database for tests is the local PostGIS container. Supabase PostgreSQL validation under ADR-0001 is not required to complete PL-011.

### Open decisions for Product Owner

Each item names the assumption used meanwhile. None of these values is set in this document.

- OD-01. D9: accept the Impact_Service as host of the consolidated audit and admin read models, which widens its blueprint responsibility and needs change control, or choose Mode B. Assumption: A-01 and A-02. Blocks the module tasks.
- OD-02. Incident severity workflow, categories, escalation and response targets. Assumption: none is defined here. `severity` is mirrored only when the owner supplies it. PL-008 decides.
- OD-03. Retention and deletion of the Audit_Read_Model, Case_View and per-service audit, including user erasure requests. Assumption: nothing is deleted.
- OD-04. Administrator sub-roles (for example read-only auditor), two-person approval for suspension and force removal, and Platform_Admin bootstrap (PL-003 OD-07). Assumption: one role, no two-person rule.
- OD-05. Moderation reason-code catalog and who may lift Holds. Assumption: owner-defined, PL-004 FR-087 (Platform_Admin only).
- OD-06. Whether users may report a listing, organization or incident to the administrators, and the intake channel. Assumption: no.
- OD-07. Whether administrators may assign, claim or annotate cases, and which service owns that data. Assumption: no assignment and no notes in Phase 1.
- OD-08. Dashboard metric definitions, age-bucket boundaries and staleness threshold. Assumption: from configuration, unset means no buckets and no stale notice.
- OD-09. Whether administrators can look up a user by email or phone through Supabase Auth, and under what audit design. Assumption: no.
- OD-10. Acceptance of the change requests CR-ORG-1 to CR-ORG-3, CR-DON-1, CR-RES-1, CR-FUL-1, CR-MAT-1, CR-ALL-1, CR-GW-1, CR-IMP-1, CR-CON-1 and CR-FE-1, and of the new events, scopes and stable error codes of this spec.
- OD-11. Gateway prefixes `/api/v1/admin` and `/api/v1/audit`, and rate-limit values for audit search and Backfill.
- OD-12. Whether organization admins may search an audit view limited to their own organization across services. Assumption: no, per-service views only (PL-003 OD-16).
- OD-13. Audit export (CSV or other). Assumption: none.
- OD-14. Bulk administrative actions. Assumption: none.
- OD-15. Whether a Platform_Admin may remove the last Admin_Role member of an Organization. Assumption: no, `LAST_ADMIN_PROTECTED` applies to every actor.
- OD-16. Runtime editing of non-versioned policy values and any policy store. Assumption: none.
- OD-17. Administrator-initiated messages to organizations. Assumption: none.
- OD-18. Admin Console on Capacitor mobile. Assumption: web and Electron only.
- OD-19. Approval of any new frontend dependency for tables or charts. Assumption: use existing PL-001 components only.
- OD-20. Audit completeness guarantee: tolerated gap, reconciliation interval and who is alerted. Assumption: at-least-once delivery plus manual Backfill, no automatic reconciliation.
- OD-21. Which service sets the lifecycle state `Disputed` on a donation and under what rule. Assumption: Fulfillment, through its incident and discrepancy flows, as part of PL-008.
- OD-22. SLOs for the admin read model. None is set.
- OD-23. Live updates (push) for admin views. Assumption: manual refresh and polling.
- OD-24. Admin Console locales beyond the PL-001 baseline.
- OD-25. Whether the Platform_Admin can see an organization's public storefront address designation. Assumption: only what the public profile shows.

### Acceptance criteria

- AC-001. WHEN a caller who is not an active Platform_Admin calls any route of the route inventory, THE Admin_Read_Model_Module SHALL respond 403 `FORBIDDEN` and write a `DENIED` Audit_Event (FR-002).
- AC-002. WHEN a Platform_Admin's role is removed, THE next request SHALL respond 403 without waiting for a token refresh (FR-003).
- AC-003. WHEN the Organization_Service is unavailable, THE Admin_Read_Model_Module SHALL respond 503 `UPSTREAM_UNAVAILABLE` and serve no data (FR-008).
- AC-004. WHEN any Owner_Action is executed from the Admin_Console, THE audit actor recorded by the Owning_Service SHALL equal the token `sub` of the Platform_Admin, whatever the request body contains (FR-006, SEC-010).
- AC-005. WHEN the same `AuditEventRecorded` message is delivered many times and in any order with others, THE Audit_Read_Model SHALL hold one row per Source_Audit_Reference (FR-051, EVT-003).
- AC-006. WHEN an `AuditEventRecorded` payload contains any forbidden field name or private value pattern, THE Admin_Read_Model_Module SHALL store nothing from it, dead-letter it and increment the counter (FR-052, PRV-002).
- AC-007. WHEN the runtime role attempts UPDATE or DELETE on `admin_audit_event`, THE database SHALL reject it, and WHEN it attempts DDL or reads another schema, THE database SHALL reject it (FR-057, SEC-004).
- AC-008. WHEN a Platform_Admin searches audit with any combination of filters, THE results SHALL all satisfy every filter, SHALL include every stored row that does, and the concatenation of all pages SHALL equal the ordered full result with no duplicate and no gap (FR-054).
- AC-009. WHEN an audit search runs, THE module SHALL write an `AUDIT_SEARCHED` Audit_Event with filter names and the result count (FR-056).
- AC-010. WHEN Backfill is run twice for the same source and window, THE second run SHALL insert zero rows (FR-058, NFR-006).
- AC-011. WHEN Source_Events for one Case_Key arrive in any order with duplicates, THE Case_View SHALL equal the state produced by the highest Aggregate_Version, and no remapped status SHALL exist (FR-041 to FR-043).
- AC-012. WHEN the Admin_Console opens a case, THE console SHALL show the live owner status and the "read model behind" notice if they differ (FR-045).
- AC-013. WHEN an incident, discrepancy or appeal is resolved, THE request SHALL go to the Owning_Service route, and THE Case_View SHALL change only after the owner's event is consumed (FR-046).
- AC-014. WHEN a Platform_Admin confirms a suspension, THE Admin_Console SHALL send one request with one Idempotency_Key, and a retry of the same pending action SHALL reuse that key (FR-012, FR-062).
- AC-015. WHEN the Admin_Console is inspected across all screens and tests, THE inspection SHALL find no control and no network call that returns a Private_Location, pickup detail, route detail, OTP or private contact outside the `VERIFICATION_REVIEW` flow (FR-033, PRV-004).
- AC-016. WHEN any response, event, log line or stored row of the Admin_Read_Model_Module is inspected after any test, THE inspection SHALL find no phone number, email address, street address, exact coordinate, Invitation_Code, signed URL, decision reason or free-text note (PRV-001, NFR-004).
- AC-017. WHEN the Admin_Dashboard is requested, THE counts in each grouping SHALL sum to the number of matching Case_View rows, and every response SHALL contain Freshness for every source (FR-070, FR-073).
- AC-018. WHEN the age-bucket configuration or staleness threshold is unset, THE response SHALL state `configured: false` and SHALL contain no invented value (FR-071, FR-073).
- AC-019. WHEN the Policy_Registry is displayed, THE registry SHALL contain no policy value, and every owner that returns `POLICY_NOT_CONFIGURED` SHALL show as not configured (FR-080 to FR-084).
- AC-020. WHEN the Restriction_View is queried after any sequence of restrict and lift events, THE active rows SHALL be exactly those whose highest-version event is a restriction (FR-090).
- AC-021. WHEN any `/api/v1/audit` or `/api/v1/admin` response is received, THE response SHALL carry `Cache-Control: no-store` and THE service worker SHALL not cache it (SEC-006, SEC-007).
- AC-022. WHEN every route of `openapi.yaml` is exercised in contract tests, THE responses SHALL validate against the OpenAPI schemas, and every consumed and emitted event SHALL validate against its JSON Schema (API-005, EVT-004).
- AC-023. WHEN the Gateway has no policy entry for `/api/v1/audit` or `/api/v1/admin`, THE Gateway SHALL deny them by default (API-007).
- AC-024. WHEN a correlation ID is set on an `AuditEventRecorded` message header, THE consumer's logs SHALL contain it, and any event the module emits SHALL carry it (EVT-005).
- AC-025. WHEN an owner route needed by a screen is not yet delivered, THE Admin_Console SHALL hide the control, show `FEATURE_NOT_AVAILABLE` and send no request (FR-024, FS-014).
- AC-026. WHEN PL-011 implementation completes, THE repository and its automated tests SHALL have provisioned no cloud resource, SHALL contain no real secret, SHALL contain no impersonation code path and SHALL contain no PL-015 artifact (`tech.md`, `security.md`).
