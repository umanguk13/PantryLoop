# Requirements Document

## Introduction

PL-003 delivers the Organization Service domain: organization registration for the three organization types (DONOR, NGO, DELIVERY_PARTNER), public and private profiles, locations and service areas, memberships, invitations and role assignment, the organization context that the Gateway and other services consume, the verification workflow (documents, administrator review, rejection and resubmission, suspension and reactivation), NGO capabilities, audit history, status events and tenant isolation. It builds on the `apps/services/organization-service` skeleton delivered in PL-000 (health, readiness, metrics, correlation, error envelope, baseline `outbox`, `inbox` and `audit_event` tables) and on the Gateway and shared authentication library of PL-002.

Supabase Auth owns credentials and sessions. The Organization Service owns organization, membership and verification data and never stores passwords, refresh credentials or tokens. Private phone numbers, private emails and exact pickup addresses are never exposed by default.

Status: DRAFT, waiting for Product Owner review. Items that need a Product Owner decision proceed on a documented assumption (section "Assumptions") and are listed in "Open decisions for Product Owner". No undecided value from `business-rules.md` ("Not decided yet") is invented in this document.

Depends on `.kiro/specs/pl-000-foundation` (skeleton, outbox/inbox, audit table, contracts), `.kiro/specs/pl-002-api-gateway-auth-authorization` (JWKS user-token middleware, service-identity verifier, route policy, `OrganizationServiceClient` consumer contract) and ADR-0002 (Accepted), ADR-0003, ADR-0005 and ADR-0007 (Proposed).

ID namespaces in this document are local to PL-003: `FR` functional, `NFR` non-functional, `SEC` security, `PRV` privacy, `DO` data ownership, `API` API, `EVT` event, `FS` failure scenario, `A` assumption, `OD` open decision, `AC` acceptance criterion. IDs are stable and are never renumbered or reused.

## Glossary

- **Organization_Service**: The Node.js/Express/TypeScript service at `apps/services/organization-service`, owning PostgreSQL schema `organization`, runtime role `organization_rt` and migration role `organization_mig`.
- **Gateway**: The `apps/api-gateway` application. It authenticates, routes and rate-limits, and holds no domain data.
- **Supabase_Auth**: The identity provider that owns credentials, sessions and access tokens.
- **Organization**: A tenant of type DONOR, NGO or DELIVERY_PARTNER.
- **Organization_Type**: One of `DONOR`, `NGO`, `DELIVERY_PARTNER`.
- **Verification_Status**: One of `PENDING`, `VERIFIED`, `REJECTED`, `SUSPENDED`, held on the Organization.
- **Platform_Role**: One of `PLATFORM_ADMIN`, `DONOR_ADMIN`, `DONOR_STAFF`, `NGO_ADMIN`, `NGO_STAFF`, `DELIVERY_ADMIN`, `DELIVERY_OPERATOR`.
- **Organization_Role**: A Platform_Role other than `PLATFORM_ADMIN`, held through a Membership. `DONOR_ADMIN`, `NGO_ADMIN` and `DELIVERY_ADMIN` are the Admin_Roles.
- **Platform_Admin**: A user holding `PLATFORM_ADMIN`. A Platform_Admin has no Membership in any Organization.
- **Membership**: The link between one user and one Organization, carrying exactly one Organization_Role and a status of `ACTIVE` or `REMOVED`.
- **Invitation**: A single-use, expiring, revocable offer to join an Organization with a stated Organization_Role.
- **Invitation_Code**: The one-time secret that proves possession of an Invitation. Stored only as a keyed hash.
- **Public_Profile**: Organization data safe to show to other authenticated users: public display name, public label, description.
- **Private_Profile**: Organization data restricted to its Admin_Roles and to purpose-bound review: legal name.
- **Private_Contact**: A contact person name, phone number or email address of an Organization.
- **Public_Location**: Approximate locality, approximate coordinates and a public label of an Organization location.
- **Private_Location**: Exact address and exact coordinates of an Organization location.
- **Storefront_Designation**: An explicit, consented choice to publish a storefront address as public. Separate from any private address disclosure.
- **Service_Area**: A geographic coverage area declared by an NGO or DELIVERY_PARTNER.
- **Capability_Set**: The versioned set of NGO capabilities used by Matching eligibility checks.
- **Verification_Case**: One verification attempt of an Organization, with documents, a review and a decision.
- **Verification_Document**: A file submitted as evidence in a Verification_Case. Bytes live in a private Supabase Storage bucket, metadata in the `organization` schema.
- **Reviewer**: A Platform_Admin acting on a Verification_Case.
- **Status_History**: Append-only record of Verification_Status transitions.
- **Consent_Record**: Record of user, purpose, policy version, timestamp and subject for a consent given or revoked.
- **Audit_Event**: A row in the append-only `audit_event` table of the `organization` schema. Carries no private address or contact data.
- **Tenant_Scope**: The Organization identifier derived from the authenticated user's own Membership, applied to every organization-scoped data access.
- **Membership_Snapshot**: The internal view of one user: account status, active Memberships with Organization status, and platform roles. The contract PL-002 consumes.
- **Eligibility_Snapshot**: The internal view of one Organization used by Reservation and Matching: Verification_Status, caller Membership, Capability_Set and Service_Areas. Contains no private data.
- **Internal_API**: Routes under `/internal/v1`, reachable only on the private network and protected by service tokens.
- **Service_Token**: A short-lived signed token carrying caller, audience and scopes, verified through `ServiceIdentityVerifier` from `libs/backend/common`.
- **Outbox**: The transactional table that records an event in the same transaction as the state change.
- **Idempotency_Key**: A client-supplied `Idempotency-Key` header value that makes a retried write safe.
- **Safe_Error_Envelope**: The `{ error: { code, message, correlationId, details? } }` response shape with a stable code.

## Requirements

### Objective

Provide a tenant-isolated, privacy-preserving Organization Service so that donors, NGOs and delivery partners can register, be verified by a Platform_Admin, manage their members and capabilities, and be consumed by the Gateway, Matching, Reservation, Fulfillment, Notification and Impact services through stable internal contracts and events, without any service reading Organization data directly.

### Business context

PantryLoop is a food-rescue orchestration platform. Only VERIFIED NGOs are eligible for matching, and suspended organizations cannot create donations, reserve or fulfil new work (`business-rules.md`). Verification is a trust control run by a Platform_Admin. Organizations are tenants: one organization must never read or change another's data. Exact addresses and personal contact details are the highest privacy risk on the platform (`security.md`), so this spec separates public and private data from the first migration. Launch context is India-first, Gujarat-first, demo in Ahmedabad, with synthetic labelled demo data only. No real NGO partnership or impact claim is made by this spec.

### Scope

In PL-003:

- Organization registration for DONOR, NGO and DELIVERY_PARTNER, with the registrant becoming the first Admin_Role member.
- Public_Profile and Private_Profile, Private_Contacts, Organization locations with Public_Location and Private_Location split, Storefront_Designation with Consent_Record.
- Service_Areas for NGO and DELIVERY_PARTNER; Capability_Set for NGO.
- Memberships, Invitations, role assignment, role-to-organization-type compatibility, last-admin protection, member removal and leaving.
- Organization context: Membership_Snapshot, membership check, Eligibility_Snapshot, bulk snapshots for projection rebuild, organization listing for the caller.
- Verification: Verification_Case, Verification_Document upload and access, Reviewer queue, start review, approval, rejection with reason, resubmission, suspension, reactivation, Status_History.
- Account status flag and Platform_Admin role records that back the `accountStatus` and `platformRoles` fields of the Membership_Snapshot.
- Audit_Event writing for sensitive operations, audit history read endpoints, `AuditEventRecorded` emission.
- Domain events for status, profile, membership, capability and service-area changes, through the Outbox.
- Tenant isolation across every route, repository and internal endpoint.
- OpenAPI for the public and internal routes, event schemas, Prisma schema and migration, bootstrap SQL review, tests per `testing.md`.
- Gateway route-policy entries for the Organization routes (a change request to PL-002 artifacts, not a rewrite).

### Out of scope

- Donation, Matching, Reservation, Fulfillment, Notification and Impact behavior. Those services consume the contracts defined here.
- Credential, password, email-verification and session handling (Supabase_Auth; PL-002 for the Gateway auth endpoints).
- The consolidated audit read model and its host (open decision D9). PL-003 writes its own audit table and emits `AuditEventRecorded` only.
- Matching eligibility evaluation and scoring. PL-003 stores and serves capabilities and service areas; it never decides eligibility.
- Notification delivery of invitations, decisions or reminders (notification scope is undecided). PL-003 emits events only.
- Angular screens, Capacitor and Electron behavior (PL-001 and later feature specs).
- Real address disclosure to NGO collectors or delivery operators (ADR-0002, Fulfillment-owned grants, PL-007 and PL-008). PL-003 provides only the owner-side internal endpoint, which is available because ADR-0002 is Accepted (task 13.2).
- Government ID verification, food-safety certification, public reputation scoring, payments, split donations, administrator impersonation.
- Provisioning of any cloud resource, Supabase project, bucket or database host. Nothing is provisioned by this spec.
- Retention and deletion policy values, SLOs, notification scope, timeouts and any other value listed under "Not decided yet" in `business-rules.md`.
- PL-015. This spec does not create or reference any PL-015 artifact.

### Actors

- **Registrant**: An authenticated Supabase user who registers an Organization and becomes its first Admin_Role member.
- **Organization admin** (`DONOR_ADMIN`, `NGO_ADMIN`, `DELIVERY_ADMIN`): Manages the Organization profile, members, invitations, locations, service areas, capabilities and verification submissions.
- **Organization staff** (`DONOR_STAFF`, `NGO_STAFF`, `DELIVERY_OPERATOR`): Reads the Organization's non-private data. No management rights.
- **Invitee**: An authenticated user who presents a valid Invitation_Code.
- **Platform_Admin**: Reviews verification, suspends and reactivates Organizations, enables and disables accounts, reads audit history. Acts under their own identity at all times.
- **Gateway**: Calls the Membership_Snapshot to build the request context.
- **Other domain services** (Matching, Reservation, Fulfillment, Donation, Notification, Impact): Call the Internal_API with Service_Tokens and consume events.
- **Product Owner**: Decides the open decisions below.

### Functional requirements

#### Registration

- FR-001. WHEN an authenticated user with an active account submits a registration request containing Organization_Type, legal name, public display name and a valid Idempotency_Key, THE Organization_Service SHALL create one Organization with Verification_Status `PENDING` and one `ACTIVE` Membership for that user with the Admin_Role of the Organization_Type, in a single database transaction.
- FR-002. IF a registration request carries no Idempotency_Key, THEN THE Organization_Service SHALL reject it with HTTP 400 and the stable code `IDEMPOTENCY_KEY_REQUIRED`.
- FR-003. WHEN a registration request repeats an earlier Idempotency_Key from the same user with an identical payload, THE Organization_Service SHALL return the original response and SHALL create no second Organization, Membership, event or Audit_Event.
- FR-004. IF a registration request reuses an Idempotency_Key from the same user with a different payload, THEN THE Organization_Service SHALL reject it with HTTP 422 and the stable code `IDEMPOTENCY_KEY_REUSED`.
- FR-005. IF the Organization_Type is not one of `DONOR`, `NGO`, `DELIVERY_PARTNER`, THEN THE Organization_Service SHALL reject the request with `VALIDATION_FAILED` and field-level issues that do not echo the submitted value.
- FR-006. IF the registering user's account status is `DISABLED`, THEN THE Organization_Service SHALL reject the request with `FORBIDDEN`.
- FR-007. WHEN registration succeeds, THE Organization_Service SHALL record an Audit_Event and an `OrganizationRegistered` event through the Outbox in the same transaction.

#### Profiles

- FR-010. THE Organization_Service SHALL store the Public_Profile, the Private_Profile and the Private_Contacts in separate tables.
- FR-011. WHEN an Admin_Role member submits a profile update with the current `expectedVersion`, THE Organization_Service SHALL apply it and increment the Organization version.
- FR-012. IF a profile update carries an `expectedVersion` that differs from the stored version, THEN THE Organization_Service SHALL reject it with HTTP 409 and the stable code `VERSION_CONFLICT`.
- FR-013. WHEN an authenticated user who is not a member of an Organization requests that Organization's public profile, THE Organization_Service SHALL return it only if the Organization is `VERIFIED`, and SHALL otherwise respond `NOT_FOUND`.
- FR-014. WHEN a member of an Organization reads it, THE Organization_Service SHALL return Public_Profile fields to every member and Private_Profile fields only to Admin_Role members.
- FR-015. WHEN an Admin_Role member creates, updates or removes a Private_Contact, THE Organization_Service SHALL apply the change, increment the Organization version and write an Audit_Event that carries no phone number, email address or contact name.
- FR-016. THE Organization_Service SHALL return Private_Contact data only to Admin_Role members of the owning Organization and to a Reviewer under FR-097, and SHALL never return it in any list, search or public response.
- FR-017. WHEN the public display name changes, THE Organization_Service SHALL emit `OrganizationPublicProfileChanged` through the Outbox in the same transaction.

#### Locations

- FR-020. WHEN an Admin_Role member creates an Organization location with an exact address and exact coordinates, THE Organization_Service SHALL store the Private_Location and the derived Public_Location in separate tables.
- FR-021. THE Organization_Service SHALL derive the approximate public coordinates from the exact coordinates by a deterministic function of the exact coordinates and the configured precision, so that repeated reads or updates reveal no more than one approximation.
- FR-022. IF the configured public-coordinate precision is not set, THEN THE Organization_Service SHALL reject location create and update requests with HTTP 503 and the stable code `POLICY_NOT_CONFIGURED`.
- FR-023. THE Organization_Service SHALL return Private_Location only to Admin_Role members of the owning Organization and through FR-120, and SHALL use response shapes in which public and private location fields never share one object.
- FR-024. WHEN an Admin_Role member designates a storefront address as public and supplies the consent confirmation, THE Organization_Service SHALL store the Storefront_Designation together with a Consent_Record of purpose `STOREFRONT_ADDRESS_PUBLIC_DESIGNATION`.
- FR-025. IF a Storefront_Designation is requested without a consent confirmation or while no consent policy version is configured, THEN THE Organization_Service SHALL reject it with `CONSENT_REQUIRED` or `POLICY_NOT_CONFIGURED` respectively.
- FR-026. WHEN an Admin_Role member revokes a Storefront_Designation, THE Organization_Service SHALL stop returning the storefront address as public and SHALL record the revocation in the Consent_Record history.
- FR-027. THE Organization_Service SHALL treat a Storefront_Designation as independent of any private-address disclosure consent, and SHALL NOT infer one from the other.

#### Service areas and capabilities

- FR-030. WHEN an Admin_Role member of an NGO or DELIVERY_PARTNER Organization creates, updates or removes a Service_Area, THE Organization_Service SHALL apply it, increment the Organization version and emit `OrganizationServiceAreaChanged` carrying the full current set of active Service_Areas.
- FR-031. IF a DONOR Organization requests a Service_Area change, THEN THE Organization_Service SHALL reject it with HTTP 422 and the stable code `ORGANIZATION_TYPE_NOT_ALLOWED`.
- FR-032. THE Organization_Service SHALL accept a Service_Area as either a radius around a center point or a polygon boundary, and SHALL reject an invalid or self-intersecting geometry with `VALIDATION_FAILED`.
- FR-033. IF a configured Service_Area limit (maximum radius, maximum vertex count, maximum areas per Organization) is not set, THEN THE Organization_Service SHALL reject Service_Area writes with `POLICY_NOT_CONFIGURED`.
- FR-034. WHEN an Admin_Role member of an NGO Organization replaces the Capability_Set with the current `expectedVersion`, THE Organization_Service SHALL store a new immutable Capability_Set version and emit `NgoCapabilitiesChanged`.
- FR-035. IF a non-NGO Organization requests a Capability_Set change, THEN THE Organization_Service SHALL reject it with `ORGANIZATION_TYPE_NOT_ALLOWED`.
- FR-036. THE Organization_Service SHALL validate capability codes through a catalog port, and SHALL accept only well-formed codes until the Product Owner supplies the catalogs (OD-09).
- FR-037. THE Organization_Service SHALL keep prior Capability_Set versions so that a decision made at an earlier time can be explained.

#### Membership, invitations and roles

- FR-040. THE Organization_Service SHALL accept only these Organization_Role and Organization_Type pairs: `DONOR_ADMIN` and `DONOR_STAFF` for DONOR; `NGO_ADMIN` and `NGO_STAFF` for NGO; `DELIVERY_ADMIN` and `DELIVERY_OPERATOR` for DELIVERY_PARTNER.
- FR-041. IF a role assignment pairs an Organization_Role with an incompatible Organization_Type, THEN THE Organization_Service SHALL reject it with HTTP 422 and the stable code `ROLE_INCOMPATIBLE_WITH_ORGANIZATION_TYPE`.
- FR-042. THE Organization_Service SHALL enforce at most one `ACTIVE` Membership per user and Organization, with exactly one Organization_Role, through a partial unique index and a transaction.
- FR-043. THE Organization_Service SHALL never create a Membership carrying `PLATFORM_ADMIN`.
- FR-044. WHEN an Admin_Role member of an Organization creates an Invitation with a compatible Organization_Role, THE Organization_Service SHALL return the Invitation_Code once in the creation response, SHALL store only its keyed hash, and SHALL set an expiry from the configured invitation lifetime.
- FR-045. IF the invitation lifetime is not configured, THEN THE Organization_Service SHALL reject Invitation creation with `POLICY_NOT_CONFIGURED`.
- FR-046. WHEN an authenticated user with an active account presents a valid, unexpired, unused, unrevoked Invitation_Code, THE Organization_Service SHALL create the `ACTIVE` Membership with the invited role and mark the Invitation `ACCEPTED` in one transaction.
- FR-047. IF an Invitation_Code is unknown, expired, revoked or already used, THEN THE Organization_Service SHALL respond with HTTP 404 and the single stable code `INVITATION_INVALID`, without indicating which condition applied.
- FR-048. IF the accepting user already holds an `ACTIVE` Membership in the inviting Organization, THEN THE Organization_Service SHALL reject acceptance with HTTP 409 and the stable code `MEMBERSHIP_ALREADY_EXISTS` and SHALL leave the Invitation unused.
- FR-049. WHEN an Admin_Role member revokes a pending Invitation, THE Organization_Service SHALL make it unusable for every later request.
- FR-050. WHEN two acceptance requests present the same Invitation_Code concurrently, THE Organization_Service SHALL create at most one Membership.
- FR-051. WHEN an Admin_Role member changes the role of a member to a compatible role, THE Organization_Service SHALL apply it, append a `membership_history` row and emit `MembershipChanged`.
- FR-052. WHEN an Admin_Role member removes a member, or a member leaves, THE Organization_Service SHALL set the Membership to `REMOVED`, append a `membership_history` row and emit `MembershipChanged`.
- FR-053. IF a role change, removal or leave would leave the Organization with no `ACTIVE` Admin_Role member, THEN THE Organization_Service SHALL reject it with HTTP 409 and the stable code `LAST_ADMIN_PROTECTED`, including when two such requests run concurrently.
- FR-054. THE Organization_Service SHALL apply a role change, removal or leave to every subsequent request, to the Membership_Snapshot and to every authorization decision without waiting for a cache or token refresh.
- FR-055. IF a non-admin member attempts to invite, change a role, remove a member or revoke an Invitation, THEN THE Organization_Service SHALL reject it with `FORBIDDEN`.
- FR-056. WHILE an Organization has Verification_Status `SUSPENDED`, THE Organization_Service SHALL reject every write by its members with HTTP 403 and the stable code `ORGANIZATION_SUSPENDED`, except a member leaving subject to FR-053.

#### Organization context

- FR-060. WHEN the Internal_API receives a Membership_Snapshot request for a user with a valid Service_Token of the required scope, THE Organization_Service SHALL return `accountStatus`, the user's `ACTIVE` Memberships each with `organizationId`, `organizationType`, `role` and `organizationStatus`, and `platformRoles`.
- FR-061. THE Organization_Service SHALL return `accountStatus` `ACTIVE` for a user with no account-status record and `DISABLED` for a user with a `DISABLED` record.
- FR-062. WHEN a Membership is `REMOVED`, THE Organization_Service SHALL omit it from the Membership_Snapshot immediately.
- FR-063. WHEN the Internal_API receives an Eligibility_Snapshot request for an Organization, THE Organization_Service SHALL return Verification_Status, Organization_Type, aggregate version, the caller's Membership state when a `userId` is supplied, the current Capability_Set version and the active Service_Areas, and SHALL include no Private_Profile, Private_Contact or Private_Location data.
- FR-064. WHEN the Internal_API receives a membership check for an Organization and user, THE Organization_Service SHALL return whether an `ACTIVE` Membership exists, its role and the Organization status.
- FR-065. WHEN the Internal_API receives a paged bulk-snapshot request, THE Organization_Service SHALL return Eligibility_Snapshots ordered by a stable key with an opaque cursor, so that a consumer can rebuild a projection.
- FR-066. WHEN an authenticated user requests their organizations, THE Organization_Service SHALL return only Organizations where the user holds an `ACTIVE` Membership.
- FR-067. THE Organization_Service SHALL derive Tenant_Scope from the authenticated user's own `ACTIVE` Membership in the Organization named by the route, and SHALL ignore any other client-supplied organization identifier for authorization.
- FR-068. THE Organization_Service SHALL re-validate the user token itself through the shared user-token middleware and SHALL check account status, Membership, role, Organization status and resource ownership on every protected request.

#### Verification

- FR-070. WHEN an Admin_Role member opens a Verification_Case for an Organization whose Verification_Status is `PENDING` with no open case, or `REJECTED`, THE Organization_Service SHALL create a case in status `DRAFT` with the next attempt number.
- FR-071. WHEN an Admin_Role member uploads a Verification_Document to a `DRAFT` case, THE Organization_Service SHALL validate content type, size and magic bytes, strip EXIF and GPS metadata from images, store the file in the private bucket, and record only metadata in the `organization` schema.
- FR-072. IF an uploaded file fails content-type, size or magic-byte validation, THEN THE Organization_Service SHALL reject it with the stable code `DOCUMENT_REJECTED` and SHALL store no bytes.
- FR-073. IF the configured allowed document types or maximum document size are not set, THEN THE Organization_Service SHALL reject uploads with `POLICY_NOT_CONFIGURED`.
- FR-074. WHEN an Admin_Role member submits a `DRAFT` case that satisfies the configured document requirements, THE Organization_Service SHALL set the case to `SUBMITTED`, move a `REJECTED` Organization to `PENDING`, record Status_History and emit `VerificationSubmitted`.
- FR-075. IF a submission does not satisfy the configured document requirements, THEN THE Organization_Service SHALL reject it with HTTP 422 and the stable code `VERIFICATION_REQUIREMENTS_NOT_MET`, naming the missing requirement codes only.
- FR-076. WHEN a Platform_Admin requests the review queue, THE Organization_Service SHALL return `SUBMITTED` and `IN_REVIEW` cases in a stable order with cursor pagination.
- FR-077. WHEN a Platform_Admin starts review of a `SUBMITTED` case, THE Organization_Service SHALL set the case to `IN_REVIEW` and record that Platform_Admin as Reviewer.
- FR-078. WHEN the Reviewer approves an `IN_REVIEW` case of a `PENDING` Organization, THE Organization_Service SHALL set the case `APPROVED`, the Organization `VERIFIED`, record Status_History and emit `OrganizationVerified`.
- FR-079. WHEN the Reviewer rejects an `IN_REVIEW` case with a reason, THE Organization_Service SHALL set the case `REJECTED`, the Organization `REJECTED`, record Status_History and emit `OrganizationRejected`.
- FR-080. IF a rejection carries no reason, THEN THE Organization_Service SHALL reject it with `VALIDATION_FAILED`.
- FR-081. WHEN two decisions on the same case are submitted concurrently, THE Organization_Service SHALL commit at most one and SHALL reject the other with HTTP 409 and the stable code `INVALID_STATE_TRANSITION`.
- FR-082. IF the Reviewer holds an `ACTIVE` Membership in the Organization under review, THEN THE Organization_Service SHALL reject the review action with `FORBIDDEN`.
- FR-083. WHEN a Platform_Admin suspends a `VERIFIED` or `PENDING` Organization with a reason, THE Organization_Service SHALL record the previous status, set `SUSPENDED`, record Status_History and emit `OrganizationSuspended`.
- FR-084. WHEN a Platform_Admin reactivates a `SUSPENDED` Organization with a reason, THE Organization_Service SHALL restore the status held before suspension, record Status_History and emit `OrganizationReactivated`.
- FR-085. IF a decision is attempted on a case of a `SUSPENDED` Organization, THEN THE Organization_Service SHALL reject it with `ORGANIZATION_SUSPENDED`.
- FR-086. THE Organization_Service SHALL apply only these Verification_Status transitions: `PENDING` to `VERIFIED`; `PENDING` to `REJECTED`; `REJECTED` to `PENDING` on submission; `PENDING` to `SUSPENDED`; `VERIFIED` to `SUSPENDED`; `SUSPENDED` to the status held before suspension. Every other transition SHALL fail with HTTP 409 and the stable code `INVALID_STATE_TRANSITION`.
- FR-087. THE Organization_Service SHALL make the decision reason visible to the Organization's Admin_Role members and to Platform_Admins, and SHALL exclude it from every event payload.
- FR-088. WHEN an Admin_Role member or a Platform_Admin requests access to a Verification_Document, THE Organization_Service SHALL return a signed URL with the configured expiry, a `Cache-Control: no-store` header, and SHALL write an Audit_Event.
- FR-089. IF the signed-URL expiry is not configured, THEN THE Organization_Service SHALL reject document access with `POLICY_NOT_CONFIGURED`.
- FR-090. WHEN an Admin_Role member deletes a document of a `DRAFT` case, THE Organization_Service SHALL remove the stored file and mark the metadata deleted; documents of `SUBMITTED` and later cases SHALL NOT be deletable through the public API.
- FR-097. WHILE a case of an Organization is `IN_REVIEW`, WHEN the Reviewer requests the Private_Contacts of that Organization with purpose `VERIFICATION_REVIEW`, THE Organization_Service SHALL return them with `Cache-Control: no-store` and write an Audit_Event carrying no contact data.

#### Account status and platform roles

- FR-100. WHEN a Platform_Admin disables or enables a user account with a reason, THE Organization_Service SHALL record the status, write an Audit_Event and make the change visible in the next Membership_Snapshot.
- FR-101. THE Organization_Service SHALL expose no public API that grants `PLATFORM_ADMIN`. The Platform_Admin bootstrap mechanism is an open decision (OD-07).
- FR-102. THE Organization_Service SHALL record every Platform_Admin action under that administrator's own verified identity and SHALL provide no impersonation capability.

#### Audit

- FR-110. THE Organization_Service SHALL write an Audit_Event, in the same transaction as the change, for every registration, profile change, Private_Contact change, location change, Storefront_Designation grant and revocation, Service_Area change, Capability_Set change, Invitation creation, acceptance and revocation, role change, removal, document upload and access, verification decision, suspension, reactivation, account status change and Platform_Admin read of private contact data.
- FR-111. IF an authenticated caller attempts a cross-tenant access, an unauthorized role action or an Invitation acceptance with an invalid code, THEN THE Organization_Service SHALL write an Audit_Event with outcome `DENIED` that carries no private data.
- FR-112. WHEN an Admin_Role member requests audit history for their Organization, THE Organization_Service SHALL return that Organization's Audit_Events of an organization-visible action set, and WHEN a Platform_Admin requests it, THE Organization_Service SHALL return all of that Organization's Audit_Events, both with cursor pagination.
- FR-113. THE Organization_Service SHALL emit `AuditEventRecorded` through the Outbox for every Audit_Event, with a payload that carries no private address or contact data.

#### Disclosure to the owner-side internal endpoint

- FR-120. WHERE ADR-0002 is Accepted, WHEN Fulfillment calls the Internal_API for the private location of an Organization with a Service_Token of scope `location:read-private` and a purpose reference, THE Organization_Service SHALL return the Private_Location with `Cache-Control: no-store` and SHALL write an Audit_Event carrying no address.

### Non-functional requirements

- NFR-001. THE Organization_Service SHALL compile under the workspace's strict TypeScript configuration with no `any` lacking a justified comment.
- NFR-002. THE Organization_Service SHALL keep domain rules (status machines, role compatibility, last-admin protection, invitation state, coordinate approximation) in the domain layer with no framework or ORM imports, and SHALL cover them with pure unit tests.
- NFR-003. THE Organization_Service SHALL validate every external input at the boundary with Zod and SHALL return the Safe_Error_Envelope for every failure.
- NFR-004. THE Organization_Service SHALL write all logs as structured JSON carrying the correlation ID, SHALL redact secrets through `libs/backend/common`, and SHALL never log tokens, Invitation_Codes, signed URLs, private addresses, phone numbers or emails.
- NFR-005. THE Organization_Service SHALL store timestamps in UTC.
- NFR-006. THE Organization_Service SHALL make every retry-prone write idempotent through an Idempotency_Key or a natural unique constraint.
- NFR-007. THE Organization_Service SHALL apply cursor pagination to every list endpoint using the convention of `docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md` section 18, with the default and maximum `limit` set by configuration.
- NFR-008. THE Organization_Service SHALL accept Unicode in names and labels and SHALL return UTF-8.
- NFR-009. THE Organization_Service SHALL expose no behavior that requires the Gateway to be trusted as the only check.
- NFR-010. THE Organization_Service SHALL start with technical configuration (database, JWKS, issuer, audience) validated and SHALL refuse to start on invalid technical configuration, while policy values left unset SHALL fail only the dependent endpoint with `POLICY_NOT_CONFIGURED`.

### Security requirements

- SEC-001. THE Organization_Service SHALL authenticate every `/api/v1` request through the shared user-token middleware, accepting only a token with a non-empty `sub` and `role` equal to `authenticated`.
- SEC-002. THE Organization_Service SHALL authorize every `/api/v1` request on account status, Membership, role, Organization status, resource ownership and purpose, and SHALL treat UI hiding and Gateway routing as non-authoritative.
- SEC-003. THE Organization_Service SHALL scope every organization-owned query by Tenant_Scope through repository methods that require a Tenant_Scope argument, with no repository method that fetches an organization-owned row by identifier alone on a user-initiated path.
- SEC-004. IF a caller references an Organization, Membership, Invitation, Verification_Case, Verification_Document, location, contact or Service_Area that belongs to a tenant in which the caller holds no `ACTIVE` Membership, THEN THE Organization_Service SHALL respond `NOT_FOUND` and SHALL write a `DENIED` Audit_Event.
- SEC-005. THE Organization_Service SHALL authenticate every `/internal/v1` request through a Service_Token verified by `ServiceIdentityVerifier`, checking audience and every required scope, and SHALL reject any `/internal/v1` request that carries only a user token.
- SEC-006. THE Organization_Service SHALL store Invitation_Codes only as keyed hashes using a server-side secret and SHALL compare them in constant time.
- SEC-007. THE Organization_Service SHALL limit failed Invitation acceptance attempts per authenticated user using configured thresholds, and SHALL respond `RATE_LIMITED` when the limit is exceeded.
- SEC-008. THE Organization_Service SHALL keep the Supabase service-role key on the server only, use it only for Storage operations, and keep it out of every response, log, event and error detail.
- SEC-009. THE Organization_Service SHALL configure the `organization_rt` role with DML on its own schema and no DDL, `organization_mig` with DDL on its own schema, and neither role with rights on another service schema.
- SEC-010. THE Organization_Service SHALL grant `organization_rt` only INSERT and SELECT on `audit_event`, `status_history`, `membership_history`, `consent_record` and `capability_version`, so that update and delete are rejected by the database.
- SEC-011. THE Organization_Service SHALL rate-limit document upload, Invitation creation and acceptance, and Private_Contact and Private_Location reads through the Gateway `sensitive` class and through its own limits.
- SEC-012. THE Organization_Service SHALL set `Cache-Control: no-store` on every response that contains Private_Profile, Private_Contact, Private_Location, Invitation_Code, signed URL or Verification_Document metadata.

### Privacy requirements

- PRV-001. THE Organization_Service SHALL never return Private_Contact data or Private_Location data in a marketplace-shaped, public-profile, list, search, event, log, audit, notification-bound or error payload.
- PRV-002. THE Organization_Service SHALL release a Private_Location to a collector or operator only through the Fulfillment-owned grant flow of ADR-0002, using FR-120 as the owner-side read, and SHALL never copy it into another schema or event.
- PRV-003. THE Organization_Service SHALL record a Consent_Record containing user, purpose, policy version, timestamp and subject for every Storefront_Designation grant and revocation and for every document-review consent captured at submission.
- PRV-004. THE Organization_Service SHALL strip EXIF and GPS metadata from uploaded images before storing them, and SHALL retain no original file with metadata.
- PRV-005. THE Organization_Service SHALL keep the Verification_Document private bucket unreadable by clients and reachable only through signed URLs that the service issues.
- PRV-006. THE Organization_Service SHALL keep decision notes, document names and legal names out of events, logs and notifications.
- PRV-007. THE Organization_Service SHALL show a non-member only the Public_Profile of a `VERIFIED` Organization.
- PRV-008. WHEN a Membership is removed, THE Organization_Service SHALL end that user's access to the Organization's private data for the next request.
- PRV-009. THE Organization_Service SHALL keep event payload field names clear of the forbidden names recognised by `libs/contracts/src/private-data-guard.ts`.

### Data ownership requirements

- DO-001. THE Organization_Service SHALL own and be the only writer of the data of schema `organization`: organizations, public and private profiles, private contacts, locations, service areas, capability versions, memberships, membership history, invitations, verification cases and documents, status history, consent records, account status, platform role assignments, idempotency records, outbox, inbox and audit events.
- DO-002. THE Organization_Service SHALL use only schema `organization`, through roles `organization_rt` (runtime) and `organization_mig` (migration), and SHALL never read another service's schema.
- DO-003. THE Organization_Service SHALL own the Verification_Document bytes in a private Supabase Storage bucket and SHALL own no other bucket.
- DO-004. THE Organization_Service SHALL NOT store credentials, passwords, refresh credentials, access tokens or email verification state, which Supabase_Auth owns.
- DO-005. THE Organization_Service SHALL NOT own donation, reservation, fulfillment, impact or notification data, and SHALL NOT own a donation's pickup location (owned by the Donation service).
- DO-006. THE Organization_Service SHALL serve other services only through its Internal_API and events, and SHALL not import or share ORM models with another service.
- DO-007. THE Organization_Service SHALL keep the Organization's matching-relevant data (status, capabilities, service areas) as the source of truth, with Matching's copies treated as projections that never authorize a state change.

### API requirements

- API-001. THE Organization_Service SHALL serve all public routes under `/api/v1/organizations`, because the Gateway routes only that prefix to this service (PL-002 R1), and SHALL document them in `apps/services/organization-service/openapi.yaml` (OpenAPI 3.x).
- API-002. THE Organization_Service SHALL serve all Internal_API routes under `/internal/v1`, documented in the same OpenAPI file under a distinct tag, and SHALL never be routed by the Gateway.
- API-003. THE Organization_Service SHALL require `Idempotency-Key` on `POST /api/v1/organizations` and SHALL accept it on every other creating `POST`.
- API-004. THE Organization_Service SHALL use `expectedVersion` for optimistic concurrency on profile, capability and service-area updates.
- API-005. THE Organization_Service SHALL return the Safe_Error_Envelope for every error and SHALL use stable codes in UPPER_SNAKE_CASE.
- API-006. THE Organization_Service SHALL validate its runtime responses against the OpenAPI document in contract tests.
- API-007. THE Organization_Service SHALL list the route set in section "API route inventory" below and SHALL add no undocumented route.
- API-008. THE Organization_Service SHALL pass the `Accept-Language` header through without localizing error messages.

**API route inventory** (public, behind the Gateway; every route is authenticated; `{id}` is the organization identifier):

| Area | Method and path | Allowed actors |
|---|---|---|
| Registration | `POST /api/v1/organizations` | Authenticated user, no active organization needed |
| Listing | `GET /api/v1/organizations` (own memberships; `?scope=all` for Platform_Admin) | Authenticated user, Platform_Admin for `all` |
| Read | `GET /api/v1/organizations/{id}`, `GET /api/v1/organizations/{id}/public-profile` | Member; any authenticated user for public profile of a `VERIFIED` organization |
| Profile | `PATCH /api/v1/organizations/{id}/profile` | Admin_Role |
| Contacts | `GET, POST /api/v1/organizations/{id}/contacts`, `PATCH, DELETE /api/v1/organizations/{id}/contacts/{contactId}` | Admin_Role |
| Locations | `GET, POST /api/v1/organizations/{id}/locations`, `PATCH, DELETE .../locations/{locationId}`, `PUT, DELETE .../locations/{locationId}/storefront-designation` | Admin_Role (staff read public part) |
| Service areas | `GET, POST /api/v1/organizations/{id}/service-areas`, `PATCH, DELETE .../service-areas/{areaId}` | Admin_Role write, members read |
| Capabilities | `GET, PUT /api/v1/organizations/{id}/capabilities`, `GET .../capabilities/versions` | Admin_Role write, members read |
| Members | `GET /api/v1/organizations/{id}/members`, `PATCH, DELETE .../members/{membershipId}`, `POST .../members/me/leave` | Members read, Admin_Role write, self leave |
| Invitations | `GET, POST /api/v1/organizations/{id}/invitations`, `DELETE .../invitations/{invitationId}`, `POST /api/v1/organizations/invitations/accept` | Admin_Role, any authenticated user for accept |
| Verification (organization side) | `GET /api/v1/organizations/{id}/verification`, `POST .../verification-cases`, `POST .../verification-cases/{caseId}/documents`, `DELETE .../documents/{documentId}`, `POST .../verification-cases/{caseId}/submit`, `GET .../documents/{documentId}/access` | Admin_Role |
| Verification (admin side) | `GET /api/v1/organizations/verification-cases`, `POST /api/v1/organizations/verification-cases/{caseId}/start-review`, `.../approve`, `.../reject`, `GET .../verification-cases/{caseId}/private-contacts` | Platform_Admin |
| Status | `POST /api/v1/organizations/{id}/suspend`, `POST .../reactivate`, `GET .../status-history` | Platform_Admin (history also Admin_Role) |
| Accounts | `POST /api/v1/organizations/accounts/{userId}/disable`, `POST .../enable` | Platform_Admin |
| Audit | `GET /api/v1/organizations/{id}/audit-events` | Admin_Role (limited set), Platform_Admin |

**Internal route inventory** (`/internal/v1`, Service_Token required, scopes are proposals):

| Method and path | Scope | Consumer |
|---|---|---|
| `GET /internal/v1/users/{userId}/membership-snapshot` | `organization:read-membership` | Gateway |
| `GET /internal/v1/organizations/{id}/memberships/{userId}` | `organization:read-membership` | Reservation, Fulfillment |
| `GET /internal/v1/organizations/{id}/eligibility-snapshot?userId=` | `organization:read-snapshot` | Reservation, Matching |
| `GET /internal/v1/organizations/snapshots?cursor=&limit=` | `organization:read-snapshot` | Matching (projection rebuild) |
| `GET /internal/v1/organizations/{id}/private-location?purposeRef=` | `location:read-private` | Fulfillment (ADR-0002 Accepted, task 13.2) |

### Event requirements

- EVT-001. THE Organization_Service SHALL write every event to the Outbox in the same transaction as the state change, using the PL-000 envelope (`eventId`, `eventType`, `schemaVersion`, `occurredAt`, `correlationId`, `causationId`, `producer`, `aggregateId`, `payload`).
- EVT-002. THE Organization_Service SHALL include the Organization aggregate version as `aggregateVersion` in every event payload, so that consumers can ignore stale and duplicate events.
- EVT-003. THE Organization_Service SHALL publish only these events: `OrganizationVerified` and `OrganizationSuspended` (blueprint); `NgoCapabilitiesChanged`, `OrganizationServiceAreaChanged`, `MembershipChanged` and `AuditEventRecorded` (PL-000 design proposals); and `OrganizationRegistered`, `VerificationSubmitted`, `OrganizationRejected`, `OrganizationReactivated` and `OrganizationPublicProfileChanged` (new proposals of this spec, OD-17).
- EVT-004. THE Organization_Service SHALL define one JSON Schema per event payload at `libs/contracts/events/<EventType>.v1.schema.json` and SHALL validate every outgoing event against it before the Outbox write.
- EVT-005. THE Organization_Service SHALL keep private addresses, contact details, legal names, decision reasons, document names and Invitation_Codes out of every event payload.
- EVT-006. THE Organization_Service SHALL set the `correlationId` of every event from the originating request and SHALL carry it in the AMQP header `correlationId`.
- EVT-007. THE Organization_Service SHALL consume no events in PL-003. The `inbox` table remains available for later consumers.
- EVT-008. WHEN the same state change is retried with the same Idempotency_Key, THE Organization_Service SHALL emit its events once.

### Failure scenarios

| ID | Scenario | Stable code | HTTP status |
|---|---|---|---|
| FS-001 | Missing, malformed or wrong-role token | `UNAUTHENTICATED` | 401 |
| FS-002 | Expired token | `TOKEN_EXPIRED` | 401 |
| FS-003 | Account disabled | `FORBIDDEN` | 403 |
| FS-004 | Caller role insufficient inside own Organization | `FORBIDDEN` | 403 |
| FS-005 | Resource belongs to another tenant, or does not exist | `NOT_FOUND` | 404 |
| FS-006 | Organization suspended, write by member | `ORGANIZATION_SUSPENDED` | 403 |
| FS-007 | Invalid body or query | `VALIDATION_FAILED` | 400 |
| FS-008 | Registration without Idempotency_Key | `IDEMPOTENCY_KEY_REQUIRED` | 400 |
| FS-009 | Idempotency_Key reused with a different payload | `IDEMPOTENCY_KEY_REUSED` | 422 |
| FS-010 | Stale `expectedVersion` | `VERSION_CONFLICT` | 409 |
| FS-011 | Illegal status or case transition, or lost decision race | `INVALID_STATE_TRANSITION` | 409 |
| FS-012 | Role incompatible with Organization type | `ROLE_INCOMPATIBLE_WITH_ORGANIZATION_TYPE` | 422 |
| FS-013 | Feature not allowed for Organization type | `ORGANIZATION_TYPE_NOT_ALLOWED` | 422 |
| FS-014 | Last Admin_Role member would be lost | `LAST_ADMIN_PROTECTED` | 409 |
| FS-015 | Invitation unknown, expired, revoked or used | `INVITATION_INVALID` | 404 |
| FS-016 | User already a member | `MEMBERSHIP_ALREADY_EXISTS` | 409 |
| FS-017 | Too many failed acceptance attempts or rate limit | `RATE_LIMITED` | 429 |
| FS-018 | Document fails type, size or magic-byte check | `DOCUMENT_REJECTED` | 422 |
| FS-019 | Body larger than the route limit | `PAYLOAD_TOO_LARGE` | 413 |
| FS-020 | Verification requirements not met | `VERIFICATION_REQUIREMENTS_NOT_MET` | 422 |
| FS-021 | Consent missing | `CONSENT_REQUIRED` | 422 |
| FS-022 | Policy value not configured | `POLICY_NOT_CONFIGURED` | 503 |
| FS-023 | Storage (Supabase) unavailable during upload or access | `STORAGE_UNAVAILABLE` | 503 |
| FS-024 | Database unavailable | `UPSTREAM_UNAVAILABLE` | 503 |
| FS-025 | Internal call with user token only, wrong audience or missing scope | `FORBIDDEN` | 403 |
| FS-026 | Internal call with expired or malformed Service_Token | `UNAUTHENTICATED` | 401 |
| FS-027 | RabbitMQ unavailable | Writes succeed, Outbox rows stay unpublished, `/ready` reports `degraded` | not applicable |
| FS-028 | Storage upload succeeded but database commit failed | Orphan object cleaned by compensating delete, no metadata row | not applicable |

### Dependencies

- PL-000: skeleton, `libs/backend/common` (errors, logger, correlation, outbox, inbox, health, service identity interface), `libs/contracts` (envelopes, private-data guard), Docker Compose PostgreSQL/PostGIS, Redis and RabbitMQ, baseline migration `20261125000000_baseline`, `database/organization/bootstrap.sql`.
- PL-002: shared `AuthProvider` and user-token middleware (task 3.2), `JwtServiceIdentityVerifier` (task 13), route policy (task 10.1), rate-limit classes (task 6.1), `OrganizationServiceClient` and `StubOrganizationServiceClient` (task 8.1). Several are not yet implemented, so the PL-003 tasks that need them are marked blocked.
- ADR-0002 (Accepted) for FR-120. ADR-0003 and ADR-0005 (Proposed) for ownership and internal auth. ADR-0007 (Proposed) for outbox and inbox.
- Supabase Auth (JWKS, issuer, audience) and Supabase Storage (private bucket). No project, bucket or credential is created by this spec.
- Prisma 7 client and driver adapter, a multipart parser and an image sanitizer. None of these is installed yet and each needs approval (OD-20).
- `docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md` for header names, pagination and error codes.

### Assumptions

- A-01. A user may hold Memberships in more than one Organization, including Organizations of different types, with at most one `ACTIVE` Membership per Organization. No per-user or per-organization member limit is imposed (OD-13).
- A-02. Registration creates the Organization in `PENDING` and the registrant is its first Admin_Role member. A `PENDING` or `REJECTED` Organization may complete its profile, contacts, locations, capabilities and service areas. Whether a `PENDING` donor may publish donations is decided by the Donation spec from the status this spec exposes (OD-04).
- A-03. Invitations are delivered out of band: the creating administrator receives the Invitation_Code once and shares it. No email or SMS delivery exists in PL-003. Acceptance is bound to the code only, not to an email address (OD-03).
- A-04. The account-active flag is owned by the Organization Service as a small status table, with an absent row meaning `ACTIVE`, and `PLATFORM_ADMIN` appears as `platformRoles` in the Membership_Snapshot, closing PL-002 OD-9 on the recommended default. The Product Owner confirms (OD-07).
- A-05. Reactivation restores the status held before suspension without a new review (OD-05).
- A-06. No re-verification trigger, periodic expiry or duplicate-organization detection exists in Phase 1 (OD-06, OD-22).
- A-07. Public routes are nested under `/api/v1/organizations` instead of the indicative `/memberships`, `/verifications`, `/service-areas` and `/capabilities` of the PL-000 design, because the PL-002 Gateway route table routes only the `organizations` prefix for this service (OD-18).
- A-08. Every policy value listed in OD-01 to OD-12 is supplied by configuration or seeded reference data that the Product Owner provides. Unset values fail the dependent endpoint closed with `POLICY_NOT_CONFIGURED`. Technical limits (field lengths, pagination bounds) are engineering values that may change without a Product Owner decision.
- A-09. Private contact and address data rely on database encryption at rest and TLS in transit. Application-level field encryption is not part of PL-003 (OD-19).
- A-10. A Platform_Admin never holds a Membership. Conflict-of-interest on review is enforced even though this should not occur.
- A-11. Document bytes pass through the Organization Service (multipart upload) so the server can validate magic bytes and strip metadata before storage. Signed upload URLs are not used for uploads.
- A-12. Service-area geometry is classified as non-private because it describes coverage, not a site. The Product Owner decides whether centers must be coarsened (OD-08).
- A-13. The Prisma client and driver adapter are used for runtime access, with explicit tested SQL for PostGIS, consistent with `tech.md`.
- A-14. The runtime database for tests is a PostGIS container. Supabase PostgreSQL validation under ADR-0001 is not required to complete PL-003.

### Open decisions for Product Owner

Each item names the assumption used meanwhile and the tasks that stay blocked until it is decided. None of these values is set in this document.

- OD-01. Verification evidence rules: document types per Organization_Type, minimum counts, accepted file types, maximum size, malware scanning, retention. Assumption: reference data is empty, so uploads and submission fail closed with `POLICY_NOT_CONFIGURED` until supplied. Gates upload and submission tasks.
- OD-02. Decision reason catalog and note rules, and what the organization sees. Assumption: a free-text reason of bounded length visible to Admin_Role members and Platform_Admins.
- OD-03. Invitation lifetime, delivery channel, email binding and failed-attempt thresholds. Assumption: code-only, out-of-band, values from configuration with no default.
- OD-04. Whether a `PENDING` donor Organization may publish donations, and what a `REJECTED` Organization may do. Assumption: this spec only exposes status.
- OD-05. Suspension policy: who may suspend, reason catalog, appeals, effect on members, reactivation target. Assumption: Platform_Admin only, reactivation restores the previous status.
- OD-06. Re-verification triggers (material profile change, periodic expiry). Assumption: none in Phase 1.
- OD-07. Platform_Admin bootstrap and provisioning, two-person review, account-active flag ownership. Assumption: seed for local and demo only, production bootstrap blocked until decided, status table in this service.
  - DECIDED 2026-12-01, approved by the Product Owner for the local and demo seed as implemented in task 11.2. Production bootstrap remains as documented (blocked until decided).
- OD-08. Service-area representation limits, center coarsening and distance rules. Assumption: radius or polygon, limits from configuration.
- OD-09. Food category catalog, handling and storage catalog, capacity units and collection-readiness model. Assumption: well-formed codes only until the catalogs exist.
- OD-10. Public coordinate precision and approximation method. Assumption: deterministic grid snapping with precision from configuration.
- OD-11. Consent policy versions and text for storefront designation and document review. Assumption: versions come from seeded reference data, absent means fail closed.
- OD-12. Signed-URL expiry for verification documents (`STORAGE_SIGNED_URL_TTL_SECONDS`). Assumption: from configuration, no default.
- OD-13. Limits on Memberships per user and members per Organization, and cross-type membership. Assumption: unlimited.
- OD-14. Retention and deletion for organizations, documents, history and audit, including user erasure requests. Assumption: nothing is deleted except `DRAFT` documents.
- OD-15. Acceptance of ADR-0002, and what a delivery operator sees of an NGO address. Blocks the private-location endpoint.
- OD-16. Audit read-model host (D9) and whether org-visible audit actions are limited as proposed. Assumption: local audit only plus `AuditEventRecorded`.
- OD-17. Acceptance of the new events, scopes and stable error codes of this spec as contract additions.
  - DECIDED 2026-12-01, approved by the Product Owner.
- OD-18. Route nesting under `/api/v1/organizations`, Gateway body-size override for document upload, and `sensitive` rate-limit class entries for invitation acceptance and document access (change requests to PL-002).
  - DECIDED 2026-12-01, approved by the Product Owner. Change requests are recorded in `docs/api/pl-002-change-requests-from-pl-003.md` (task 14.4).
- OD-19. Application-level encryption of Private_Contact and Private_Location fields.
- OD-20. Approval of new dependencies: Prisma client and adapter, multipart parser, image sanitizer, and the Storage access method.
  - DECIDED 2026-12-01, approved by the Product Owner for these dependencies: `@prisma/client` 7.10.1, `@prisma/adapter-pg` 7.10.1, `busboy` 1.6.0, `sharp` 0.35.6, `@types/busboy` 1.5.5.
- OD-21. Organization naming rules, duplicate handling and transliteration of public names.
- OD-22. Duplicate Organization detection policy.
- OD-23. Which verification and membership events trigger notifications and with what content (notification scope is undecided).
- OD-24. Review turnaround targets (SLOs). None is set.

### Acceptance criteria

- AC-001. WHEN a registration request with a valid Idempotency_Key and valid body is submitted by an active user, THE Organization_Service SHALL respond 201 with an Organization in status `PENDING` and the caller as its Admin_Role member (FR-001).
- AC-002. WHEN the same registration request is replayed, THE Organization_Service SHALL return the original body and the database SHALL contain one Organization (FR-003).
- AC-003. WHEN a registration request omits the Idempotency_Key, THE Organization_Service SHALL respond 400 `IDEMPOTENCY_KEY_REQUIRED` (FR-002).
- AC-004. WHEN a non-member requests the public profile of a `PENDING`, `REJECTED` or `SUSPENDED` Organization, THE Organization_Service SHALL respond 404 `NOT_FOUND` (FR-013, PRV-007).
- AC-005. WHEN a non-member requests the public profile of a `VERIFIED` Organization, THE Organization_Service SHALL return display name, public label and description and no legal name, contact or address (FR-013, PRV-001).
- AC-006. WHEN a user in Organization A requests any resource of Organization B by identifier, THE Organization_Service SHALL respond 404 and write a `DENIED` Audit_Event, for every route in the route inventory (SEC-004, FR-111).
- AC-007. WHEN a staff member calls any Admin_Role route, THE Organization_Service SHALL respond 403 `FORBIDDEN` (FR-055).
- AC-008. WHEN a role incompatible with the Organization type is assigned through invitation or role change, THE Organization_Service SHALL respond 422 `ROLE_INCOMPATIBLE_WITH_ORGANIZATION_TYPE` for every incompatible pair (FR-041).
- AC-009. WHEN the last Admin_Role member is demoted, removed or leaves, THE Organization_Service SHALL respond 409 `LAST_ADMIN_PROTECTED`, and WHEN two admins attempt it concurrently, at least one Admin_Role member SHALL remain (FR-053).
- AC-010. WHEN a member is removed, THE Organization_Service SHALL reject that user's next request for the Organization's private data and SHALL omit the Membership from the next Membership_Snapshot (FR-054, PRV-008).
- AC-011. WHEN an Invitation is accepted twice or concurrently with the same code, THE Organization_Service SHALL create one Membership (FR-050).
- AC-012. WHEN an expired, revoked, used or unknown code is presented, THE Organization_Service SHALL respond with identical status and body (FR-047).
- AC-013. WHEN an Invitation is created, THE Organization_Service SHALL return the code once and a subsequent read SHALL show no code, and the database SHALL hold no plaintext code (FR-044, SEC-006).
- AC-014. WHEN a Platform_Admin approves an `IN_REVIEW` case, THE Organization_Service SHALL set the Organization `VERIFIED`, record Status_History and emit `OrganizationVerified` exactly once (FR-078, EVT-001).
- AC-015. WHEN a case is rejected and the Organization resubmits, THE Organization_Service SHALL create attempt 2, return the Organization to `PENDING` on submission, and keep attempt 1 and its history (FR-070, FR-074, FR-079).
- AC-016. WHEN two decisions race on one case, THE Organization_Service SHALL commit one and respond 409 `INVALID_STATE_TRANSITION` to the other (FR-081).
- AC-017. WHEN every status pair is attempted, THE Organization_Service SHALL permit exactly the transitions of FR-086 (FR-086).
- AC-018. WHEN a Platform_Admin suspends and then reactivates a `VERIFIED` Organization, THE Organization_Service SHALL end in `VERIFIED` with two Status_History rows and two events (FR-083, FR-084).
- AC-019. WHEN a member of a `SUSPENDED` Organization attempts any write, THE Organization_Service SHALL respond 403 `ORGANIZATION_SUSPENDED` (FR-056).
- AC-020. WHEN a document with a mismatching magic number, disallowed type or excess size is uploaded, THE Organization_Service SHALL respond `DOCUMENT_REJECTED` or `PAYLOAD_TOO_LARGE` and store nothing (FR-072).
- AC-021. WHEN a JPEG with GPS metadata is uploaded, THE Organization_Service SHALL store a copy with no EXIF or GPS data (FR-071, PRV-004).
- AC-022. WHEN a document access URL is requested, THE Organization_Service SHALL respond with `Cache-Control: no-store`, an expiring URL and an Audit_Event (FR-088).
- AC-023. WHEN an unset policy value is needed, THE Organization_Service SHALL respond 503 `POLICY_NOT_CONFIGURED` and no partial write SHALL remain (FR-022, FR-033, FR-045, FR-073, FR-089).
- AC-024. WHEN the Gateway requests a Membership_Snapshot for a user, THE Organization_Service SHALL return exactly the user's `ACTIVE` Memberships with Organization status, the account status and platform roles (FR-060).
- AC-025. WHEN the Membership_Snapshot is requested with a user token and no Service_Token, with a wrong audience, or without the scope, THE Organization_Service SHALL respond 403 or 401 as in FS-025 and FS-026 (SEC-005).
- AC-026. WHEN the Eligibility_Snapshot is requested, THE Organization_Service SHALL return status, version, capabilities and service areas, and the response SHALL contain no contact, address or legal name (FR-063, PRV-001).
- AC-027. WHEN any location is read through any public route, THE Organization_Service SHALL return no exact address or exact coordinates unless the caller is an Admin_Role member of the owning Organization, and the response SHALL carry `Cache-Control: no-store` in that case (FR-023, SEC-012).
- AC-028. WHEN a Storefront_Designation is created, THE Organization_Service SHALL store a Consent_Record with user, purpose, policy version and timestamp, and WHEN no consent is supplied THE Organization_Service SHALL respond `CONSENT_REQUIRED` (FR-024, FR-025, PRV-003).
- AC-029. WHEN any Audit_Event, event payload, log line or error body of this service is inspected after any test in the suite, THE inspection SHALL find no phone number, email address, street address, exact coordinate, Invitation_Code or signed URL (NFR-004, EVT-005, PRV-001).
- AC-030. WHEN the runtime role attempts UPDATE or DELETE on `audit_event`, `status_history`, `membership_history`, `consent_record` or `capability_version`, THE database SHALL reject it, and WHEN it attempts DDL or reads another service's schema, THE database SHALL reject it (SEC-009, SEC-010).
- AC-031. WHEN a state change commits, THE Outbox SHALL hold the corresponding events with `correlationId` equal to the request's `x-correlation-id`, and WHEN the change rolls back, THE Outbox SHALL hold none (EVT-001, EVT-006).
- AC-032. WHEN the same state-changing request is retried with the same Idempotency_Key, THE Organization_Service SHALL create no second Outbox row, Audit_Event or Membership (EVT-008, NFR-006).
- AC-033. WHEN a Platform_Admin reads Private_Contacts for a case not `IN_REVIEW`, or without the purpose, THE Organization_Service SHALL respond 403 `FORBIDDEN` (FR-097).
- AC-034. WHEN a Platform_Admin who holds a Membership in the Organization attempts review, THE Organization_Service SHALL respond 403 `FORBIDDEN` (FR-082).
- AC-035. WHEN an account is disabled, THE next Membership_Snapshot SHALL report `DISABLED` and public routes SHALL respond 403 `FORBIDDEN` (FR-100, FR-061, SEC-002).
- AC-036. WHEN every route of `openapi.yaml` is exercised in contract tests, THE responses SHALL validate against the OpenAPI schemas, and every event SHALL validate against its JSON Schema (API-006, EVT-004).
- AC-037. WHEN the Gateway has no policy entry for a PL-003 route, THE Gateway SHALL deny it by default, and WHEN the PL-003 policy entries are added, THE routes SHALL be reachable only by the roles in the route inventory (API-001, SEC-002).
- AC-038. WHEN PL-003 implementation completes, THE repository and its automated tests SHALL have provisioned no cloud resource and SHALL contain no real secret (`tech.md`, `security.md`).
