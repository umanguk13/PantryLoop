# Requirements Document

## Introduction

PL-004 delivers the Donation Service domain: donor-side creation, drafting, editing, validation, publication, pausing, cancellation and expiration of a donation listing; food category, name, description, quantity and unit; the donor's food condition, preparation date, use-by, storage, handling and allergen declarations; images with private storage, signed URLs and EXIF/GPS stripping; pickup availability and collection deadline; the public/private pickup location split; quantity, status and revision history; donor ownership and organization-status checks; the internal reservability and snapshot contracts that Reservation, Matching and Fulfillment consume; and the events the service produces and consumes. It builds on the `apps/services/donation-service` skeleton delivered in PL-000 (health, readiness, metrics, correlation, error envelope, baseline `outbox`, `inbox` and `audit_event` tables), on the Gateway and shared authentication library of PL-002, and on the Organization context contracts of PL-003.

The Donation Service owns the authoritative donation record and the original donor-declared quantity. Reservation owns reservations, Fulfillment owns pickup, delivery and reconciliation, Impact owns verified impact, Organization owns donor organization status and membership, Matching owns marketplace discovery and eligibility. One active reservation per donation exists, for the whole quantity, and no split allocation exists. After a reservation exists, no content edit is possible without a controlled path. No general donation API returns an exact private address. AI output is advisory, and donor-confirmed values override it.

Status: DRAFT, waiting for Product Owner review. Items that need a Product Owner decision proceed on a documented assumption (section "Assumptions") and are listed in "Open decisions for Product Owner". No undecided value from `business-rules.md` ("Not decided yet") is invented in this document. Every behavior that depends on an undecided value fails closed with the stable code `POLICY_NOT_CONFIGURED` or rejects the operation, and never applies a guessed default.

Depends on `.kiro/specs/pl-000-foundation` (skeleton, outbox/inbox, audit table, contracts), `.kiro/specs/pl-002-api-gateway-auth-authorization` (JWKS user-token middleware, service-identity verifier, route policy, rate-limit classes), `.kiro/specs/pl-003-organization-membership-verification` (membership check, membership snapshot, eligibility snapshot, organization events) and ADR-0002, ADR-0003, ADR-0005, ADR-0006 and ADR-0007 (all Proposed).

ID namespaces in this document are local to PL-004: `FR` functional, `NFR` non-functional, `SEC` security, `PRV` privacy, `DO` data ownership, `API` API, `EVT` event, `FS` failure scenario, `A` assumption, `OD` open decision, `AC` acceptance criterion. IDs are stable and are never renumbered or reused.

## Glossary

- **Donation_Service**: The Node.js/Express/TypeScript service at `apps/services/donation-service`, owning PostgreSQL schema `donation`, runtime role `donation_rt` and migration role `donation_mig`.
- **Gateway**: The `apps/api-gateway` application. It authenticates, routes and rate-limits, and holds no domain data.
- **Organization_Service**: The service owning organizations, memberships and verification status (PL-003). The Donation_Service reaches it only through its Internal_API.
- **Donation**: One listing of one food item by one donor Organization. A Donation is the aggregate that the Donation_Service owns.
- **Donor_Organization**: The Organization of type DONOR that owns a Donation, identified by `donorOrganizationId`.
- **Donor_Role**: `DONOR_ADMIN` or `DONOR_STAFF`, held through an `ACTIVE` Membership in the Donor_Organization.
- **Platform_Admin**: A user holding `PLATFORM_ADMIN`. A Platform_Admin acts under their own identity and holds no Membership.
- **Listing_Status**: One of `DRAFT`, `PUBLISHED`, `PAUSED`, `CANCELLED`, `EXPIRED`. Owned by the Donation_Service.
- **Availability_Status**: One of `AVAILABLE`, `RESERVED`, `COMPLETED`. Changed only after the Donation_Service consumes the matching event or applies its own compensation.
- **Hold**: A reason, other than a donor pause, that makes a Donation non-reservable: `ORGANIZATION_SUSPENDED`, `FOOD_SAFETY_CONCERN` or `ADMIN_MODERATION`. A Hold is independent of Listing_Status.
- **Reservable**: The state in which Listing_Status is `PUBLISHED`, Availability_Status is `AVAILABLE`, no Hold is active, the current time is earlier than the Collection_Deadline, and the current quantity is positive.
- **Reservability_Snapshot**: The internal view of one Donation that Reservation uses at reserve time. It contains no private data.
- **Donation_Snapshot**: The internal view of one Donation for projections and consumers. It contains no private data.
- **Content_Field**: A donor-declared field of a Donation: food name, description, category, quantity, unit, food condition, allergen declaration, preparation date, use-by date, storage codes, handling codes, collection window, collection deadline, pickup location, images.
- **Edit_Lock**: The rule that rejects every Content_Field change while Availability_Status is `RESERVED`.
- **Original_Quantity**: The quantity and unit declared by the donor at the first publication of a Donation. It is immutable after that moment.
- **Current_Quantity**: The quantity and unit that apply now. It equals the Original_Quantity until a permitted edit changes it.
- **Quantity_History**: Append-only record of the Original_Quantity declaration and every later Current_Quantity change.
- **Food_Condition_Declaration**: The donor's declared condition code of the food (catalog value, open decision OD-03).
- **Allergen_Declaration**: The donor's declared allergen state: `LISTED` with allergen codes, `NONE_DECLARED`, or `UNKNOWN`. An absent value means not declared.
- **Collection_Window**: The interval from the optional collection start time to the Collection_Deadline during which pickup is offered.
- **Collection_Deadline**: The UTC instant after which the Donation is no longer offered for collection.
- **Public_Location**: Approximate coordinates, a public label and a locality label of a pickup location. Safe for marketplace display.
- **Private_Location**: Exact address, exact coordinates and pickup instructions of a pickup location. Restricted. Stored in a table separate from Public_Location.
- **Donor_Declaration**: The record that a Donor_Role user confirmed the declared values at a specific Donation version under a declaration policy version.
- **Field_Provenance**: Per-field record of whether a value was entered by the donor or is an AI suggestion that the donor confirmed.
- **Catalog**: Versioned reference data supplied by the Product Owner (categories, units, food conditions, allergens, storage codes, handling codes). Absent catalogs are an open decision.
- **Policy_Value**: A configuration value that the Product Owner decides (coordinate precision, signed-URL expiry, image limits, declaration policy version, catalogs).
- **Image**: A photo of the food attached to a Donation. Bytes live in a private Supabase Storage bucket, metadata in the `donation` schema.
- **Signed_URL**: A short-lived URL for one stored object that the Donation_Service issues.
- **Tenant_Scope**: The Organization identifier derived from the authenticated caller's own `ACTIVE` Membership, applied to every organization-scoped data access.
- **Internal_API**: Routes under `/internal/v1`, reachable only on the private network and protected by Service_Tokens.
- **Service_Token**: A short-lived signed token carrying caller, audience and scopes, verified through `ServiceIdentityVerifier` from `libs/backend/common`.
- **Outbox**: The transactional table that records an event in the same transaction as the state change.
- **Inbox**: The table that records processed events per consumer to make consumption idempotent.
- **Idempotency_Key**: A client-supplied `Idempotency-Key` header value that makes a retried write safe.
- **Audit_Event**: A row in the append-only `audit_event` table of the `donation` schema. It carries no private address or contact data.
- **Safe_Error_Envelope**: The `{ error: { code, message, correlationId, details? } }` response shape with a stable code.

## Requirements

### Objective

Provide a tenant-isolated, privacy-preserving Donation Service so that donor organizations can list surplus food with explicit, donor-confirmed declarations, so that verified NGOs can discover accurate public listing data, and so that Reservation, Matching, Fulfillment, Notification and Impact consume stable internal contracts and events without reading donation data directly.

### Business context

PantryLoop is a food-rescue orchestration platform. A donation is the root of the rescue workflow: surplus food, AI-assisted listing, donor confirmation, eligible NGO discovery, reservation, self-pickup or delivery, recipient receipt, verified completion, impact (`product.md`). PantryLoop is not a food safety authority. Donors declare the condition, dates, storage, handling and allergens, and the platform records the declaration and the donor's confirmation. The platform does not certify or infer safety (`business-rules.md`). Exact pickup addresses are the highest privacy risk (`security.md`), so this spec separates public and private location data from the first migration. Launch context is India-first, Gujarat-first, demo in Ahmedabad, with synthetic labelled demo data only. This spec makes no claim of real donors, real NGO partnerships, meals delivered or food rescued.

### Scope

In PL-004:

- Donation creation as a draft, editing, validation, publication, pause, resume, cancellation and expiration, with a pure Listing_Status machine and Availability_Status transitions applied only from events.
- Food category, name, description, Current_Quantity and unit, Original_Quantity capture, Food_Condition_Declaration, Allergen_Declaration, preparation date, use-by date, storage codes, handling codes, Collection_Window and Collection_Deadline.
- Donor confirmation through a Donor_Declaration record, and Field_Provenance so that donor-confirmed values override AI suggestions.
- Pickup location with the Public_Location and Private_Location split, and the public-label guard.
- Images: upload through the service, validation, EXIF and GPS stripping, private storage, Signed_URL access.
- Donor ownership, Donor_Role authorization, Tenant_Scope and live Donor_Organization status checks through the Organization_Service Internal_API.
- Edit_Lock after reservation, and the compensation when a reservation races with an edit.
- Holds from organization suspension, food-safety incidents and administrator moderation.
- Quantity_History, status history, revision history and audit history read endpoints.
- Internal_API: reservability snapshot, donation snapshot, bulk snapshots for projection rebuild, owner-side private-location read (ADR-0002 gated).
- Event production (`DonationPublished`, `DonationUpdated`, `DonationPaused`, `DonationCancelled`, `DonationExpired`, `ReservationRejectedByDonation`, `AuditEventRecorded`) and consumption (`DonationReserved`, `ReservationCancelled`, `ReservationExpired`, `DonationCompleted`, `OrganizationSuspended`, `OrganizationReactivated`, `IncidentOpened`, `IncidentResolved`) through the Outbox and Inbox.
- Expiration sweeper.
- OpenAPI for public and internal routes, event schemas, Prisma schema and migration, bootstrap SQL review, tests per `testing.md`.
- Gateway route-policy, body-size and rate-limit change requests (a change request to PL-002 artifacts, not a rewrite).

### Out of scope

- Reservation, Matching, Fulfillment, Notification and Impact behavior. Those services consume the contracts defined here.
- Marketplace discovery, ranking, eligibility and explanations (`/api/v1/marketplace` belongs to Matching).
- The AI Intelligence service, its prompts, providers, timeouts and its endpoints. PL-004 records Field_Provenance and enforces the advisory rule only.
- The controlled approval workflow for edits after reservation (open decision OD-09). PL-004 enforces the Edit_Lock only.
- Address disclosure to NGO collectors or delivery operators (ADR-0002, Fulfillment-owned grants). PL-004 provides only the owner-side internal read, which stays blocked until ADR-0002 is Accepted.
- Verified impact calculation, handed-over, delivered or recipient-received quantities (Fulfillment and Impact).
- Notification content and delivery (notification scope is undecided).
- Angular screens, Capacitor and Electron behavior (PL-001 and later feature specs).
- Food-safety certification, AI detection of expiry, temperature or contamination, autonomous dispatch, payments, POS integration, split donations, multi-item donations, recurring donations.
- Credential, session and token issuance (Supabase Auth; PL-002).
- Provisioning of any cloud resource, Supabase project, bucket or database host. Nothing is provisioned by this spec.
- Retention and deletion policy values, timeouts, cancellation windows, minimum lead times, SLOs and any other value listed under "Not decided yet" in `business-rules.md`.
- PL-015. This spec does not create or reference any PL-015 artifact.

### Actors

- **Donor admin and donor staff** (`DONOR_ADMIN`, `DONOR_STAFF`): Create, edit, publish, pause, resume and cancel Donations of their own Donor_Organization.
- **NGO member** (`NGO_ADMIN`, `NGO_STAFF`) of a `VERIFIED` NGO: Reads the public view of a `PUBLISHED` Donation and its images.
- **Platform_Admin**: Reads any Donation (public shape plus declared fields), places and releases moderation Holds, reads audit history.
- **Gateway**: Routes `/api/v1/donations`, forwards the active-organization header, never exposes `/internal`.
- **Organization_Service**: Answers membership and organization-status calls.
- **Other domain services** (Reservation, Matching, Fulfillment, Impact, Notification): Call the Internal_API with Service_Tokens and consume or emit events.
- **AI Intelligence service**: Provides suggestions to the client. It never writes to the Donation_Service.
- **Product Owner**: Decides the open decisions below.

### Functional requirements

#### Creation and drafts

- FR-001. WHEN an authenticated user with an active account and an `ACTIVE` Donor_Role Membership in a Donor_Organization whose status permits drafting submits a creation request with a food name and a valid Idempotency_Key, THE Donation_Service SHALL create one Donation with Listing_Status `DRAFT`, Availability_Status `AVAILABLE`, version 1 and the Donor_Organization taken from the verified Membership, and SHALL write the status history row, the Audit_Event and no event, in a single database transaction.
- FR-002. IF a creation request carries no Idempotency_Key, THEN THE Donation_Service SHALL reject it with HTTP 400 and the stable code `IDEMPOTENCY_KEY_REQUIRED`.
- FR-003. WHEN a creation request repeats an earlier Idempotency_Key from the same user and Donor_Organization with an identical payload, THE Donation_Service SHALL return the original response and SHALL create no second Donation, history row or Audit_Event.
- FR-004. IF a creation request reuses an Idempotency_Key from the same user and Donor_Organization with a different payload, THEN THE Donation_Service SHALL reject it with HTTP 422 and the stable code `IDEMPOTENCY_KEY_REUSED`.
- FR-005. IF the Organization of the active context is not of type DONOR (derived from the Membership role), THEN THE Donation_Service SHALL reject the request with HTTP 422 and the stable code `ORGANIZATION_TYPE_NOT_ALLOWED`.
- FR-006. WHILE the Donor_Organization has status `SUSPENDED`, THE Donation_Service SHALL reject every create, edit, publish, resume and image or location write by its members with HTTP 403 and the stable code `ORGANIZATION_SUSPENDED`, and SHALL still permit cancellation of the Donation by an `ACTIVE` Donor_Role member.
- FR-007. IF the Donor_Organization has status `REJECTED`, THEN THE Donation_Service SHALL reject create, edit, publish and resume with HTTP 403 and the stable code `ORGANIZATION_NOT_VERIFIED`.
- FR-008. THE Donation_Service SHALL accept a draft with only the food name, and SHALL validate every other field at the boundary when present, so that an incomplete draft is valid and an invalid value is never stored.
- FR-009. IF the calling user's account status is `DISABLED`, THEN THE Donation_Service SHALL reject every request with `FORBIDDEN`.

#### Editing

- FR-010. WHEN a Donor_Role member submits an edit with the current `expectedVersion` for a Donation in Listing_Status `DRAFT`, `PUBLISHED` or `PAUSED` and Availability_Status `AVAILABLE`, THE Donation_Service SHALL apply the edit, increment the Donation version, and append a revision row naming the changed fields.
- FR-011. IF an edit carries an `expectedVersion` that differs from the stored version, THEN THE Donation_Service SHALL reject it with HTTP 409 and the stable code `VERSION_CONFLICT`, and SHALL change nothing.
- FR-012. WHEN a donor submits a value for a Content_Field that carries an AI suggestion, THE Donation_Service SHALL store the donor's value, record Field_Provenance for that field as the donor-confirmed value, and SHALL discard the suggestion.
- FR-013. WHILE Availability_Status is `RESERVED`, THE Donation_Service SHALL reject every Content_Field change (edit, location write, image upload and image deletion) with HTTP 409 and the stable code `EDIT_LOCKED_BY_RESERVATION`, regardless of the submitted `expectedVersion`, and SHALL leave the Donation unchanged.
- FR-014. IF an edit is attempted on a Donation in Listing_Status `CANCELLED` or `EXPIRED`, or in Availability_Status `COMPLETED`, THEN THE Donation_Service SHALL reject it with HTTP 409 and the stable code `DONATION_NOT_EDITABLE`.
- FR-015. WHEN a Donor_Role member edits a Content_Field of a `PUBLISHED` Donation, THE Donation_Service SHALL require a confirmation carrying the current declaration policy version, SHALL store a new Donor_Declaration for the resulting version, and SHALL emit `DonationUpdated` in the same transaction.
- FR-016. IF an edit of a `PUBLISHED` Donation would leave it failing the publication completeness check of FR-061, THEN THE Donation_Service SHALL reject the edit with `DONATION_INCOMPLETE` and SHALL change nothing.
- FR-017. WHEN an edit changes no value, THE Donation_Service SHALL return the current representation, SHALL NOT increment the version and SHALL emit no event.

#### Field rules

- FR-020. THE Donation_Service SHALL require the food name to be a non-blank Unicode string whose trimmed length is within the configured technical limit.
- FR-021. THE Donation_Service SHALL accept an optional description whose length is within the configured technical limit, and SHALL return it as UTF-8 without altering its content.
- FR-022. WHEN a Donation is published, THE Donation_Service SHALL validate the category code against the configured category Catalog, and IF the Catalog is not configured, THEN THE Donation_Service SHALL reject publication with `POLICY_NOT_CONFIGURED`.
- FR-023. THE Donation_Service SHALL accept a quantity only as a finite decimal greater than zero together with a unit code, and SHALL reject a zero, negative, non-finite or unit-less quantity with `VALIDATION_FAILED`.
- FR-024. WHEN a Donation is published for the first time, THE Donation_Service SHALL record the Original_Quantity and unit exactly as the donor confirmed them, SHALL never modify them afterward, and SHALL append a `ORIGINAL_DECLARED` row to the Quantity_History.
- FR-025. WHEN an edit changes the Current_Quantity or unit, THE Donation_Service SHALL append a `CHANGED` row to the Quantity_History holding the previous value, the new value, the actor and the Donation version, in the same transaction.
- FR-026. THE Donation_Service SHALL store the Food_Condition_Declaration as a code, and WHERE the food-condition Catalog is configured, THE Donation_Service SHALL reject a code outside it with `VALIDATION_FAILED`.
- FR-027. THE Donation_Service SHALL store the Allergen_Declaration as `LISTED` with distinct allergen codes, `NONE_DECLARED` or `UNKNOWN`, and SHALL reject `LISTED` with an empty code list and `NONE_DECLARED` or `UNKNOWN` with a non-empty code list.
- FR-028. IF a preparation date is later than the current time, or a use-by date is earlier than the preparation date, or a Collection_Deadline is later than the use-by date when both are present, THEN THE Donation_Service SHALL reject the request with `VALIDATION_FAILED` and field-level issues.
- FR-029. THE Donation_Service SHALL store storage codes and handling codes as sets of distinct codes, and WHERE the matching Catalog is configured, SHALL reject a code outside it with `VALIDATION_FAILED`.
- FR-030. THE Donation_Service SHALL store the Collection_Window start and the Collection_Deadline in UTC, and SHALL reject a window whose start is later than its deadline with `VALIDATION_FAILED`.
- FR-031. THE Donation_Service SHALL store Field_Provenance per Content_Field, and SHALL accept a Content_Field value only from an authenticated Donor_Role request, so that no AI suggestion, event or service call becomes a stored value without a donor request.

#### Pickup location

- FR-040. WHEN a Donor_Role member writes a pickup location with exact address, exact coordinates, pickup instructions, public label and locality label, THE Donation_Service SHALL store the Private_Location and the derived Public_Location in separate tables in one transaction.
- FR-041. THE Donation_Service SHALL derive the approximate public coordinates by a deterministic function of the exact coordinates and the configured precision, so that repeated writes reveal no more than one approximation.
- FR-042. IF the configured public-coordinate precision is not set, THEN THE Donation_Service SHALL reject location writes with HTTP 503 and the stable code `POLICY_NOT_CONFIGURED`.
- FR-043. IF the public label or locality label contains the normalized exact address line or the postal code verbatim, THEN THE Donation_Service SHALL reject the write with HTTP 422 and the stable code `PUBLIC_LABEL_CONTAINS_PRIVATE_DATA`.
- FR-044. THE Donation_Service SHALL return the Private_Location only through the dedicated private-location read to Donor_Role members of the owning Donor_Organization, with `Cache-Control: no-store` and an Audit_Event, and through FR-093.
- FR-045. THE Donation_Service SHALL refuse every Platform_Admin and every NGO member a read of the Private_Location through the public API, and SHALL respond `NOT_FOUND`.
- FR-046. THE Donation_Service SHALL use response shapes in which Public_Location fields and Private_Location fields never share one object, and SHALL include only the Public_Location in every Donation representation.
- FR-047. IF coordinates are non-finite, or latitude is outside -90 to 90, or longitude is outside -180 to 180, or the address line is blank, THEN THE Donation_Service SHALL reject the write with `VALIDATION_FAILED`.
- FR-048. WHEN a location write changes a `PUBLISHED` Donation, THE Donation_Service SHALL increment the Donation version and emit `DonationUpdated` carrying only the Public_Location.

#### Images

- FR-050. WHEN a Donor_Role member uploads an image to an editable Donation, THE Donation_Service SHALL validate declared content type, size and magic bytes against the configured image policy before storing any byte.
- FR-051. IF an uploaded file fails content-type, size or magic-byte validation, THEN THE Donation_Service SHALL reject it with the stable code `IMAGE_REJECTED` (or `PAYLOAD_TOO_LARGE`) and SHALL store no bytes and no metadata.
- FR-052. IF the allowed image types, maximum image size or maximum image count is not configured, THEN THE Donation_Service SHALL reject uploads with `POLICY_NOT_CONFIGURED`.
- FR-053. WHEN an image passes validation, THE Donation_Service SHALL strip EXIF and GPS metadata by re-encoding the image, SHALL store only the stripped copy under an opaque object key in the private bucket, and SHALL retain no original with metadata.
- FR-054. WHEN a caller allowed by FR-056 requests image access, THE Donation_Service SHALL return a Signed_URL with the configured expiry and `Cache-Control: no-store`, and IF the expiry is not configured, THEN THE Donation_Service SHALL reject with `POLICY_NOT_CONFIGURED`.
- FR-055. WHEN a Donor_Role member deletes an image of an editable Donation, THE Donation_Service SHALL remove the stored object and mark the metadata deleted.
- FR-056. THE Donation_Service SHALL allow image access only to Donor_Role members of the Donor_Organization, to a Platform_Admin, and, for a `PUBLISHED` Donation, to members of a `VERIFIED` NGO Organization, and SHALL respond `NOT_FOUND` to every other caller.
- FR-057. WHEN an image change alters the image set of a `PUBLISHED` Donation, THE Donation_Service SHALL increment the version and emit `DonationUpdated` carrying image identifiers and no URL.
- FR-058. IF the database commit fails after the object was stored, THEN THE Donation_Service SHALL delete the stored object and SHALL leave no metadata row.

#### Publication, pause, resume, cancel

- FR-060. WHEN a Donor_Role member publishes a Donation in Listing_Status `DRAFT` with the current `expectedVersion` and a confirmation carrying the current declaration policy version, THE Donation_Service SHALL set Listing_Status `PUBLISHED`, record the Original_Quantity (FR-024), store a Donor_Declaration for that version, append status history, write an Audit_Event and emit `DonationPublished`, in one transaction.
- FR-061. THE Donation_Service SHALL permit publication only when the food name, a configured-Catalog category, a positive quantity and unit, a pickup location (private and public rows), a Collection_Deadline later than the current time, and the donor confirmation are present, and IF any is missing or invalid, THEN THE Donation_Service SHALL reject with HTTP 422 and the stable code `DONATION_INCOMPLETE` naming the missing field codes only.
- FR-062. IF the Donor_Organization status is not `VERIFIED` at publication or resumption, THEN THE Donation_Service SHALL reject with HTTP 403 and the stable code `ORGANIZATION_NOT_VERIFIED`, or `ORGANIZATION_SUSPENDED` when the status is `SUSPENDED`.
- FR-063. IF the declaration policy version is not configured, THEN THE Donation_Service SHALL reject publication and edits of `PUBLISHED` Donations with `POLICY_NOT_CONFIGURED`.
- FR-064. WHEN a Donor_Role member pauses a `PUBLISHED` Donation whose Availability_Status is `AVAILABLE`, THE Donation_Service SHALL set `PAUSED` and emit `DonationPaused` with pause kind `DONOR`.
- FR-065. WHEN a Donor_Role member resumes a Donation paused by `DONOR`, THE Donation_Service SHALL re-run FR-061 and FR-062, set `PUBLISHED` and emit `DonationUpdated`.
- FR-066. WHEN a Donor_Role member cancels a Donation in Listing_Status `DRAFT`, `PUBLISHED` or `PAUSED` that is not in Availability_Status `COMPLETED`, with a reason code, THE Donation_Service SHALL set `CANCELLED`, record reason and actor, append status history, and emit `DonationCancelled` only if the Donation was published at least once.
- FR-067. THE Donation_Service SHALL apply only the Listing_Status transitions of the table "Listing_Status transitions" below, and SHALL fail every other transition with HTTP 409 and the stable code `INVALID_STATE_TRANSITION`.
- FR-068. WHEN the current time reaches the Collection_Deadline of a Donation in Listing_Status `PUBLISHED` or `PAUSED` and Availability_Status `AVAILABLE`, THE Donation_Service SHALL set `EXPIRED`, record the system actor and emit `DonationExpired` exactly once.
- FR-069. WHILE the current time is not earlier than the Collection_Deadline, THE Donation_Service SHALL report the Donation as not Reservable in every snapshot, independent of whether the expiration sweeper has run.
- FR-070. WHEN two expiration sweepers run concurrently, THE Donation_Service SHALL expire each eligible Donation once and emit its event once.
- FR-071. THE Donation_Service SHALL keep `CANCELLED` and `EXPIRED` terminal: no edit, publish, resume or reservation is permitted afterward.

**Listing_Status transitions** (all others fail with `INVALID_STATE_TRANSITION`):

| From | To | Trigger | Actor |
|---|---|---|---|
| `DRAFT` | `PUBLISHED` | publish | Donor_Role |
| `DRAFT` | `CANCELLED` | cancel (discard) | Donor_Role |
| `PUBLISHED` | `PAUSED` | pause (Availability `AVAILABLE`) | Donor_Role |
| `PAUSED` | `PUBLISHED` | resume (pause kind `DONOR`) | Donor_Role |
| `PUBLISHED` | `CANCELLED` | cancel | Donor_Role |
| `PAUSED` | `CANCELLED` | cancel | Donor_Role |
| `PUBLISHED` | `EXPIRED` | deadline reached (Availability `AVAILABLE`) | system |
| `PAUSED` | `EXPIRED` | deadline reached (Availability `AVAILABLE`) | system |

#### Reservation interplay

- FR-080. WHEN the Donation_Service consumes `DonationReserved`, THE Donation_Service SHALL lock the Donation row, and IF Listing_Status is `PUBLISHED`, Availability_Status is `AVAILABLE`, no Hold is active, the time is earlier than the Collection_Deadline and the Donation version equals the `validatedDonationVersion` in the event, THEN THE Donation_Service SHALL set Availability_Status `RESERVED`, store the reservation identifier and append status history, and OTHERWISE SHALL emit `ReservationRejectedByDonation` with a reason code and change nothing else.
- FR-081. WHEN the Donation_Service consumes `ReservationCancelled` or `ReservationExpired` whose reservation identifier equals the stored reservation identifier, THE Donation_Service SHALL set Availability_Status `AVAILABLE`, clear the reservation identifier and append status history, and SHALL ignore the event when the identifier differs or the Donation is not `RESERVED`.
- FR-082. WHEN the Donation_Service consumes `DonationCompleted` for a `RESERVED` Donation, THE Donation_Service SHALL set Availability_Status `COMPLETED`, which is terminal, and SHALL make the Donation not Reservable.
- FR-083. WHEN the Donation_Service consumes `OrganizationSuspended` for a Donor_Organization, THE Donation_Service SHALL place an `ORGANIZATION_SUSPENDED` Hold on every `PUBLISHED` or `PAUSED` Donation of that Organization and emit `DonationPaused` with pause kind `HOLD` once per Donation.
- FR-084. WHEN the Donation_Service consumes `OrganizationReactivated` for a Donor_Organization, THE Donation_Service SHALL release the `ORGANIZATION_SUSPENDED` Holds of that Organization and emit `DonationUpdated` for each Donation whose Reservable state changed.
- FR-085. WHEN the Donation_Service consumes `IncidentOpened` that names a Donation, THE Donation_Service SHALL place a `FOOD_SAFETY_CONCERN` Hold on it, emit `DonationPaused` with pause kind `HOLD` unless a Hold was already active, and SHALL leave Availability_Status unchanged.
- FR-086. WHEN a Platform_Admin places a moderation Hold with a reason code, THE Donation_Service SHALL place an `ADMIN_MODERATION` Hold, write an Audit_Event under that administrator's identity and emit `DonationPaused` with pause kind `HOLD`, and WHEN a Platform_Admin releases it, SHALL release the Hold and emit `DonationUpdated`.
- FR-087. THE Donation_Service SHALL permit release of `FOOD_SAFETY_CONCERN` and `ADMIN_MODERATION` Holds only to a Platform_Admin, and SHALL NOT release them on `IncidentResolved`, which the Donation_Service records in the status history only.
- FR-088. WHILE any Hold is active, THE Donation_Service SHALL report the Donation as not Reservable and SHALL reject resume.
- FR-089. WHEN the Donation_Service consumes an event for an unknown Donation, an event it has already processed, or an event older than the state it holds, THE Donation_Service SHALL apply no change and SHALL record the event in the Inbox.

#### Internal contracts

- FR-090. WHEN the Internal_API receives a Reservability_Snapshot request with a Service_Token of scope `donation:read-reservability`, THE Donation_Service SHALL compute it from the authoritative row at request time and SHALL return donation identifier, version, Donor_Organization identifier, Listing_Status, Availability_Status, active Hold codes, Collection_Window, Collection_Deadline, Current_Quantity and unit, category code, a `reservable` boolean and every reason code that makes it false.
- FR-091. WHEN the Internal_API receives a Donation_Snapshot request with scope `donation:read-snapshot`, THE Donation_Service SHALL return the declared fields, Original_Quantity, Current_Quantity, the Public_Location, image identifiers, version and status fields, and SHALL include no Private_Location, pickup instruction, creator identity, Signed_URL or Donor_Declaration text.
- FR-092. WHEN the Internal_API receives a bulk-snapshot request, THE Donation_Service SHALL return Donation_Snapshots ordered by a stable key with an opaque cursor, so that a consumer can rebuild a projection.
- FR-093. WHERE ADR-0002 is Accepted, WHEN Fulfillment calls the Internal_API for the Private_Location with a Service_Token of scope `location:read-private` and a purpose reference, THE Donation_Service SHALL return it with `Cache-Control: no-store` and SHALL write an Audit_Event carrying no address.
- FR-094. IF the Donation_Service cannot read the authoritative row or the Donor_Organization status for a Reservability_Snapshot, THEN THE Donation_Service SHALL respond with HTTP 503 and the stable code `UPSTREAM_UNAVAILABLE` and SHALL never answer `reservable: true` from a cache.

#### Public reads and history

- FR-100. WHEN a Donor_Role member requests the Donations of their active Organization, THE Donation_Service SHALL return only Donations whose Donor_Organization equals the Tenant_Scope, filtered by optional Listing_Status and Availability_Status, with cursor pagination.
- FR-101. WHEN a Donor_Role member or Platform_Admin requests one Donation, THE Donation_Service SHALL return the declared record and Public_Location with no Private_Location.
- FR-102. WHEN a member of a `VERIFIED` NGO Organization requests the public view of a `PUBLISHED` Donation, THE Donation_Service SHALL return only public listing fields, and SHALL respond `NOT_FOUND` for every other Listing_Status.
- FR-103. IF a caller references a Donation owned by an Organization in which the caller holds no `ACTIVE` Donor_Role Membership and no other permitted role, THEN THE Donation_Service SHALL respond `NOT_FOUND` and SHALL write a `DENIED` Audit_Event.
- FR-104. WHEN a Donor_Role member or Platform_Admin requests the history of a Donation, THE Donation_Service SHALL return status history, Quantity_History and revision rows in stable order with cursor pagination.
- FR-105. WHEN an authenticated user requests the reference data, THE Donation_Service SHALL return each configured Catalog with its version, and for an unconfigured Catalog SHALL return `configured: false` and no values.
- FR-106. THE Donation_Service SHALL derive Tenant_Scope from the authenticated user's own `ACTIVE` Membership, validated through the Organization_Service on every request, and SHALL ignore a client-supplied organization identifier for authorization.

#### Authorization and audit

- FR-110. THE Donation_Service SHALL permit `DONOR_ADMIN` and `DONOR_STAFF` the same Donation actions on their own Donor_Organization's Donations (create, edit, location, images, publish, pause, resume, cancel, read, history).
- FR-111. THE Donation_Service SHALL permit a Platform_Admin only to read Donations (declared record and Public_Location), read history and audit, and place or release moderation Holds.
- FR-112. THE Donation_Service SHALL check, on every protected request, authentication, active account, Membership, role, Organization status, resource ownership and the purpose of the call, and SHALL treat UI hiding and Gateway routing as non-authoritative.
- FR-113. IF the Organization_Service is unavailable or returns an indeterminate answer, THEN THE Donation_Service SHALL reject the protected request with HTTP 503 and the stable code `UPSTREAM_UNAVAILABLE`, and SHALL NOT fall back to a cached Membership.
- FR-120. THE Donation_Service SHALL write an Audit_Event, in the same transaction as the change, for every creation, edit, location write, private-location read, image upload, deletion and access request for a non-published Donation, publication, pause, resume, cancellation, expiration, Hold placement and release, and reservation-driven availability change.
- FR-121. IF an authenticated caller attempts a cross-tenant access, an unauthorized role action or an edit while `EDIT_LOCKED_BY_RESERVATION` applies, THEN THE Donation_Service SHALL write an Audit_Event with outcome `DENIED` that carries no private data.
- FR-122. WHEN a Donor_Role member with `DONOR_ADMIN` or a Platform_Admin requests audit history for a Donation, THE Donation_Service SHALL return its Audit_Events with cursor pagination.
- FR-123. THE Donation_Service SHALL emit `AuditEventRecorded` through the Outbox for every Audit_Event, with a payload that carries no private address or contact data.

### Non-functional requirements

- NFR-001. THE Donation_Service SHALL compile under the workspace's strict TypeScript configuration with no `any` lacking a justified comment.
- NFR-002. THE Donation_Service SHALL keep domain rules (Listing_Status and Availability_Status machines, Hold rules, Edit_Lock, Reservable, publication completeness, quantity rules, date rules, coordinate approximation, public-label guard, saga decision on `DonationReserved`) in the domain layer with no framework or ORM imports, and SHALL cover them with pure unit tests.
- NFR-003. THE Donation_Service SHALL validate every external input at the boundary with Zod and SHALL return the Safe_Error_Envelope for every failure.
- NFR-004. THE Donation_Service SHALL write all logs as structured JSON carrying the correlation ID, SHALL redact secrets through `libs/backend/common`, and SHALL never log tokens, Signed_URLs, exact addresses, pickup instructions, coordinates, phone numbers or emails.
- NFR-005. THE Donation_Service SHALL store timestamps in UTC.
- NFR-006. THE Donation_Service SHALL make every retry-prone write idempotent through an Idempotency_Key, a state check or a natural unique constraint.
- NFR-007. THE Donation_Service SHALL apply cursor pagination to every list endpoint using the convention of `docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md` section 18, with the default and maximum `limit` set by configuration.
- NFR-008. THE Donation_Service SHALL accept Unicode in names, descriptions and labels and SHALL return UTF-8.
- NFR-009. THE Donation_Service SHALL expose no behavior that requires the Gateway to be trusted as the only check.
- NFR-010. THE Donation_Service SHALL start with technical configuration (database, JWKS, issuer, audience, Organization_Service base URL, Storage) validated and SHALL refuse to start on invalid technical configuration, while Policy_Values left unset SHALL fail only the dependent endpoint with `POLICY_NOT_CONFIGURED`.
- NFR-011. THE Donation_Service SHALL perform each lifecycle write under a row lock or a version check so that two concurrent writes to one Donation never both commit from the same version.
- NFR-012. THE Donation_Service SHALL set no response-time or availability target, because service-level objectives are undecided (OD-24).

### Security requirements

- SEC-001. THE Donation_Service SHALL authenticate every `/api/v1` request through the shared user-token middleware, accepting only a token with a non-empty `sub` and `role` equal to `authenticated`.
- SEC-002. THE Donation_Service SHALL authorize every `/api/v1` request on account status, Membership, role, Organization status, ownership and purpose (FR-112).
- SEC-003. THE Donation_Service SHALL scope every Donation query on a user-initiated path by Tenant_Scope through repository methods that require a Tenant_Scope argument, with no user-path method that fetches a donor-owned row by identifier alone. The Internal_API reads and the NGO public read are the only exceptions and are scoped by Service_Token scope or by the `PUBLISHED` rule.
- SEC-004. IF a caller references a Donation, image or history row of a tenant in which the caller holds no permitted role, THEN THE Donation_Service SHALL respond `NOT_FOUND` and write a `DENIED` Audit_Event.
- SEC-005. THE Donation_Service SHALL authenticate every `/internal/v1` request through a Service_Token verified by `ServiceIdentityVerifier`, checking audience and every required scope, and SHALL reject any `/internal/v1` request that carries only a user token.
- SEC-006. THE Donation_Service SHALL authenticate its own calls to the Organization_Service with short-lived Service_Tokens of the scopes `organization:read-membership`.
- SEC-007. THE Donation_Service SHALL keep the Supabase service-role key on the server only, use it only for Storage operations, and keep it out of every response, log, event and error detail.
- SEC-008. THE Donation_Service SHALL configure the `donation_rt` role with DML on its own schema and no DDL, `donation_mig` with DDL on its own schema, and neither role with rights on another service schema.
- SEC-009. THE Donation_Service SHALL grant `donation_rt` only INSERT and SELECT on `audit_event`, `donation_status_history`, `donation_quantity_history`, `donation_revision` and `donor_declaration`, so that update and delete are rejected by the database.
- SEC-010. THE Donation_Service SHALL rate-limit image upload, private-location read and publication through the Gateway `sensitive` class and through its own limits.
- SEC-011. THE Donation_Service SHALL set `Cache-Control: no-store` on every response that contains a Private_Location, a Signed_URL or image access data.
- SEC-012. THE Donation_Service SHALL limit request body size per route, with a larger limit only on the image upload route, and SHALL reject an oversized body with `PAYLOAD_TOO_LARGE`.
- SEC-013. THE Donation_Service SHALL never use a client-supplied URL, path or object key when reading or writing Storage, and SHALL generate every object key itself.

### Privacy requirements

- PRV-001. THE Donation_Service SHALL never return a Private_Location, pickup instruction or exact coordinate in any create, edit, read, list, history, snapshot, public-view, event, log, audit, notification-bound or error payload, except the dedicated private-location read (FR-044) and the ADR-0002-gated internal read (FR-093).
- PRV-002. THE Donation_Service SHALL release a Private_Location to a collector or operator only through the Fulfillment-owned grant flow of ADR-0002, using FR-093 as the owner-side read, and SHALL never copy it into another schema or event.
- PRV-003. THE Donation_Service SHALL record a Donor_Declaration containing user, Donor_Organization, purpose `DONATION_LISTING_DECLARATION`, declaration policy version, timestamp and Donation version for every publication and for every edit of a `PUBLISHED` Donation.
- PRV-004. THE Donation_Service SHALL strip EXIF and GPS metadata from uploaded images before storing them and before any image reaches the AI service, and SHALL retain no original with metadata.
- PRV-005. THE Donation_Service SHALL keep the image bucket private and unreadable by clients, reachable only through Signed_URLs that the service issues, and SHALL never place a Signed_URL in a log, event, audit row or notification.
- PRV-006. THE Donation_Service SHALL keep event payload field names clear of the forbidden names recognised by `libs/contracts/src/private-data-guard.ts`.
- PRV-007. THE Donation_Service SHALL reveal no donor staff identity (creator, editor) to NGO members or in any event payload.
- PRV-008. WHEN a Membership is removed, THE Donation_Service SHALL end that user's access to the Donor_Organization's private data for the next request.
- PRV-009. THE Donation_Service SHALL keep the donor's public display name out of Donation payloads and events, because the Organization_Service owns it and Matching resolves it.
- PRV-010. THE Donation_Service SHALL treat pickup instructions as Private_Location data because instructions can contain personal contact details.

### Data ownership requirements

- DO-001. THE Donation_Service SHALL own and be the only writer of the data of schema `donation`: donations, public and private locations, images, holds, status history, quantity history, revision history, Donor_Declarations, Field_Provenance, idempotency records, outbox, inbox and audit events.
- DO-002. THE Donation_Service SHALL use only schema `donation`, through roles `donation_rt` (runtime) and `donation_mig` (migration), and SHALL never read another service's schema.
- DO-003. THE Donation_Service SHALL own the Donation image bytes in a private Supabase Storage bucket and SHALL own no other bucket.
- DO-004. THE Donation_Service SHALL NOT own organization, membership, reservation, fulfillment, handover, receipt, impact, matching or notification data.
- DO-005. THE Donation_Service SHALL own the Original_Quantity and the Current_Quantity, and SHALL NOT own reserved, handed-over, partner-collected, delivered, recipient-received or verified-completed quantities.
- DO-006. THE Donation_Service SHALL serve other services only through its Internal_API and events, and SHALL not import or share ORM models with another service.
- DO-007. THE Donation_Service SHALL treat copies of Donation data in Matching and Reservation as projections that never authorize a state change.
- DO-008. THE Donation_Service SHALL NOT store credentials, tokens or Supabase session data.

### API requirements

- API-001. THE Donation_Service SHALL serve all public routes under `/api/v1/donations`, because the Gateway routes that prefix to this service (PL-002 R1), and SHALL document them in `apps/services/donation-service/openapi.yaml` (OpenAPI 3.x).
- API-002. THE Donation_Service SHALL serve all Internal_API routes under `/internal/v1`, documented in the same OpenAPI file under a distinct tag, and SHALL never be routed by the Gateway.
- API-003. THE Donation_Service SHALL require `Idempotency-Key` on `POST /api/v1/donations`, publish, pause, resume, cancel and image upload, and SHALL accept it on every other creating `POST`.
- API-004. THE Donation_Service SHALL use `expectedVersion` for optimistic concurrency on edit, publish, pause, resume and cancel.
- API-005. THE Donation_Service SHALL return the Safe_Error_Envelope for every error and SHALL use stable codes in UPPER_SNAKE_CASE.
- API-006. THE Donation_Service SHALL validate its runtime responses against the OpenAPI document in contract tests.
- API-007. THE Donation_Service SHALL list the route set in section "API route inventory" below and SHALL add no undocumented route.
- API-008. THE Donation_Service SHALL read the active-organization identifier from the Gateway-forwarded header `X-Active-Organization-Id` and SHALL validate it against the caller's live Memberships.
- API-009. THE Donation_Service SHALL pass the `Accept-Language` header through without localizing error messages.

**API route inventory** (public, behind the Gateway; every route is authenticated; `{id}` is the donation identifier):

| Area | Method and path | Allowed actors |
|---|---|---|
| Create | `POST /api/v1/donations` | Donor_Role |
| List | `GET /api/v1/donations` (active organization; `?scope=all` for Platform_Admin) | Donor_Role, Platform_Admin for `all` |
| Read | `GET /api/v1/donations/{id}` | Donor_Role of the owner, Platform_Admin |
| Public view | `GET /api/v1/donations/{id}/public` | Donor_Role of the owner, Platform_Admin, member of a `VERIFIED` NGO (`PUBLISHED` only) |
| Edit | `PATCH /api/v1/donations/{id}` | Donor_Role |
| Location | `PUT /api/v1/donations/{id}/pickup-location`, `GET /api/v1/donations/{id}/pickup-location` | Donor_Role (read is private shape, `no-store`) |
| Images | `POST /api/v1/donations/{id}/images`, `GET /api/v1/donations/{id}/images`, `DELETE /api/v1/donations/{id}/images/{imageId}`, `GET /api/v1/donations/{id}/images/{imageId}/access` | Donor_Role write; read and access per FR-056 |
| Lifecycle | `POST /api/v1/donations/{id}/publish`, `/pause`, `/resume`, `/cancel` | Donor_Role |
| Moderation | `POST /api/v1/donations/{id}/holds`, `DELETE /api/v1/donations/{id}/holds/{holdId}` | Platform_Admin |
| History | `GET /api/v1/donations/{id}/history` | Donor_Role, Platform_Admin |
| Audit | `GET /api/v1/donations/{id}/audit-events` | `DONOR_ADMIN`, Platform_Admin |
| Reference data | `GET /api/v1/donations/reference-data` | Any authenticated user |

**Internal route inventory** (`/internal/v1`, Service_Token required, scopes are proposals):

| Method and path | Scope | Consumer |
|---|---|---|
| `GET /internal/v1/donations/{id}/reservability` | `donation:read-reservability` | Reservation |
| `GET /internal/v1/donations/{id}/snapshot` | `donation:read-snapshot` | Reservation, Matching, Fulfillment, Impact |
| `GET /internal/v1/donations/snapshots?cursor=&limit=` | `donation:read-snapshot` | Matching (projection rebuild) |
| `GET /internal/v1/donations/{id}/private-location?purposeRef=` | `location:read-private` | Fulfillment (blocked until ADR-0002 Accepted) |

### Event requirements

- EVT-001. THE Donation_Service SHALL write every event to the Outbox in the same transaction as the state change, using the PL-000 envelope (`eventId`, `eventType`, `schemaVersion`, `occurredAt`, `correlationId`, `causationId`, `producer`, `aggregateId`, `payload`).
- EVT-002. THE Donation_Service SHALL include the Donation version as `aggregateVersion` in every event payload, so that consumers can ignore stale and duplicate events.
- EVT-003. THE Donation_Service SHALL publish only these events: `DonationPublished`, `DonationPaused`, `ReservationRejectedByDonation` (PL-000 design), `DonationUpdated`, `DonationCancelled`, `DonationExpired`, `AuditEventRecorded` (PL-000 design proposals).
- EVT-004. THE Donation_Service SHALL define one JSON Schema per event payload at `libs/contracts/events/<EventType>.v1.schema.json` and SHALL validate every outgoing event against it before the Outbox write.
- EVT-005. THE Donation_Service SHALL keep exact addresses, pickup instructions, exact coordinates, creator identities, Signed_URLs and declaration text out of every event payload.
- EVT-006. THE Donation_Service SHALL set the `correlationId` of every event from the originating request or from the consumed event, and SHALL carry it in the AMQP header `correlationId`.
- EVT-007. THE Donation_Service SHALL consume `DonationReserved`, `ReservationCancelled`, `ReservationExpired`, `DonationCompleted`, `OrganizationSuspended`, `OrganizationReactivated`, `IncidentOpened` and `IncidentResolved` through the Inbox, SHALL process each event once per consumer, and SHALL send a message that fails validation or exhausts bounded retries to the dead-letter queue.
- EVT-008. WHEN the same state change is retried with the same Idempotency_Key, THE Donation_Service SHALL emit its events once.
- EVT-009. THE Donation_Service SHALL include in `DonationPublished` the Original_Quantity and unit, so that Impact can record the listed quantity.
- EVT-010. THE Donation_Service SHALL include in `DonationUpdated`, `DonationPaused` and `DonationExpired` the `reservable` boolean and the version, so that Matching can update its discovery projection without calling back.

### Failure scenarios

| ID | Scenario | Stable code | HTTP status |
|---|---|---|---|
| FS-001 | Missing, malformed or wrong-role token | `UNAUTHENTICATED` | 401 |
| FS-002 | Expired token | `TOKEN_EXPIRED` | 401 |
| FS-003 | Account disabled, or role insufficient inside own Organization | `FORBIDDEN` | 403 |
| FS-004 | Donation of another tenant, or does not exist, or not visible to the caller | `NOT_FOUND` | 404 |
| FS-005 | Donor organization suspended, write by member | `ORGANIZATION_SUSPENDED` | 403 |
| FS-006 | Donor organization not verified for publish, resume or (REJECTED) writes | `ORGANIZATION_NOT_VERIFIED` | 403 |
| FS-007 | Organization is not of type DONOR | `ORGANIZATION_TYPE_NOT_ALLOWED` | 422 |
| FS-008 | Invalid body or query | `VALIDATION_FAILED` | 400 |
| FS-009 | Missing Idempotency-Key | `IDEMPOTENCY_KEY_REQUIRED` | 400 |
| FS-010 | Idempotency-Key reused with a different payload | `IDEMPOTENCY_KEY_REUSED` | 422 |
| FS-011 | Stale `expectedVersion` | `VERSION_CONFLICT` | 409 |
| FS-012 | Illegal Listing_Status transition or lost race | `INVALID_STATE_TRANSITION` | 409 |
| FS-013 | Edit while a reservation is active | `EDIT_LOCKED_BY_RESERVATION` | 409 |
| FS-014 | Donation cancelled, expired or completed, edit attempted | `DONATION_NOT_EDITABLE` | 409 |
| FS-015 | Publication or edit leaves required fields missing | `DONATION_INCOMPLETE` | 422 |
| FS-016 | Public or locality label contains private address text | `PUBLIC_LABEL_CONTAINS_PRIVATE_DATA` | 422 |
| FS-017 | Image fails type, size or magic-byte check | `IMAGE_REJECTED` | 422 |
| FS-018 | Body larger than the route limit | `PAYLOAD_TOO_LARGE` | 413 |
| FS-019 | Policy value not configured | `POLICY_NOT_CONFIGURED` | 503 |
| FS-020 | Storage (Supabase) unavailable during upload or access | `STORAGE_UNAVAILABLE` | 503 |
| FS-021 | Database or Organization_Service unavailable | `UPSTREAM_UNAVAILABLE` | 503 |
| FS-022 | Rate limit exceeded | `RATE_LIMITED` | 429 |
| FS-023 | Internal call with user token only, wrong audience or missing scope | `FORBIDDEN` | 403 |
| FS-024 | Internal call with expired or malformed Service_Token | `UNAUTHENTICATED` | 401 |
| FS-025 | Hold release by a non-Platform_Admin | `FORBIDDEN` | 403 |
| FS-026 | RabbitMQ unavailable | Writes succeed, Outbox rows stay unpublished, `/ready` reports `degraded` | not applicable |
| FS-027 | Storage upload succeeded but database commit failed | Orphan object cleaned by compensating delete, no metadata row | not applicable |
| FS-028 | `DonationReserved` consumed but the Donation cannot be reserved | `ReservationRejectedByDonation` emitted with reason code | not applicable |
| FS-029 | Poison or invalid consumed message | Message routed to the dead-letter queue, no state change | not applicable |

### Dependencies

- PL-000: skeleton, `libs/backend/common` (errors, logger, correlation, outbox, inbox, health, service identity interface), `libs/contracts` (envelopes, private-data guard), Docker Compose PostgreSQL, Redis and RabbitMQ, baseline migration for the `donation` schema, `database/donation/bootstrap.sql`.
- PL-002: shared `AuthProvider` and user-token middleware, `JwtServiceIdentityVerifier`, route policy for the `donations` prefix, rate-limit classes, forwarding of `X-Active-Organization-Id`. Several are not yet implemented, so the PL-004 tasks that need them are marked blocked.
- PL-003: `GET /internal/v1/organizations/{id}/memberships/{userId}`, `GET /internal/v1/users/{userId}/membership-snapshot`, the events `OrganizationSuspended` and the proposed `OrganizationReactivated`. Until PL-003 lands, the Donation_Service uses an in-memory `OrganizationContextClient` double.
- Reservation spec (later): `DonationReserved` payload carrying `validatedDonationVersion` and `reservationId`, `ReservationCancelled` and `ReservationExpired` carrying the donation and reservation identifiers, and the use of the reservability internal call. This spec states the contract it needs and does not implement it.
- ADR-0002 (Proposed) for FR-093. ADR-0003, ADR-0005, ADR-0006 and ADR-0007 (Proposed) for ownership, internal auth, reservation integrity and event reliability.
- Supabase Storage (private bucket). No project, bucket or credential is created by this spec.
- Prisma 7 client and driver adapter, a multipart parser and an image re-encoder. None of these is installed for this service yet and each needs approval (OD-17).
- `docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md` for header names, pagination and error codes.

### Assumptions

- A-01. A Donation lists exactly one food item. Mixed meals are described in the name and description. Multi-item, recurring and split donations are not in Phase 1 (OD-22).
- A-02. `DONOR_ADMIN` and `DONOR_STAFF` hold the same Donation permissions. A restriction of publication or cancellation to `DONOR_ADMIN` is an open decision (OD-08).
- A-03. A draft needs only a food name. A `PENDING` Donor_Organization may create and edit drafts. Publication, resumption and every write of a `REJECTED` Donor_Organization require status `VERIFIED` or are rejected as FR-007 states. Only a `SUSPENDED` block is stated by `business-rules.md`; the rest is fail-closed (OD-08).
- A-04. Listing_Status and Availability_Status are two fields, as `architecture.md` assigns listing status to Donation and reservation status to Reservation. Holds are a third, independent concept so that a Hold can apply to a reserved Donation without corrupting either status.
- A-05. The Original_Quantity is fixed at first publication, because the blueprint's "listed" quantity is the quantity the donor confirmed when the listing became visible.
- A-06. While a reservation is active, every Content_Field is locked (FR-013). The meaning of a permitted "material edit" and the approval flow are open (OD-09).
- A-07. The expiration sweeper expires only `AVAILABLE` Donations. A `RESERVED` Donation past its deadline stays reserved, and Reservation and Fulfillment decide the outcome (OD-11).
- A-08. The donor enters a pickup location per Donation. Reuse of a saved Organization location happens in the client by reading the Organization's private location through the Organization API and submitting it again, and never by a service-to-service copy (OD-18).
- A-09. The public location is derived when the location is written. A draft without location is valid. A location write needs the coordinate precision Policy_Value (OD-04).
- A-10. Every Policy_Value listed in OD-01 to OD-07 is supplied by configuration or seeded reference data that the Product Owner provides. Unset values fail the dependent endpoint closed with `POLICY_NOT_CONFIGURED`. Technical limits (field lengths, pagination bounds, sweeper interval, decimal scale) are engineering values that may change without a Product Owner decision.
- A-11. Image bytes pass through the Donation_Service (multipart upload) so the server can validate magic bytes and strip metadata before storage. Signed upload URLs are not used.
- A-12. PostGIS functions are not needed in PL-004, because no spatial query runs in this service. Coordinates are stored as bounded decimals. Matching owns spatial queries.
- A-13. Every protected request calls the Organization_Service live. No Membership or status is cached.
- A-14. Marketplace discovery belongs to Matching. The Donation_Service serves only the `/public` detail view for a `PUBLISHED` Donation.
- A-15. The AI service returns suggestions to the client. The client submits values to the Donation_Service as ordinary donor requests, so no AI value is stored without a donor request.
- A-16. Local tests use the Docker Compose PostgreSQL/PostGIS container. Supabase PostgreSQL validation under ADR-0001 is not required to complete PL-004.
- A-17. A Hold does not change Listing_Status. A Hold makes the Donation not Reservable and the Donation_Service emits `DonationPaused` with pause kind `HOLD` to inform consumers.
- A-18. The `OrganizationReactivated` event does not exist in PL-000 and is a proposal of PL-003. If it is not accepted, `ORGANIZATION_SUSPENDED` Holds are released by a Platform_Admin only (OD-12, OD-15).

### Open decisions for Product Owner

Each item names the assumption used meanwhile. Fail-closed behavior is `POLICY_NOT_CONFIGURED` or a rejection, as stated. None of these values is set in this document.

- OD-01. Food category Catalog and per-category rules (for example which categories require a preparation date or a use-by date). Assumption: Catalog is empty, so publication fails with `POLICY_NOT_CONFIGURED`. Drafts accept well-formed codes only.
- OD-02. Unit Catalog, decimal scale and maximum quantity. Assumption: well-formed unit codes only, quantity bounded by a technical column limit, publication needs the unit Catalog.
- OD-03. Food condition, allergen, storage and handling Catalogs (shared with the NGO capability catalogs of PL-003 OD-09), and which declarations are mandatory at publication. Assumption: only the `business-rules.md` required fields are mandatory, and a Catalog that is configured is enforced.
- OD-04. Public coordinate precision and approximation method (shared with PL-003 OD-10), the locality representation (free text, Catalog or geocoder) and distance rules. Assumption: deterministic grid snapping with precision from configuration, locality label is donor text guarded by FR-043. Unset precision fails location writes closed.
- OD-05. Declaration policy version and text for the donor's food-condition declaration and confirmation, including the disclaimer that PantryLoop is not a food-safety authority. Assumption: version from seeded reference data, absent means publication and edits of `PUBLISHED` Donations fail closed.
- OD-06. Image policy: allowed types, maximum size, maximum count per Donation, whether at least one image is required, malware scanning, image retention. Assumption: no image is required, all limits come from configuration with no default, uploads fail closed.
- OD-07. Signed-URL expiry (`STORAGE_SIGNED_URL_TTL_SECONDS`) and the bucket name. Assumption: expiry from configuration with no default, image access fails closed.
- OD-08. Donor organization status rules (may a `PENDING` donor publish, what may a `REJECTED` donor do) and whether publication, cancellation or hold release are `DONOR_ADMIN` only. Assumption: A-02 and A-03.
- OD-09. The controlled approval path for material edits after reservation, the definition of "material", and who approves (recipient NGO, Reservation service, administrator). Assumption: every edit is locked and the donor cancels or asks for release.
- OD-10. Cancellation windows, reason catalog, effects on a reserved Donation, and cancellation after fulfillment has started. Assumption: cancellation is allowed until the Donation is `COMPLETED`, the reason is a well-formed code with optional note, and Reservation and Fulfillment react to `DonationCancelled`.
- OD-11. Expiry of reserved Donations past the deadline, minimum lead time between publication and deadline, maximum Collection_Window length, auto-expiry of old drafts. Assumption: A-07, no minimum or maximum, drafts never expire.
- OD-12. Effect of organization suspension on published, paused and reserved Donations, release on reactivation, release rules for food-safety holds, administrator moderation reasons and workflow. Assumption: FR-083 to FR-087, reserved Donations keep their reservation and are only marked not Reservable.
- OD-13. Retention and deletion for Donations, images, history, declarations and audit, including erasure requests. Assumption: nothing is deleted except image objects the donor deletes on editable Donations.
- OD-14. Acceptance of ADR-0002, which unblocks the private-location internal read.
- OD-15. Acceptance of the contract additions of this spec: the payloads of `DonationPublished`, `DonationUpdated`, `DonationPaused`, `DonationCancelled`, `DonationExpired` and `ReservationRejectedByDonation` (including `reservable`, pause kind and reason codes), the `validatedDonationVersion` field in `DonationReserved`, Donation as consumer of `OrganizationReactivated`, internal scopes, and the new stable error codes.
- OD-16. Gateway change requests: multipart body-size override for image upload, `sensitive` rate-limit entries for image upload, private-location read and publication, forwarding of `X-Active-Organization-Id` to the donation service.
- OD-17. Approval of new dependencies for this service: Prisma runtime client and adapter, multipart parser, image re-encoder, and the Storage access method.
- OD-18. Pickup contact person data, pickup instructions handling, and reuse of saved Organization locations. Assumption: no contact data is stored, instructions are Private_Location data.
- OD-19. Audit read-model host (PL-000 D9) and which audit actions donors may read. Assumption: local audit plus `AuditEventRecorded` only, `DONOR_ADMIN` reads the Donation's own audit.
- OD-20. Application-level encryption of Private_Location fields. Assumption: database encryption at rest and TLS in transit only.
- OD-21. How and when the AI Intelligence service is called and how provenance is shown. Assumption: A-15, provenance is recorded only.
- OD-22. Multi-item, recurring and bulk-upload donations. Assumption: not in Phase 1.
- OD-23. Which Donation events trigger notifications and with what content (notification scope is undecided).
- OD-24. Service-level objectives, including reservability call latency and sweeper cadence targets. None is set.

### Acceptance criteria

- AC-001. WHEN a creation request with a valid Idempotency_Key and a food name is submitted by an active Donor_Role member of a Donor_Organization that permits drafting, THE Donation_Service SHALL respond 201 with a Donation in `DRAFT`, `AVAILABLE`, version 1, and SHALL write one status history row, one Audit_Event and no Outbox event (FR-001).
- AC-002. WHEN the same creation request is replayed, THE Donation_Service SHALL return the original body and the database SHALL contain one Donation (FR-003).
- AC-003. WHEN a creation request omits the Idempotency_Key, THE Donation_Service SHALL respond 400 `IDEMPOTENCY_KEY_REQUIRED`, and WHEN the key is reused with a different payload, 422 `IDEMPOTENCY_KEY_REUSED` (FR-002, FR-004).
- AC-004. WHEN a caller of a non-DONOR Organization, a `SUSPENDED` Organization, a `REJECTED` Organization or a disabled account writes, THE Donation_Service SHALL respond with the codes `ORGANIZATION_TYPE_NOT_ALLOWED`, `ORGANIZATION_SUSPENDED`, `ORGANIZATION_NOT_VERIFIED` and `FORBIDDEN` respectively (FR-005, FR-006, FR-007, FR-009).
- AC-005. WHEN a user of Organization A requests any Donation, image or history row of Organization B by identifier, THE Donation_Service SHALL respond 404 and write a `DENIED` Audit_Event, for every route in the route inventory (SEC-004, FR-103).
- AC-006. WHEN an edit carries a stale `expectedVersion`, THE Donation_Service SHALL respond 409 `VERSION_CONFLICT` and change nothing, and WHEN two edits with the same `expectedVersion` run concurrently, one SHALL commit (FR-011, NFR-011).
- AC-007. WHEN a Donation lacks a required field or has an invalid one, THE Donation_Service SHALL respond 422 `DONATION_INCOMPLETE` naming only field codes on publication, and SHALL leave the Donation `DRAFT` (FR-061).
- AC-008. WHEN publication succeeds, THE Donation_Service SHALL store a Donor_Declaration for the version, SHALL emit `DonationPublished` once, and WHEN the declaration policy version is not configured SHALL respond 503 `POLICY_NOT_CONFIGURED` with no partial write (FR-060, FR-063, PRV-003).
- AC-009. WHEN a Donation is published, THE Donation_Service SHALL record the Original_Quantity and a later quantity edit SHALL change only the Current_Quantity and add a Quantity_History row, and no operation SHALL change the Original_Quantity (FR-024, FR-025).
- AC-010. WHEN a quantity is zero, negative, non-finite or has no unit, THE Donation_Service SHALL respond 400 `VALIDATION_FAILED` (FR-023).
- AC-011. WHEN any create, edit, read, list, history, public-view, snapshot, event, log or audit output is inspected, THE Donation_Service SHALL show no exact address, exact coordinate or pickup instruction (PRV-001).
- AC-012. WHEN a pickup location is written, THE Donation_Service SHALL store the private and public parts in different tables, SHALL derive the public coordinates deterministically, and SHALL reject a public label that contains the address line or postal code with 422 `PUBLIC_LABEL_CONTAINS_PRIVATE_DATA` (FR-040, FR-041, FR-043).
- AC-013. WHEN the private location is read, THE Donation_Service SHALL answer a Donor_Role member of the owner with `Cache-Control: no-store` and an Audit_Event, and SHALL answer every NGO member, Platform_Admin and other tenant with 404 (FR-044, FR-045).
- AC-014. WHEN an image with a mismatching magic number, disallowed type or excess size is uploaded, THE Donation_Service SHALL reject it and store nothing, and WHEN a JPEG with GPS metadata is uploaded, SHALL store a copy with no EXIF or GPS data (FR-050 to FR-053).
- AC-015. WHEN image access is requested, THE Donation_Service SHALL return an expiring Signed_URL with `Cache-Control: no-store` for an allowed caller, SHALL respond 404 for every other caller, and SHALL respond 503 `POLICY_NOT_CONFIGURED` when the expiry is unset (FR-054, FR-056).
- AC-016. WHEN pause, resume, cancel and expiry are applied to every Listing_Status and Availability_Status pair, THE Donation_Service SHALL permit exactly the transitions of the table "Listing_Status transitions" and emit the defined event exactly once per transition (FR-064 to FR-068).
- AC-017. WHEN a never-published draft is cancelled, THE Donation_Service SHALL emit no event, and WHEN a published Donation is cancelled, SHALL emit `DonationCancelled` once (FR-066).
- AC-018. WHEN the Collection_Deadline passes, THE Donation_Service SHALL report the Donation not Reservable immediately, SHALL expire eligible Donations within the sweeper's run, and SHALL expire each once under concurrent sweepers (FR-068 to FR-070).
- AC-019. WHEN a Donation is `RESERVED`, THE Donation_Service SHALL reject every edit, location write and image change with 409 `EDIT_LOCKED_BY_RESERVATION`, write a `DENIED` Audit_Event and leave the row unchanged (FR-013, FR-121).
- AC-020. WHEN an edit and a `DonationReserved` consumption race on one Donation, THE Donation_Service SHALL commit exactly one of them, and WHEN the edit wins, SHALL emit `ReservationRejectedByDonation` (FR-080, NFR-011).
- AC-021. WHEN `ReservationCancelled` or `ReservationExpired` is consumed for the stored reservation, THE Donation_Service SHALL return Availability_Status to `AVAILABLE` with all Content_Fields unchanged, and WHEN `DonationCompleted` is consumed, SHALL set `COMPLETED` (FR-081, FR-082).
- AC-022. WHEN `OrganizationSuspended` is consumed, THE Donation_Service SHALL make the Organization's published Donations not Reservable and emit one `DonationPaused` each, and WHEN `OrganizationReactivated` is consumed, SHALL release only the `ORGANIZATION_SUSPENDED` Holds (FR-083, FR-084).
- AC-023. WHEN `IncidentOpened` or a moderation Hold applies, THE Donation_Service SHALL make the Donation not Reservable, SHALL refuse release by a non-Platform_Admin with `FORBIDDEN`, and SHALL not release a food-safety Hold on `IncidentResolved` (FR-085 to FR-088).
- AC-024. WHEN the Internal_API reservability call is made, THE Donation_Service SHALL return `reservable` and all reason codes computed from the authoritative row, SHALL return 503 `UPSTREAM_UNAVAILABLE` when a dependency fails, and SHALL never answer `true` for a Donation that is past its deadline, held, reserved, paused or non-published (FR-090, FR-094).
- AC-025. WHEN the donation snapshot and bulk snapshot are requested, THE Donation_Service SHALL return no private data and SHALL page with a stable opaque cursor (FR-091, FR-092).
- AC-026. WHEN an Internal_API request carries only a user token, a wrong-audience token, a missing-scope token or an expired token, THE Donation_Service SHALL respond with the status and code of FS-023 or FS-024 and return no data (SEC-005).
- AC-027. WHEN ADR-0002 is not Accepted, THE Donation_Service SHALL not expose the private-location internal route, and WHEN it is Accepted, SHALL serve it with `no-store` and an Audit_Event (FR-093).
- AC-028. WHEN a state-changing operation commits, THE Donation_Service SHALL have written exactly its defined events to the Outbox with the originating `correlationId` and the resulting `aggregateVersion`, and WHEN it rolls back, SHALL have written none (EVT-001, EVT-002, EVT-006).
- AC-029. WHEN every emitted event payload is inspected, THE Donation_Service SHALL show no forbidden key and no private value under `libs/contracts/src/private-data-guard.ts` (EVT-005, PRV-006).
- AC-030. WHEN a consumed event is replayed or arrives out of order, THE Donation_Service SHALL create no duplicate effect, and WHEN a message is invalid or exhausts retries, SHALL route it to the dead-letter queue (EVT-007, FR-089).
- AC-031. WHEN `donation_rt` attempts UPDATE or DELETE on `audit_event`, `donation_status_history`, `donation_quantity_history`, `donation_revision` or `donor_declaration`, THE database SHALL reject it, and `donation_rt` and `donation_mig` SHALL have no access to another service's schema (SEC-008, SEC-009).
- AC-032. WHEN any Policy_Value is unset, THE Donation_Service SHALL respond 503 `POLICY_NOT_CONFIGURED` for the dependent operation and no partial write SHALL remain (FR-022, FR-042, FR-052, FR-054, FR-063).
- AC-033. WHEN an AI-suggested value exists for a Content_Field and the donor submits a different value, THE Donation_Service SHALL store the donor's value with donor-confirmed provenance, and no endpoint SHALL accept a Content_Field value from a Service_Token (FR-012, FR-031).
- AC-034. WHEN the history is requested, THE Donation_Service SHALL return status history, Quantity_History and revision rows in stable order for a Donor_Role member of the owner and a Platform_Admin, and 404 for others (FR-104).
- AC-035. WHEN the reference data is requested with no Catalog configured, THE Donation_Service SHALL return `configured: false` and no values for each Catalog (FR-105).
- AC-036. WHEN the repository is scanned for secrets and cloud provisioning artifacts, THE guard SHALL find none, and no undecided value from `business-rules.md` SHALL appear as a literal default in code (DO-004, A-10).
