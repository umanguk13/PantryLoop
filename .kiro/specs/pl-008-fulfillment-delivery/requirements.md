# Requirements Document

## Introduction

PL-008 delivers the Fulfillment Service domain. It turns an accepted reservation into a physical hand-off and a verified result: NGO self-collection and delivery-partner fulfillment, delivery task creation, admin-assisted operator assignment (and self-assignment by delivery administrators where this spec defines it), reassignment, pickup and drop-off workflows, donor handover confirmation, OTP verification, recipient receipt, evidence capture, quantity reconciliation with reasons, incidents, failed pickup and failed delivery, tracking and history, and the `LocationAccessGrant` that is the only way an exact address leaves its owner. It builds on the `apps/services/fulfillment-service` skeleton from PL-000 (health, readiness, metrics, correlation, error envelope, baseline `outbox`, `inbox` and `audit_event` tables, and an empty `src/modules/fulfillment/{domain,application,infrastructure,presentation}` layout).

Fulfillment owns fulfillment mode execution, tasks, assignment, OTP and evidence, location access grants, handover, receipt, reconciliation, incidents and verified completion. It is the only service that emits `DonationCompleted`, and it emits it only after recipient receipt. It never owns reservation status (Reservation Service), donation listing status or exact pickup location (Donation Service), organization or membership data or the NGO private address (Organization Service), or impact figures (Impact Service).

Status: Safe-path implementation authorized by the Product Owner on 2026-12-02, including the proposed contract additions. This does not resolve the remaining policy decisions or accept ADR-0002. Items that need a Product Owner decision proceed on a documented assumption (section "Assumptions") and are listed in "Open decisions for Product Owner". This document invents no value that `business-rules.md` lists under "Not decided yet". OTP format, expiry and retry values, grant expiry, evidence rules, incident severity workflow, timeouts, reminders, cancellation windows, signed-URL expiry, retention and the material-discrepancy threshold are all unset. Every behavior that depends on one fails closed with `POLICY_NOT_CONFIGURED` (or, for the evidence gate, is disabled, see FR-072) until the Product Owner supplies the value.

Depends on `.kiro/specs/pl-000-foundation`, `.kiro/specs/pl-002-api-gateway-auth-authorization`, `.kiro/specs/pl-003-organization-membership-verification`, `.kiro/specs/pl-004-donation-management`, `.kiro/specs/pl-007-reservation-management`, and ADR-0002 (address disclosure), ADR-0003, ADR-0006 and ADR-0007 (all Proposed). ADR-0002 must be Accepted before any disclosure task is implemented against real owner routes. Until then the owner-side clients use contract doubles.

ID namespaces in this document are local to PL-008: `FR` functional, `NFR` non-functional, `SEC` security, `PRV` privacy, `DO` data ownership, `API` API, `EVT` event, `FS` failure scenario, `A` assumption, `OD` open decision, `AC` acceptance criterion. IDs are stable and never renumbered or reused.

## Glossary

- **Fulfillment_Service**: The Node.js/Express/TypeScript service at `apps/services/fulfillment-service`, owning PostgreSQL schema `fulfillment`, runtime role `fulfillment_rt` and migration role `fulfillment_mig`.
- **Gateway**: The `apps/api-gateway` application. It authenticates, routes and rate-limits, and holds no domain data. It routes `GET /api/v1/reservations/{id}/pickup-details` and `GET /api/v1/delivery-tasks/{id}/route-details` to Fulfillment_Service (ADR-0002).
- **Reservation_Service**: Owns reservation status, donor approval and the `PickupDetailsAuthorized` event. Fulfillment consumes its events and calls its internal snapshot on disclosure.
- **Donation_Service**: Owns the donation, its quantity and the exact pickup location. Fulfillment calls its internal snapshot and private-location read.
- **Organization_Service**: Owns organizations, memberships and the NGO private address. Fulfillment calls its internal membership check and private-location read.
- **Fulfillment**: The aggregate owned by this service. One per Reservation. Carries the Fulfillment_Mode, Fulfillment_Status, the Quantity_Ledger, a Hold flag and a version.
- **Fulfillment_Mode**: Exactly one of `NGO_SELF_PICKUP` or `DELIVERY_PARTNER`, taken from the accepted Reservation and immutable here.
- **Fulfillment_Status**: One of `CREATED`, `COLLECTOR_DESIGNATED`, `TASK_OPEN`, `TASK_ASSIGNED`, `OPERATOR_ACCEPTED`, `PICKUP_CONFIRMED`, `HANDED_OVER`, `PICKED_UP`, `DELIVERED`, `RECEIPT_CONFIRMED`, `COMPLETED`, `CANCELLED`, `FAILED_PICKUP`, `FAILED_DELIVERY`. Exactly one is current, held with a version for optimistic concurrency. Defined in "Lifecycle".
- **Hold**: A flag on a Fulfillment, set while at least one Incident is open or after a donation-paused event. A Hold blocks every forward transition, completion and every disclosure.
- **Delivery_Task**: The unit of delivery work for a `DELIVERY_PARTNER` Fulfillment. It carries the current Assignment and the Assignment history.
- **Assignment**: The link between a Delivery_Task, a DELIVERY_PARTNER Organization and one DELIVERY_OPERATOR user, with an assignment mode (`ADMIN_ASSIGNED` or `SELF_ASSIGNED`), start time and end reason. At most one Assignment per Delivery_Task is current.
- **Collector**: The NGO member designated by an NGO admin or staff member to collect in `NGO_SELF_PICKUP`.
- **Recipient_Organization**: The NGO that reserved the donation. Only its ACTIVE members may confirm receipt.
- **Handover**: The donor-side confirmation that custody of the food left the donor, with a declared handed-over quantity.
- **Partner_Pickup**: The operator-side confirmation that the delivery operator took custody, with a declared partner-collected quantity.
- **Drop_Off**: The operator-side confirmation that the food was delivered to the recipient, with a declared delivered quantity.
- **Receipt**: The Recipient_Organization's confirmation that it received the food, with a declared received quantity. Receipt is separate from Handover and Drop_Off.
- **Quantity_Ledger**: The separate quantities tracked per Fulfillment: `reservedQuantity` (from the Donation snapshot), `handedOverQuantity`, `partnerCollectedQuantity`, `deliveredQuantity`, `recipientReceivedQuantity` and `verifiedCompletedQuantity`. Listed quantity belongs to Donation_Service. All share one unit.
- **Reconciliation_Reason**: Free-text reason (Unicode) required whenever a declared quantity differs from the quantity declared at the previous custody step or from the reserved quantity.
- **OTP**: A one-time code issued for a custody step. Purposes: `PICKUP` and `DROPOFF`. Stored only as an HMAC hash with a server-side secret. OTP is a custody and identity confirmation. It is not proof of food safety.
- **LocationAccessGrant**: Fulfillment-owned, purpose-bound permission for one authorized user of one Recipient_Organization or Delivery_Partner to read one exact address for one reservation or task, with grant time, expiry, revocation time and a Consent_Record reference (ADR-0002).
- **Grant_Purpose**: One of `SELF_PICKUP_ADDRESS`, `DELIVERY_PICKUP_ADDRESS`, `DELIVERY_DROPOFF_ADDRESS`.
- **Consent_Record**: Append-only record of user, purpose, policy version, timestamp and the reservation or task it applies to. Every grant references exactly one.
- **Disclosure**: A response that carries an exact address, served only by `pickup-details` and `route-details`.
- **Evidence_Item**: A photo captured for a custody step. Stored in a private Supabase Storage bucket after validation and metadata stripping.
- **Pickup_Authorization**: A Fulfillment-owned row keyed by reservation, recorded from `PickupDetailsAuthorized` (policy version and event time). It proves donor approval for self-collection and holds no address.
- **Signed_URL**: A short-lived URL issued by the Fulfillment_Service for a private Storage object.
- **Quantity_Adjustment**: An append-only record of an audited correction of `verifiedCompletedQuantity`, with before value, after value, actor and reason.
- **Incident**: A recorded problem on a Fulfillment, with a type, an open or resolved state, a reason and actors.
- **Status_History**: Append-only record of Fulfillment_Status transitions with actor, reason and timestamp.
- **Tracking_View**: The read model of milestones reached, timestamps and current stage. It carries no address and no live location.
- **Idempotency_Key**: A client-supplied `Idempotency-Key` header value that makes a retried write safe.
- **Outbox / Inbox**: The transactional event table, and the table that records a consumed event per consumer so a replay has no second effect.
- **Internal_API**: Routes under `/internal/v1`, reachable only on the private network with Service_Tokens.
- **Service_Token**: A short-lived signed token with caller, audience and scopes, verified through `ServiceIdentityVerifier`.
- **Safe_Error_Envelope**: The `{ error: { code, message, correlationId, details? } }` response with a stable code.
- **Platform_Admin, Donor_Admin, Donor_Staff, NGO_Admin, NGO_Staff, Delivery_Admin, Delivery_Operator**: The roles `PLATFORM_ADMIN`, `DONOR_ADMIN`, `DONOR_STAFF`, `NGO_ADMIN`, `NGO_STAFF`, `DELIVERY_ADMIN`, `DELIVERY_OPERATOR` of `product.md`.

## Requirements

### Objective

Provide a Fulfillment Service that executes either fulfillment mode from an accepted reservation to a recipient-verified completion, discloses an exact address only through a valid, revalidated, audited LocationAccessGrant, keeps handover and receipt as separate confirmations, keeps every quantity stage separate, and emits `DonationCompleted` exactly once and only after recipient receipt.

### Business context

The blueprint's core workflow ends in "recipient receipt -> verified completion -> impact". Delivery by a partner is a means of transport, not proof of receipt. Only the recipient-confirmed quantity counts as primary impact (`business-rules.md`). Exact addresses are the most sensitive data in the platform: the blueprint requires them released only through purpose-bound, expiring, revocable grants with consent records, revalidated on every request, and ended at once by reassignment, cancellation or completion (`security.md`, ADR-0002). This spec implements the second half of the chain that PL-007 starts.

### Scope

In PL-008:

- Creating a Fulfillment from `ReservationAccepted`, recording donor authorization from `PickupDetailsAuthorized`, and reacting to `ReservationCancelled`, `ReservationExpired`, `OrganizationSuspended`, `MembershipChanged`, `DonationPaused` and `DonationCancelled`.
- NGO self-collection: collector designation, pickup OTP, pickup confirmation, donor handover, recipient receipt.
- Delivery partner fulfillment: Delivery_Task creation, admin-assisted assignment, delivery-admin self-assignment (policy-gated), operator accept and decline, reassignment, Partner_Pickup, Drop_Off with OTP, recipient receipt.
- OTP issue and verification with hashing, attempt counting and expiry from policy.
- Evidence capture with server-side validation and metadata stripping.
- Quantity Ledger, reconciliation with reasons, discrepancy events, audited corrections.
- Incidents, hold, failed pickup and failed delivery.
- `LocationAccessGrant`, Consent_Record, the two disclosure routes, revocation and audit.
- Verified completion and the single `DonationCompleted` emitter.
- Tracking_View, Status_History, list and read endpoints, internal snapshot route.
- Events, OpenAPI, Prisma schema and migration, bootstrap SQL review, and the tests that `testing.md` makes mandatory (concurrency, contract, privacy, impact acceptance, messaging, lifecycle, database, AI-independence).

### Out of scope

- Reservation status, donor approval and its consent record (PL-007). Fulfillment only consumes the result.
- Donation lifecycle, quantity truth and exact pickup location storage (PL-004). Organization data and the NGO private address (PL-003). Fulfillment only calls their internal routes.
- Impact calculation, dashboards and the consolidated audit read model (Impact, D9). Fulfillment emits the events they consume.
- Notification content and channels (notification scope is undecided).
- Live GPS tracking, route optimization, masked calling, proof-of-delivery signatures, payments, partner payouts (P1 or out of Phase 1, `product.md`).
- Food-safety certification, AI detection of expiry, temperature or contamination, autonomous dispatch (out of Phase 1). The AI service is not called by Fulfillment.
- Angular, Capacitor and Electron screens (PL-001 and later feature specs). Service worker rules for no-store responses are verified there.
- Any numeric OTP, grant, evidence, timeout, reminder, cancellation, retention or severity value, any OTP format, any food category or distance rule.
- Provisioning any cloud resource. Installing packages. Running migrations against a real environment. PL-015 (this spec creates or references no PL-015 artifact).

### Actors

- **NGO_Admin, NGO_Staff** (Recipient_Organization): designate the Collector, request OTPs, provide drop-off consent, confirm Receipt, open incidents, read their fulfillments. The designated Collector reads pickup details.
- **Donor_Admin, Donor_Staff**: verify pickup OTP, confirm Handover, give pickup consent for delivery, open incidents, read fulfillments of their donations.
- **Delivery_Admin**: claims open tasks (policy-gated), assigns and reassigns operators of the own organization, reads the own organization's tasks.
- **Delivery_Operator**: accepts or declines an assigned task, confirms Partner_Pickup and Drop_Off, reports failure, reads route details while assigned.
- **Platform_Admin**: assigns and reassigns, reopens failed pickups, resolves incidents, corrects verified quantity, reads everything. Acts under their own identity. Never impersonates.
- **Reservation_Service, Donation_Service, Organization_Service**: event producers and internal route owners.
- **Notification_Service, Impact_Service**: event consumers.

### Lifecycle

Fulfillment_Status transitions (state machine DESIGN IN SPEC, proposed here). "SELF" means `NGO_SELF_PICKUP`, "DELIV" means `DELIVERY_PARTNER`.

| From | To | Mode | Trigger |
|---|---|---|---|
| (none) | `CREATED` | SELF | `ReservationAccepted` consumed (FR-001) |
| (none) | `TASK_OPEN` | DELIV | `ReservationAccepted` consumed (FR-001, FR-020) |
| `CREATED` | `COLLECTOR_DESIGNATED` | SELF | NGO designates Collector (FR-010) |
| `COLLECTOR_DESIGNATED` | `COLLECTOR_DESIGNATED` | SELF | Collector replaced (FR-012), no status change, new version |
| `COLLECTOR_DESIGNATED` | `CREATED` | SELF | Collector removed from the organization or organization suspended (FR-007) |
| `TASK_OPEN` | `TASK_ASSIGNED` | DELIV | Assign or claim-and-assign (FR-021 to FR-023) |
| `TASK_ASSIGNED` | `OPERATOR_ACCEPTED` | DELIV | Operator accepts (FR-025) |
| `TASK_ASSIGNED`, `OPERATOR_ACCEPTED` | `TASK_OPEN` | DELIV | Operator declines or withdraws, operator removed, partner suspended, admin unassigns (FR-025, FR-026, FR-007) |
| `TASK_ASSIGNED`, `OPERATOR_ACCEPTED` | `TASK_ASSIGNED` | DELIV | Reassign to another operator (FR-026) |
| `COLLECTOR_DESIGNATED`, `OPERATOR_ACCEPTED` | `PICKUP_CONFIRMED` | SELF, DELIV | Donor verifies PICKUP OTP (FR-050) |
| `PICKUP_CONFIRMED` | `HANDED_OVER` | SELF, DELIV | Donor confirms Handover with quantity (FR-051) |
| `HANDED_OVER` | `PICKED_UP` | DELIV | Operator confirms Partner_Pickup (FR-052) |
| `PICKED_UP` | `DELIVERED` | DELIV | Operator confirms Drop_Off with DROPOFF OTP (FR-053) |
| `HANDED_OVER` | `RECEIPT_CONFIRMED` | SELF | Recipient confirms Receipt (FR-054) |
| `DELIVERED` | `RECEIPT_CONFIRMED` | DELIV | Recipient confirms Receipt (FR-054) |
| `RECEIPT_CONFIRMED` | `COMPLETED` | SELF, DELIV | No Hold and reconciliation satisfied (FR-060, FR-061) |
| `CREATED`, `COLLECTOR_DESIGNATED`, `TASK_OPEN`, `TASK_ASSIGNED`, `OPERATOR_ACCEPTED`, `PICKUP_CONFIRMED` | `CANCELLED` | SELF, DELIV | `ReservationCancelled`/`ReservationExpired` or `DonationCancelled` consumed before custody left the donor (FR-005) |
| Any mode-valid status except `COMPLETED` and `CANCELLED` | `CANCELLED` | SELF, DELIV | Platform_Admin resolves an open Incident with outcome `TERMINATE` (FR-082); this also handles an incident opened before custody or at a failed/held receipt stage |
| `CREATED`, `COLLECTOR_DESIGNATED`, `TASK_OPEN`, `TASK_ASSIGNED`, `OPERATOR_ACCEPTED`, `PICKUP_CONFIRMED` | `FAILED_PICKUP` | SELF, DELIV | Failed pickup reported with reason (FR-081) |
| `PICKED_UP` | `FAILED_DELIVERY` | DELIV | Failed delivery reported with reason (FR-081) |
| `FAILED_PICKUP` | `TASK_OPEN` | DELIV | Platform_Admin reopens (FR-084) |

`COMPLETED`, `CANCELLED`, `FAILED_DELIVERY` are terminal for custody operations. `FAILED_PICKUP` is terminal for SELF and reopenable for DELIV. The explicit Platform_Admin incident-termination transition is the only exception for failed stages; completed impact cannot be cancelled by incident resolution. Resolving another incident of an already cancelled fulfillment does not append another cancellation transition. Every other pair is rejected with `INVALID_STATE_TRANSITION`. Hold is orthogonal to the status. Receipt is the only way into `RECEIPT_CONFIRMED`, and `RECEIPT_CONFIRMED` is the only way into `COMPLETED`.

### Functional requirements

#### Creation and consumed events

- FR-001. WHEN the Fulfillment_Service consumes `ReservationAccepted`, THE Fulfillment_Service SHALL fetch the Donation snapshot, create exactly one Fulfillment for that reservation (status `CREATED` for `NGO_SELF_PICKUP`, `TASK_OPEN` with one Delivery_Task for `DELIVERY_PARTNER`), record `reservedQuantity` and unit from the snapshot, write Status_History and an Audit_Event, and emit no private data.
- FR-002. THE Fulfillment_Service SHALL enforce at most one Fulfillment per reservation through a unique constraint on the reservation identifier, so a replayed or racing `ReservationAccepted` creates no second Fulfillment.
- FR-003. IF the Donation snapshot call fails while processing `ReservationAccepted`, THEN THE Fulfillment_Service SHALL create nothing, record nothing in the Inbox, and let the bounded retry and dead-letter policy of ADR-0007 apply.
- FR-004. WHEN the Fulfillment_Service consumes `PickupDetailsAuthorized`, THE Fulfillment_Service SHALL store a Pickup_Authorization row keyed by reservation (policy version and event time, no address), independent of the arrival order relative to `ReservationAccepted`.
- FR-005. WHEN the Fulfillment_Service consumes `ReservationCancelled` or `ReservationExpired` for a Fulfillment in a status before `HANDED_OVER`, THE Fulfillment_Service SHALL set it to `CANCELLED`, end any Assignment, revoke every grant, invalidate every outstanding OTP and emit `PickupDetailsRevoked`, all in one transaction.
- FR-006. WHEN the Fulfillment_Service consumes `ReservationCancelled`, `ReservationExpired` or `DonationCancelled` for a Fulfillment in `HANDED_OVER`, `PICKED_UP`, `DELIVERED` or `RECEIPT_CONFIRMED`, THE Fulfillment_Service SHALL set the Hold, open an Incident of type `UPSTREAM_CANCELLED_AFTER_CUSTODY`, revoke every grant, and leave the status unchanged for Platform_Admin to resolve.
- FR-007. WHEN the Fulfillment_Service consumes `OrganizationSuspended` or a `MembershipChanged` that removes a member, THE Fulfillment_Service SHALL revoke the grants held by the affected users or organization at once, end the Assignment of an affected operator or Delivery_Partner or the designation of an affected Collector, move a delivery Fulfillment in `TASK_ASSIGNED` or `OPERATOR_ACCEPTED` back to `TASK_OPEN` and a self-pickup Fulfillment in `COLLECTOR_DESIGNATED` back to `CREATED`, and, for a status from `PICKUP_CONFIRMED` onward, set the Hold and open an Incident of type `OPERATOR_UNAVAILABLE`.
- FR-008. WHEN the Fulfillment_Service consumes `DonationPaused`, THE Fulfillment_Service SHALL set the Hold on every non-terminal Fulfillment of that donation (a food-safety concern puts the fulfillment on hold, `business-rules.md`).
- FR-009. THE Fulfillment_Service SHALL record every consumed `eventId` in the Inbox in the same transaction as the effect, apply no second effect for a replay, and discard an event whose aggregate version is not newer than the last applied version for that source aggregate.

#### NGO self-collection

- FR-010. WHEN an `NGO_Admin` or `NGO_Staff` with an ACTIVE Membership in the Recipient_Organization designates an ACTIVE member of that organization as Collector for a `CREATED` Fulfillment, THE Fulfillment_Service SHALL record the Collector, set the status to `COLLECTOR_DESIGNATED`, create the `SELF_PICKUP_ADDRESS` LocationAccessGrant (FR-091) and write Status_History and an Audit_Event.
- FR-011. IF the Pickup_Authorization for the reservation does not exist, THEN THE Fulfillment_Service SHALL reject the designation with `FORBIDDEN` and the reason code `PICKUP_NOT_AUTHORIZED` (donor approval is required by default for self-collection, `business-rules.md`).
- FR-012. WHEN the Collector is replaced while the status is `COLLECTOR_DESIGNATED`, THE Fulfillment_Service SHALL revoke the previous Collector's grant and outstanding OTPs, create a new grant and Consent_Record for the new Collector, and record the change in one transaction.
- FR-013. IF the designated user is not an ACTIVE member of the Recipient_Organization according to a live Organization_Service membership check, THEN THE Fulfillment_Service SHALL reject the designation with `FORBIDDEN`.

#### Delivery task and assignment

- FR-020. WHEN a `DELIVERY_PARTNER` Fulfillment is created, THE Fulfillment_Service SHALL create one Delivery_Task in status `TASK_OPEN` visible to Platform_Admin and to Delivery_Admin members of VERIFIED Delivery_Partner organizations through a view that carries only public-safe fields (food summary, quantity, unit, approximate localities, collection deadline) and no exact address.
- FR-021. WHEN a Platform_Admin assigns a `TASK_OPEN` Delivery_Task to an ACTIVE Delivery_Operator of a VERIFIED Delivery_Partner organization, THE Fulfillment_Service SHALL create the Assignment with mode `ADMIN_ASSIGNED`, set the status to `TASK_ASSIGNED`, emit `DeliveryTaskAssigned` and write Audit_Event (admin-assisted assignment).
- FR-022. WHEN a Delivery_Admin assigns a Delivery_Operator of the Delivery_Admin's own organization to a task that is open and was claimed by that organization (FR-023), THE Fulfillment_Service SHALL create the Assignment and apply FR-021's effects.
- FR-023. WHERE the policy `deliverySelfAssignmentEnabled` is set to true, WHEN a Delivery_Admin of a VERIFIED Delivery_Partner organization claims a `TASK_OPEN` Delivery_Task, THE Fulfillment_Service SHALL bind the task to that organization with mode `SELF_ASSIGNED`, and the Delivery_Admin SHALL then assign an operator under FR-022. IF the policy is unset THEN THE Fulfillment_Service SHALL respond `POLICY_NOT_CONFIGURED`, and IF it is false THEN `FORBIDDEN`.
- FR-024. THE Fulfillment_Service SHALL enforce at most one current Assignment per Delivery_Task through a partial unique index, and WHEN two assign or claim requests race, THE Fulfillment_Service SHALL commit exactly one and reject the other with `ASSIGNMENT_CONFLICT`.
- FR-025. WHEN the assigned Delivery_Operator accepts a `TASK_ASSIGNED` task, THE Fulfillment_Service SHALL set `OPERATOR_ACCEPTED` and create the `DELIVERY_PICKUP_ADDRESS` grant (FR-091). WHEN the operator declines, THE Fulfillment_Service SHALL end the Assignment with reason `DECLINED`, set `TASK_OPEN` and emit `DeliveryTaskReassigned` without a new operator.
- FR-026. WHEN a Platform_Admin, or a Delivery_Admin of the assigned organization, reassigns a task in `TASK_ASSIGNED` or `OPERATOR_ACCEPTED`, THE Fulfillment_Service SHALL, in one transaction, end the current Assignment with the reason, revoke every grant and outstanding OTP of the previous operator, create the new Assignment, emit `DeliveryTaskReassigned` and `PickupDetailsRevoked`, and write Audit_Events.
- FR-027. THE Fulfillment_Service SHALL verify on every assignment, accept and operator action, through a live Organization_Service membership check, that the user holds an ACTIVE Membership with role `DELIVERY_OPERATOR` in a VERIFIED `DELIVERY_PARTNER` organization.
- FR-028. IF a reassignment is requested for a task in `PICKUP_CONFIRMED` or any later status, THEN THE Fulfillment_Service SHALL reject it with `INVALID_STATE_TRANSITION` (custody hand-off between operators is not modeled, OD-13).

#### Consent

- FR-030. WHEN a Donor_Admin or Donor_Staff of the donating organization records pickup consent for a `DELIVERY_PARTNER` Fulfillment, THE Fulfillment_Service SHALL write a Consent_Record of kind `DONOR_PICKUP_CONSENT` (user, purpose, policy version, timestamp, task). WHEN an NGO_Admin or NGO_Staff of the Recipient_Organization records drop-off consent, THE Fulfillment_Service SHALL write `NGO_DROPOFF_CONSENT`.
- FR-031. THE Fulfillment_Service SHALL create no LocationAccessGrant unless a Consent_Record for it exists, enforced by a non-null reference and a foreign key. For `SELF_PICKUP_ADDRESS` the Consent_Record has kind `DONOR_APPROVAL_REFERENCE` and references the Reservation-owned approval through the Pickup_Authorization (reservation identifier and policy version). It stores no copy of the approver's data.
- FR-032. IF the required consent for a grant is missing, THEN THE Fulfillment_Service SHALL create no grant, and operator acceptance SHALL remain valid but disclosure SHALL return `ACCESS_GRANT_INVALID`.

#### OTP

- FR-040. WHEN the Collector or the assigned operator requests a `PICKUP` OTP, or an ACTIVE member of the Recipient_Organization requests a `DROPOFF` OTP, THE Fulfillment_Service SHALL issue a code in the policy-defined format and lifetime, store only its HMAC hash with the server-side secret, return the plaintext once with `Cache-Control: no-store`, and write an Audit_Event that carries no code.
- FR-041. IF the OTP policy (format, lifetime, maximum attempts) is not configured, THEN THE Fulfillment_Service SHALL respond `POLICY_NOT_CONFIGURED`, issue nothing, and block every transition that requires an OTP. No transition skips the OTP.
- FR-042. WHEN a verifier submits a code, THE Fulfillment_Service SHALL compare it to the stored hash in constant time, increment the attempt counter atomically, and consume the OTP on success so a replay is rejected.
- FR-043. IF the attempt limit is reached, THEN THE Fulfillment_Service SHALL lock the OTP and respond `OTP_ATTEMPTS_EXCEEDED`. IF the OTP lifetime has elapsed, THEN THE Fulfillment_Service SHALL respond `OTP_EXPIRED`. IF the code is wrong or absent, THEN THE Fulfillment_Service SHALL respond `OTP_INVALID` without revealing which condition.
- FR-044. WHEN a new OTP of the same purpose is issued, a Collector or operator changes, or the Fulfillment is cancelled or completed, THE Fulfillment_Service SHALL invalidate every outstanding OTP of that purpose.
- FR-045. THE Fulfillment_Service SHALL keep the OTP plaintext and hash out of logs, events, audit metadata, notifications, URLs and error messages, and SHALL record OTP success as a custody confirmation only, never as a food-safety statement.

#### Pickup, handover, partner pickup, drop-off and receipt

- FR-050. WHEN a Donor_Admin or Donor_Staff of the donating organization submits a valid `PICKUP` OTP for a Fulfillment in `COLLECTOR_DESIGNATED` or `OPERATOR_ACCEPTED`, THE Fulfillment_Service SHALL set `PICKUP_CONFIRMED`, emit no custody event yet and write Status_History and an Audit_Event.
- FR-051. WHEN a Donor_Admin or Donor_Staff confirms Handover for a `PICKUP_CONFIRMED` Fulfillment with a handed-over quantity greater than zero and not greater than `reservedQuantity`, THE Fulfillment_Service SHALL set `HANDED_OVER`, record `handedOverQuantity`, revoke the pickup-address grant, emit `FulfillmentPickedUp` (custody kind `DONOR_HANDOVER`) and `PickupDetailsRevoked`.
- FR-052. WHEN the assigned operator confirms Partner_Pickup for a `HANDED_OVER` delivery Fulfillment with a quantity greater than zero and not greater than `handedOverQuantity`, THE Fulfillment_Service SHALL set `PICKED_UP`, record `partnerCollectedQuantity`, create the `DELIVERY_DROPOFF_ADDRESS` grant if `NGO_DROPOFF_CONSENT` exists, revoke the `DELIVERY_PICKUP_ADDRESS` grant and emit `FulfillmentPickedUp` (custody kind `PARTNER_PICKUP`).
- FR-053. WHEN the assigned operator confirms Drop_Off for a `PICKED_UP` Fulfillment with a valid `DROPOFF` OTP and a quantity greater than zero and not greater than `partnerCollectedQuantity`, THE Fulfillment_Service SHALL set `DELIVERED`, record `deliveredQuantity`, revoke the drop-off grant, end operator disclosure access, and emit `FulfillmentDelivered`. THE Fulfillment_Service SHALL NOT complete the donation at this step.
- FR-054. WHEN an NGO_Admin or NGO_Staff with an ACTIVE Membership in the Recipient_Organization confirms Receipt for a `HANDED_OVER` (SELF) or `DELIVERED` (DELIV) Fulfillment with a received quantity greater than zero and not greater than `reservedQuantity`, THE Fulfillment_Service SHALL set `RECEIPT_CONFIRMED`, record `recipientReceivedQuantity` and `verifiedCompletedQuantity` equal to it, and emit `RecipientReceiptConfirmed`.
- FR-055. IF a Handover, Partner_Pickup, Drop_Off or Receipt is submitted by a user who is not the party named for that step, THEN THE Fulfillment_Service SHALL respond `FORBIDDEN` (a donor cannot confirm Receipt, an operator cannot confirm Receipt, an NGO cannot confirm Handover, Platform_Admin confirms none of them).
- FR-056. WHEN the same confirmation is replayed with the same Idempotency_Key and payload, THE Fulfillment_Service SHALL return the original response and create no second state change, Outbox row, Audit_Event or Status_History row. IF the same step is submitted again with a different payload and a new key, THEN THE Fulfillment_Service SHALL respond `INVALID_STATE_TRANSITION`.
- FR-057. IF a quantity violates the bounds of FR-051 to FR-054, THEN THE Fulfillment_Service SHALL respond `VALIDATION_FAILED` with the stable reason code `QUANTITY_OUT_OF_RANGE` and change nothing.

#### Reconciliation

- FR-058. WHEN a declared quantity differs from the previous stage's declared quantity (`handedOver` against `reserved`, `partnerCollected` against `handedOver`, `delivered` against `partnerCollected`, `recipientReceived` against the last custody quantity), THE Fulfillment_Service SHALL require a non-empty Reconciliation_Reason. IF it is absent, THEN THE Fulfillment_Service SHALL respond `DISCREPANCY_REASON_REQUIRED` and change nothing. No tolerance is applied (OD-09).
- FR-059. WHEN a discrepancy is recorded, THE Fulfillment_Service SHALL store the reason in the Fulfillment schema, emit `QuantityDiscrepancyReported` with the quantities and no reason text, write an Audit_Event, and keep every ledger quantity separate.
- FR-059A. WHEN a Platform_Admin corrects `verifiedCompletedQuantity` with a reason, THE Fulfillment_Service SHALL record the correction as a new append-only Quantity_Adjustment with before and after values, actor and reason, write an Audit_Event and emit `VerifiedQuantityCorrected` (event name proposed, OD-14). The correction SHALL NOT delete or overwrite the original rows.

#### Completion

- FR-060. WHEN Receipt is confirmed and no Hold is set and every required Reconciliation_Reason exists, THE Fulfillment_Service SHALL, in the same transaction as the Receipt, set `COMPLETED` and write the `DonationCompleted` Outbox row exactly once.
- FR-061. WHEN a Hold clears through Incident resolution with outcome `RESUME` on a Fulfillment in `RECEIPT_CONFIRMED`, THE Fulfillment_Service SHALL complete it under FR-060.
- FR-062. THE Fulfillment_Service SHALL emit `DonationCompleted` only after a recorded Receipt, with `verifiedQuantity` equal to `verifiedCompletedQuantity`, a stable `completionId` equal to the Fulfillment identifier, and no other service SHALL emit it.
- FR-063. THE Fulfillment_Service SHALL enforce at most one `DonationCompleted` per Fulfillment through a unique constraint, so a replayed completion path emits nothing new.

#### Evidence

- FR-070. WHEN an authorized party of a Fulfillment uploads an Evidence_Item, THE Fulfillment_Service SHALL validate content type, size and magic bytes, strip EXIF and GPS metadata, store only the stripped file in a private bucket, retain no original, and record the item against a step and a content hash.
- FR-071. WHEN a party requests evidence, THE Fulfillment_Service SHALL return metadata and a short-lived Signed_URL with `Cache-Control: no-store`, only to the parties of that Fulfillment and Platform_Admin.
- FR-072. IF the evidence limits (maximum size, allowed content types, signed-URL lifetime) are not configured, THEN THE Fulfillment_Service SHALL reject evidence upload and evidence reads with `POLICY_NOT_CONFIGURED`. UNTIL the Product Owner defines evidence rules, no transition SHALL be gated on evidence (OD-06).
- FR-073. THE Fulfillment_Service SHALL NOT send evidence to the AI Intelligence Service and SHALL NOT derive any food-safety, expiry, temperature or quantity claim from it.

#### Incidents, failed pickup, failed delivery

- FR-080. WHEN a party of a Fulfillment opens an Incident with a type and a reason, THE Fulfillment_Service SHALL record it, set the Hold, emit `IncidentOpened` (type and identifiers only) and write an Audit_Event.
- FR-081. WHEN a donor member, a Collector or the assigned operator reports a failed pickup in a status before `HANDED_OVER`, or the assigned operator reports a failed delivery in `PICKED_UP`, with a reason, THE Fulfillment_Service SHALL set `FAILED_PICKUP` or `FAILED_DELIVERY`, end operator and collector access, revoke every grant, open an Incident of type `FAILED_PICKUP` or `FAILED_DELIVERY` and emit `IncidentOpened`.
- FR-082. WHEN a Platform_Admin resolves an Incident with an outcome `RESUME` or `TERMINATE` and a reason, THE Fulfillment_Service SHALL clear the Hold when no other Incident is open, set `CANCELLED` on `TERMINATE`, emit `IncidentResolved` and write an Audit_Event. No other role resolves an Incident. Severity is not modeled (OD-07).
- FR-083. WHERE the policy `materialDiscrepancyThreshold` is configured, WHEN a discrepancy exceeds it, THE Fulfillment_Service SHALL open an Incident of type `QUANTITY_DISCREPANCY`. IF it is unset, THEN THE Fulfillment_Service SHALL open none automatically, and any party may still open one manually.
- FR-084. WHEN a Platform_Admin reopens a `FAILED_PICKUP` delivery Fulfillment, THE Fulfillment_Service SHALL set `TASK_OPEN` with the previous Assignment already ended.
- FR-085. THE Fulfillment_Service SHALL apply no automatic penalty, exclusion or reputation change to any organization or user because of a failure, incident or discrepancy (`business-rules.md`).
- FR-086. THE Fulfillment_Service SHALL NOT change a Reservation or a Donation directly after a terminal failure. The effect on them is an open decision (OD-10), and until it is decided the service emits `IncidentOpened` only.

#### Location access grants and disclosure

- FR-090. THE Fulfillment_Service SHALL store each LocationAccessGrant with the reservation and task identifiers, Recipient_Organization or Delivery_Partner identifier, authorized user identifier, Grant_Purpose, granted-at, expires-at, revoked-at, revoked reason and Consent_Record identifier, and SHALL store no address, coordinate or contact data.
- FR-091. THE Fulfillment_Service SHALL create grants only at these points: `SELF_PICKUP_ADDRESS` on Collector designation (FR-010), `DELIVERY_PICKUP_ADDRESS` on operator acceptance (FR-025) when `DONOR_PICKUP_CONSENT` exists, `DELIVERY_DROPOFF_ADDRESS` on Partner_Pickup (FR-052) when `NGO_DROPOFF_CONSENT` exists.
- FR-092. THE Fulfillment_Service SHALL set `expiresAt` from the policy `locationGrantTtlSeconds`. IF the policy is unset, THEN THE Fulfillment_Service SHALL create no grant and respond `POLICY_NOT_CONFIGURED`.
- FR-093. WHEN `GET /api/v1/reservations/{id}/pickup-details` or `GET /api/v1/delivery-tasks/{id}/route-details` is requested, THE Fulfillment_Service SHALL revalidate on that request, from authoritative data and never from a cache: token, account status, live membership, role, organization status, Fulfillment and live Reservation status, Hold, operator assignment (for routes), designated Collector (for pickup details), and a grant that exists, is not revoked, has not expired and has a Consent_Record.
- FR-094. WHEN every check of FR-093 passes, THE Fulfillment_Service SHALL call the owner's `/internal/v1` private-location route with a Service_Token of scope `location:read-private` and the grant identifier as the opaque purpose reference, and SHALL return the result with `Cache-Control: no-store`.
- FR-095. THE Fulfillment_Service SHALL never log a Disclosure, place it in a URL, an event, a notification, an audit record, an error message, a cache or an idempotency record, or return it from any route other than the two Disclosure routes.
- FR-096. WHEN a Disclosure succeeds, THE Fulfillment_Service SHALL write an Audit_Event with actor, grant, purpose and outcome `DISCLOSED`. WHEN a request from a party of the Fulfillment is denied, THE Fulfillment_Service SHALL write an Audit_Event with outcome `DENIED` and the reason code. Neither carries an address.
- FR-097. WHEN a grant ends because of reassignment, operator or member removal, organization suspension, cancellation, failure, handover of custody, completion, Hold or expiry, THE Fulfillment_Service SHALL make the next Disclosure request fail, and the revocation SHALL be written in the same transaction as the cause. Because FR-093 reads the database on every request, no propagation delay exists.
- FR-098. IF the caller is not a party of the Fulfillment (not its Recipient_Organization, donor, assigned operator or Platform_Admin for status reads), THEN THE Fulfillment_Service SHALL respond `NOT_FOUND`. IF the caller is a party without a valid grant, THEN THE Fulfillment_Service SHALL respond `FORBIDDEN` with the single code `ACCESS_GRANT_INVALID`, without distinguishing absent, expired or revoked, and `FORBIDDEN` with `FULFILLMENT_ON_HOLD` while a Hold is set.
- FR-099. IF the owner service, Organization_Service or Reservation_Service is unavailable during a Disclosure, THEN THE Fulfillment_Service SHALL respond `UPSTREAM_UNAVAILABLE` and serve nothing from any cache.
- FR-100. THE Fulfillment_Service SHALL disclose to a Delivery_Operator only the address belonging to the stage that has a valid grant (pickup address from `OPERATOR_ACCEPTED`, drop-off address from `PICKED_UP`).
- FR-101. THE Fulfillment_Service SHALL disclose the self-pickup address only to the designated Collector, not to other members of the Recipient_Organization and not to its admins unless designated.
- FR-102. THE Fulfillment_Service SHALL rate-limit the two Disclosure routes through the Gateway `sensitive` class and its own limit, and SHALL count repeated denied attempts per user and grant for review (threshold OD-12).

#### Reads, tracking and history

- FR-110. WHEN a member of the Recipient_Organization, the donating organization or the assigned Delivery_Partner lists or reads Fulfillments, THE Fulfillment_Service SHALL return only those where their organization is a party, and a Delivery_Operator only the tasks assigned to them. WHEN a Platform_Admin reads, THE Fulfillment_Service SHALL return any.
- FR-111. THE Fulfillment_Service SHALL return Status_History ordered chronologically with actor, from-status, to-status, reason and timestamp, to callers authorized to read the Fulfillment.
- FR-112. THE Fulfillment_Service SHALL return a Tracking_View with milestones reached, timestamps, current stage, Hold flag and the Quantity_Ledger visible to the caller's side, and with no address and no live location.
- FR-113. THE Fulfillment_Service SHALL apply cursor pagination to every list endpoint using `docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md` section 18.
- FR-114. THE Fulfillment_Service SHALL expose an internal snapshot of a Fulfillment (status, mode, Quantity_Ledger, Hold, version, no private data) for projection rebuild.

### Non-functional requirements

- NFR-001. THE Fulfillment_Service SHALL compile under strict TypeScript with no `any` lacking a justified comment.
- NFR-002. THE Fulfillment_Service SHALL keep the status machine, the quantity and reconciliation rules, the grant validity rule, the OTP policy checks and the completion rule in the domain layer with no framework or ORM imports, covered by pure unit tests.
- NFR-003. THE Fulfillment_Service SHALL validate every external input with Zod at the boundary and return the Safe_Error_Envelope for every failure.
- NFR-004. THE Fulfillment_Service SHALL write structured JSON logs with the correlation ID and SHALL never log a token, an address, a phone number, an email, an OTP, an OTP hash, a signed URL or an evidence file.
- NFR-005. THE Fulfillment_Service SHALL store timestamps in UTC.
- NFR-006. THE Fulfillment_Service SHALL make every retry-prone write idempotent through an Idempotency_Key, a natural unique constraint, or the Inbox.
- NFR-007. THE Fulfillment_Service SHALL accept Unicode in free-text fields and return UTF-8.
- NFR-008. THE Fulfillment_Service SHALL re-validate the user token itself and not rely on the Gateway as the only check.
- NFR-009. THE Fulfillment_Service SHALL validate technical configuration (database, JWKS, issuer, audience, owner service URLs, OTP HMAC secret, storage settings) at startup and refuse to start when it is invalid. An unset policy value SHALL fail only the dependent endpoint with `POLICY_NOT_CONFIGURED`.
- NFR-010. THE Fulfillment_Service SHALL commit every state change, its Status_History row, its Audit_Event and its Outbox rows in one transaction.
- NFR-011. THE Fulfillment_Service SHALL run no background timer that changes a Fulfillment. Timeouts, reminders and automatic release are not decided, so none exist (no silent auto-release).

### Security requirements

- SEC-001. THE Fulfillment_Service SHALL authenticate every `/api/v1` request with the shared user-token middleware and authorize it on account status, Membership, role, organization status, resource ownership, assignment and purpose, using a live membership check on every sensitive action. Ownership comes from the authenticated context and never from a client-supplied organization identifier alone.
- SEC-002. THE Fulfillment_Service SHALL scope every Fulfillment-owned query by the caller's party relationship, with no repository method that fetches a row by identifier alone on a user-initiated path outside Platform_Admin (IDOR prevention).
- SEC-003. THE Fulfillment_Service SHALL authenticate every `/internal/v1` request with a Service_Token checked for audience and scope, and SHALL authenticate its own outbound calls with its own short-lived scoped Service_Token.
- SEC-004. THE Fulfillment_Service SHALL configure `fulfillment_rt` with DML on its own schema and no DDL, `fulfillment_mig` with DDL on its own schema only, and neither role with rights on another service schema.
- SEC-005. THE Fulfillment_Service SHALL grant `fulfillment_rt` only INSERT and SELECT on `audit_event`, `status_history`, `consent_record` and `quantity_adjustment`, so the database rejects update and delete.
- SEC-006. THE Fulfillment_Service SHALL store OTPs only as HMAC hashes with a server-side secret that never appears in code, logs or git.
- SEC-007. THE Fulfillment_Service SHALL accept evidence only through the validation of FR-070 and SHALL keep Storage buckets private with signed access only.
- SEC-008. THE Fulfillment_Service SHALL rate-limit OTP issuance, OTP verification, Disclosure and evidence upload routes.
- SEC-009. THE Fulfillment_Service SHALL perform no administrator impersonation. A Platform_Admin acts under their own identity and every admin action is audited.

### Privacy requirements

- PRV-001. THE Fulfillment_Service SHALL NOT store, log, return (outside the two Disclosure routes), or put in an event, notification, audit record or URL any exact pickup address, exact NGO address, private coordinate, contact person, phone number or email address.
- PRV-002. THE Fulfillment_Service SHALL keep Reconciliation_Reasons, Incident reasons and failure reasons visible only to the parties of the Fulfillment and Platform_Admin, and out of every event payload.
- PRV-003. THE Fulfillment_Service SHALL set `Cache-Control: no-store` on every Disclosure, every OTP issuance response, every evidence response and every response carrying a free-text reason.
- PRV-004. THE Fulfillment_Service SHALL give a Delivery_Partner view of an open task that carries only approximate locality, never the exact address, until a grant exists.

### Data ownership requirements

- DO-001. THE Fulfillment_Service SHALL own and be the only writer of schema `fulfillment`: fulfillments, delivery tasks, assignments, collector designations, pickup authorizations, consent records, location access grants, OTPs, custody confirmations, evidence metadata, quantity ledger and adjustments, incidents, status history, idempotency records, outbox, inbox and audit events.
- DO-002. THE Fulfillment_Service SHALL read only its own schema, through `fulfillment_rt` and `fulfillment_mig`, and reach other data only through their owners' internal APIs and events.
- DO-003. THE Fulfillment_Service SHALL NOT own reservation status, donation status or quantity truth, pickup location, organization or membership data, or impact figures.
- DO-004. THE Fulfillment_Service SHALL NOT persist a copy of any address beyond the lifetime of one Disclosure request (ADR-0002 option C).
- DO-005. THE Fulfillment_Service SHALL NOT import another service's code or ORM models and SHALL share only `libs/contracts` and `libs/backend/common`.

### API requirements

- API-001. THE Fulfillment_Service SHALL serve public routes under `/api/v1/fulfillments` and `/api/v1/delivery-tasks`, plus `GET /api/v1/reservations/{id}/pickup-details` routed by the Gateway (ADR-0002), documented in `apps/services/fulfillment-service/openapi.yaml`.
- API-002. THE Fulfillment_Service SHALL serve Internal_API routes under `/internal/v1`, documented under a distinct tag, never routed by the Gateway.
- API-003. THE Fulfillment_Service SHALL require `Idempotency-Key` on every state-changing `POST`.
- API-004. THE Fulfillment_Service SHALL return the Safe_Error_Envelope with UPPER_SNAKE_CASE stable codes and no stack trace.
- API-005. THE Fulfillment_Service SHALL validate runtime responses against the OpenAPI document in contract tests, and SHALL add no undocumented route.

**Public route inventory** (all authenticated; `{id}` is a Fulfillment or Delivery_Task identifier):

| Area | Method and path | Allowed actors |
|---|---|---|
| Read | `GET /api/v1/fulfillments`, `GET /api/v1/fulfillments/{id}`, `GET .../{id}/history`, `GET .../{id}/tracking` | Parties of the Fulfillment, Platform_Admin |
| Collector | `POST /api/v1/fulfillments/{id}/collector` | NGO_Admin, NGO_Staff |
| Consent | `POST /api/v1/fulfillments/{id}/consents` | Donor_Admin, Donor_Staff (pickup), NGO_Admin, NGO_Staff (drop-off) |
| OTP | `POST /api/v1/fulfillments/{id}/otp` | Collector, assigned operator (PICKUP), Recipient_Organization member (DROPOFF) |
| Pickup confirmation | `POST /api/v1/fulfillments/{id}/pickup-confirmation` | Donor_Admin, Donor_Staff |
| Handover | `POST /api/v1/fulfillments/{id}/handover` | Donor_Admin, Donor_Staff |
| Receipt | `POST /api/v1/fulfillments/{id}/receipt` | NGO_Admin, NGO_Staff |
| Correction | `POST /api/v1/fulfillments/{id}/quantity-correction` | Platform_Admin |
| Evidence | `POST /api/v1/fulfillments/{id}/evidence`, `GET .../{id}/evidence` | Parties, Platform_Admin |
| Incidents | `POST /api/v1/fulfillments/{id}/incidents`, `GET .../{id}/incidents`, `POST .../{id}/incidents/{incidentId}/resolve` | Parties (open, read), Platform_Admin (resolve) |
| Failure | `POST /api/v1/fulfillments/{id}/failure` | Donor member, Collector, assigned operator |
| Tasks | `GET /api/v1/delivery-tasks`, `GET /api/v1/delivery-tasks/{id}` | Platform_Admin, Delivery_Admin, assigned Delivery_Operator |
| Claim, assign, reassign | `POST /api/v1/delivery-tasks/{id}/claim`, `.../assign`, `.../reassign` | Delivery_Admin (claim, assign, reassign own), Platform_Admin (assign, reassign) |
| Operator steps | `POST /api/v1/delivery-tasks/{id}/accept`, `.../decline`, `.../pickup`, `.../deliver` | Assigned Delivery_Operator |
| Reopen | `POST /api/v1/delivery-tasks/{id}/reopen` | Platform_Admin |
| Disclosure | `GET /api/v1/reservations/{id}/pickup-details`, `GET /api/v1/delivery-tasks/{id}/route-details` | Collector, assigned operator |

**Internal route inventory** (`/internal/v1`; scope names are proposals):

| Method and path | Scope | Consumer |
|---|---|---|
| `GET /internal/v1/fulfillments/by-reservation/{reservationId}` | `fulfillment:read-snapshot` | Reservation, Impact |
| `GET /internal/v1/fulfillments/snapshots?cursor=&limit=` | `fulfillment:read-snapshot` | Impact (projection rebuild) |

### Event requirements

- EVT-001. THE Fulfillment_Service SHALL write every event to the Outbox in the same transaction as its state change, using the PL-000 envelope, and carry `correlationId` from the request or consumed event in the envelope and the AMQP header.
- EVT-002. THE Fulfillment_Service SHALL include the Fulfillment `aggregateVersion` in every payload.
- EVT-003. THE Fulfillment_Service SHALL publish only: `DeliveryTaskAssigned`, `DeliveryTaskReassigned`, `FulfillmentPickedUp`, `FulfillmentDelivered`, `RecipientReceiptConfirmed`, `DonationCompleted`, `QuantityDiscrepancyReported`, `IncidentOpened`, `IncidentResolved`, `PickupDetailsRevoked`, `AuditEventRecorded` (all in the PL-000 design), and the proposed additions `DeliveryTaskCreated` and `VerifiedQuantityCorrected` (OD-14).
- EVT-004. THE Fulfillment_Service SHALL consume `ReservationAccepted`, `PickupDetailsAuthorized`, `ReservationCancelled`, `ReservationExpired`, `OrganizationSuspended`, `MembershipChanged`, `DonationPaused`, `DonationCancelled`, recording each in the Inbox before applying any effect.
- EVT-005. THE Fulfillment_Service SHALL validate each outgoing payload against `libs/contracts/events/<EventType>.v1.schema.json` before the Outbox write.
- EVT-006. THE Fulfillment_Service SHALL keep addresses, contacts, OTP material, free-text reasons and signed URLs out of every payload, enforced by an allowlist payload builder and the private-data guard.
- EVT-007. THE Fulfillment_Service SHALL emit each event once for a retried request and SHALL route a poison message to the dead-letter queue.

### Failure scenarios

| ID | Scenario | Stable code | HTTP status |
|---|---|---|---|
| FS-001 | Missing, malformed or wrong-role token | `UNAUTHENTICATED` | 401 |
| FS-002 | Expired token | `TOKEN_EXPIRED` | 401 |
| FS-003 | Account disabled, organization not eligible, wrong party or role | `FORBIDDEN` | 403 |
| FS-004 | Fulfillment or task of another tenant, or absent | `NOT_FOUND` | 404 |
| FS-005 | Invalid body or query | `VALIDATION_FAILED` | 400 |
| FS-006 | Quantity out of range | `VALIDATION_FAILED` (`QUANTITY_OUT_OF_RANGE`) | 400 |
| FS-007 | Missing or reused Idempotency_Key | `IDEMPOTENCY_KEY_REQUIRED`, `IDEMPOTENCY_KEY_REUSED` | 400, 422 |
| FS-008 | Illegal transition, or lost transition race | `INVALID_STATE_TRANSITION` | 409 |
| FS-009 | Assignment or claim race lost | `ASSIGNMENT_CONFLICT` | 409 |
| FS-010 | Discrepancy without reason | `DISCREPANCY_REASON_REQUIRED` | 422 |
| FS-011 | OTP wrong, absent, expired, locked | `OTP_INVALID`, `OTP_EXPIRED`, `OTP_ATTEMPTS_EXCEEDED` | 422, 422, 429 |
| FS-012 | No valid grant for a party | `ACCESS_GRANT_INVALID` | 403 |
| FS-013 | Hold set | `FULFILLMENT_ON_HOLD` | 403 |
| FS-014 | Pickup not authorized by donor | `PICKUP_NOT_AUTHORIZED` | 403 |
| FS-015 | Policy value not configured | `POLICY_NOT_CONFIGURED` | 503 |
| FS-016 | Owner, Organization, Reservation or Donation service unavailable | `UPSTREAM_UNAVAILABLE` | 503 |
| FS-017 | Internal call with user token, wrong audience or scope | `FORBIDDEN` | 403 |
| FS-018 | RabbitMQ unavailable | Writes succeed, Outbox rows stay unpublished, `/ready` reports `degraded` | not applicable |
| FS-019 | Storage unavailable during evidence upload | `UPSTREAM_UNAVAILABLE` | 503 |
| FS-020 | Database unavailable | `UPSTREAM_UNAVAILABLE` | 503 |

### Dependencies

- PL-000: skeleton, `libs/backend/common`, `libs/contracts` (envelope, private-data guard), Docker Compose, baseline migration, `database/fulfillment/bootstrap.sql`.
- PL-002: user-token middleware, `JwtServiceIdentityVerifier`, route policy, rate-limit classes, and the Gateway route entries for the two Disclosure routes.
- PL-003 (delivered): `GET /internal/v1/organizations/{id}/memberships/{userId}`, `GET /internal/v1/organizations/{id}/private-location?purposeRef=` (blocked until ADR-0002 Accepted), `OrganizationSuspended`, `MembershipChanged`.
- PL-004 (Donation): `GET /internal/v1/donations/{id}/snapshot`, `GET /internal/v1/donations/{id}/private-location?purposeRef=` (blocked until ADR-0002 Accepted), `DonationPaused`, `DonationCancelled`. Not yet delivered, so doubles are used.
- PL-007 (Reservation): `ReservationAccepted`, `PickupDetailsAuthorized`, `ReservationCancelled`, `ReservationExpired`, and `GET /internal/v1/reservations/{donationId}/active` for live disclosure checks.
- ADR-0002, ADR-0003, ADR-0006, ADR-0007 (Proposed).

### Assumptions

- A-01. Handover and Receipt are separate confirmations by separate parties. Delivery confirmation alone never moves a donation to completion.
- A-02. OTP custody model: a `PICKUP` OTP is issued to the party taking custody (Collector or operator) and verified by the donor-side member. A `DROPOFF` OTP is issued to the Recipient_Organization and verified by the operator. Whether an OTP is required at all, who issues and who verifies, is open (OD-01). No step skips the OTP while that is open.
- A-03. For delivery, donor consent for the pickup address (`DONOR_PICKUP_CONSENT`) and NGO consent for the drop-off address (`NGO_DROPOFF_CONSENT`) are recorded in Fulfillment, because PL-007 emits `PickupDetailsAuthorized` only for self-collection and the testing rules require a Consent_Record for every grant. This is stricter than the blueprint default (OD-03).
- A-04. Grants are created at the latest sensible moment: pickup address at operator acceptance, drop-off address at Partner_Pickup. Earlier release would widen exposure (OD-04).
- A-05. Any difference in declared quantity needs a reason. No tolerance and no categories are invented (OD-09). Reasons are free text.
- A-06. Failure of pickup or delivery is recorded as fact. Effects on the Reservation, the Donation and any re-listing are not modeled (OD-10).
- A-07. Incident types are proposals: `FOOD_SAFETY_CONCERN`, `QUANTITY_DISCREPANCY`, `FAILED_PICKUP`, `FAILED_DELIVERY`, `OPERATOR_UNAVAILABLE`, `UPSTREAM_CANCELLED_AFTER_CUSTODY`, `OTHER`. Any open Incident sets the Hold. Only Platform_Admin resolves, with outcome `RESUME` or `TERMINATE`. Severity levels and role-based resolution are open (OD-07).
- A-08. The delivery partner's service-area suitability is not evaluated, because service-area and distance rules are not decided. A human admin judges suitability (OD-08).
- A-09. Evidence never gates a transition until the Product Owner defines evidence rules (OD-06). Upload and read are disabled until limits are configured.
- A-10. The Fulfillment_Service runs no scheduler. Expiry of a Reservation reaches it by event (NFR-011).
- A-11. Quantities use the Donation Service numeric type (`Decimal(12,3)`) and unit code, taken from the Donation snapshot. Fulfillment does not convert units.
- A-12. The Collector is one user at a time. Multiple simultaneous collectors are not modeled.
- A-13. The Gateway exact-path routes for the two Disclosure routes exist before the `/reservations` prefix route (PL-002).

### Open decisions for Product Owner

Each item names the assumption used meanwhile and its fail-closed behavior. None of these values is set in this document.

- OD-01. OTP: whether OTP is mandatory per step, its format, lifetime (`OTP_TTL_SECONDS`), attempt limit (`OTP_MAX_ATTEMPTS`), who issues and who verifies. Fail closed: `POLICY_NOT_CONFIGURED`, OTP-gated transitions blocked, no bypass.
- OD-02. Grant lifetime (`locationGrantTtlSeconds`) and operator access window. Fail closed: no grant, no Disclosure.
- OD-03. Consent model for delivery (A-03), including whether donor consent per task is acceptable, and consent policy version naming. Fail closed: no consent, no grant.
- OD-04. Timing of grant creation (A-04) and whether the NGO address needs selection when an NGO has several locations.
- OD-05. Delivery self-assignment (`deliverySelfAssignmentEnabled`). Fail closed: unset returns `POLICY_NOT_CONFIGURED`, so only Platform_Admin assignment works.
- OD-06. Evidence rules: which steps need evidence, count, content types, maximum size, signed-URL lifetime (`STORAGE_SIGNED_URL_TTL_SECONDS`), retention. Fail closed: evidence routes return `POLICY_NOT_CONFIGURED`; no transition is gated on evidence until defined (the one place where "fail closed" means "capability disabled").
- OD-07. Incident severity workflow, types, resolution roles and outcomes. Fail closed: any incident holds the Fulfillment, only Platform_Admin resolves.
- OD-08. Delivery partner service-area and distance suitability. Assumption: human judgement, no automatic check.
- OD-09. Material discrepancy threshold and reason categories. Fail closed: every difference needs a reason, no automatic incident.
- OD-10. Effect of FAILED_PICKUP, FAILED_DELIVERY and post-custody cancellation on Reservation and Donation (re-listing, no-show). Assumption: none, `IncidentOpened` only.
- OD-11. Timeouts and reminders (operator acceptance, pickup window, receipt window), cancellation windows, retention of OTP, evidence and incident data. Assumption: none exist, no timer runs.
- OD-12. Rate limits, lockout and anomaly alert thresholds for OTP and Disclosure routes. Assumption: Gateway `sensitive` class only.
- OD-13. Mid-route operator hand-off after `PICKUP_CONFIRMED`, and reopening a `FAILED_DELIVERY`. Assumption: not allowed.
- OD-14. Acceptance of the proposed events `DeliveryTaskCreated` and `VerifiedQuantityCorrected`, of an additive `consentRecordId` field on `PickupDetailsAuthorized`, of the scopes and of the stable codes of this spec as contract additions.
- OD-15. Whether the recipient may confirm Receipt when the operator never confirmed Drop_Off. Assumption: no (`INVALID_STATE_TRANSITION`).
- OD-16. Service-token scope and audience names. Assumption: `fulfillment:read-snapshot`, `donation:read-snapshot`, `location:read-private`, `organization:read-membership`, `reservation:read-snapshot`.

### Acceptance criteria

- AC-001. WHEN `ReservationAccepted` is consumed twice, THE Fulfillment_Service SHALL create exactly one Fulfillment (FR-001, FR-002, FR-009).
- AC-002. WHEN an NGO designates a Collector without a Pickup_Authorization, THE Fulfillment_Service SHALL respond 403 `PICKUP_NOT_AUTHORIZED` (FR-011).
- AC-003. WHEN a Platform_Admin and a Delivery_Admin assign the same task concurrently, exactly one SHALL succeed and the other SHALL receive 409 `ASSIGNMENT_CONFLICT` (FR-024).
- AC-004. WHEN a task is reassigned, THE previous operator's next `route-details` request SHALL fail and their OTPs SHALL be invalid (FR-026, FR-097).
- AC-005. WHEN an OTP is issued, THE database SHALL hold only its HMAC hash and no log, event or audit row SHALL contain the code (FR-040, FR-045).
- AC-006. WHEN OTP attempts reach the limit, THE Fulfillment_Service SHALL lock the OTP and return `OTP_ATTEMPTS_EXCEEDED`, and a correct code afterward SHALL still fail (FR-043).
- AC-007. WHEN the OTP policy is unset, THE Fulfillment_Service SHALL respond 503 `POLICY_NOT_CONFIGURED` and no OTP-gated transition SHALL occur (FR-041).
- AC-008. WHEN Drop_Off is confirmed, THE Fulfillment_Service SHALL set `DELIVERED` and SHALL emit no `DonationCompleted` (FR-053, A-01).
- AC-009. WHEN Receipt is confirmed with no Hold and no missing reason, THE Fulfillment_Service SHALL complete the Fulfillment and emit `DonationCompleted` exactly once, with `verifiedQuantity` equal to the received quantity (FR-054, FR-060, FR-062).
- AC-010. WHEN the received quantity differs from the previous stage and no reason is given, THE Fulfillment_Service SHALL respond 422 `DISCREPANCY_REASON_REQUIRED` and change nothing (FR-058).
- AC-011. WHEN a discrepancy with reason is recorded, THE Fulfillment_Service SHALL set `verifiedCompletedQuantity` to the recipient-confirmed amount, emit `QuantityDiscrepancyReported` and write an Audit_Event (FR-054, FR-059).
- AC-012. WHEN listed, reserved, handed-over, partner-collected, delivered, recipient-received and verified-completed quantities are read, THE Fulfillment_Service SHALL return them as separate fields (FR-112, Quantity_Ledger).
- AC-013. WHEN the same receipt, completion or consumed event is replayed, THE Fulfillment_Service SHALL create no second state change and no second `DonationCompleted` (FR-056, FR-063).
- AC-014. WHEN a Hold is set, THE Fulfillment_Service SHALL block forward transitions, completion and Disclosure, and WHEN the Hold clears by `RESUME` on a received Fulfillment, THE Fulfillment_Service SHALL complete it (FR-061, FR-098).
- AC-015. WHEN every `(status, action, mode)` pair is attempted, THE Fulfillment_Service SHALL permit exactly the transitions in the Lifecycle table (Lifecycle).
- AC-016. WHEN a quantity is outside `(0, bound]`, THE Fulfillment_Service SHALL reject it with `QUANTITY_OUT_OF_RANGE` (FR-057).
- AC-017. WHEN an evidence file has a wrong magic number, an oversize body or GPS metadata, THE Fulfillment_Service SHALL reject it or store it stripped, and SHALL retain no original (FR-070).
- AC-018. WHEN an Incident is resolved by a non-Platform_Admin, THE Fulfillment_Service SHALL respond 403 `FORBIDDEN` (FR-082).

**Privacy acceptance criteria** (mandatory, `testing.md` privacy tests):

- AC-P01. No Fulfillment_Service route other than the two Disclosure routes returns an address, and no event, notification input, audit row or log line contains one. The marketplace side is verified in PL-006 and in the E2E suite (PRV-001, EVT-006).
- AC-P02. WHEN a member of NGO A requests `pickup-details` for NGO B's reservation, THE Fulfillment_Service SHALL respond 404 and write a `DENIED` audit (FR-098).
- AC-P03. WHEN a Delivery_Operator who is not the assigned operator requests `route-details`, THE Fulfillment_Service SHALL deny it (FR-093).
- AC-P04. WHEN an operator is reassigned, THEIR next `route-details` request SHALL fail (AC-004).
- AC-P05. WHEN a grant is revoked, THE next Disclosure request SHALL fail with no delay (FR-097).
- AC-P06. WHEN a grant's `expiresAt` has passed, THE Disclosure request SHALL fail (FR-093).
- AC-P07. WHEN the reservation or task is cancelled, THE Disclosure request SHALL fail and nothing SHALL be exposed (FR-005, FR-093).
- AC-P08. WHEN a member is removed from their organization, THE member's next Disclosure request SHALL fail at once (FR-007, FR-093).
- AC-P09. WHEN any notification-bound event is inspected, it SHALL contain no address or contact (EVT-006).
- AC-P10. WHEN a Disclosure succeeds, THE Fulfillment_Service SHALL write an Audit_Event with no address (FR-096).
- AC-P11. WHEN any Disclosure, OTP or evidence response is inspected, it SHALL carry `Cache-Control: no-store` (PRV-003).
- AC-P12. WHEN every grant row is inspected, it SHALL reference a Consent_Record (FR-031).
- AC-P13. WHEN the owner service or a live dependency is unavailable, THE Disclosure request SHALL fail with `UPSTREAM_UNAVAILABLE` and serve nothing from a cache (FR-099).
- AC-P14. WHEN a Disclosure is requested for a Collector other than the designated one, THE Fulfillment_Service SHALL deny it (FR-101).
