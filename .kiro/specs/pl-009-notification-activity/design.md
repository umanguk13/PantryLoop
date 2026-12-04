# PL-009 Design

Status: Proposed, waiting for Product Owner approval of `requirements.md`, this file and `tasks.md`, and specifically of the open decisions OD-01 through OD-11 in `requirements.md`. Depends on PL-000 (`apps/services/notification-service` skeleton, `libs/backend/common`, `libs/contracts`, baseline migration, RabbitMQ topology) and PL-002 (`AuthProvider`/user-token middleware, route policy). Depends on the event payload shapes of `pl-003-organization-membership-verification`, `pl-004-donation-management`, `pl-006-marketplace-matching` and `pl-007-reservation-management`, all themselves Proposed/DRAFT. Items marked (proposal) are not yet Product Owner decisions.

## Overview

PL-009 turns the `notification-service` skeleton into the platform's single in-app notification and activity-history surface. Unlike every other PL-00x service, it has no synchronous caller: its only input is the RabbitMQ events already defined by the producing services, and its only output (in PL-009) is data a Recipient_User reads through `/api/v1/notifications`, `/api/v1/activity` and `/api/v1/preferences`. Three design choices shape everything below:

1. **The service is a pure projection host, never an authority.** Every Notification, Delivery_Attempt and Activity_Feed row is derived from someone else's event. `architecture.md`'s projection-consistency rule ("a broken projection is rebuilt from the owner's snapshot API... never authorizes a state change") applies here in its strongest form: this service has no snapshot-rebuild job at all, because a lost or stale Notification is a usability problem, not a correctness problem for any other service. If the Notification table were dropped and recreated empty, no other service's state would become wrong.
2. **The delivery-channel boundary is a port, not a conditional.** `IN_APP` is the only implemented `ChannelSender`. `EMAIL`, `WHATSAPP`, `PUSH` and `SMS` are typed, registered, and produce a `NOT_IMPLEMENTED` Delivery_Attempt today. Adding a real channel later means writing one new class that implements `ChannelSender` and registering it; it never means touching the domain layer, the event consumers, or the Notification data model.
3. **Every privacy-sensitive surface is checked mechanically, not by convention.** Every Template and every rendered Notification passes through `findPrivateData` before it is stored. Every Deep_Link is built from a declared, identifier-only field list per Notification_Type, checked at Template-registration time, so a future Notification_Type cannot silently leak a free-text field into a link.

## Architecture

### Position in the system

```mermaid
flowchart LR
    subgraph Producers
        ORG[Organization Service - pl-003]
        DON[Donation Service - pl-004]
        RES[Reservation Service - pl-007]
        FUL[Fulfillment Service - PL-008, not yet specified]
    end
    MQ[(RabbitMQ: pantryloop.events topic exchange)]
    subgraph NOTIFSVC[Notification Service - PL-009]
        CONS[Event consumers + Inbox]
        DOM[Domain layer: recipient resolution, role target, template rendering, deep link builder]
        REPO[(notification schema: notification, delivery_attempt, template, preference, read_state)]
        PUB[Public API /api/v1/notifications, /activity, /preferences]
        CHREG[ChannelSender registry]
    end
    DLQ[(Dead-letter queues)]
    subgraph Clients
        Web[Angular PWA / Capacitor / Electron]
    end
    SUPA[Supabase Auth - JWKS]

    ORG -- OrganizationVerified, OrganizationSuspended, ... --> MQ
    DON -- DonationPublished, DonationPaused, ... --> MQ
    RES -- DonationReserved, ReservationAccepted, ... --> MQ
    FUL -. not yet implemented .-> MQ
    MQ --> CONS
    CONS -- schema-invalid or retries exhausted --> DLQ
    CONS --> DOM --> REPO
    DOM --> CHREG
    CHREG -. IN_APP implemented, EMAIL/WHATSAPP/PUSH/SMS stub .-> REPO
    Web --> PUB --> REPO
    PUB -. verify user token .-> SUPA
```

PL-009 never receives a request from the Gateway's `OrganizationServiceClient` pattern and never calls another service's `/internal/v1`. Every fact it needs to create a Notification must already be in the consumed event's payload (`FR-004`); if a Notification_Type needs a fact no producing event carries today (for example, which NGOs should see a new `DonationPublished`), that is an explicit open decision (`OD-05`), not a hidden synchronous call.

### Component responsibilities

| Component | Responsibility |
|---|---|
| Event consumers (`messaging/consumers/*.consumer.ts`) | One consumer module per producing service's queue binding (`organization.events`, `donation.events`, `reservation.events`); Inbox check, schema validation, Recipient resolution, domain call, repository write in one transaction |
| Domain layer (`src/modules/notification/domain`) | Pure Role_Target resolution, Preference-to-Channel resolution, Template rendering, Deep_Link construction and validation. No framework or ORM import |
| Application layer (`src/modules/notification/application`) | Use cases: `handle-source-event.ts` (per Notification_Type), `list-activity.ts`, `mark-read.ts`, `manage-preferences.ts`, `manage-templates.ts` |
| Infrastructure layer (`src/modules/notification/infrastructure`) | Prisma repositories, `ChannelSender` registry and the `InAppChannelSender` implementation, policy/config port |
| Presentation layer (`src/modules/notification/presentation`) | Express routers, Zod schemas, response shaping |
| AuthN (shared middleware) | Re-validates the user token (`AuthProvider` from `libs/backend/common`, PL-002) |
| Outbox relay | Existing PL-000 mechanism, reused unchanged; publishes only `AuditEventRecorded` |
| Audit writer | Appends to `audit_event` in the same transaction as the change; emits `AuditEventRecorded` |

### Project structure (delta within `apps/services/notification-service/src`)

```
apps/services/notification-service/src/
  app.ts                                     # extended: mounts public routers
  config/config.ts                           # extended: policy values, pagination bounds, retry/backoff
  messaging/
    consumers/
      organization-events.consumer.ts        # OrganizationVerified, OrganizationRejected, OrganizationSuspended, OrganizationReactivated, MembershipChanged
      donation-events.consumer.ts             # DonationPublished, DonationPaused, DonationCancelled, ReservationRejectedByDonation
      reservation-events.consumer.ts          # DonationReserved, ReservationAccepted, ReservationExpired, ReservationCancelled, PickupDetailsAuthorized
  modules/notification/
    domain/
      role-target.ts                          # Notification_Type -> allowed Platform_Role set, pure lookup
      preference-resolution.ts                # (Preference rows, Notification_Category, Channel) -> enabled/disabled/not-configured
      template-rendering.ts                   # pure render(template, placeholders) -> { title, body }
      deep-link.ts                            # pure buildDeepLink(pattern, placeholders) with field-shape validation
      notification-type-catalog.ts            # static catalog: Notification_Type -> Notification_Category, Role_Target, Deep_Link pattern, allowed Placeholder_Fields
    application/
      handle-source-event.ts                  # shared orchestration: inbox check -> resolve recipients -> preference check -> render -> persist -> delivery attempts
      list-activity.ts / list-notifications.ts / get-notification.ts
      mark-read.ts / mark-all-read.ts / get-unread-count.ts
      manage-preferences.ts                   # read/write user-level and organization-level preferences
      manage-templates.ts                     # create/update templates, runs private-data guard + deep-link validation before activation
      audit-history.ts
    infrastructure/
      prisma/*.repository.ts                  # NotificationRepository, PreferenceRepository, TemplateRepository, DeliveryAttemptRepository
      channels/channel-sender.ts              # ChannelSender port + registry
      channels/in-app-channel-sender.ts       # the only implementation in PL-009
      channels/not-implemented-channel-sender.ts  # EMAIL/WHATSAPP/PUSH/SMS stub, records NOT_IMPLEMENTED
      policy/policy-config.ts                 # typed accessors over config, returning `undefined` when unset
    presentation/
      routes/notifications.router.ts
      routes/activity.router.ts
      routes/preferences.router.ts
      schemas/*.schema.ts
      errors.ts                               # PL-009-specific AppError factories
```

No change to `libs/backend/common`'s public surface is required. PL-009 adds its own Zod schemas, policy port and `ChannelSender` port inside its own `src`, consistent with "no framework or ORM import in the domain layer" and "services never import another service's code."

### Dependency map

`notification-service` stays tagged `scope:notification`, depending only on `type:lib` libraries (`libs/backend/common`, `libs/contracts`) per the existing Nx boundary rule. No new third-party dependency is needed: `zod`, `prisma`, `pg`, `amqplib` (via `libs/backend/common`) and `fast-check` are already workspace dependencies.

## Components and Interfaces

### Domain layer: recipient resolution and rendering

```ts
type NotificationCategory = "RESERVATIONS" | "VERIFICATION" | "FULFILLMENT" | "SYSTEM"; // A-01, OD-02

type Channel = "IN_APP" | "EMAIL" | "WHATSAPP" | "PUSH" | "SMS";

type PlatformRole =
  | "PLATFORM_ADMIN" | "DONOR_ADMIN" | "DONOR_STAFF"
  | "NGO_ADMIN" | "NGO_STAFF" | "DELIVERY_ADMIN" | "DELIVERY_OPERATOR";

/** Static catalog entry. One per Notification_Type. No I/O, no database lookup. */
interface NotificationTypeDefinition {
  readonly notificationType: string;              // e.g. "RESERVATION_ACCEPTED"
  readonly category: NotificationCategory;
  readonly roleTarget: ReadonlySet<PlatformRole>;  // FR-007
  readonly deepLinkPattern: string;                // e.g. "/reservations/{reservationId}"
  readonly allowedPlaceholderFields: ReadonlySet<string>; // FR-021, reviewed, never a private field
}

/** Pure lookup. Mirrors FR-007. Returns false for any role not in roleTarget. */
function isRoleTargeted(def: NotificationTypeDefinition, role: PlatformRole): boolean;

/** Pure resolution over stored Preference rows. Mirrors FR-041, FR-042.
 *  Returns PolicyNotConfigured when neither a row nor a configured default exists. */
function resolveChannelEnabled(
  category: NotificationCategory,
  channel: Channel,
  userPreference: PreferenceRow | undefined,
  organizationPreference: PreferenceRow | undefined,
  configuredDefault: boolean | undefined,
): boolean | "POLICY_NOT_CONFIGURED";

/** Pure rendering. Mirrors FR-020, FR-022. Throws only on a programmer error
 *  (a placeholder referenced by the template but absent from the allow-list),
 *  which is caught at Template-registration time by validateTemplate, never at render time. */
function renderTemplate(
  template: { titlePattern: string; bodyPattern: string },
  placeholders: Readonly<Record<string, string | number>>,
): { title: string; body: string };

/** Pure, fails closed. Mirrors FR-024, FS-007.
 *  Rejects a pattern segment not in allowedPlaceholderFields, and rejects any
 *  placeholder value shaped as free text (contains whitespace) when used in a path segment. */
function buildDeepLink(
  def: NotificationTypeDefinition,
  placeholders: Readonly<Record<string, string | number>>,
): string | DeepLinkRejected;

/** Pure validation run once at Template creation/update (FR-021, FR-024).
 *  Combines allow-list checking and a private-data-guard pass over the rendered
 *  example output before the template is permitted to activate. */
function validateTemplate(
  def: NotificationTypeDefinition,
  template: { titlePattern: string; bodyPattern: string },
): ValidationResult;
```

All five are unit-tested with no database, no Express and no Prisma import, per `NFR-002` and `coding-standards.md` ("domain layer has no framework or ORM imports").

### Event consumption and recipient resolution

```ts
/** Shared orchestration called by every per-producer consumer module.
 *  Runs inside one transaction per event: Inbox insert, recipient resolution,
 *  preference check, render, Notification + DeliveryAttempt writes, Audit_Event
 *  where applicable. Mirrors FR-001 through FR-009. */
async function handleSourceEvent(
  tx: Transaction,
  envelope: EventEnvelope,
  resolver: RecipientResolver,       // one per Notification_Type, pure function over the event payload
): Promise<HandleResult>; // "created" | "suppressed" | "templateMissing" | "duplicate"

/** A RecipientResolver reads only the event's own payload fields (aggregateId,
 *  organizationId, userId-shaped fields already on the event) and this service's
 *  own stored data (Preference, Template). It never calls another service. FR-004. */
type RecipientResolver = (payload: Readonly<Record<string, unknown>>) => readonly Recipient[];

interface Recipient {
  readonly userId: string;
  readonly organizationId: string | null;
  readonly role: PlatformRole;
}
```

Each consumer module (`organization-events.consumer.ts`, `donation-events.consumer.ts`, `reservation-events.consumer.ts`) binds to its producer's RabbitMQ queue (per the existing `pantryloop.events` topic exchange and the routing keys already defined by each producing spec), validates the envelope against `libs/contracts/events/<EventType>.v1.schema.json` before calling `handleSourceEvent` (FR-003), and lets a thrown error propagate to the shared `AmqpConsumer` retry/backoff/dead-letter mechanism from `libs/backend/common` (FR-008, FR-053). A schema-validation failure is handled inside the consumer itself, before `handleSourceEvent` runs, and routes straight to the dead-letter queue with no retry (FR-003, FR-054), matching the pattern already used by `pl-006-marketplace-matching`'s consumers.

### Channel extension port

```ts
interface ChannelSender {
  readonly channel: Channel;
  /** Returns a DeliveryAttempt status. Never throws for a well-formed input;
   *  a provider failure is caught internally and reported as a status, not an exception,
   *  consistent with the AI-service pattern in testing.md ("provider timeout... returns
   *  a stable error"). PL-009's only implementation is InAppChannelSender. */
  send(args: {
    readonly recipient: Recipient;
    readonly title: string;
    readonly body: string;
    readonly deepLink: string;
  }): Promise<DeliveryAttemptStatus>;
}

/** PL-009's only real implementation. "Sending" IN_APP means the Notification row
 *  already exists and is queryable; this sender's send() is a no-op that returns
 *  DELIVERED, matching FR-050's framing of delivery for this channel. */
class InAppChannelSender implements ChannelSender {
  readonly channel = "IN_APP";
  async send(): Promise<DeliveryAttemptStatus> { return "DELIVERED"; }
}

/** Registered for EMAIL, WHATSAPP, PUSH, SMS. FR-051, FR-052. Adding a real
 *  channel later means writing one new class with this same interface and
 *  swapping the registry entry; no other file changes. */
class NotImplementedChannelSender implements ChannelSender {
  constructor(readonly channel: Channel) {}
  async send(): Promise<DeliveryAttemptStatus> { return "NOT_IMPLEMENTED"; }
}

type ChannelSenderRegistry = ReadonlyMap<Channel, ChannelSender>;
```

### Preferences

```ts
/** One row per (userId, organizationId | null, category, channel).
 *  organizationId is null for a user-level row; non-null rows are written only
 *  by an Admin_Role member of that organization (SEC-002, FR-040, FR-045). */
interface PreferenceRow {
  readonly userId: string;
  readonly organizationId: string | null;
  readonly category: NotificationCategory;
  readonly channel: Channel;
  readonly enabled: boolean;      // meaningful only for IN_APP in PL-009 (FR-044)
}

/** Resolution order read -> user-level org-scoped row, then organization-level row,
 *  then configured default. Mirrors FR-041, FR-042. */
```

### Public API shapes (illustrative)

```ts
// GET /api/v1/activity, GET /api/v1/notifications  (cursor pagination, section 18 of the integration contract)
interface NotificationListItem {
  readonly id: string;
  readonly notificationType: string;
  readonly category: NotificationCategory;
  readonly title: string;
  readonly body: string;
  readonly deepLink: string;
  readonly readState: "UNREAD" | "READ";
  readonly readAt: string | null; // ISO 8601 UTC
  readonly createdAt: string;     // ISO 8601 UTC
}

// GET /api/v1/notifications/unread-count
interface UnreadCountResponse {
  readonly total: number;
  readonly byCategory: Readonly<Record<NotificationCategory, number>>;
}
```

Every response shape above carries no raw Source_Event payload field (`FR-036`) and no field named on `libs/contracts/src/private-data-guard.ts`'s forbidden list (`PRV-001`).

### Error handling building blocks

Reused from PL-000 without modification: `AppError`, `errorHandler`, `buildErrorEnvelope`, `badRequest`/`unauthorized`/`forbidden`/`notFound` helpers (`libs/backend/common/src/errors.ts`). New `AppError` factory functions added in this spec (not in `libs/backend/common`, because they are PL-009-specific stable codes): `policyNotConfigured`, `templateValidationFailed`, `deepLinkRejected`.

## Data Models

### Prisma schema additions (schema `notification`, delta over the PL-000 baseline)

```prisma
model Template {
  id                String   @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  notificationType  String   @map("notification_type")
  locale            String
  version           Int
  titlePattern      String   @map("title_pattern")
  bodyPattern       String   @map("body_pattern")
  isActive          Boolean  @default(true) @map("is_active")
  createdAt         DateTime @default(now()) @map("created_at") @db.Timestamptz(3)

  @@unique([notificationType, locale, version])
  @@index([notificationType, locale, isActive])
  @@map("template")
}

model Preference {
  userId         String  @map("user_id")
  organizationId String? @map("organization_id") // null = user-level row
  category       String
  channel        String
  enabled        Boolean
  updatedAt      DateTime @updatedAt @map("updated_at") @db.Timestamptz(3)

  @@id([userId, organizationId, category, channel])
  @@map("preference")
}

model Notification {
  id               String    @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  userId           String    @map("user_id")
  organizationId   String?   @map("organization_id")
  notificationType String    @map("notification_type")
  category         String
  title            String
  body             String
  deepLink         String    @map("deep_link")
  readState        String    @default("UNREAD") @map("read_state")
  readAt           DateTime? @map("read_at") @db.Timestamptz(3)
  sourceEventId    String    @map("source_event_id") @db.Uuid
  createdAt        DateTime  @default(now()) @map("created_at") @db.Timestamptz(3)

  @@index([userId, organizationId, createdAt])
  @@index([userId, organizationId, category, readState])
  @@map("notification")
}

model DeliveryAttempt {
  id             String   @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  notificationId String?  @map("notification_id") @db.Uuid // null for a SUPPRESSED_BY_PREFERENCE/TEMPLATE_MISSING row with no Notification created
  channel        String
  status         String   // DELIVERED | SUPPRESSED_BY_PREFERENCE | TEMPLATE_MISSING | NOT_IMPLEMENTED | FAILED
  attemptNumber  Int      @default(1) @map("attempt_number")
  createdAt      DateTime @default(now()) @map("created_at") @db.Timestamptz(3)

  @@index([notificationId])
  @@map("delivery_attempt")
}
```

`Outbox`, `Inbox` and `AuditEvent` are the existing PL-000 baseline models and are not redefined here. The Inbox's `consumer` value is `"notification-service"` for every event this service handles (FR-001). Database roles stay `notification_rt` (DML on schema `notification`, no DDL; `SELECT`/`INSERT` only on `audit_event`) and `notification_mig` (DDL on schema `notification` only), per the existing bootstrap mechanism. No change to `database/notification/bootstrap.sql` is anticipated.

### Policy configuration (fails closed when unset)

```ts
interface NotificationPolicyConfig {
  readonly defaultChannelEnabled?: Readonly<Record<NotificationCategory, boolean>>; // OD-03
  readonly fallbackLocale?: string;        // OD-04
  readonly listDefaultLimit: number;       // engineering value, may ship with a default (A-09)
  readonly listMaxLimit: number;           // engineering value, may ship with a default (A-09)
  readonly consumerMaxRetries?: number;    // engineering value, PL-000 CONSUMER_MAX_RETRIES
  readonly consumerBackoffMs?: number;     // engineering value, PL-000 CONSUMER_BACKOFF_MS
}
```

Every policy field (`defaultChannelEnabled`, `fallbackLocale`) is optional at the type level on purpose: a missing field is a real, representable state (`POLICY_NOT_CONFIGURED`), not an implementation accident. `listDefaultLimit`/`listMaxLimit` and the retry/backoff values are engineering values and may ship with a sensible default; every policy field has no default anywhere in code.

### Event payloads consumed (no new schema owned by this service)

PL-009 defines no new event type and owns no event schema. It consumes the already-registered schemas at `libs/contracts/events/<EventType>.v1.schema.json` for the events in the requirements document's "Event consumption inventory." It emits only `AuditEventRecorded`, using the existing PL-000 shape, for Preference changes, Template changes and Dead_Letter routing decisions (`FR-060`, `FR-061`).

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Duplicate event delivery has no additional effect

For any Source_Event already recorded in the Inbox under `(eventId, "notification-service")`, redelivering it any number of times SHALL leave the set of Notification, DeliveryAttempt and AuditEvent rows unchanged from their state after the first delivery.
**Validates: Requirements FR-001, FR-002, FR-009, AC-002**

### Property 2: Role targeting is exactly the declared set

For any Notification_Type and any Recipient whose role is outside that Notification_Type's declared Role_Target, no Notification SHALL be created for that Recipient from any event of that type; for any Recipient whose role is inside the Role_Target and whose Preference permits the channel, a Notification SHALL be created.
**Validates: Requirements FR-004, FR-007, AC-005**

### Property 3: Preference suppression creates no Notification

For any Recipient and any Notification_Category whose `IN_APP` Preference resolves to disabled, processing a Source_Event that would otherwise notify that Recipient SHALL create no Notification row and SHALL create exactly one DeliveryAttempt with status `SUPPRESSED_BY_PREFERENCE`.
**Validates: Requirements FR-006, AC-004**

### Property 4: Template rendering is deterministic and allow-list-bound

For any Template and any placeholder map containing exactly the Template's allowed Placeholder_Fields, rendering SHALL always produce the same title and body for the same inputs, and for any placeholder map containing a field outside the Notification_Type's allow-list, Template validation SHALL reject it before activation.
**Validates: Requirements FR-020, FR-021, FR-022, AC-010**

### Property 5: Deep links never carry a forbidden field

For any Notification_Type's Deep_Link pattern and any placeholder map, the constructed Deep_Link SHALL contain only identifier-shaped values from the declared allow-list and SHALL never contain a field recognized by `findPrivateData` or a free-text value.
**Validates: Requirements FR-024, PRV-001, PRV-002, AC-011**

### Property 6: Mark-read is idempotent

For any Notification and any number of repeated mark-read requests from its Recipient, the Read_State SHALL become and remain `READ` with the `readAt` timestamp of the first such request, and every repeated request SHALL succeed without changing `readAt`.
**Validates: Requirements FR-032, FR-034, NFR-006, AC-008**

### Property 7: Mark-all-read affects exactly the matching unread set

For any Recipient, any Notification_Category filter and any set of Notifications, invoking mark-all-read SHALL set `READ` on exactly the Notifications that were `UNREAD`, addressed to that Recipient, and matching the filter at request time, and SHALL leave every other Notification's Read_State unchanged.
**Validates: Requirements FR-033, AC-009**

### Property 8: Recipient isolation holds for every read

For any two distinct Recipients, no list, detail, or unread-count response for one Recipient SHALL include a Notification addressed to the other.
**Validates: Requirements FR-031, SEC-003, SEC-004, AC-006, AC-007**

### Property 9: Stored content never carries private data

For any rendered Notification title, body or Deep_Link, and for any registered Template, a scan with `findPrivateData` SHALL find nothing, and any content that would produce a finding SHALL be rejected before storage.
**Validates: Requirements PRV-001, PRV-002, AC-012**

### Property 10: Missing template produces no partial notification

For any Notification_Type and Locale combination with no active Template and no active Template for the configured fallback Locale, processing an event that would use that combination SHALL create no Notification row and SHALL create exactly one DeliveryAttempt with status `TEMPLATE_MISSING`.
**Validates: Requirements FR-023, AC-020**

### Property 11: Channel delivery-attempt accounting is exhaustive and exclusive

For any Notification created across any configured set of Channels for its Notification_Type, exactly one DeliveryAttempt SHALL exist per configured Channel, with status `DELIVERED` for `IN_APP` and `NOT_IMPLEMENTED` for every one of `EMAIL`, `WHATSAPP`, `PUSH`, `SMS` configured but not yet backed by a registered `ChannelSender` implementation.
**Validates: Requirements FR-050, FR-051, FR-052, AC-016, AC-017**

### Reflection on property coverage

`FR-003`/`FR-054` (schema-invalid events go straight to Dead_Letter with no Inbox row) is not a separate property because it is the boundary case of Property 1 where the event is rejected before Inbox recording rather than after; it is covered as an integration/messaging test (`testing.md`'s mandatory messaging suite), consistent with how `pl-006-marketplace-matching`'s design treats its own equivalent case. `FR-008`/`FR-053` (bounded retry then dead-letter on a handler exception) is infrastructure behavior of the shared `AmqpConsumer` already verified by PL-000's own test suite; PL-009 verifies only that its own handler re-raises rather than swallows an error, which is an integration test, not a property, because the behavior does not vary meaningfully with input (it is the same retry/backoff schedule regardless of payload). `FR-040`–`FR-045` (Preference storage shape, admin-only organization writes) is exercised as Property 3's preference-resolution half plus authorization unit/integration tests (`SEC-002`, `FS-004`) rather than a thirteenth property, since the resolution logic itself is already Property 3 and the authorization check is a specific access-control example, not a universally-quantified transformation. `FR-060`/`FR-061` (audit writing) is an integration test against the real database (append-only enforcement is already Property 21's equivalent pattern in `pl-003`, reused here as an integration test rather than re-derived as a property, since this service's audit obligation is narrower: three operation kinds, not the open-ended FR-110 list of `pl-003`).

## Error Handling

### Failure modes

| Failure | Behavior |
|---|---|
| Missing/invalid/expired user token | `UNAUTHENTICATED` (401) / `TOKEN_EXPIRED` (401) (FS-001, FS-002) |
| Notification/Preference belongs to another Recipient | `NOT_FOUND` (404), Audit_Event `DENIED` written (FS-003, Property 8) |
| Non-Admin_Role organization Preference write | `FORBIDDEN` (403) (FS-004) |
| Invalid request body/query | `VALIDATION_FAILED` (400) with field-level `details.issues` (FS-005) |
| Template references a Placeholder_Field outside the allow-list | `VALIDATION_FAILED` (400) (FS-006, Property 4) |
| Deep_Link pattern would carry a forbidden field | `VALIDATION_FAILED` (400) (FS-007, Property 5) |
| Policy value unset (default channel enablement, fallback locale) | `POLICY_NOT_CONFIGURED` (503) at the dependent endpoint or event handler (FS-008) |
| No Template in Recipient Locale or fallback Locale | No error surfaced to any caller; DeliveryAttempt `TEMPLATE_MISSING` recorded (FS-009, Property 10) |
| Event fails schema validation | Routed to Dead_Letter, no retry, no Inbox row (FS-010) |
| Event handler throws, retries exhausted | Routed to Dead_Letter after configured retry limit (FS-011) |
| Database unavailable | `UPSTREAM_UNAVAILABLE` (503) (FS-012) |
| RabbitMQ unavailable | Outbox rows stay unpublished (only `AuditEventRecorded` uses the Outbox); `/ready` reports `degraded` (FS-013) |
| Private-data-guard finding on Template or rendered Notification | Storage rejected, `INTERNAL_ERROR` (500) surfaced without the offending value in the response or log (FS-014, Property 9) |
| Mark-read on an already-read Notification | Success, no error (FS-015, Property 6) |

### Risks

- **Recipient resolution depends entirely on event payload completeness.** Because PL-009 never calls another service synchronously (`DO-005`), a Notification_Type whose Recipient cannot be determined from the event payload alone (for example, "notify every NGO eligible for this donation") cannot be implemented without either a producing-service payload change or a reconsideration of this boundary; `OD-05` flags the one case already known (`DonationPublished`).
- **Fulfillment and Impact consumers do not exist yet.** The event consumption inventory lists events from specs that are not yet written (`OD-06`). Tasks for those consumers are explicitly not claimed as implemented until the owning spec publishes a schema; the risk is scope creep if a future spec's event shape does not match what this design assumed.
- **Template content is free text under administrative control, not end-user input.** The private-data guard and the Deep_Link allow-list are the only mechanical defenses against an administrator accidentally authoring a Template that embeds a forbidden field; there is no field-level encryption or review workflow in PL-009 (no Verification_Case-style human review exists for Templates).
- **Locale resolution has no real source yet.** `A-03`/`OD-04` mean every Notification renders in the single configured fallback Locale until Organization's Membership_Snapshot exposes a per-user locale; this is a usability gap, not a correctness gap, since the architecture already treats Notification as a projection.
- **No real-time transport.** Clients must poll `/api/v1/notifications/unread-count` and `/api/v1/activity`; `OD-09` leaves WebSocket/SSE/push for a later decision, so perceived notification latency depends on client polling interval, not this service's processing latency.

## Testing Strategy

### Unit tests (domain layer, no I/O)

- Role targeting: every Notification_Type against every Platform_Role, confirming the declared Role_Target and nothing else.
- Preference resolution: every combination of (no row, user-level row, organization-level row, no configured default) and the resulting enabled/disabled/`POLICY_NOT_CONFIGURED` outcome.
- Template rendering: known input/output pairs; a placeholder outside the allow-list rejected at validation time, not at render time.
- Deep_Link construction: every Notification_Type's pattern with a valid placeholder map, and with a forbidden-field or free-text placeholder map, confirming rejection.
- Private-data-guard integration: a crafted Template/rendered-content fixture containing a forbidden field name, confirming `validateTemplate` and the render-time guard both catch it.

### Integration tests (real PostgreSQL container, per `testing.md`)

- Inbox uniqueness: two concurrent deliveries of the same `eventId` for `notification-service`; exactly one effect.
- `notification_rt` cannot run DDL; cannot read another service's schema; cannot UPDATE/DELETE `audit_event`. `notification_mig` cannot read another service's schema.
- Mark-all-read transactionality: concurrent mark-all-read and a new event arriving mid-transaction do not corrupt Read_State counts.
- Dead-letter routing: a deliberately malformed event payload for each registered event type is dead-lettered, per `libs/contracts/events/<EventType>.v1.schema.json`.

### Contract tests

- Runtime responses of every route in `openapi.yaml` validate against the OpenAPI schemas (`API-004`).
- Every consumed event schema reference resolves to the producing service's actual published schema file (a build-time check, not a runtime one), so a producing spec's schema change is caught before a consumer silently stops matching.

### Concurrency tests (`testing.md` pattern)

- Two simultaneous mark-all-read requests for the same Recipient and category.
- Two simultaneous deliveries of the same event (Property 1).

### Privacy tests (mandatory, per `testing.md`)

- Notifications contain no private address or contact: run `findPrivateData` over every fixture Notification, Template and Deep_Link (Property 9).
- Recipient isolation: user A cannot read, mark-read, or see in unread-count any Notification addressed to user B, including across organizations (Property 8).
- Disclosure (none in PL-009 beyond the owner's own Notifications) is consistent with `no-store` guidance only where the response would otherwise be cacheable; PL-009's notification lists carry no signed URL or exact address, so no dedicated `no-store` header test beyond the standard error-envelope test is needed.

### Property-based tests

Each Correctness Property above is implemented as a single property-based test using `fast-check` (already a workspace dependency). Minimum 100 iterations per test. Each test is tagged:

```
// Feature: pl-009-notification-activity, Property 2: Role targeting is exactly the declared set
```

Generators: random `(NotificationType, PlatformRole)` pairs over the finite catalog (Property 2); random Preference-row presence/absence combinations (Property 3); random placeholder maps, including ones deliberately missing or adding a field (Properties 4, 5); random Notification sets with random Read_State and category assignment (Properties 6, 7); random two-Recipient fixtures (Property 8); random byte/string content including crafted private-data patterns (Property 9); random Locale/Template-presence combinations (Property 10); random Channel-configuration sets per Notification_Type (Property 11). None of these calls a real database or a real message broker; domain-layer properties run against pure functions, and application-layer properties run against in-memory repository test doubles.

### Dual testing approach

Unit tests cover one example per boundary (a specific illegal placeholder, a specific missing template) and the non-concurrent happy path; property tests cover the full input space of each universally-quantified behavior (every role/type pair, arbitrary placeholder maps, arbitrary Read_State sets). Concurrency and privacy tests are a distinct, mandatory layer per `testing.md` and are not folded into the property-test count.

## Deployment considerations

No new deployable is introduced; `apps/services/notification-service` already has a `Dockerfile`, `project.json` and is already a member of `docker-compose.yml`'s service set from PL-000. PL-009 adds: the `db:migrate` target runs the new baseline-delta migration through `notification_mig`; new environment variables (default channel enablement, fallback locale, pagination bounds) are added to `.env.example` as placeholders only, with no value and no default for any policy field; no change to the Dockerfile, no new deployable, no cloud resource provisioned by this spec (`tech.md`, Out of scope).

## Service boundaries and data ownership

| Concern | Owner | Boundary rule |
|---|---|---|
| Organization, donation, reservation, fulfillment, impact truth | Their owning service | Notification_Service never reads their schema and never calls their API; it reads only event payloads it has already consumed (DO-003). |
| Notifications, delivery attempts, templates, preferences, read state, idempotency, outbox, inbox, audit | Notification_Service, schema `notification` | Single writer (DO-001). No other service reads this schema; this service exposes no `/internal/v1` route in PL-009 because it has no synchronous caller (DO-005). |
| Email, WhatsApp, push, SMS provider accounts and credentials | Not owned by any service in PL-009 | `ChannelSender` port exists; no credential, API key or device token is stored until a later spec implements a channel (OD-01). |
