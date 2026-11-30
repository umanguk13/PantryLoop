# PantryLoop API Contract Catalog

Status: Proposed. Documentation only. This catalog lists every public (`/api/v1`) and internal (`/internal/v1`) endpoint that the specs PL-001 to PL-011 define or require, with the owner, source spec, authentication, role or scope, idempotency, error behavior and sensitivity. It edits no spec and no `openapi.yaml`. No `openapi.yaml` contains domain routes yet (the PL-000 skeleton lists health, ready and metrics per service), so the specs below are the only contract source. When a service's `openapi.yaml` exists it overrides this catalog and the differences become findings.

Companion documents: `PANTRYLOOP-SERVICE-OWNERSHIP-MATRIX.md`, `PANTRYLOOP-DATA-OWNERSHIP-MATRIX.md`, `PANTRYLOOP-EVENT-CATALOG.md`, `PANTRYLOOP-CROSS-SERVICE-INTEGRATION-MAP.md`.

Authoritative sources used, in this order: PL-002 Amendment A1 (route registry RT-01 to RT-34, class registry, scope catalog SC-01 to SC-10, header and error-code registry A1.6), each owning spec's "API route inventory" and failure-scenario table, PL-012 design "Internal API register", `docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md` sections 1 to 9 and 17 to 18.

## 1. Rules that apply to every row

| Rule | Detail | Source IDs |
|---|---|---|
| Public base path | `/api/v1`. `/api/v2` returns 404 `NOT_FOUND`. | PL-002 A31 |
| Internal base path | `/internal/v1`. The Gateway rejects any path containing `/internal`, including percent-encoded forms, with 404. Reachable on the private network only. | PL-002 R2, R20 |
| Public authentication | Supabase user JWT in `Authorization: Bearer`. The Gateway verifies it. Every service verifies it again. Accepted only with a non-empty `sub` and `role` equal to `authenticated`. | PL-002 R4 to R9; PL-003 SEC-001; Integration Contract section 12 |
| Internal authentication | Short-lived signed Service_Token with caller, audience and scopes. A request carrying only a user token is rejected with 403 `FORBIDDEN`. Expired or malformed token is 401 `UNAUTHENTICATED`. | PL-003 SEC-005; PL-004 FS-023, FS-024; ADR-0003 section 5 |
| Authorization | Gateway applies a coarse role policy per prefix. The owning service enforces account status, membership, role, organization status, ownership, assignment and purpose. | PL-002 A1.4 policy granularity rule; `security.md` |
| Active organization | Client sends `X-Active-Organization-Id`. The Gateway validates it against the caller's memberships and re-emits the server-derived value. A client value is never trusted alone. | PL-002 R13, A1.6 |
| Pass-through headers | `Idempotency-Key`, `Accept-Language`, `x-correlation-id` (pattern `^[A-Za-z0-9._-]{1,128}$`). | PL-002 R34; Integration Contract section 17 |
| Error envelope | `{ "error": { "code", "message", "correlationId", "details?" } }` (`libs/contracts/schemas/error-envelope.schema.json`). Codes are stable UPPER_SNAKE_CASE. No stack traces, no private data. | `coding-standards.md`; PL-003 API-005 |
| Pagination | Opaque `cursor` and `limit`. | Integration Contract section 18; PL-003, PL-005, PL-009, PL-010 API rules |
| Optimistic concurrency | `expectedVersion` in the body. Mismatch is 409 `VERSION_CONFLICT`. | PL-003 API-004; PL-004 FS-011 |
| Generic codes | `UNAUTHENTICATED` 401, `TOKEN_EXPIRED` 401, `FORBIDDEN` 403, `ORGANIZATION_SUSPENDED` 403, `NOT_FOUND` 404, `VALIDATION_FAILED` 400, `PAYLOAD_TOO_LARGE` 413, `RATE_LIMITED` 429 with `Retry-After`, `UPSTREAM_UNAVAILABLE` 503, `UPSTREAM_TIMEOUT` 504, `AUTH_PROVIDER_UNAVAILABLE`, `INTERNAL_ERROR` 500. | PL-002 A1.6 |
| Idempotency conflict codes | `IDEMPOTENCY_KEY_REQUIRED` 400, `IDEMPOTENCY_KEY_REUSED` 422 (same key, different payload). A repeat with the same key and payload replays the original response with no second effect. | PL-003 FS-008, FS-009; PL-004 FS-009, FS-010; PL-007 FS-007, FS-008 |
| Cross-tenant access | Resource of another tenant or absent returns `NOT_FOUND` (PL-003, PL-004, PL-005, PL-007, PL-008, PL-009). Valid identity with insufficient role returns `FORBIDDEN`. | PL-003 FS-004, FS-005; PL-008 FR-098 |
| Operational routes | `GET /health`, `/ready`, `/metrics` on every service, unversioned, not part of the authenticated surface. | PL-000 A2; PL-002 R27 |

### 1.1 Gateway rate, body and timeout classes

| Class | Source | Value status |
|---|---|---|
| Rate `general`, `sensitive` | PL-002 R21, A1.4 | Thresholds unset (PL-002 OD-6). Further classes need OD-12. |
| Body `default`, `upload-document` (PL-003), `upload-image` (PL-004), `upload-evidence` (PL-008) | PL-002 R24, R51, A1.4 | Values unset. |
| Timeout `default` (`UPSTREAM_TIMEOUT_MS`), `ai` (PL-005), `upload` | PL-002 R25, R52, A1.4 | Values unset. |

### 1.2 Role shorthand

`D*` = `DONOR_ADMIN`, `DONOR_STAFF`. `N*` = `NGO_ADMIN`, `NGO_STAFF`. `L*` = `DELIVERY_ADMIN`, `DELIVERY_OPERATOR`. `PA` = `PLATFORM_ADMIN`. "Admin_Role" is the `*_ADMIN` role of the organization's own type (PL-003 glossary). "ANY" = `ANY_AUTHENTICATED` (PL-002 R46).

## 2. Public endpoints (`/api/v1`)

Column "Gateway" gives the PL-002 A1 route-registry entry and rate class. "Idem." says whether `Idempotency-Key` is Required, Accepted or Not stated. "Sens." gives the sensitivity of the response (scale in `PANTRYLOOP-DATA-OWNERSHIP-MATRIX.md` section 2) and NS means `Cache-Control: no-store`.

### 2.1 API Gateway (owner `api-gateway`, PL-002)

| ID | Method and path | Spec | Gateway | Auth and role | Idem. | Sens. | Error behavior |
|---|---|---|---|---|---|---|---|
| GW-01 | `POST /api/v1/auth/session` | PL-002 R21, R35 to R39; Integration Contract section 1 | RT-01, `sensitive` | `PUBLIC`. Credentials in body. `X-Client-Platform` selects cookie or body delivery. | Not stated | SECRET (tokens). NS | `UNAUTHENTICATED`, `AUTH_PROVIDER_UNAVAILABLE`, `RATE_LIMITED`, `VALIDATION_FAILED` |
| GW-02 | `POST /api/v1/auth/refresh` | same | RT-01, `sensitive` | `PUBLIC`. Refresh credential is the proof. Cookie mode requires an allowlisted `Origin`. | Not stated | SECRET. NS | `UNAUTHENTICATED`, `FORBIDDEN` (origin), `RATE_LIMITED` |
| GW-03 | `POST /api/v1/auth/logout` | same | RT-01, `sensitive` | Bearer or refresh cookie | Not stated | NS | returns 204 |
| GW-04 | `GET /api/v1/me` | PL-002 R11 | RT-02, `general` | ANY | n/a | CONFIDENTIAL. NS | `UNAUTHENTICATED`, `TOKEN_EXPIRED`, `FORBIDDEN` (disabled account), `UPSTREAM_UNAVAILABLE` |
| GW-05 | `POST /api/v1/me/active-organization` | PL-002 R12 | RT-03, `sensitive` | ANY. Body `{ organizationId }`. No server state stored. | Not stated | CONFIDENTIAL. NS | `FORBIDDEN` for a non-member organization |

### 2.2 Organization Service (PL-003). Gateway prefix `/api/v1/organizations/**`, RT-04, ANY, `general` unless noted

All routes: user token re-validated (SEC-001), tenant scope from the caller's own membership (SEC-003), cross-tenant is `NOT_FOUND` plus a `DENIED` audit event (SEC-004), suspended organization write is `ORGANIZATION_SUSPENDED` (FS-006). Full code set FS-001 to FS-028.

| ID | Method and path | Allowed actors (PL-003 inventory) | Gateway override | Idem. | Sens. and notable errors |
|---|---|---|---|---|---|
| ORG-01 | `POST /api/v1/organizations` | Authenticated user, no active organization needed | | **Required** | INTERNAL. `IDEMPOTENCY_KEY_REQUIRED`, `IDEMPOTENCY_KEY_REUSED`, `ORGANIZATION_TYPE_NOT_ALLOWED` |
| ORG-02 | `GET /api/v1/organizations` (`?scope=all` for PA) | Own memberships. PA for `all` | | n/a | INTERNAL |
| ORG-03 | `GET /api/v1/organizations/{id}` | Member | | n/a | CONFIDENTIAL. NS when private fields present |
| ORG-04 | `GET /api/v1/organizations/{id}/public-profile` | Any authenticated user, `VERIFIED` organization only | | n/a | PUBLIC |
| ORG-05 | `PATCH /api/v1/organizations/{id}/profile` | Admin_Role | | Accepted | `VERSION_CONFLICT`. NS (private profile) |
| ORG-06 | `GET /api/v1/organizations/{id}/contacts` | Admin_Role | RT-09 `sensitive` (candidate) | n/a | PRIVATE-P0. NS |
| ORG-07 | `POST /api/v1/organizations/{id}/contacts` | Admin_Role | RT-09 (candidate) | Accepted (DM-02) | PRIVATE-P0. NS |
| ORG-08 | `PATCH /api/v1/organizations/{id}/contacts/{contactId}` | Admin_Role | RT-09 (candidate) | Not stated | PRIVATE-P0. NS |
| ORG-09 | `DELETE /api/v1/organizations/{id}/contacts/{contactId}` | Admin_Role | RT-09 (candidate) | Not stated | |
| ORG-10 | `GET /api/v1/organizations/{id}/locations` | Admin_Role. Staff read the public part. | | n/a | PUBLIC or PRIVATE-P0 by shape. NS on private shape |
| ORG-11 | `POST /api/v1/organizations/{id}/locations` | Admin_Role | | Accepted (DM-02) | PRIVATE-P0. NS |
| ORG-12 | `PATCH /api/v1/organizations/{id}/locations/{locationId}` | Admin_Role | | Not stated | `VERSION_CONFLICT` |
| ORG-13 | `DELETE /api/v1/organizations/{id}/locations/{locationId}` | Admin_Role | | Not stated | |
| ORG-14 | `PUT /api/v1/organizations/{id}/locations/{locationId}/storefront-designation` | Admin_Role | | Not stated | Writes a Consent_Record (PRV-003) |
| ORG-15 | `DELETE .../locations/{locationId}/storefront-designation` | Admin_Role | | Not stated | Writes a Consent_Record |
| ORG-16 | `GET /api/v1/organizations/{id}/service-areas` | Members | | n/a | INTERNAL |
| ORG-17 | `POST /api/v1/organizations/{id}/service-areas` | Admin_Role | | Accepted | |
| ORG-18 | `PATCH .../service-areas/{areaId}` | Admin_Role | | Not stated | `VERSION_CONFLICT` |
| ORG-19 | `DELETE .../service-areas/{areaId}` | Admin_Role | | Not stated | |
| ORG-20 | `GET /api/v1/organizations/{id}/capabilities` | Members | | n/a | INTERNAL |
| ORG-21 | `PUT /api/v1/organizations/{id}/capabilities` | Admin_Role | | Not stated | `VERSION_CONFLICT`, `POLICY_NOT_CONFIGURED` |
| ORG-22 | `GET .../capabilities/versions` | Members | | n/a | INTERNAL |
| ORG-23 | `GET /api/v1/organizations/{id}/members` | Members | | n/a | CONFIDENTIAL |
| ORG-24 | `PATCH .../members/{membershipId}` | Admin_Role | | Not stated | `LAST_ADMIN_PROTECTED`, `ROLE_INCOMPATIBLE_WITH_ORGANIZATION_TYPE` |
| ORG-25 | `DELETE .../members/{membershipId}` | Admin_Role | | Not stated | `LAST_ADMIN_PROTECTED` |
| ORG-26 | `POST .../members/me/leave` | Self | | Not stated | `LAST_ADMIN_PROTECTED` |
| ORG-27 | `GET /api/v1/organizations/{id}/invitations` | Admin_Role | | n/a | SECRET hash never returned |
| ORG-28 | `POST /api/v1/organizations/{id}/invitations` | Admin_Role | RT-06 `sensitive` (candidate) | Accepted (DM-02) | SECRET (code returned once). NS. `RATE_LIMITED` |
| ORG-29 | `DELETE .../invitations/{invitationId}` | Admin_Role | | Not stated | |
| ORG-30 | `POST /api/v1/organizations/invitations/accept` | Any authenticated user | RT-05 `sensitive` | Not stated | `INVITATION_INVALID` (uniform), `MEMBERSHIP_ALREADY_EXISTS`, `RATE_LIMITED` (SEC-007) |
| ORG-31 | `GET /api/v1/organizations/{id}/verification` | Admin_Role | | n/a | CONFIDENTIAL |
| ORG-32 | `POST /api/v1/organizations/{id}/verification-cases` | Admin_Role | | Accepted | |
| ORG-33 | `POST .../verification-cases/{caseId}/documents` (path as written in PL-003) | Admin_Role | RT-07 `sensitive` (candidate), body `upload-document`, timeout `upload` | Accepted | `DOCUMENT_REJECTED`, `PAYLOAD_TOO_LARGE`, `POLICY_NOT_CONFIGURED`, `STORAGE_UNAVAILABLE` |
| ORG-34 | `DELETE .../documents/{documentId}` | Admin_Role | | Not stated | |
| ORG-35 | `POST .../verification-cases/{caseId}/submit` | Admin_Role | | Accepted | `VERIFICATION_REQUIREMENTS_NOT_MET`, `CONSENT_REQUIRED`, `INVALID_STATE_TRANSITION` |
| ORG-36 | `GET .../documents/{documentId}/access` (path as written) | Admin_Role | RT-08 `sensitive` | n/a | CONFIDENTIAL signed URL. NS |
| ORG-37 | `GET /api/v1/organizations/verification-cases` | PA | | n/a | CONFIDENTIAL |
| ORG-38 | `POST /api/v1/organizations/verification-cases/{caseId}/start-review` | PA | | Console sends a key (PL-011 FR-011) | `INVALID_STATE_TRANSITION` |
| ORG-39 | `POST .../verification-cases/{caseId}/approve` | PA | | same | Emits `OrganizationVerified` |
| ORG-40 | `POST .../verification-cases/{caseId}/reject` | PA | | same | Emits `OrganizationRejected`. Reason required |
| ORG-41 | `GET .../verification-cases/{caseId}/private-contacts` | PA | RT-09 (candidate) | n/a | PRIVATE-P0. NS |
| ORG-42 | `POST /api/v1/organizations/{id}/suspend` | PA | | Console sends a key (PL-011 FR-012) | Emits `OrganizationSuspended` |
| ORG-43 | `POST /api/v1/organizations/{id}/reactivate` | PA | | same | Emits `OrganizationReactivated` |
| ORG-44 | `GET /api/v1/organizations/{id}/status-history` | PA, Admin_Role | | n/a | CONFIDENTIAL |
| ORG-45 | `POST /api/v1/organizations/accounts/{userId}/disable` | PA | | Console sends a key (PL-011 FR-013) | |
| ORG-46 | `POST /api/v1/organizations/accounts/{userId}/enable` | PA | | same | |
| ORG-47 | `GET /api/v1/organizations/{id}/audit-events` | Admin_Role (limited set), PA | | n/a | CONFIDENTIAL |

### 2.3 Donation Service (PL-004). Gateway `/api/v1/donations/**`, RT-10, roles D*, N*, PA, `general` unless noted

Service-side actors below are narrower than the Gateway union. Codes: FS-001 to FS-029 (`ORGANIZATION_NOT_VERIFIED`, `EDIT_LOCKED_BY_RESERVATION`, `DONATION_NOT_EDITABLE`, `DONATION_INCOMPLETE`, `PUBLIC_LABEL_CONTAINS_PRIVATE_DATA`, `IMAGE_REJECTED`, `STORAGE_UNAVAILABLE`, `POLICY_NOT_CONFIGURED`).

| ID | Method and path | Allowed actors | Gateway override | Idem. | Sens. and notable errors |
|---|---|---|---|---|---|
| DON-01 | `POST /api/v1/donations` | Donor_Role | | **Required** | INTERNAL |
| DON-02 | `GET /api/v1/donations` (`?scope=all` for PA) | Donor_Role, PA for `all` | | n/a | INTERNAL |
| DON-03 | `GET /api/v1/donations/{id}` | Donor_Role of owner, PA | | n/a | INTERNAL |
| DON-04 | `GET /api/v1/donations/{id}/public` | Donor_Role of owner, PA, member of a `VERIFIED` NGO (`PUBLISHED` only) | | n/a | PUBLIC |
| DON-05 | `PATCH /api/v1/donations/{id}` | Donor_Role | | Accepted | `VERSION_CONFLICT`, `EDIT_LOCKED_BY_RESERVATION`, `DONATION_NOT_EDITABLE`, `DONATION_INCOMPLETE` |
| DON-06 | `PUT /api/v1/donations/{id}/pickup-location` | Donor_Role | RT-14 `sensitive` | Not stated | PRIVATE-P0. NS. `PUBLIC_LABEL_CONTAINS_PRIVATE_DATA` |
| DON-07 | `GET /api/v1/donations/{id}/pickup-location` | Donor_Role (private shape) | RT-14 `sensitive` | n/a | PRIVATE-P0. NS |
| DON-08 | `POST /api/v1/donations/{id}/images` | Donor_Role | RT-12 `sensitive`, body `upload-image`, timeout `upload` | **Required** | `IMAGE_REJECTED`, `PAYLOAD_TOO_LARGE`, `STORAGE_UNAVAILABLE` |
| DON-09 | `GET /api/v1/donations/{id}/images` | per FR-056 | | n/a | INTERNAL |
| DON-10 | `DELETE /api/v1/donations/{id}/images/{imageId}` | Donor_Role | | Not stated | |
| DON-11 | `GET /api/v1/donations/{id}/images/{imageId}/access` | per FR-056 | RT-15 `sensitive` (candidate) | n/a | Signed URL. NS |
| DON-12 | `POST /api/v1/donations/{id}/publish` | Donor_Role | RT-13 `sensitive` | **Required** | `ORGANIZATION_NOT_VERIFIED`, `DONATION_INCOMPLETE`. Emits `DonationPublished` |
| DON-13 | `POST /api/v1/donations/{id}/pause` | Donor_Role | | **Required** | Emits `DonationPaused` |
| DON-14 | `POST /api/v1/donations/{id}/resume` | Donor_Role | | **Required** | `ORGANIZATION_NOT_VERIFIED` |
| DON-15 | `POST /api/v1/donations/{id}/cancel` | Donor_Role | | **Required** | Emits `DonationCancelled` only if ever published (Property 22). See PL-012 F-12 |
| DON-16 | `POST /api/v1/donations/{id}/holds` | PA | | Accepted | |
| DON-17 | `DELETE /api/v1/donations/{id}/holds/{holdId}` | PA (release) | | Not stated | `FORBIDDEN` for non-PA (FS-025) |
| DON-18 | `GET /api/v1/donations/{id}/history` | Donor_Role, PA | | n/a | CONFIDENTIAL |
| DON-19 | `GET /api/v1/donations/{id}/audit-events` | `DONOR_ADMIN`, PA | | n/a | CONFIDENTIAL |
| DON-20 | `GET /api/v1/donations/reference-data` | Any authenticated user | RT-11, ANY | n/a | INTERNAL |

### 2.4 AI Intelligence Service (PL-005). Gateway `/api/v1/ai/**`, RT-34, roles D*, PA, `sensitive`, timeout class `ai`

Authorization is a live membership check in `DONOR_ADMIN` or `DONOR_STAFF` (SEC-002). Responses that carry a suggestion or record set `Cache-Control: no-store` (SEC-006). Codes: `IMAGE_REFERENCE_INVALID` 422, `AI_QUOTA_EXCEEDED` 429, `AI_PROVIDER_TIMEOUT` 503, `AI_PROVIDER_UNAVAILABLE` 503, `CONFIRMATION_ALREADY_RECORDED` 409, `POLICY_NOT_CONFIGURED` 503. Every response marks output as a suggestion and carries confidence and uncertainty. Output never contains a food-safety, expiry, temperature or quantity claim (`security.md` AI).

| ID | Method and path | Allowed actors | Idem. | Sens. |
|---|---|---|---|---|
| AI-01 | `POST /api/v1/ai/analyze-food-image` | D* | **Required** | CONFIDENTIAL. NS |
| AI-02 | `POST /api/v1/ai/suggest-name-category` | D* | **Required** | CONFIDENTIAL. NS |
| AI-03 | `POST /api/v1/ai/generate-description` | D* | **Required** | CONFIDENTIAL. NS |
| AI-04 | `POST /api/v1/ai/suggest-listing` | D* | **Required** | CONFIDENTIAL. NS |
| AI-05 | `POST /api/v1/ai/analyses/{analysisId}/confirmation` | D* of own organization | Not stated (single confirmation per analysis, 409 on repeat) | CONFIDENTIAL. NS |
| AI-06 | `GET /api/v1/ai/analyses` | D*, PA | n/a | CONFIDENTIAL. NS |
| AI-07 | `GET /api/v1/ai/analyses/{analysisId}` | D*, PA | n/a | CONFIDENTIAL. NS |

### 2.5 Matching Service (PL-006)

| ID | Method and path | Allowed actors | Gateway | Idem. | Sens. and notable errors |
|---|---|---|---|---|---|
| MAT-01 | `GET /api/v1/marketplace` (filters, cursor) | N* of a `VERIFIED` organization | RT-16 `general` (pending PL-006 OD-14) | n/a | PUBLIC. `NGO_NOT_VERIFIED` |
| MAT-02 | `GET /api/v1/marketplace/{donationId}` | N* of a `VERIFIED` organization | RT-16 | n/a | PUBLIC plus the caller's own eligibility result and score. `PROJECTION_NOT_FOUND` |
| MAT-03 | `GET /api/v1/matches/for-ngo` | N* of a `VERIFIED` organization | RT-16 | n/a | INTERNAL |
| MAT-04 | `GET /api/v1/matches/for-donation/{donationId}` | D* owning the donation, PA | RT-17 `general` | n/a | `FORBIDDEN` if not owner |
| MAT-05 | `GET /api/v1/match-policies` | PA (others per PL-006 OD-13) | RT-18, PA only | n/a | INTERNAL |
| MAT-06 | `GET /api/v1/match-policies/{id}` | same | RT-18 | n/a | `POLICY_VERSION_NOT_FOUND` |
| MAT-07 | `POST /api/v1/match-policies` | PA | RT-18 | Not stated | `POLICY_VERSION_INCOMPLETE` |
| MAT-08 | `POST /api/v1/match-policies/{id}/activate` | PA | RT-18 | Idempotent by design (NFR-006) | `POLICY_NOT_CONFIGURED` |

### 2.6 Reservation Service (PL-007). Gateway `/api/v1/reservations/**`, RT-19, roles D*, N*, PA

Codes: `DONATION_ALREADY_RESERVED` 409, `DONATION_NOT_RESERVABLE` 409, `NOT_ELIGIBLE` 422, `INVALID_STATE_TRANSITION` 409, `POLICY_NOT_CONFIGURED` 503, `UPSTREAM_UNAVAILABLE` 503 (fail closed, nothing written).

| ID | Method and path | Allowed actors | Gateway | Idem. | Sens. and notable errors |
|---|---|---|---|---|---|
| RES-01 | `POST /api/v1/reservations` | N* | RT-20 `sensitive` | **Required** | Rejects a `quantity` field with `VALIDATION_FAILED` (FR-004). Calls Donation, Organization and Matching internally |
| RES-02 | `GET /api/v1/reservations` | NGO of the reservation, donor of the donation, PA | RT-19 | n/a | INTERNAL |
| RES-03 | `GET /api/v1/reservations/{id}` | same | RT-19 | n/a | INTERNAL |
| RES-04 | `GET /api/v1/reservations/{id}/status-history` | same | RT-19 | n/a | CONFIDENTIAL |
| RES-05 | `POST /api/v1/reservations/{id}/accept` | N* of the reserving organization | RT-20 `sensitive` | Accepted | `INVALID_STATE_TRANSITION`. Emits `ReservationAccepted` |
| RES-06 | `POST /api/v1/reservations/{id}/donor-approval` | D* of the donating organization | RT-19 `general` (not in RT-20, see ACC-14) | Accepted | Writes Consent_Record. Emits `ReservationAccepted` and `PickupDetailsAuthorized` |
| RES-07 | `POST /api/v1/reservations/{id}/cancel` | N*, D* per FR-040, FR-041 | RT-20 `sensitive` | Accepted | Emits `ReservationCancelled` |
| RES-08 | `POST /api/v1/reservations/{id}/no-show` | N*, D* | RT-19 | Accepted | `POLICY_NOT_CONFIGURED`. Emits `ReservationCancelled{noShow}` |
| RES-09 | `POST /api/v1/reservations/{id}/no-show/appeal` | Organization recorded against | RT-20 `sensitive` | Accepted | CONFIDENTIAL statement |
| RES-10 | `POST /api/v1/reservations/{id}/no-show/resolve` | PA | RT-19 | Accepted | Overturning does not change the reservation status (FR-063) |

### 2.7 Fulfillment Service (PL-008). Gateway `/api/v1/fulfillments/**` RT-22 (D*, N*, L*, PA) and `/api/v1/delivery-tasks/**` RT-25 (L*, PA), `general` unless noted

Every state-changing `POST` requires `Idempotency-Key` (API-003). Codes: `INVALID_STATE_TRANSITION`, `ASSIGNMENT_CONFLICT` 409, `DISCREPANCY_REASON_REQUIRED` 422, `OTP_INVALID` 422, `OTP_EXPIRED` 422, `OTP_ATTEMPTS_EXCEEDED` 429, `ACCESS_GRANT_INVALID` 403, `FULFILLMENT_ON_HOLD` 403, `PICKUP_NOT_AUTHORIZED` 403, `EVIDENCE_REJECTED`, `POLICY_NOT_CONFIGURED` 503, `UPSTREAM_UNAVAILABLE` 503, `QUANTITY_OUT_OF_RANGE` (detail of `VALIDATION_FAILED`).

| ID | Method and path | Allowed actors | Gateway | Sens. and notes |
|---|---|---|---|---|
| FUL-01 | `GET /api/v1/fulfillments` | Parties, PA | RT-22 | INTERNAL |
| FUL-02 | `GET /api/v1/fulfillments/{id}` | Parties, PA | RT-22 | INTERNAL. Quantities kept separate |
| FUL-03 | `GET .../fulfillments/{id}/history` | Parties, PA | RT-22 | CONFIDENTIAL |
| FUL-04 | `GET .../fulfillments/{id}/tracking` | Parties, PA | RT-22 | INTERNAL |
| FUL-05 | `POST .../fulfillments/{id}/collector` | N* | RT-22 | `PICKUP_NOT_AUTHORIZED` until donor approval exists. Creates a grant |
| FUL-06 | `POST .../fulfillments/{id}/consents` | D* (pickup), N* (drop-off) | RT-22 | Writes Consent_Record |
| FUL-07 | `POST .../fulfillments/{id}/otp` | Collector, assigned operator, recipient member | RT-23 `sensitive` | SECRET. NS. OTP is not proof of food safety |
| FUL-08 | `POST .../fulfillments/{id}/pickup-confirmation` | D* | RT-22 | `OTP_*` |
| FUL-09 | `POST .../fulfillments/{id}/handover` | D* | RT-22 | Emits `FulfillmentPickedUp` |
| FUL-10 | `POST .../fulfillments/{id}/receipt` | N* | RT-22 | Emits `RecipientReceiptConfirmed`. Completion requires receipt |
| FUL-11 | `POST .../fulfillments/{id}/quantity-correction` | PA | RT-22 | Emits `VerifiedQuantityCorrected` (proposed). Audited |
| FUL-12 | `POST .../fulfillments/{id}/evidence` | Parties | RT-24 `sensitive`, body `upload-evidence`, timeout `upload` | CONFIDENTIAL. `EVIDENCE_REJECTED`. Route returns `POLICY_NOT_CONFIGURED` until evidence rules exist (OD-06) |
| FUL-13 | `GET .../fulfillments/{id}/evidence` | Parties, PA | RT-22 | Signed URLs. NS |
| FUL-14 | `POST .../fulfillments/{id}/incidents` | Parties | RT-22 | Emits `IncidentOpened` |
| FUL-15 | `GET .../fulfillments/{id}/incidents` | Parties | RT-22 | CONFIDENTIAL |
| FUL-16 | `POST .../fulfillments/{id}/incidents/{incidentId}/resolve` | PA | RT-22 | Emits `IncidentResolved` |
| FUL-17 | `POST .../fulfillments/{id}/failure` | Donor member, Collector, assigned operator | RT-22 | Emits `IncidentOpened` |
| FUL-18 | `GET /api/v1/delivery-tasks` | PA, `DELIVERY_ADMIN`, assigned operator | RT-25 | Open tasks show public-safe fields only |
| FUL-19 | `GET /api/v1/delivery-tasks/{id}` | same | RT-25 | |
| FUL-20 | `POST .../delivery-tasks/{id}/claim` | `DELIVERY_ADMIN` | RT-25 | `POLICY_NOT_CONFIGURED` or `FORBIDDEN` by `deliverySelfAssignmentEnabled` |
| FUL-21 | `POST .../delivery-tasks/{id}/assign` | PA, `DELIVERY_ADMIN` (own) | RT-25 | Emits `DeliveryTaskAssigned`. `ASSIGNMENT_CONFLICT` |
| FUL-22 | `POST .../delivery-tasks/{id}/reassign` | PA, `DELIVERY_ADMIN` (own) | RT-25 | Emits `DeliveryTaskReassigned`, `PickupDetailsRevoked` |
| FUL-23 | `POST .../delivery-tasks/{id}/accept` | Assigned `DELIVERY_OPERATOR` | RT-25 | Creates the pickup-address grant |
| FUL-24 | `POST .../delivery-tasks/{id}/decline` | Assigned operator | RT-25 | |
| FUL-25 | `POST .../delivery-tasks/{id}/pickup` | Assigned operator | RT-25 | Emits `FulfillmentPickedUp` |
| FUL-26 | `POST .../delivery-tasks/{id}/deliver` | Assigned operator | RT-25 | Emits `FulfillmentDelivered`. Does not complete the donation |
| FUL-27 | `POST .../delivery-tasks/{id}/reopen` | PA | RT-25 | |
| FUL-28 | `GET /api/v1/reservations/{id}/pickup-details` | Designated Collector. Operator stage per FR-100. | RT-21 (evaluated before RT-19), D*, N*, L*, PA coarse, `sensitive` | PRIVATE-P0. **NS**. Live revalidation, grant, consent, hold, status. `ACCESS_GRANT_INVALID` (uniform), `FULFILLMENT_ON_HOLD`, `UPSTREAM_UNAVAILABLE` (nothing served from cache) |
| FUL-29 | `GET /api/v1/delivery-tasks/{id}/route-details` | Currently assigned operator | RT-26, L*, PA, `sensitive` | PRIVATE-P0. **NS**. Reassignment, cancellation or completion ends access at once |

### 2.8 Notification Service (PL-009). Gateway RT-27 ANY, `general`; RT-28 `sensitive` for preference writes and read-all

Every route is scoped to the caller's own `(userId, organizationId)` recipient identity. Another recipient's item is `NOT_FOUND`. Codes: `POLICY_NOT_CONFIGURED` 503 for unset default channel enablement.

| ID | Method and path | Allowed actors | Idem. | Sens. |
|---|---|---|---|---|
| NTF-01 | `GET /api/v1/activity` | Own recipient | n/a | CONFIDENTIAL |
| NTF-02 | `GET /api/v1/notifications` | Own recipient | n/a | CONFIDENTIAL |
| NTF-03 | `GET /api/v1/notifications/{id}` | Own recipient | n/a | CONFIDENTIAL |
| NTF-04 | `POST /api/v1/notifications/{id}/read` | Own recipient | Idempotent by design (FR-034) | |
| NTF-05 | `POST /api/v1/notifications/read-all` | Own recipient | Idempotent by design (NFR-006). RT-28 | |
| NTF-06 | `GET /api/v1/notifications/unread-count` | Own recipient | n/a | |
| NTF-07 | `GET`, `PUT /api/v1/preferences/me` | Own user. RT-28 for `PUT` | Not stated | CONFIDENTIAL |
| NTF-08 | `GET`, `PUT /api/v1/preferences/organizations/{organizationId}` | Admin_Role of that organization (`FORBIDDEN` otherwise). RT-28 for `PUT` | Not stated | CONFIDENTIAL |

### 2.9 Impact Service (PL-010). Gateway RT-29 (D*, N*, L*, PA, `general`), RT-30 (PA only)

Read only. No route changes donation, reservation or fulfillment state (API-007). Reports are role-scoped to the caller's organizations from a live membership fact. Estimates are labelled and use configured assumptions only. Codes: `VALIDATION_FAILED` (bad filter, cursor, range over maximum), `POLICY_NOT_CONFIGURED`.

| ID | Method and path | Allowed actors | Gateway |
|---|---|---|---|
| IMP-01 | `GET /api/v1/dashboards/donor` | Donor staff or admin, own organization | RT-29 |
| IMP-02 | `GET /api/v1/dashboards/ngo` | NGO staff or admin, own organization | RT-29 |
| IMP-03 | `GET /api/v1/dashboards/delivery` | Delivery staff or admin, own organization | RT-29 |
| IMP-04 | `GET /api/v1/dashboards/platform` | PA | RT-30 |
| IMP-05 | `GET /api/v1/impact/summary` | Role-scoped. PA unrestricted | RT-29 |
| IMP-06 | `GET /api/v1/impact/time-series` | same | RT-29 |
| IMP-07 | `GET /api/v1/impact/geography` | same | RT-29 |
| IMP-08 | `GET /api/v1/impact/completed-donations` | same | RT-29 |
| IMP-09 | `GET /api/v1/impact/exceptions` | PA | RT-30 |
| IMP-10 | `GET /api/v1/impact/audit-events` | PA | RT-30. Overlaps ADM-01 (ACC-05) |

### 2.10 Admin read models, hosted in Impact Service, conditional on D9 (PL-011). Denied by default at the Gateway until D9 and OD-11 are approved

All responses set `Cache-Control: no-store` and are excluded from the service worker cache (SEC-006, SEC-007). Caller must be an active `PLATFORM_ADMIN` per the membership snapshot (FR-001). Non-admin gets `FORBIDDEN` plus a `DENIED` audit event (FR-002).

| ID | Method and path | Gateway | Idem. | Notes |
|---|---|---|---|---|
| ADM-01 | `GET /api/v1/audit/events` | RT-31 `sensitive`, PA | n/a | Filters per FR-054. Cursor pagination |
| ADM-02 | `GET /api/v1/audit/events/{id}` | RT-31 | n/a | Includes freshness |
| ADM-03 | `GET /api/v1/audit/sources` | RT-31 | n/a | Freshness and counts per producer |
| ADM-04 | `GET /api/v1/admin/cases` | RT-32 `general`, PA | n/a | Derived view, no write |
| ADM-05 | `GET /api/v1/admin/cases/{caseKey}` | RT-32 | n/a | |
| ADM-06 | `GET /api/v1/admin/restrictions` | RT-32 | n/a | |
| ADM-07 | `GET /api/v1/admin/dashboard/summary` | RT-32 | n/a | |
| ADM-08 | `POST /api/v1/admin/read-models/backfill` | RT-33 `sensitive` (candidate), PA | **Required** | Touches derived tables only. `SOURCE_NOT_AVAILABLE` 422, `UPSTREAM_UNAVAILABLE` 503 |

## 3. Internal endpoints (`/internal/v1`)

Never routed by the Gateway. Each requires a Service_Token with the audience of the provider and every listed scope. Responses of snapshot routes are computed from authoritative rows at request time and never from a cache (PL-012 FR-066). Timeout classes FAST and STANDARD are PL-012 engineering proposals (OD-02). A caller that exceeds the timeout treats the call as `UPSTREAM_TIMEOUT` and fails a state-changing request closed.

Scope names follow PL-002 A1.5 (the scope catalog). Where PL-012 renames a scope, the PL-012 name is shown in "Conflicting definition".

| ID | Method and path | Provider | Callers | Scope | Spec | Purpose and response | no-store | Conflicting definition or open point |
|---|---|---|---|---|---|---|---|---|
| INT-01 | `GET /internal/v1/users/{userId}/membership-snapshot` | organization | api-gateway. PL-011 admin read model also calls it. | `organization:read-membership` | PL-003 inventory; PL-011 design | `MembershipSnapshot` (memberships, roles, organization status, `accountStatus`, `platformRoles`) | Not stated | Callers incomplete (SO-08). Snapshot shape for `PLATFORM_ADMIN` and disabled account is PL-002 OD-9 |
| INT-02 | `GET /internal/v1/organizations/{id}/memberships/{userId}` | organization | reservation, fulfillment, donation (PL-012 register). PL-003 lists reservation, fulfillment. | `organization:read-membership` | PL-003; PL-004 SEC-006; PL-008 OD-16 | Live membership check | Not stated | SC-01 omits donation in PL-003's consumer column (C-08) |
| INT-03 | `GET /internal/v1/organizations/{id}/eligibility-snapshot?userId=` | organization | reservation, matching | `organization:read-snapshot` | PL-003; PL-007 | `EligibilitySnapshot` (`status`, `callerMembership?`, capabilities, service areas, version) | Not stated | PL-007 expects `verificationStatus` and `callerMembership{active, role}`. PL-012 canonical shape follows PL-003 (F-08) |
| INT-04 | `GET /internal/v1/organizations/snapshots?cursor=&limit=` | organization | matching (rebuild) | `organization:read-snapshot` | PL-003; PL-012 `listEligibilitySnapshots` | Paged snapshots | Not stated | |
| INT-05 | `GET /internal/v1/organizations/{id}/private-location?purposeRef=` | organization | fulfillment | `location:read-private` (PL-002 A1.5 SC-03, PL-003) | PL-003; ADR-0002 | NGO private address under a grant | **Yes** | PL-012 register names it `organization:read-private-location` (ACC-07). Blocked until ADR-0002 is Accepted |
| INT-06 | `GET /internal/v1/donations/{id}/reservability` | donation | reservation | `donation:read-reservability` (SC-04) | PL-004 FR-090 | `ReservabilitySnapshot` | Not stated | PL-007 OD-09 names `donation:read-snapshot` for this call (C-08). Shapes differ (F-08, ACC-06) |
| INT-07 | `GET /internal/v1/donations/{id}/snapshot` | donation | reservation, matching, fulfillment, impact | `donation:read-snapshot` (SC-05) | PL-004 FR-091 | Donation snapshot, no private location | Not stated | Impact caller conflicts with PL-010 FR-011 (SO-14) |
| INT-08 | `GET /internal/v1/donations/snapshots?cursor=&limit=` | donation | matching (rebuild) | `donation:read-snapshot` | PL-004 | Paged snapshots | Not stated | |
| INT-09 | `GET /internal/v1/donations/{id}/private-location?purposeRef=` | donation | fulfillment | `location:read-private` (SC-03) | PL-004 FR-093; ADR-0002 | Exact pickup address and instructions | **Yes** | PL-012 names it `donation:read-private-location` (ACC-07). Blocked until ADR-0002 Accepted |
| INT-10 | `POST /internal/v1/eligibility/evaluate` | matching | reservation | `matching:evaluate` (SC-06) | PL-006 inventory | Pure function over supplied snapshots and policy version. Returns result, failed checks, optional score, `policyVersionId` | Not stated | PL-007 OD-09 names `matching:evaluate-eligibility` (C-08). Request shape differs between PL-006 and PL-007 (F-08). Not rate-limited at the Gateway (C-07) |
| INT-11 | `GET /internal/v1/match-policies/active` | matching | reservation | `matching:read-policy` (SC-07) | PL-006 inventory | Active policy version identifier | Not stated | PL-007 OD-09 omits this scope (C-08) |
| INT-12 | `GET /internal/v1/reservations/{donationId}/active` | reservation | donation, matching, fulfillment | `reservation:read-snapshot` (SC-08) | PL-007 inventory | Active reservation of a donation | Not stated | PL-012 renames it `.../reservations/by-donation/{donationId}/active` (F-21, ACC-06) |
| INT-13 | `GET /internal/v1/fulfillments/by-reservation/{reservationId}` | fulfillment | reservation (reconciliation RJ-01), impact | `fulfillment:read-snapshot` (SC-09) | PL-008 inventory | Fulfillment snapshot | Not stated | PL-008 lists reservation as consumer, PL-007 never calls it (F-21) |
| INT-14 | `GET /internal/v1/fulfillments/snapshots?cursor=&limit=` | fulfillment | impact (rebuild) | `fulfillment:read-snapshot` | PL-008 inventory | Paged snapshots | Not stated | |
| INT-15 | `GET /internal/v1/audit-events?cursor=&limit=` | each Node service that owns an audit table | impact (`admin-read-models`) | `audit:read-bulk` (SC-10) | PL-011 CR-ALL-1 | Audit events in stable order for Backfill, no private data | Not stated | Not defined by PL-009 and PL-010 (C-10). Conditional on D9. Gateway and AI excluded |

No `/internal/v1` route is defined by PL-005 (AI), PL-009 (Notification) or PL-010 (Impact) (PL-005 API route inventory, PL-009 API-002, PL-010 inventory).

## 4. Operational endpoints (every service and the Gateway)

| Path | Purpose | Notes | Source IDs |
|---|---|---|---|
| `GET /health` | Liveness, returns 200 | Unversioned. No authentication. | PL-000 A2 |
| `GET /ready` | Dependency state. `degraded` when RabbitMQ or Redis is unreachable, `fail` when PostgreSQL (or JWKS with no cached key) is unreachable. | PL-012 adds an `outbox` lag check (`OUTBOX_LAG_DEGRADED_MS`). | PL-000 A2; PL-002 R27; PL-012 FR-100, FR-101 |
| `GET /metrics` | Prometheus text | No private data in labels (PL-012 PRV-001). | PL-000 A2 |

## 5. Findings

Severity: S1 breaks a critical invariant or can lose state. S2 an integration cannot work as written. S3 naming, documentation, hygiene. All OPEN. No spec is edited.

| ID | Sev | Finding | Source spec IDs | Proposed resolution (not applied) |
|---|---|---|---|---|
| ACC-01 | S3 | The PL-000 design REST ownership table disagrees with later specs: `/api/v1/ai/analyze-food` against six `/api/v1/ai/*` routes in PL-005; `/reservations/{id}/approve` against `.../donor-approval`; indicative `/memberships`, `/verifications`, `/service-areas`, `/capabilities` against nesting under `/organizations` (PL-003 A-07, resolved there); Fulfillment internal "grant check" with no matching route in PL-008. | PL-000 design "REST ownership"; PL-005 API-001; PL-007 inventory; PL-003 A-07, OD-18; PL-008 internal inventory | Treat the later spec as authoritative. Note the supersession in PL-000 when it is next revised. |
| ACC-02 | S2 | `/api/v1/audit/**` and `/api/v1/admin/**` have a conditional owner. They are absent from PL-002 R1 and denied by default until D9 and OD-11. | PL-002 A1 RT-31 to RT-33, GCR-13, C-05; PL-011 API-007, OD-11; PL-012 F-19, OD-17 | Product Owner decides D9 and OD-11. |
| ACC-03 | S2 | PL-011 needs platform-wide incident and discrepancy list, read and resolve routes (CR-FUL-1). PL-008 has per-fulfillment routes only. No endpoint serves these Case_View actions. | PL-011 CR-FUL-1, FR-046, FS-014; PL-008 public route inventory | See SO-04 in the ownership matrix. |
| ACC-04 | S2 | PL-009 defines Templates with creation and update validation (FR-020, FR-021) and states that Template content is under administrative control, but defines no route, role or seeding mechanism to create or edit one. | PL-009 FR-020, FR-021, design risk "Template content is free text under administrative control"; PL-009 route inventory | Add the route and role, or state that Templates are seeded by migration only. |
| ACC-05 | S2 | Two audit read routes: `GET /api/v1/impact/audit-events` (PL-010) and `GET /api/v1/audit/events` (PL-011). | PL-010 API-002; PL-011 API-001, CR-IMP-1; PL-002 C-05; PL-012 F-19 | See SO-02. |
| ACC-06 | S2 | Reserve-time internal contracts disagree. Reservability: PL-007 expects `{status, aggregateVersion, quantity, unit, collectionDeadline}`, PL-004 returns `version`, `listingStatus`, `availabilityStatus`, `holds`, `currentQuantity`, `reservable`, reason codes. Eligibility: `verificationStatus` against `status`. Evaluate request and response differ. Route naming differs for the active reservation route. | PL-007 inventory and FR-001; PL-004 FR-090; PL-003; PL-006 inventory; PL-012 F-08, F-21 | PL-012 proposes canonical `ReservabilitySnapshot`, `EligibilitySnapshot` and renamed route. Accept through PL-012 OD-01. Note PL-012 F-21 requires `GET /internal/v1/reservations/{reservationId}` but the PL-012 register lists only `reservation.getActiveByDonation`. |
| ACC-07 | S2 | Scope naming conflicts. PL-007 uses `matching:evaluate-eligibility` and `donation:read-snapshot` where PL-006 and PL-004 define `matching:evaluate` and `donation:read-reservability` (PL-002 C-08). PL-012 F-22 says `location:read-private` stays one scope with the provider as audience, while the PL-012 Internal API register renames it per provider (`donation:read-private-location`, `organization:read-private-location`). PL-002 A1.5 SC-03 keeps `location:read-private`. | PL-002 A1.5, C-08; PL-012 F-22, design Internal API register; PL-007 OD-09 | One scope register (PL-012 OD-18). Choose one of the two `location` forms. |
| ACC-08 | S3 | PL-009 and PL-010 do not define `GET /internal/v1/audit-events` (C-10). PL-011 CR-ALL-1 asks every Node service. | PL-011 CR-ALL-1; PL-009 API-002; PL-010 inventory; PL-002 C-10 | Add the route or drop those sources from Backfill scope. |
| ACC-09 | S3 | Fixed words share a path position with `{id}`: `/organizations/verification-cases`, `/organizations/invitations/accept`, `/organizations/accounts/...` (PL-003), `/donations/reference-data` (PL-004), `/notifications/unread-count` and `/notifications/read-all` (PL-009). PL-003 inventory abbreviates several paths with `...`, so exact templates are unknown until `openapi.yaml` exists. | PL-002 C-17, R45, R65; PL-004 inventory; PL-009 inventory | Services register fixed routes before parameter routes. Gateway ranks fixed words above parameters (R45). |
| ACC-10 | S3 | Idempotency is Required only on a subset of mutating routes and Not stated on others: PL-006 `POST /match-policies`, PL-005 confirmation, PL-004 hold routes and image delete, most PL-003 `PATCH` and `DELETE`. The frontend sends a key on every mutating call (Integration Contract section 17). | PL-003 API-003; PL-004 API-003; PL-005 API-006; PL-006 NFR-006; PL-007 API-003; Integration Contract section 17 | Each spec lists every mutating route with Required, Accepted or Natural-idempotent. |
| ACC-11 | S3 | `sensitive` rate class entries marked "(candidate)" (RT-06, RT-07, RT-09, RT-15, RT-33) are unconfirmed by their owning specs. One threshold cannot fit OTP, disclosure and reserve routes. PL-007, PL-008 and PL-010 raise no Gateway change request. | PL-002 C-03, C-16, OD-12 | Owning specs confirm. Product Owner decides classes. |
| ACC-12 | S1 | PL-005 expects a Gateway-forwarded membership claim in an unspecified header and takes the organization from the request. This conflicts with `security.md` (each service re-validates, ownership from authenticated context). Marked High by PL-002. | PL-005 design authorization step 3, OD-06, OD-08; PL-002 C-09, R56 | PL-005 uses `X-Active-Organization-Id` plus a live `organization:read-membership` check. Needs a Python-side token signer. Product Owner decides PL-002 OD-14. |
| ACC-13 | S2 | The Gateway blanket-blocks every request of a suspended organization (PL-002 R17, A7). PL-003 FS-006 and PL-004 FS-005 reject only member writes. | PL-002 C-02, R48, OD-11 | Product Owner decides the optional `BLOCK_UNSAFE_METHODS` mode. |
| ACC-14 | S3 | `POST /reservations/{id}/donor-approval` authorizes exact-address release for self-pickup but is not in the `sensitive` set of RT-20. | PL-002 A1 RT-20, GCR-09; PL-007 FR-032, SEC-009 | PL-007 confirms the class for this route. |
| ACC-15 | S3 | The Gateway cannot rate-limit `POST /internal/v1/eligibility/evaluate` (internal calls bypass it), although PL-006 SEC-005 and OD-14 expect Gateway classes. | PL-006 SEC-005, OD-14; PL-002 C-07 | PL-006 limits the route itself. |
| ACC-16 | S3 | No domain `openapi.yaml` route set exists yet, and `libs/contracts/api/<service>/README.md` files are placeholders. PL-012 API-001 shared components file is not created. | PL-000 design "Service skeleton"; PL-012 API-001 to API-007 | Regenerate this catalog from the OpenAPI files when they exist. |

### 5.1 Inherited findings that touch endpoints (PL-012 Findings register, all OPEN)

| PL-012 ID | Effect |
|---|---|
| F-08 (S2) | Reserve-time snapshot contracts. See ACC-06. |
| F-12 (S2) | `POST /donations/{id}/cancel` leaves a live Reservation. |
| F-13 (S2) | `PATCH`, hold release and pause routes drive `DonationUpdated` that Fulfillment does not consume. |
| F-18 (S2) | No route issues an Image_Reference for AI. |
| F-19 (S2) | Gateway prefixes `/admin` and `/audit`. See ACC-02, ACC-05. |
| F-21 (S3) | Internal route naming. See ACC-06. |
| F-22 (S3) | Scope register. See ACC-07. |
