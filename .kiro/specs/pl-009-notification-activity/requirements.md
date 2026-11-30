# Requirements Document

## Introduction

PL-009 delivers the Notification Service domain: in-app notifications, a per-user activity feed, user and organization notification preferences, notification templates, event-driven notification generation from the domain events of `pl-000-foundation` and the completed domain specs, delivery-attempt tracking with bounded retry and dead-letter handling, read/unread state, notification history, role-specific notification targeting, and privacy-safe deep links. It builds on the `apps/services/notification-service` skeleton delivered in PL-000 (health, readiness, metrics, correlation, error envelope, baseline `outbox`, `inbox` and `audit_event` tables).

The Notification Service owns no credentials, no organization or donation truth, and no delivery channel content beyond in-app. It defines extension ports for email, WhatsApp, push and SMS so a later spec can add a paid or external provider without changing this service's domain model; PL-009 ships no paid-provider integration and no outbound channel other than in-app notifications. Private addresses, phone numbers, email addresses and any other sensitive personal data never appear in a notification payload, a deep link or a notification-bound event.

Status: DRAFT, waiting for Product Owner review. Items that need a Product Owner decision proceed on a documented assumption (section "Assumptions") and are listed in "Open decisions for Product Owner". No undecided value from `business-rules.md` ("Not decided yet") or from the "notification scope is undecided" markers in `pl-003`, `pl-004`, `pl-006` and `pl-007` is invented in this document.

Depends on `.kiro/specs/pl-000-foundation` (skeleton, outbox/inbox, audit table, contracts, RabbitMQ topology), `.kiro/specs/pl-002-api-gateway-auth-authorization` (JWKS user-token middleware, service-identity verifier, route policy), and the event-producing specs `pl-003-organization-membership-verification`, `pl-004-donation-management`, `pl-006-marketplace-matching` and `pl-007-reservation-management` for the event payload shapes this service consumes. Fulfillment (PL-008) and Impact event shapes are not yet specified; this document lists the events it expects from them as an open decision rather than inventing their payload shape.

ID namespaces in this document are local to PL-009: `FR` functional, `NFR` non-functional, `SEC` security, `PRV` privacy, `DO` data ownership, `API` API, `EVT` event, `FS` failure scenario, `A` assumption, `OD` open decision, `AC` acceptance criterion. IDs are stable and are never renumbered or reused.

## Glossary

- **Notification_Service**: The Node.js/Express/TypeScript service at `apps/services/notification-service`, owning PostgreSQL schema `notification`, runtime role `notification_rt` and migration role `notification_mig`.
- **Notification**: A single in-app message addressed to one Recipient, carrying a Notification_Type, a Template rendering, a Deep_Link, status and timestamps.
- **Recipient**: The `(userId, organizationId)` pair a Notification is addressed to. `organizationId` is null for a platform-wide or user-only Notification.
- **Notification_Type**: A stable, versioned category (for example `RESERVATION_ACCEPTED`, `VERIFICATION_DECIDED`) that determines which Template and which Role_Target applies.
- **Role_Target**: The set of Platform_Roles within the addressed Organization that may see a given Notification_Type (for example a verification decision targets `DONOR_ADMIN`/`NGO_ADMIN`/`DELIVERY_ADMIN` only, not staff).
- **Template**: A versioned, parameterized rendering definition for one Notification_Type and one Locale, producing a title and body from a fixed set of named, non-private placeholder fields.
- **Placeholder_Field**: A named value substituted into a Template. Only fields on the allowed list for that Notification_Type may be used, and the allowed list never includes a private address, phone, email or other sensitive personal data field.
- **Deep_Link**: An in-app navigation target (route and non-sensitive identifiers only, for example a donation or reservation ID) carried on a Notification so the client can navigate to the related resource. Never a URL carrying a private address, phone, email, token or signed URL.
- **Activity_Feed**: The ordered history of Notifications for a Recipient, independent of read state, used for the "what happened" view.
- **Read_State**: Per-Notification, per-Recipient flag: `UNREAD` or `READ`, with a `readAt` timestamp when `READ`.
- **Preference**: A per-user or per-organization setting that enables or disables in-app delivery for a Notification_Category, and reserves (but in PL-009 does not activate) a channel toggle for email, WhatsApp, push and SMS.
- **Notification_Category**: A coarser grouping of Notification_Types used for Preference toggles (for example `RESERVATIONS`, `VERIFICATION`, `FULFILLMENT`, `SYSTEM`), distinct from the fine-grained Notification_Type used for templating and routing.
- **Channel**: A delivery mechanism for a Notification. PL-009 implements the `IN_APP` Channel only. `EMAIL`, `WHATSAPP`, `PUSH` and `SMS` are Extension_Ports with no implementation in PL-009.
- **Extension_Port**: An interface this service defines (`ChannelSender`) so a later spec can add a Channel implementation without changing the domain layer, the event consumers or the Notification data model.
- **Delivery_Attempt**: One record of the Notification_Service's own attempt to make a Notification visible to its Recipient through a Channel, carrying status, attempt number and timestamps. For `IN_APP`, a Delivery_Attempt records that the Notification row became queryable; it is not a read receipt.
- **Inbox_Consumer**: The event consumer name recorded in the shared `inbox` table (`EVT-004` of PL-000), used to make event consumption idempotent per `(eventId, consumer)`.
- **Dead_Letter**: A message routed to the per-queue dead-letter queue after its configured retry limit is exhausted or because it failed schema validation.
- **Source_Event**: The domain event (for example `DonationReserved`, `OrganizationVerified`) that triggers Notification creation. The Notification_Service is never the producer of a Source_Event; it only consumes them.
- **Projection**: Any data the Notification_Service derives from a Source_Event (a Notification, an Activity_Feed entry) is a projection of another service's authoritative state and never authorizes a state change in this service or any other.
- **Safe_Error_Envelope**: The `{ error: { code, message, correlationId, details? } }` response shape with a stable code.
- **Service_Token**: A short-lived signed token carrying caller, audience and scopes, verified through `ServiceIdentityVerifier` from `libs/backend/common`.
- **Internal_API**: Routes under `/internal/v1`, reachable only on the private network and protected by Service_Tokens.

## Requirements

### Objective

Provide a privacy-safe, event-driven Notification Service so that donors, NGOs, delivery partners and platform administrators see role-appropriate in-app notifications and an activity history of what happened to their donations, reservations, fulfillments and organization status, with user and organization control over which categories they receive, without ever exposing a private address, phone number, email address or other sensitive personal data in a notification, a deep link or a notification-bound event, and without this service deciding or authorizing any state change elsewhere.

### Business context

PantryLoop orchestrates food rescue across Donor, NGO and Delivery_Partner organizations with Platform_Admin oversight (`product.md`). Every meaningful lifecycle transition (reservation accepted, pickup confirmed, verification decided, incident opened) needs to reach the right person with the right role, without the UI having to poll every domain service. `architecture.md` already reserves Notification as the consumer of lifecycle, membership, verification, capability and reservation events and names it a projection host: notifications are derived data for display, never an authority over any other service's state. `security.md` and `business-rules.md` both treat personal contact information and exact addresses as the platform's highest privacy risk, so this spec is written to keep that data out of every notification payload, deep link and log line from the first schema, consistent with the already-shipped `pl-003`/`pl-004`/`pl-006`/`pl-007` pattern of listing "notification content and delivery" as out of scope and undecided until this spec exists.

### Scope

In PL-009:

- Notification creation from consumed domain events, with Inbox-based idempotent consumption per `(eventId, consumer)`.
- In-app Notification storage, read/unread state, Activity_Feed history, pagination, and role-specific targeting (Role_Target) within the addressed Organization.
- Template storage and rendering (title, body, Deep_Link) per Notification_Type and Locale, from a fixed, privacy-reviewed Placeholder_Field allow-list.
- User-level and organization-level Preference storage for Notification_Category, covering the `IN_APP` Channel and reserving the toggle shape for `EMAIL`, `WHATSAPP`, `PUSH` and `SMS` without activating them.
- Delivery_Attempt tracking for the `IN_APP` Channel, bounded retry and Dead_Letter handling for event consumption failures, consistent with `testing.md`'s messaging tests.
- `ChannelSender` Extension_Port and a registry so a later spec can add `EMAIL`, `WHATSAPP`, `PUSH` or `SMS` without changing this service's domain layer; PL-009 ships no implementation of any of the four and makes no paid-provider call.
- Public API for a user to list, read and mark Notifications and to read and update their own Preferences; an Internal_API surface is not required because PL-009 has no other service as a synchronous caller (every input is an event).
- Deep_Link construction rules that forbid a private address, phone, email, token or signed URL.
- Audit_Event writing for sensitive operations (Preference changes, administrator-visible notification content changes if any), audit history per the shared pattern, `AuditEventRecorded` emission.
- OpenAPI for the public routes, event-consumer schemas, Prisma schema and migration, bootstrap SQL review, tests per `testing.md`.
- Gateway route-policy entries for the Notification routes (a change request to PL-002 artifacts, not a rewrite).

### Out of scope

- Any Source_Event's producing service's own behavior. PL-009 only consumes events already defined (or to be defined) by `pl-003`, `pl-004`, `pl-006`, `pl-007` and later Fulfillment/Impact specs.
- Email, WhatsApp, push and SMS delivery implementation, provider selection, cost, deliverability and opt-in/opt-out compliance for those channels (`OD-01`). PL-009 defines the port only.
- Masked calling and messaging channels (P1 per `product.md`).
- Notification content localization text and translation workflow beyond storing a Template per Locale; the Angular/Capacitor/Electron rendering and translation-key wiring is PL-001-and-later frontend work.
- The consolidated audit read model and its host (open decision D9 in `pl-000`). PL-009 writes its own audit table and emits `AuditEventRecorded` only.
- Reminder scheduling, timeout-driven notifications and SLA/escalation notifications, because the underlying timeout and reminder defaults are themselves undecided (`business-rules.md`, "Not decided yet").
- Retention and deletion policy values for Notifications and Activity_Feed history (`business-rules.md`).
- Push notification device-token registration and management (depends on the undecided Channel in `OD-01`).
- Angular, Capacitor and Electron notification UI (PL-001 and later feature specs). PL-009 is backend-only.
- Provisioning of any cloud resource, Supabase project, bucket or database host. Nothing is provisioned by this spec.
- PL-015. This spec does not create or reference any PL-015 artifact.

### Actors

- **Recipient_User**: An authenticated Supabase user who receives, lists, reads and manages their own Notifications and Preferences.
- **Organization_Member**: A Recipient_User acting within the context of an Organization Membership; Role_Target narrows which Notification_Types reach which Platform_Role within that Organization.
- **Platform_Admin**: Receives platform-wide Notification_Types (for example a verification queue item) and may read Notification audit history.
- **Producing services** (Organization, Donation, Matching, Reservation, Fulfillment, Impact): Emit the domain events this service consumes. They never call the Notification_Service synchronously in PL-009.
- **Gateway**: Routes `/api/v1/notifications`, `/api/v1/activity` and `/api/v1/preferences` to this service.
- **Product Owner**: Decides the open decisions below.

### Functional requirements

#### Event consumption and notification creation

- FR-001. WHEN the Notification_Service receives a Source_Event of a type listed in "Event consumption inventory" below, THE Notification_Service SHALL record `(eventId, consumer)` in the Inbox before applying any effect, using the consumer name `notification-service`.
- FR-002. IF an incoming event's `(eventId, consumer)` pair is already recorded in the Inbox, THEN THE Notification_Service SHALL discard the event without creating a Notification, a Delivery_Attempt or a second Audit_Event.
- FR-003. IF an incoming event fails JSON Schema validation against its registered `libs/contracts/events/<EventType>.v1.schema.json`, THEN THE Notification_Service SHALL route it to the Dead_Letter queue without retry and without recording it in the Inbox.
- FR-004. WHEN a Source_Event is successfully consumed, THE Notification_Service SHALL resolve zero, one or more Recipients for that event from the event's `aggregateId`, payload fields and the Notification_Type's Role_Target, using only fields already present in the event payload or obtainable through this service's own stored Preference and Template data; it SHALL NOT call another service synchronously to resolve a Recipient.
- FR-005. WHEN at least one Recipient is resolved for a Source_Event and that Recipient's Preference for the Notification_Type's Notification_Category permits the `IN_APP` Channel, THE Notification_Service SHALL create one Notification per Recipient, rendered from the Notification_Type's current Template version and Locale, with Read_State `UNREAD`.
- FR-006. IF a Recipient's Preference for the Notification_Type's Notification_Category disables the `IN_APP` Channel, THEN THE Notification_Service SHALL create no Notification for that Recipient and SHALL record the suppression only as a Delivery_Attempt with status `SUPPRESSED_BY_PREFERENCE`, never as a failure.
- FR-007. THE Notification_Service SHALL apply exactly the Role_Target of each Notification_Type, so that a Notification_Type scoped to Admin_Role members is never created for a staff Membership's Recipient.
- FR-008. WHEN an event handler throws (for example on a transient database error) rather than failing schema validation, THE Notification_Service SHALL retry with the configured bounded backoff and SHALL route the event to the Dead_Letter queue once the configured retry limit is exhausted.
- FR-009. THE Notification_Service SHALL process redelivery of the same event after a Dead_Letter or retry exhaustion identically to first delivery with respect to Inbox idempotency, so a later manual replay creates no duplicate Notification.

#### Templates and rendering

- FR-020. THE Notification_Service SHALL store one or more Template versions per Notification_Type and Locale, each with a fixed, named Placeholder_Field list.
- FR-021. IF a Template references a Placeholder_Field not on that Notification_Type's reviewed allow-list, THEN THE Notification_Service SHALL reject the Template at creation or update time with `VALIDATION_FAILED` and SHALL NOT activate it.
- FR-022. THE Notification_Service SHALL render a Notification's title and body at creation time from the Template version active at that time, so that a later Template edit never changes an already-created Notification's stored content.
- FR-023. WHEN no Template exists for a Notification_Type and the Recipient's resolved Locale, THE Notification_Service SHALL render using the configured fallback Locale's Template, and IF no Template exists for the fallback Locale either, THEN THE Notification_Service SHALL create no Notification for that event and SHALL record a Delivery_Attempt with status `TEMPLATE_MISSING`.
- FR-024. THE Notification_Service SHALL construct every Deep_Link from a fixed per-Notification_Type route pattern and only identifier-shaped Placeholder_Fields, and SHALL reject at Template validation time any Deep_Link pattern that would place a non-identifier Placeholder_Field, a query parameter carrying free text, or any field named on the private-data guard's forbidden list into the link.

#### Activity feed, read state and history

- FR-030. WHEN a Recipient_User lists their Activity_Feed, THE Notification_Service SHALL return that Recipient's Notifications ordered by creation time descending, using the cursor pagination convention of `docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md` section 18.
- FR-031. THE Notification_Service SHALL return in a list or detail response only Notifications addressed to the authenticated caller's own `(userId, organizationId)` Recipient identity, never another user's or another organization's Notification.
- FR-032. WHEN a Recipient_User marks one Notification `READ`, THE Notification_Service SHALL set its Read_State to `READ` with the current timestamp as `readAt`, and SHALL leave every other Notification's Read_State unchanged.
- FR-033. WHEN a Recipient_User marks all Notifications `READ` for a given Notification_Category or for all categories, THE Notification_Service SHALL set Read_State `READ` on exactly the Notifications matching that filter that were `UNREAD` at the time of the request, in one transaction.
- FR-034. IF a Recipient_User marks an already-`READ` Notification `READ` again, THEN THE Notification_Service SHALL leave `readAt` unchanged and SHALL respond success, so the operation is idempotent.
- FR-035. THE Notification_Service SHALL report an unread count per Notification_Category and a total unread count for the authenticated caller's current Recipient identity.
- FR-036. WHEN a Recipient_User requests a single Notification's detail, THE Notification_Service SHALL include its Deep_Link, Notification_Type, rendered title and body, Read_State and creation time, and SHALL NOT include the raw Source_Event payload.

#### Preferences

- FR-040. THE Notification_Service SHALL store one Preference set per `(userId, Notification_Category)` and, where the Notification_Category is organization-scoped, one Preference set per `(organizationId, Notification_Category)` that an Admin_Role member of that Organization controls.
- FR-041. WHEN no user-level or organization-level Preference row exists for a `(userId, organizationId, Notification_Category)` combination, THE Notification_Service SHALL apply the configured default Channel enablement for that Notification_Category.
- FR-042. IF the configured default Channel enablement for a Notification_Category is not set, THEN THE Notification_Service SHALL reject the dependent event-driven creation and the dependent Preference read with `POLICY_NOT_CONFIGURED`, never silently defaulting to enabled or disabled.
- FR-043. WHEN a Recipient_User updates their own Preference for a Notification_Category, THE Notification_Service SHALL apply it to every Notification created after the update, and SHALL NOT retroactively change an already-created Notification.
- FR-044. THE Notification_Service SHALL accept only `IN_APP` as an active Channel value in a Preference write in PL-009, and SHALL accept `EMAIL`, `WHATSAPP`, `PUSH` and `SMS` as stored-but-inactive toggle values that produce no Delivery_Attempt of that Channel until a later spec implements the corresponding `ChannelSender`.
- FR-045. IF a non-Admin_Role member attempts to change an organization-level Preference, THEN THE Notification_Service SHALL reject it with `FORBIDDEN`.

#### Delivery attempts, retry and dead-letter

- FR-050. WHEN a Notification is created for the `IN_APP` Channel, THE Notification_Service SHALL record one Delivery_Attempt with status `DELIVERED`, because the Notification row becoming queryable is itself the delivery for that Channel.
- FR-051. THE Notification_Service SHALL record a Delivery_Attempt for every Channel a Notification_Type is configured to use, including a stored-but-inactive Channel, with status `NOT_IMPLEMENTED` for `EMAIL`, `WHATSAPP`, `PUSH` and `SMS` until a `ChannelSender` for that Channel is registered.
- FR-052. THE Notification_Service SHALL expose a `ChannelSender` Extension_Port with a stable method signature (recipient reference, rendered content, Deep_Link) so that registering an implementation for `EMAIL`, `WHATSAPP`, `PUSH` or `SMS` requires no change to the domain layer, the event consumers or the Notification data model.
- FR-053. THE Notification_Service SHALL retry a failed event-handler execution with bounded, configured backoff, and SHALL route the event to the Dead_Letter queue after the configured retry limit, per `testing.md`'s messaging tests.
- FR-054. THE Notification_Service SHALL NOT retry an event that already failed schema validation, and SHALL route it directly to the Dead_Letter queue.

#### Audit

- FR-060. THE Notification_Service SHALL write an Audit_Event, in the same transaction as the change, for every Preference change, every Template creation and update, and every Dead_Letter routing decision.
- FR-061. THE Notification_Service SHALL emit `AuditEventRecorded` through the Outbox for every Audit_Event, with a payload that carries no private address or contact data.

### Non-functional requirements

- NFR-001. THE Notification_Service SHALL compile under the workspace's strict TypeScript configuration with no `any` lacking a justified comment.
- NFR-002. THE Notification_Service SHALL keep domain rules (Role_Target resolution, Preference-to-Channel resolution, Template rendering, Deep_Link construction) in the domain layer with no framework or ORM imports, and SHALL cover them with pure unit tests.
- NFR-003. THE Notification_Service SHALL validate every external input at the boundary with Zod and SHALL return the Safe_Error_Envelope for every failure.
- NFR-004. THE Notification_Service SHALL write all logs as structured JSON carrying the correlation ID, SHALL redact secrets through `libs/backend/common`, and SHALL never log a private address, phone number, email, Deep_Link query value or raw Source_Event payload field named on the private-data guard's forbidden list.
- NFR-005. THE Notification_Service SHALL store timestamps in UTC.
- NFR-006. THE Notification_Service SHALL make mark-read and mark-all-read operations idempotent under retry.
- NFR-007. THE Notification_Service SHALL apply cursor pagination to every list endpoint using the convention of `docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md` section 18, with the default and maximum `limit` set by configuration.
- NFR-008. THE Notification_Service SHALL accept Unicode in Template text and SHALL return UTF-8.
- NFR-009. THE Notification_Service SHALL expose no behavior that requires the Gateway to be trusted as the only check.
- NFR-010. THE Notification_Service SHALL start with technical configuration (database, RabbitMQ, JWKS, issuer, audience) validated and SHALL refuse to start on invalid technical configuration, while policy values left unset SHALL fail only the dependent endpoint or event handler with `POLICY_NOT_CONFIGURED`.

### Security requirements

- SEC-001. THE Notification_Service SHALL authenticate every `/api/v1` request through the shared user-token middleware, accepting only a token with a non-empty `sub` and `role` equal to `authenticated`.
- SEC-002. THE Notification_Service SHALL authorize every `/api/v1` request on the caller's own Recipient identity and, for organization-level Preference writes, on Membership and Admin_Role, and SHALL treat UI hiding as non-authoritative.
- SEC-003. THE Notification_Service SHALL scope every Notification and Preference query by the authenticated caller's own `(userId, organizationId)`, with no repository method that fetches a Notification by identifier alone without that scope on a user-initiated path.
- SEC-004. IF a caller references a Notification that belongs to another Recipient, THEN THE Notification_Service SHALL respond `NOT_FOUND` and SHALL write a `DENIED` Audit_Event.
- SEC-005. THE Notification_Service SHALL authenticate any future `/internal/v1` route it adds through a Service_Token verified by `ServiceIdentityVerifier`, checking audience and every required scope; PL-009 defines no such route because it has no synchronous caller.
- SEC-006. THE Notification_Service SHALL configure the `notification_rt` role with DML on its own schema and no DDL, `notification_mig` with DDL on its own schema, and neither role with rights on another service's schema.
- SEC-007. THE Notification_Service SHALL grant `notification_rt` only INSERT and SELECT on `audit_event`, so that update and delete are rejected by the database.
- SEC-008. THE Notification_Service SHALL rate-limit the Preference-write and mark-all-read routes through the Gateway `sensitive` class where applicable and through its own limits.

### Privacy requirements

- PRV-001. THE Notification_Service SHALL never include a private address, phone number, email address, Invitation_Code, signed URL, OTP, legal name or decision-reason free-text field in a Notification title, body, Deep_Link, Template, Delivery_Attempt record, event payload, log or audit row.
- PRV-002. THE Notification_Service SHALL validate every rendered Notification and every registered Template against `libs/contracts/src/private-data-guard.ts`'s `findPrivateData` before storing it, and SHALL reject storage on a finding.
- PRV-003. THE Notification_Service SHALL keep every Notification Projection non-authoritative: creating, updating or deleting a Notification, Delivery_Attempt or Preference row SHALL NOT change any other service's state and SHALL NOT be treated by any other service as an authorization decision.
- PRV-004. THE Notification_Service SHALL never return a Recipient's Notification, Activity_Feed entry or Preference to a different Recipient, including a Platform_Admin, except through the dedicated audit-history read of FR-060/FR-061's underlying Audit_Events.
- PRV-005. THE Notification_Service SHALL keep event payload field names it consumes or emits clear of the forbidden names recognized by `libs/contracts/src/private-data-guard.ts`.

### Data ownership requirements

- DO-001. THE Notification_Service SHALL own and be the only writer of the data of schema `notification`: notifications, delivery attempts, templates, preferences, read state, idempotency records, outbox, inbox and audit events.
- DO-002. THE Notification_Service SHALL use only schema `notification`, through roles `notification_rt` (runtime) and `notification_mig` (migration), and SHALL never read another service's schema.
- DO-003. THE Notification_Service SHALL NOT own organization, donation, matching, reservation, fulfillment or impact data, and SHALL treat every value derived from a consumed event as a non-authoritative copy.
- DO-004. THE Notification_Service SHALL emit no event that another service treats as authoritative input to a state change; `AuditEventRecorded` is informational only.
- DO-005. THE Notification_Service SHALL serve other services through no synchronous API in PL-009, because every other service's interaction with this service is event-driven only.

### API requirements

- API-001. THE Notification_Service SHALL serve all public routes under `/api/v1/notifications`, `/api/v1/activity` and `/api/v1/preferences`, because the Gateway routes only those prefixes to this service (`pl-000-foundation` design REST ownership table), and SHALL document them in `apps/services/notification-service/openapi.yaml` (OpenAPI 3.x).
- API-002. THE Notification_Service SHALL define no route under `/internal/v1` in PL-009.
- API-003. THE Notification_Service SHALL return the Safe_Error_Envelope for every error and SHALL use stable codes in UPPER_SNAKE_CASE.
- API-004. THE Notification_Service SHALL validate its runtime responses against the OpenAPI document in contract tests.
- API-005. THE Notification_Service SHALL list the route set in section "API route inventory" below and SHALL add no undocumented route.
- API-006. THE Notification_Service SHALL pass the `Accept-Language` header through to Template Locale resolution without localizing error messages.

**API route inventory** (public, behind the Gateway; every route is authenticated):

| Area | Method and path | Allowed actors |
|---|---|---|
| Activity feed | `GET /api/v1/activity` | Authenticated user, own Recipient identity |
| Notifications | `GET /api/v1/notifications`, `GET /api/v1/notifications/{id}` | Authenticated user, own Recipient identity |
| Notifications | `POST /api/v1/notifications/{id}/read`, `POST /api/v1/notifications/read-all` | Authenticated user, own Recipient identity |
| Notifications | `GET /api/v1/notifications/unread-count` | Authenticated user, own Recipient identity |
| Preferences | `GET, PUT /api/v1/preferences/me` | Authenticated user, own user-level Preferences |
| Preferences | `GET, PUT /api/v1/preferences/organizations/{organizationId}` | Admin_Role member of that Organization |

### Event consumption inventory

PL-009 consumes the following events, all already defined by their producing spec's own `EVT-003`/`EVT-004` requirement or by the `pl-000-foundation` design event table. PL-009 adds no new event type to any producing service's contract.

| Event | Producer | Notification_Type(s) created |
|---|---|---|
| `OrganizationVerified` | Organization (pl-003) | `VERIFICATION_DECIDED` (approved) |
| `OrganizationRejected` | Organization (pl-003) | `VERIFICATION_DECIDED` (rejected) |
| `OrganizationSuspended` | Organization (pl-003) | `ORGANIZATION_SUSPENDED` |
| `OrganizationReactivated` | Organization (pl-003) | `ORGANIZATION_REACTIVATED` |
| `MembershipChanged` | Organization (pl-003) | `MEMBERSHIP_CHANGED` |
| `DonationPublished` | Donation (pl-004) | `DONATION_PUBLISHED` (NGO-facing, scope per matching projection is out of this service's reach; see OD-05) |
| `DonationPaused` | Donation (pl-004) | `DONATION_PAUSED` |
| `DonationCancelled` | Donation (pl-004) | `DONATION_CANCELLED` |
| `ReservationRejectedByDonation` | Donation (pl-004) | `RESERVATION_REJECTED` |
| `DonationReserved` | Reservation (pl-007) | `DONATION_RESERVED` |
| `ReservationAccepted` | Reservation (pl-007) | `RESERVATION_ACCEPTED` |
| `ReservationExpired` | Reservation (pl-007) | `RESERVATION_EXPIRED` |
| `ReservationCancelled` | Reservation (pl-007) | `RESERVATION_CANCELLED` |
| `PickupDetailsAuthorized` | Reservation (pl-007) | `PICKUP_DETAILS_AUTHORIZED` (notification only; no address carried, per ADR-0002) |

Events from Fulfillment (PL-008, not yet specified) and Impact (not yet specified) that this service will also need (`DeliveryTaskAssigned`, `FulfillmentPickedUp`, `FulfillmentDelivered`, `RecipientReceiptConfirmed`, `DonationCompleted`, `IncidentOpened`, `IncidentResolved`, `PickupDetailsRevoked`, `QuantityDiscrepancyReported`) are named in the `pl-000-foundation` design event table but their payload shapes do not exist yet. PL-009 registers consumers for them only once their owning spec publishes a schema at `libs/contracts/events/<EventType>.v1.schema.json` (OD-06); until then those consumers are not implemented and no task claims they are.

### Failure scenarios

| ID | Scenario | Stable code | HTTP status |
|---|---|---|---|
| FS-001 | Missing, malformed or wrong-role token | `UNAUTHENTICATED` | 401 |
| FS-002 | Expired token | `TOKEN_EXPIRED` | 401 |
| FS-003 | Notification or Preference belongs to another Recipient | `NOT_FOUND` | 404 |
| FS-004 | Non-Admin_Role member writes an organization-level Preference | `FORBIDDEN` | 403 |
| FS-005 | Invalid body or query | `VALIDATION_FAILED` | 400 |
| FS-006 | Template references a Placeholder_Field outside the allow-list | `VALIDATION_FAILED` | 400 |
| FS-007 | Deep_Link pattern would carry a forbidden field | `VALIDATION_FAILED` | 400 |
| FS-008 | Policy value (default Channel enablement, fallback Locale) not configured | `POLICY_NOT_CONFIGURED` | 503 |
| FS-009 | No Template for Notification_Type in the requested or fallback Locale | not applicable (internal: Delivery_Attempt `TEMPLATE_MISSING`) | not applicable |
| FS-010 | Event fails schema validation | not applicable (routed to Dead_Letter) | not applicable |
| FS-011 | Event handler throws, retries exhausted | not applicable (routed to Dead_Letter) | not applicable |
| FS-012 | Database unavailable | `UPSTREAM_UNAVAILABLE` | 503 |
| FS-013 | RabbitMQ unavailable | Writes succeed, Outbox rows stay unpublished, `/ready` reports `degraded` | not applicable |
| FS-014 | Private-data guard finding on a Template or rendered Notification | not applicable (storage rejected, `INTERNAL_ERROR` surfaced to caller, finding logged without the offending value) | 500 |
| FS-015 | Mark-read on an already-read Notification | success (idempotent, no error) | 200 |

### Dependencies

- PL-000: skeleton, `libs/backend/common` (errors, logger, correlation, outbox, inbox, health, service identity interface), `libs/contracts` (envelopes, private-data guard), Docker Compose PostgreSQL/PostGIS, Redis and RabbitMQ, baseline migration `20261125000000_baseline`, `database/notification/bootstrap.sql`.
- PL-002: shared `AuthProvider` and user-token middleware, route policy, rate-limit classes. Not yet fully implemented; PL-009 tasks that need them are marked blocked and use existing test doubles for development.
- `pl-003-organization-membership-verification`, `pl-004-donation-management`, `pl-006-marketplace-matching`, `pl-007-reservation-management`: event payload shapes for the events in "Event consumption inventory". Each is itself Proposed/DRAFT, so PL-009's consumers are written against the schema, not against a running service.
- `docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md` for header names, pagination and error codes.
- `libs/contracts/src/private-data-guard.ts` for the forbidden-field scan.

### Assumptions

- A-01. Notification_Category is a small, fixed enumeration (`RESERVATIONS`, `VERIFICATION`, `FULFILLMENT`, `SYSTEM`) chosen for this spec to group the Notification_Types in the event consumption inventory; the Product Owner may add categories later without a breaking change (OD-02).
- A-02. The default Channel enablement for every Notification_Category is `IN_APP` enabled, pending Product Owner confirmation (OD-03); until confirmed in configuration, the code fails closed with `POLICY_NOT_CONFIGURED` rather than assuming enabled.
- A-03. A Recipient's Locale is read from the user's profile-level locale if later exposed by Organization's Membership_Snapshot, and defaults to a single configured fallback Locale until that field exists; English (`en`) is assumed as the fallback Locale value itself pending Product Owner confirmation (OD-04).
- A-04. Role_Target for each Notification_Type in the inventory is assumed as: `VERIFICATION_DECIDED`, `ORGANIZATION_SUSPENDED`, `ORGANIZATION_REACTIVATED`, `MEMBERSHIP_CHANGED` target Admin_Role members only; `DONATION_*`, `RESERVATION_*`, `PICKUP_DETAILS_AUTHORIZED` target both Admin_Role and staff/operator roles of the relevant Organization. The Product Owner confirms or amends this table (OD-05).
- A-05. `DonationPublished`'s Recipient resolution (which NGOs should be notified of a new publication) is out of this service's reach in PL-009, because that requires a marketplace/matching query this service does not perform; PL-009 only notifies the Donor's own Organization members of their own publication succeeding, and widening to NGO-facing "new donation near you" notifications is a later decision (OD-05).
- A-06. Fulfillment and Impact event schemas do not exist yet; their consumers are designed but not implemented in PL-009's own task list (OD-06).
- A-07. No push-notification device token, email address or phone number is stored by this service even for the inactive `EMAIL`/`WHATSAPP`/`PUSH`/`SMS` Channel toggles; those identifiers remain owned by Organization/Supabase Auth and are looked up only once a later spec implements the `ChannelSender` (OD-01).
- A-08. Retention of Notification and Activity_Feed rows is unlimited within PL-009 (no deletion job), pending the retention and deletion policy value (OD-07).
- A-09. Technical engineering values (pagination default/maximum limit, retry backoff schedule, Dead_Letter retry count) may ship with a sensible default as an engineering value, consistent with `business-rules.md`'s distinction between policy values (never defaulted) and engineering values.

### Open decisions for Product Owner

Each item names the assumption used meanwhile and what stays blocked until it is decided. None of these values is set in this document.

- OD-01. Which Channel(s) beyond `IN_APP` are built, which provider for each (email, WhatsApp, push, SMS), and the associated cost, consent and opt-out rules. Assumption: ports only, no implementation, no identifier stored. Gates any `ChannelSender` implementation task.
- OD-02. Final Notification_Category taxonomy and whether it needs to grow beyond the four assumed here. Assumption: `RESERVATIONS`, `VERIFICATION`, `FULFILLMENT`, `SYSTEM`.
- OD-03. Default Channel enablement per Notification_Category. Assumption: `IN_APP` enabled by default, enforced by configuration with no code-level default; unset values fail closed with `POLICY_NOT_CONFIGURED`.
- OD-04. Locale resolution source and fallback Locale value. Assumption: a single configured fallback Locale, `en` as the working value pending confirmation.
- OD-05. Full Role_Target table per Notification_Type, and whether `DonationPublished` should notify matched NGOs (requires a Matching query this spec does not perform). Assumption: the table in A-04, and Donor-organization-only notification for `DonationPublished`.
- OD-06. Fulfillment and Impact event payload shapes, needed before this service can implement their consumers. Assumption: those consumers are designed at a schema level only and implemented in a later task once the owning spec publishes its event schema.
- OD-07. Retention and deletion policy for Notifications and Activity_Feed, including any user-erasure interaction. Assumption: no deletion job in PL-009.
- OD-08. Whether Platform_Admin needs a dedicated administrative notification-content read beyond the audit-history read already specified. Assumption: audit history only.
- OD-09. Whether unread-count and Activity_Feed need to be exposed through a real-time channel (WebSocket/SSE/push) rather than polling. Assumption: request/response polling only in PL-009; no real-time transport is specified.
- OD-10. Gateway route-policy entries for `/api/v1/notifications`, `/api/v1/activity` and `/api/v1/preferences` (a change request to PL-002 artifacts).
- OD-11. Review turnaround and other SLOs for notification creation latency after a Source_Event is published. None is set.

### Acceptance criteria

- AC-001. WHEN a Source_Event listed in the event consumption inventory is published and successfully consumed, THE Notification_Service SHALL create exactly one Notification per resolved, Preference-permitting Recipient (FR-004, FR-005).
- AC-002. WHEN the same event is redelivered with the same `eventId`, THE Notification_Service SHALL create no additional Notification, Delivery_Attempt or Audit_Event (FR-001, FR-002, FR-009).
- AC-003. WHEN an event fails schema validation, THE Notification_Service SHALL route it to the Dead_Letter queue without retry and without an Inbox row (FR-003, FS-010).
- AC-004. WHEN a Recipient's Preference disables `IN_APP` for a Notification_Category, THE Notification_Service SHALL create no Notification for that Recipient and SHALL record a `SUPPRESSED_BY_PREFERENCE` Delivery_Attempt (FR-006).
- AC-005. WHEN a Notification_Type is scoped to Admin_Role members, THE Notification_Service SHALL create no Notification for a staff Membership's Recipient for that Notification_Type (FR-007).
- AC-006. WHEN a Recipient_User lists their own Activity_Feed, THE Notification_Service SHALL return only their own Notifications, ordered by creation time descending (FR-030, FR-031).
- AC-007. WHEN a Recipient_User requests another Recipient's Notification by identifier, THE Notification_Service SHALL respond 404 `NOT_FOUND` and write a `DENIED` Audit_Event (SEC-004).
- AC-008. WHEN a Recipient_User marks a Notification `READ` twice, THE Notification_Service SHALL leave `readAt` unchanged on the second call and respond success both times (FR-034, NFR-006).
- AC-009. WHEN a Recipient_User marks all Notifications `READ` for a category, THE Notification_Service SHALL mark exactly the Notifications that were `UNREAD` in that category at request time, and leave Notifications in other categories unchanged (FR-033).
- AC-010. WHEN a Template is created referencing a Placeholder_Field outside its Notification_Type's allow-list, THE Notification_Service SHALL reject it with `VALIDATION_FAILED` and SHALL NOT activate it (FR-021).
- AC-011. WHEN a Notification is rendered, THE Notification_Service SHALL produce a Deep_Link containing no query parameter carrying free text and no field on the private-data guard's forbidden list (FR-024, PRV-001, PRV-002).
- AC-012. WHEN a rendered Notification or Template is checked against the private-data guard and a finding occurs, THE Notification_Service SHALL reject the storage operation and SHALL log no offending value (PRV-002, FS-014).
- AC-013. WHEN an event-handler throws and retries are exhausted, THE Notification_Service SHALL route the event to the Dead_Letter queue (FR-008, FR-053).
- AC-014. WHEN a non-Admin_Role member attempts to change an organization-level Preference, THE Notification_Service SHALL respond 403 `FORBIDDEN` (FR-045, FS-004).
- AC-015. WHEN a Preference's default Channel enablement for a category is unset, THE Notification_Service SHALL respond or behave per `POLICY_NOT_CONFIGURED` rather than assuming a value (FR-042, FS-008).
- AC-016. WHEN a Notification is created for `IN_APP`, THE Notification_Service SHALL record exactly one `DELIVERED` Delivery_Attempt for that Channel (FR-050).
- AC-017. WHEN a Notification_Type is configured with a stored-but-inactive Channel (`EMAIL`, `WHATSAPP`, `PUSH`, `SMS`), THE Notification_Service SHALL record a `NOT_IMPLEMENTED` Delivery_Attempt for that Channel and SHALL make no outbound call (FR-051, FR-052).
- AC-018. WHEN a Preference, Template creation/update, or Dead_Letter routing decision occurs, THE Notification_Service SHALL write an Audit_Event in the same transaction and emit `AuditEventRecorded` with no private data (FR-060, FR-061).
- AC-019. WHEN `notification_rt` attempts UPDATE or DELETE on `audit_event`, THE database SHALL reject it (SEC-007).
- AC-020. WHEN no Template exists for a Notification_Type in the Recipient's Locale or the fallback Locale, THE Notification_Service SHALL create no Notification and SHALL record a `TEMPLATE_MISSING` Delivery_Attempt (FR-023, FS-009).
