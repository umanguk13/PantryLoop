# Implementation Plan: PL-003 Organization, Membership and Verification

## Overview

Status: The Product Owner approved the current documented OD-01 to OD-24 assumptions and proposals on 2026-12-02. Task completion remains unverified; task 13.2 is still blocked pending acceptance of ADR-0002. Implementation language is TypeScript (Node 24, Express, Zod, Prisma), matching `apps/services/organization-service` and the design, so no language selection is needed.

The plan extends the PL-000 `organization-service` skeleton (health, readiness, metrics, correlation, error envelope, baseline `outbox`, `inbox` and `audit_event`) without changing accepted PL-000 decisions. It uses PL-002 pieces (user-token middleware, service-identity verifier, route policy) that are not finished yet. Tasks that need them are marked BLOCKED and use the existing in-memory test doubles for development until the real pieces land.

Convert the feature design into a series of prompts for a code-generation LLM that will implement each step with incremental progress. Each task builds on earlier tasks, and phase 14 wires everything into `src/app.ts` so no code is left orphaned. This spec does not create PL-015, install a package, run a migration against a real environment or provision a cloud resource. All database work runs against the local Docker Compose PostgreSQL/PostGIS container.

### Task type legend

Every sub-task starts with one of these tags. A task has exactly one primary tag. A task may also name a gate.

- **REQUIRED**: must be done for PL-003 to be complete. Includes every test that `testing.md` makes mandatory (domain, database, concurrency, contract, privacy, messaging, lifecycle).
- **OPTIONAL**: marked with `*` after the checkbox. Property-based tests and extra examples that add confidence but do not gate completion. These must not be skipped silently. A skipped optional task is recorded in the checkpoint report.
- **BLOCKED**: cannot be finished until a named dependency exists (another spec's task or an Accepted ADR). Work that does not need the dependency may proceed with a test double, and the task names which part is blocked.
- **PO-APPROVAL**: needs an explicit Product Owner decision before the work starts (new dependency, new contract, policy value, LOCKED-decision change). The task names the OD identifier.

Gates use the identifiers of `requirements.md` (for example `OD-01`). A gate on a policy value never means "invent a default". The code fails closed with `POLICY_NOT_CONFIGURED` until the Product Owner supplies the value.

## Tasks

- [x] 1. Configuration, policy port and error factories
  - [x] 1.1 [REQUIRED] Extend service configuration and add the policy port
    - Depends on: none
    - Extend `src/config/config.ts` with the technical settings the service needs: JWKS URL, issuer, audience (same three variables as the Gateway), service-identity public keys, Supabase URL, the Storage bucket name, `INVITATION_CODE_HASH_SECRET` (name proposed), list pagination bounds. Technical values are validated at startup and the service refuses to start on invalid values (NFR-010)
    - Create `src/modules/organization/infrastructure/policy/policy-config.ts` exposing `OrganizationPolicyConfig` from the design, where every policy field is optional and has no default (OD-01, OD-03, OD-08, OD-10, OD-11, OD-12). Only `listDefaultLimit` and `listMaxLimit` may carry engineering defaults (A-08)
    - Add placeholders only to `.env.example`. Add the new secret names to the logger redaction list in `libs/backend/common/src/redaction.ts` only if they are not already matched by the existing patterns
    - Files: `apps/services/organization-service/src/config/config.ts`, `.../infrastructure/policy/policy-config.ts`, `.env.example`
    - Tests: unit tests for startup validation (invalid technical value refuses start, unset policy value starts), and a test that `.env.example` holds no value for any policy variable
    - Acceptance: AC-023 groundwork, NFR-010
    - _Requirements: NFR-010, A-08, SEC-008, FR-022, FR-033, FR-045, FR-073, FR-089_
  - [x] 1.2 [REQUIRED] Add PL-003 error factories and response helpers
    - Depends on: none
    - Create `src/modules/organization/presentation/errors.ts` with the factories named in the design (`versionConflict`, `invalidStateTransition`, `lastAdminProtected`, `invitationInvalid`, `membershipAlreadyExists`, `documentRejected`, `verificationRequirementsNotMet`, `consentRequired`, `policyNotConfigured`, `idempotencyKeyRequired`, `idempotencyKeyReused`, `roleIncompatible`, `organizationTypeNotAllowed`, `organizationSuspended`, `storageUnavailable`) built on `AppError` from `libs/backend/common`, with the exact codes and HTTP statuses of FS-001 to FS-028
    - Create `src/modules/organization/presentation/no-store.ts`, a helper that sets `Cache-Control: no-store` for private shapes (SEC-012)
    - Files: `.../presentation/errors.ts`, `.../presentation/no-store.ts`
    - Tests: one unit test per factory asserting code, status and a body that contains no stack trace or submitted value
    - Acceptance: every stable code of the failure-scenario table is produced by exactly one factory
    - _Requirements: API-005, NFR-003, FS-001 to FS-028, SEC-012_
  - [x] 1.3 [OPTIONAL] Add unit tests for configuration fail-closed behavior and error-envelope shape
    - Depends on: 1.1, 1.2
    - Cover boundary cases beyond 1.1 and 1.2: every policy field unset one at a time, envelope contains `correlationId`
    - _Requirements: NFR-010, API-005_

- [x] 2. Domain layer (pure, no framework or ORM imports)
  - [x] 2.1 [REQUIRED] Implement the three status machines
    - Depends on: none
    - Create `domain/organization-status.ts` (`nextOrganizationStatus`, FR-086, including the stored previous status for reactivation), `domain/verification-case-status.ts` (DRAFT, SUBMITTED, IN_REVIEW, APPROVED, REJECTED) and `domain/invitation-status.ts` (PENDING, ACCEPTED, REVOKED, EXPIRED)
    - Return a typed `InvalidTransition` value, never throw, so callers map it to `INVALID_STATE_TRANSITION`
    - Files: `apps/services/organization-service/src/modules/organization/domain/{organization-status,verification-case-status,invitation-status}.ts`
    - Acceptance: AC-017
    - _Requirements: FR-070, FR-074, FR-077 to FR-079, FR-083 to FR-086, FR-044 to FR-049, NFR-002_
  - [x] 2.2 [REQUIRED] Implement role compatibility and last-admin protection
    - Depends on: none
    - Create `domain/role-compatibility.ts` with the Organization_Type by Organization_Role table of FR-040, `isRoleCompatible`, and a pure `wouldLoseLastAdmin(members, change)` function
    - Files: `.../domain/role-compatibility.ts`
    - Acceptance: AC-008, AC-009 (pure part)
    - _Requirements: FR-040, FR-041, FR-043, FR-053_
  - [x] 2.3 [REQUIRED] Implement deterministic coordinate approximation
    - Depends on: none
    - Create `domain/location-approximation.ts`: a pure function of exact coordinates and a precision in meters that returns approximate coordinates, deterministic and never finer than the precision. Non-positive or non-finite precision is rejected at the function boundary, not clamped. The precision value itself comes from configuration (OD-10) and is never defaulted here
    - Files: `.../domain/location-approximation.ts`
    - _Requirements: FR-021, FR-022_
  - [x] 2.4 [REQUIRED] Implement tenant scope type and service-area geometry validation
    - Depends on: none
    - Create `domain/tenant-scope.ts` (`TenantScope` value type, constructed only by the tenant resolver) and `domain/service-area.ts` (radius or polygon validity, self-intersection check, limits passed in as arguments so the domain holds no policy value)
    - Files: `.../domain/tenant-scope.ts`, `.../domain/service-area.ts`
    - _Requirements: FR-032, FR-067, SEC-003_
  - [x] 2.5 [REQUIRED] Write domain unit tests
    - Depends on: 2.1, 2.2, 2.3, 2.4
    - Every legal and illegal status pair for the three machines, every role and type pair, last-admin fixtures (1 admin, 2 admins, N members), approximation known-value pairs and invalid precision, polygon self-intersection and radius bounds
    - Files: `apps/services/organization-service/tests/domain/*.test.ts`
    - Acceptance: coverage of every row of FR-086 and FR-040
    - _Requirements: FR-040, FR-053, FR-086, NFR-002_
  - [x] 2.6 [OPTIONAL] Write property tests for status machines
    - Depends on: 2.1
    - **Property 9: Verification status transitions are exactly the declared set**
    - **Property 11: Suspension and reactivation round-trip the prior status**
    - **Validates: Requirements FR-083, FR-084, FR-086**
  - [x] 2.7 [OPTIONAL] Write property tests for role rules
    - Depends on: 2.2
    - **Property 4: Role compatibility is exactly the declared table**
    - **Property 5: Last-admin protection holds under concurrency** (pure model part)
    - **Validates: Requirements FR-040, FR-041, FR-053**
  - [x] 2.8 [OPTIONAL] Write property test for coordinate approximation
    - Depends on: 2.3
    - **Property 16: Coordinate approximation is deterministic and never finer than configured precision**
    - **Validates: Requirements FR-021**

- [x] 3. Database schema, migration and roles
  - [x] 3.1 [REQUIRED] Add the Prisma schema delta
    - Depends on: none
    - Extend `prisma/schema.prisma` (schema `organization`) with the models of the design's "Prisma schema additions": organizations, public and private profile tables, contacts, locations (public and private tables), service areas, capability versions, memberships, membership history, invitations, verification cases and documents, status history, consent records, account status, platform role assignments, idempotency records. Keep the PL-000 `outbox`, `inbox` and `audit_event` unchanged
    - Files: `apps/services/organization-service/prisma/schema.prisma`
    - Acceptance: `prisma validate` passes (the Prisma CLI is already a workspace dependency)
    - _Requirements: DO-001, FR-010, FR-020, FR-042, FR-110_
  - [x] 3.2 [REQUIRED] Author the migration, including raw SQL
    - Depends on: 3.1
    - Create one reviewed migration under `prisma/migrations/` containing the generated DDL plus hand-written SQL for: the partial unique index on `ACTIVE` memberships per `(organization_id, user_id)`, the partial unique index for one open verification case per organization, the PostGIS geometry columns and GiST indexes for service areas, and check constraints for enumerations
    - Do not run the migration against anything except the local Compose container, with `organization_mig`
    - Files: `apps/services/organization-service/prisma/migrations/<timestamp>_organization_domain/migration.sql`
    - Acceptance: migration applies cleanly on an empty schema and on top of the baseline
    - _Requirements: FR-042, FR-032, DO-002_
  - [x] 3.3 [REQUIRED] Review and extend bootstrap SQL for append-only tables
    - Depends on: 3.2
    - Inspect how the PL-000 event trigger trims `organization_rt` on `audit_event` and extend the same mechanism, using the same style, to `status_history`, `membership_history`, `consent_record` and `capability_version`. Confirm default privileges give `organization_rt` DML on the new mutable tables and nothing on other schemas
    - Files: `database/organization/bootstrap.sql` (and the PL-000 script that owns the trigger, if the trigger lives elsewhere)
    - Acceptance: AC-030 groundwork
    - _Requirements: SEC-009, SEC-010, DO-002_
  - [x] 3.4 [REQUIRED] Write database integration tests against the real PostGIS container
    - Depends on: 3.3
    - Runtime role cannot run DDL, cannot read another service's schema, cannot UPDATE or DELETE the five append-only tables. Migration role cannot read another service's schema. Two concurrent inserts of an `ACTIVE` membership for one pair: exactly one succeeds. Second open verification case for one organization is rejected
    - Files: `apps/services/organization-service/tests/integration/database-roles.test.ts`, `.../tests/integration/constraints.test.ts`
    - Acceptance: AC-030, FR-042
    - _Requirements: SEC-009, SEC-010, FR-042, `testing.md` Database tests_
  - [x] 3.5 [PO-APPROVAL] Approve and add the Prisma runtime client and driver adapter
    - Depends on: none (Product Owner approval of OD-20)
    - After approval, add the runtime Prisma client and the PostgreSQL driver adapter named in the approval to `package.json` and the lockfile and generate the client. State the exact package names and versions in the task report. Do not add the multipart parser or image sanitizer here (see 10.1)
    - Files: `package.json`, `pnpm-lock.yaml`
    - Acceptance: client generates, workspace builds, no other dependency changed
    - _Requirements: A-13, OD-20_

- [x] 4. Infrastructure: persistence, idempotency, audit, outbox, events, storage
  - [x] 4.1 [BLOCKED] Implement the database client and unit of work
    - Depends on: 3.1, 3.5 (blocked until OD-20 is approved)
    - Create `infrastructure/prisma/client.ts` and `infrastructure/prisma/unit-of-work.ts`: one transaction wrapper that gives use cases the repositories, the audit writer and the outbox writer, with bounded retry on serialization failure, using the runtime role connection only
    - Files: `.../infrastructure/prisma/{client,unit-of-work}.ts`
    - _Requirements: EVT-001, DO-002, NFR-006_
  - [x] 4.2 [BLOCKED] Implement tenant-scoped repositories
    - Depends on: 4.1, 2.4
    - One repository per aggregate in `infrastructure/prisma/*.repository.ts`. Every organization-owned method takes `TenantScope` first. Only the public-profile read of a VERIFIED organization and the explicitly internal reads take an organization identifier alone, and they are named `...ForPublic` or `...ForInternal`. Raw SQL for PostGIS queries is parameterized
    - Files: `.../infrastructure/prisma/*.repository.ts`
    - _Requirements: SEC-003, SEC-004, FR-010, FR-013_
  - [x] 4.3 [BLOCKED] Implement idempotency store, audit writer and outbox writer
    - Depends on: 4.1, 1.1
    - `infrastructure/idempotency/idempotency-store.ts` keyed by `(userId, key)` with a normalized SHA-256 payload hash. `infrastructure/audit/audit-writer.ts` builds `metadata` from a per-action allowlist and emits `AuditEventRecorded` through the outbox writer. `infrastructure/outbox/outbox-writer.ts` wraps the PL-000 outbox from `libs/backend/common`, validates the payload against its JSON Schema before insert and stamps `correlationId`
    - Files: `.../infrastructure/{idempotency,audit,outbox}/*.ts`
    - _Requirements: FR-003, FR-004, FR-110, FR-113, EVT-001, EVT-004, EVT-006, NFR-006_
  - [x] 4.4 [PO-APPROVAL] Author event JSON Schemas and payload builders
    - Depends on: none (Product Owner acceptance of OD-17 for the new event types before merge)
    - Create one schema per event in `libs/contracts/events/<EventType>.v1.schema.json` for the eleven events of EVT-003, using the payload fields in the design, and `src/messaging/events.ts` with typed builders. Register the schemas with the existing contract validation script. Payload field names must not match the forbidden names of `private-data-guard.ts`
    - Files: `libs/contracts/events/*.v1.schema.json`, `libs/contracts/scripts/validate-contracts.ts` (registration only), `apps/services/organization-service/src/messaging/events.ts`
    - Tests: every builder output validates against its schema and yields zero `findPrivateData` findings
    - _Requirements: EVT-002, EVT-003, EVT-004, EVT-005, PRV-009_
  - [x] 4.5 [REQUIRED] Implement the document storage port, in-memory double and HTTP adapter shell
    - Depends on: 1.1
    - Create `infrastructure/storage/document-storage.ts` (`DocumentStoragePort`), `InMemoryDocumentStorage` (used by every automated test) and `HttpSupabaseStorage`. The HTTP adapter uses the server-side service-role key from environment only and is exercised only in a separately gated suite that is off by default. No bucket is created by this task
    - Files: `.../infrastructure/storage/{document-storage,in-memory-storage,http-supabase-storage}.ts`
    - _Requirements: DO-003, SEC-008, PRV-005, FR-088, FS-023_
  - [x] 4.6 [REQUIRED] Add the repository tenant-scope contract test
    - Depends on: 4.2
    - A test that scans `infrastructure/prisma/*.repository.ts` and fails when an organization-owned method lacks a `TenantScope` first parameter and is not named `...ForPublic` or `...ForInternal`
    - Files: `apps/services/organization-service/tests/contract/tenant-scope-lint.test.ts`
    - _Requirements: SEC-003_
  - [x] 4.7 [REQUIRED] Write repository, idempotency, audit and outbox integration tests
    - Depends on: 4.2, 4.3, 3.4
    - Real PostGIS container. Event row exists after commit and not after rollback, replayed idempotency key creates no second row, audit rows carry no private data, a repository call with another tenant's identifier returns nothing
    - Files: `apps/services/organization-service/tests/integration/{repositories,outbox-audit,idempotency}.test.ts`
    - Acceptance: AC-031, AC-032 (store level)
    - _Requirements: EVT-001, EVT-008, SEC-004, NFR-006_

- [x] 5. Checkpoint: domain, database and infrastructure
  - Ensure all tests pass, ask the user if questions arise. Run format, lint, strict typecheck and the service tests. Report the actual output and list any skipped optional task.

- [x] 6. Authentication and tenant resolution
  - [x] 6.1 [BLOCKED] Wire user-token verification, account status and tenant resolution
    - Depends on: 1.2, 4.2. Blocked on PL-002 task 3.2 (`user-token-middleware`) and on PL-002 task 2.2 (`AuthProvider`). Development proceeds with the in-memory `TestAuthProvider` when it exists, otherwise with a local test double that implements the same interface
    - Create `presentation/middleware/tenant-scope.middleware.ts` (404 and `DENIED` audit on mismatch), `require-admin-role.middleware.ts`, `require-platform-admin.middleware.ts`, `account-status.middleware.ts` and the self-service route class. Implements the ordered checks in the design's authentication and authorization section
    - Files: `.../presentation/middleware/*.ts`
    - _Requirements: SEC-001, SEC-002, SEC-004, FR-067, FR-068, FR-111_
  - [x] 6.2 [BLOCKED] Wire internal service-token verification
    - Depends on: 1.2. Blocked on PL-002 task 13.1 for the real verifier. Development proceeds with `InMemoryServiceIdentityVerifier` from `libs/backend/common/src/service-identity.ts`
    - Create `presentation/middleware/internal-auth.middleware.ts` that requires audience and scope per route and rejects a user token on `/internal/v1`
    - Files: `.../presentation/middleware/internal-auth.middleware.ts`
    - _Requirements: SEC-005, FS-025, FS-026_
  - [x] 6.3 [REQUIRED] Write middleware tests
    - Depends on: 6.1, 6.2
    - Missing, expired, wrong-role token, disabled account, cross-tenant id returns 404 plus `DENIED` audit, staff on an Admin_Role route returns 403, user token on an internal route is rejected, wrong audience and missing scope are rejected
    - Files: `apps/services/organization-service/tests/middleware/*.test.ts`
    - Acceptance: AC-006 (middleware part), AC-007, AC-025, AC-035
    - _Requirements: SEC-001, SEC-002, SEC-004, SEC-005, FS-001 to FS-005_

- [x] 7. Registration, profiles, contacts and locations
  - [x] 7.1 [REQUIRED] Implement registration
    - Depends on: 6.1, 4.3, 4.4, 2.1, 2.2
    - `application/register-organization.ts` and `presentation/routes/organizations.router.ts` (`POST /api/v1/organizations`). One transaction creates organization (PENDING), profile rows, the first Admin_Role membership, idempotency record, audit event and `OrganizationRegistered`. Admin role is derived from the type (FR-040)
    - Files: `.../application/register-organization.ts`, `.../presentation/routes/organizations.router.ts`, `.../presentation/schemas/organization.schema.ts`
    - Tests: unit and integration tests for AC-001 to AC-003, disabled account, invalid type
    - _Requirements: FR-001 to FR-007, API-003_
  - [x] 7.2 [REQUIRED] Implement profile update, organization read, listing and public profile
    - Depends on: 7.1
    - `PATCH .../profile` with `expectedVersion`, `GET /api/v1/organizations`, `GET .../{id}`, `GET .../{id}/public-profile`. Separate public, member and admin response shapes. Public read only for VERIFIED organizations. Emit `OrganizationPublicProfileChanged` when the display name changes
    - Files: `.../application/update-profile.ts`, `.../application/read-organization.ts`, `.../presentation/routes/organizations.router.ts`
    - Acceptance: AC-004, AC-005
    - _Requirements: FR-011 to FR-014, FR-017, FR-066, PRV-007_
  - [x] 7.3 [REQUIRED] Implement private contacts
    - Depends on: 7.1
    - Contact create, list, update and delete for Admin_Role members only, `no-store`, audit without contact values
    - Files: `.../application/manage-contacts.ts`, `.../presentation/routes/contacts.router.ts`
    - _Requirements: FR-015, FR-016, PRV-001, SEC-012_
  - [x] 7.4 [PO-APPROVAL] Implement locations and storefront designation
    - Depends on: 7.1, 2.3. Needs OD-10 (precision) and OD-11 (consent policy version) values supplied by the Product Owner. Until then the endpoints return `POLICY_NOT_CONFIGURED` and the code and tests proceed with test-only configuration
    - Create and update locations with separate private and public tables, `PUT` and `DELETE` storefront designation with a consent record, separate response shapes
    - Files: `.../application/manage-locations.ts`, `.../application/manage-storefront-designation.ts`, `.../presentation/routes/locations.router.ts`
    - Acceptance: AC-027, AC-028
    - _Requirements: FR-020 to FR-027, PRV-003_
  - [x] 7.5 [REQUIRED] Write registration, profile, contact and location tests
    - Depends on: 7.1, 7.2, 7.3, 7.4
    - Example and integration tests for every acceptance criterion above, plus a test that no response shape contains both public and private location fields
    - Files: `apps/services/organization-service/tests/{registration,profile,contacts,locations}.test.ts`
    - _Requirements: FR-001 to FR-027, AC-001 to AC-005, AC-027, AC-028_
  - [x] 7.6 [OPTIONAL] Write property tests
    - Depends on: 7.5
    - **Property 1: Registration is idempotent by key**
    - **Property 2: Public profile visibility is status-gated**
    - **Property 17: Private fields never appear outside an authorized read**
    - **Validates: Requirements FR-003, FR-013, PRV-001**

- [x] 8. Service areas and capabilities
  - [x] 8.1 [PO-APPROVAL] Implement service areas
    - Depends on: 7.1, 2.4. Needs OD-08 limits. Unset limits return `POLICY_NOT_CONFIGURED`
    - Create, update, delete, list. NGO and DELIVERY_PARTNER only. Full active set in `OrganizationServiceAreaChanged`. Parameterized PostGIS SQL
    - Files: `.../application/manage-service-areas.ts`, `.../presentation/routes/service-areas.router.ts`
    - _Requirements: FR-030 to FR-033_
  - [x] 8.2 [PO-APPROVAL] Implement NGO capabilities
    - Depends on: 7.1. Needs OD-09 catalogs for final code validation. Until then the catalog port accepts well-formed codes only (FR-036)
    - Replace the Capability_Set with `expectedVersion`, store an immutable version, list versions, emit `NgoCapabilitiesChanged`
    - Files: `.../application/manage-capabilities.ts`, `.../infrastructure/policy/capability-catalog.ts`, `.../presentation/routes/capabilities.router.ts`
    - _Requirements: FR-034 to FR-037_
  - [x] 8.3 [REQUIRED] Write service area and capability tests
    - Depends on: 8.1, 8.2
    - Type restriction (donor rejected), geometry validity, stale version, prior versions kept, event content, PostGIS integration for both geometry kinds
    - Files: `apps/services/organization-service/tests/{service-areas,capabilities}.test.ts`
    - _Requirements: FR-030 to FR-037_

- [x] 9. Membership, invitations and roles
  - [x] 9.1 [PO-APPROVAL] Implement invitations
    - Depends on: 7.1. Needs OD-03 (lifetime, failed-attempt limit). Unset values return `POLICY_NOT_CONFIGURED`
    - Create (code returned once, keyed hash stored, constant-time compare), list (no code), revoke, accept (row lock, uniform `INVITATION_INVALID`, failed-attempt limiting). Accept route is `POST /api/v1/organizations/invitations/accept`
    - Files: `.../application/manage-invitations.ts`, `.../presentation/routes/invitations.router.ts`
    - Acceptance: AC-011 to AC-013
    - _Requirements: FR-044 to FR-050, SEC-006, SEC-007_
  - [x] 9.2 [REQUIRED] Implement member management
    - Depends on: 7.1
    - List members, change role, remove, leave. Role compatibility, last-admin protection with a locked organization row, membership history, `MembershipChanged`, suspended-organization guard except leave
    - Files: `.../application/manage-members.ts`, `.../presentation/routes/members.router.ts`
    - Acceptance: AC-007 to AC-010
    - _Requirements: FR-040 to FR-043, FR-051 to FR-056, PRV-008_
  - [x] 9.3 [REQUIRED] Write membership and concurrency tests
    - Depends on: 9.1, 9.2
    - Real database. Two simultaneous acceptances with one code create one membership. Two simultaneous demotions of the only two admins leave one. Removed member's next request fails. Every incompatible pair is rejected through both invitation and role change. Plaintext code never stored
    - Files: `apps/services/organization-service/tests/{invitations,members}.test.ts`, `.../tests/concurrency/{invitation-accept,last-admin}.test.ts`
    - Acceptance: AC-008 to AC-013
    - _Requirements: FR-041, FR-050, FR-053, FR-054, SEC-006, `testing.md` Concurrency tests_
  - [x] 9.4 [OPTIONAL] Write property tests
    - Depends on: 9.3
    - **Property 4: Role compatibility is exactly the declared table** (application level)
    - **Property 6: Membership changes take effect immediately**
    - **Property 7: Invitation acceptance is exactly-once and uniform on failure**
    - **Property 8: Invitation codes are never stored or returned in plaintext after creation**
    - **Validates: Requirements FR-041, FR-047, FR-050, FR-054, SEC-006**

- [x] 10. Verification workflow
  - [x] 10.1 [PO-APPROVAL] Implement cases and document upload and delete
    - Depends on: 7.1, 4.5. Needs OD-01 (document types, size, requirements) and OD-20 (multipart parser, image sanitizer). The in-memory storage and a test sanitizer double allow the use case and tests to be written first. Adding the real packages waits for approval, and the task report names them
    - Open case (next attempt number), upload (type, size and magic-byte validation before any byte is stored, EXIF and GPS removal, private bucket, metadata only in the database, compensating delete if commit fails), delete for DRAFT cases only
    - Files: `.../application/verification-workflow.ts`, `.../infrastructure/storage/image-sanitizer.ts`, `.../presentation/routes/verification.router.ts`
    - Acceptance: AC-015 (attempt numbers), AC-020, AC-021
    - _Requirements: FR-070 to FR-073, FR-090, PRV-004, FS-018, FS-028_
  - [x] 10.2 [PO-APPROVAL] Implement submission, review queue and decisions
    - Depends on: 10.1. Needs OD-01 (requirements) and OD-02 (reason rules). Decision reason is stored, never emitted
    - Submit (requirements check, REJECTED to PENDING), queue with cursor pagination, start review, approve, reject with reason, row lock on the case, conflict-of-interest check on every action, suspended-organization check
    - Files: `.../application/verification-workflow.ts`, `.../presentation/routes/verification.router.ts`
    - Acceptance: AC-014 to AC-016, AC-034
    - _Requirements: FR-074 to FR-082, FR-085, FR-087_
  - [x] 10.3 [PO-APPROVAL] Implement verification document access
    - Depends on: 10.1. Needs OD-12 (signed-URL expiry). Unset expiry returns `POLICY_NOT_CONFIGURED`
    - Signed URL for Admin_Role members and Platform_Admins, `no-store`, audited, URL never logged
    - Files: `.../application/verification-document-access.ts`, `.../presentation/routes/verification.router.ts`
    - Acceptance: AC-022
    - _Requirements: FR-088, FR-089, SEC-012, NFR-004_
  - [x] 10.4 [REQUIRED] Implement reviewer read of private contacts
    - Depends on: 10.2, 10.3 (both edit `verification.router.ts`, so they run in separate waves)
    - Only while the case is IN_REVIEW, with purpose `VERIFICATION_REVIEW`, `no-store`, audited without contact data
    - Files: `.../application/verification-review-contacts.ts`, `.../presentation/routes/verification.router.ts`
    - Acceptance: AC-033
    - _Requirements: FR-097_
  - [x] 10.5 [REQUIRED] Write verification tests
    - Depends on: 10.2, 10.3, 10.4
    - Full flow reject then resubmit then approve, concurrent decisions (one wins), conflict of interest, disallowed type, mismatched magic bytes, oversize, JPEG with GPS stored without GPS, unset policy returns 503 and leaves no partial write, orphan cleanup after failed commit
    - Files: `apps/services/organization-service/tests/{verification,verification-documents}.test.ts`, `.../tests/concurrency/verification-decision.test.ts`
    - _Requirements: FR-070 to FR-097, AC-014 to AC-016, AC-020 to AC-023, AC-033, AC-034_
  - [x] 10.6 [OPTIONAL] Write property tests
    - Depends on: 10.5
    - **Property 10: Verification decisions are exactly-once under a race**
    - **Property 13: Reviewer conflict of interest is always blocked**
    - **Property 14: Document validation rejects before any byte is stored**
    - **Property 15: Image metadata stripping is total**
    - **Validates: Requirements FR-071, FR-072, FR-081, FR-082**

- [x] 11. Status control, accounts and audit history
  - [x] 11.1 [PO-APPROVAL] Implement suspension and reactivation
    - Depends on: 7.1, 2.1. Needs OD-05 (who may suspend, reason rules). Proceeds on the documented assumption: Platform_Admin only, reactivation restores the previous status
    - Suspend and reactivate with reason, status history, events, and the central suspended-write guard used by every member-write use case
    - Files: `.../application/manage-organization-status.ts`, `.../presentation/routes/status.router.ts`, `.../application/guards/suspended-guard.ts`
    - Acceptance: AC-018, AC-019
    - _Requirements: FR-056, FR-083 to FR-086_
  - [x] 11.2 [PO-APPROVAL] Implement account status and platform roles
    - Depends on: 6.1. Needs OD-07 (bootstrap, ownership). Production bootstrap stays blocked. Local and demo seed only, synthetic and labelled
    - Disable and enable accounts, read platform roles for the snapshot, no public API that grants PLATFORM_ADMIN
    - Files: `.../application/manage-accounts.ts`, `.../presentation/routes/accounts.router.ts`, `database/organization/seed-demo.sql` (synthetic data only)
    - Acceptance: AC-035
    - _Requirements: FR-100 to FR-102, FR-061, A-04_
  - [x] 11.3 [REQUIRED] Implement audit history reads
    - Depends on: 4.3
    - Admin_Role view of the organization-visible action set, Platform_Admin view of all, cursor pagination, no private data
    - Files: `.../application/audit-history.ts`, `.../presentation/routes/audit.router.ts`
    - _Requirements: FR-111, FR-112, OD-16_
  - [x] 11.4 [REQUIRED] Write status, account and audit tests
    - Depends on: 11.1, 11.2, 11.3
    - Suspend then reactivate ends in the original status with two history rows and two events, every member write returns 403 while suspended, disabled account returns 403 on public routes, audit visibility differs per actor
    - Files: `apps/services/organization-service/tests/{status,accounts,audit-history}.test.ts`
    - _Requirements: FR-056, FR-083 to FR-086, FR-100, FR-112, AC-018, AC-019, AC-035_
  - [x] 11.5 [OPTIONAL] Write property tests
    - Depends on: 11.4
    - **Property 12: Suspended organizations block member writes uniformly**
    - **Property 20: Outbox events are transactional with the state change**
    - **Property 21: Audit and runtime-role write protection hold together**
    - **Validates: Requirements FR-056, EVT-001, SEC-010**

- [x] 12. Checkpoint: public API behavior
  - Ensure all tests pass, ask the user if questions arise. Run format, lint, strict typecheck and the service tests, report actual output, and list every task still BLOCKED or waiting for a Product Owner decision.

- [x] 13. Internal API: organization context
  - [x] 13.1 [REQUIRED] Implement membership snapshot, membership check, eligibility snapshot and bulk snapshots
    - Depends on: 12, 11.1, 11.2, 8.1, 8.2, 6.2
    - Routes under `/internal/v1` per the internal route inventory, with the scopes proposed there. Snapshots contain no private data. Bulk endpoint uses stable ordering and an opaque cursor
    - Files: `.../application/read-models.ts`, `.../presentation/routes/internal.router.ts`
    - Acceptance: AC-024 to AC-026
    - _Requirements: FR-060 to FR-065, SEC-005_
  - [x] 13.2 [BLOCKED] Implement the owner-side private-location read
    - Depends on: 13.1. Blocked until ADR-0002 is Accepted (OD-15) and Fulfillment's grant design exists
    - Route `GET /internal/v1/organizations/{id}/private-location?purposeRef=` with scope `location:read-private`, `no-store`, audit without address. Until unblocked, the route is not mounted
    - Files: `.../application/private-location-read.ts`, `.../presentation/routes/internal.router.ts`
    - _Requirements: FR-120, PRV-002_
  - [x] 13.3 [REQUIRED] Write internal API tests
    - Depends on: 13.1
    - Snapshot reflects removal and disablement on the next call, user token only is rejected, missing scope rejected, eligibility snapshot contains no private fields, bulk pagination is stable under inserts
    - Files: `apps/services/organization-service/tests/internal-api.test.ts`
    - Acceptance: AC-010, AC-024 to AC-026, AC-035
    - _Requirements: FR-060 to FR-065, SEC-005_
  - [x] 13.4 [OPTIONAL] Write property test for internal authentication
    - Depends on: 13.1
    - **Property 19: Internal API requires a valid, correctly scoped service token**
    - **Validates: Requirements SEC-005**

- [x] 14. Wiring, OpenAPI and contract validation
  - [x] 14.1 [REQUIRED] Wire routers, middleware and use cases into the application
    - Depends on: 13.1, 7.5, 8.3, 9.3, 10.5, 11.4
    - Extend `src/app.ts` and `src/server.ts` to mount public and internal routers in the order defined by the design, construct dependencies (repositories, storage, policy, outbox relay), and keep PL-000 health, readiness and metrics unchanged
    - Files: `apps/services/organization-service/src/app.ts`, `.../src/server.ts`
    - Acceptance: service starts under Docker Compose with all routes reachable
    - _Requirements: API-001, API-002, API-007_
  - [x] 14.2 [REQUIRED] Update `openapi.yaml`
    - Depends on: 14.1
    - Document every route of the public and internal inventories, public and private response schemas, `Idempotency-Key`, `expectedVersion`, pagination, error codes, `no-store` headers. Internal routes under a distinct tag
    - Files: `apps/services/organization-service/openapi.yaml`, `libs/contracts/api/organization-service/README.md` (pointer only)
    - _Requirements: API-001 to API-008_
  - [x] 14.3 [REQUIRED] Write contract tests
    - Depends on: 14.2, 4.4
    - Every route response validates against OpenAPI, no route exists that is not documented, every emitted event validates against its schema and passes `findPrivateData`
    - Files: `apps/services/organization-service/tests/contract/{openapi,events}.test.ts`
    - Acceptance: AC-036
    - _Requirements: API-006, API-007, EVT-004, EVT-005_
  - [x] 14.4 [PO-APPROVAL] Add the Gateway compatibility fixtures and record the PL-002 change requests
    - Depends on: 14.2. Needs OD-17 and OD-18. Does not edit PL-002 files
    - A test fixture of the Gateway route-policy entries, body-size override for document upload and `sensitive` rate-limit entries that PL-003 requires, plus a test that the real `membership-snapshot` response validates against the PL-002 `StubOrganizationServiceClient` fixture shape. Applying the entries to `apps/api-gateway` is a separate PL-002 task, started only after approval
    - Files: `apps/services/organization-service/tests/contract/{gateway-route-policy.fixture,gateway-stub-compat.test}.ts`
    - Acceptance: AC-037 (service side)
    - _Requirements: API-001, OD-17, OD-18_

- [x] 15. Cross-cutting mandatory suites and hardening
  - [x] 15.1 [REQUIRED] Write the privacy suite
    - Depends on: 14.1, 13.1
    - Marketplace-style public reads return no exact address; NGO A cannot read NGO B's contacts, locations, members, invitations or verification data on every route; unassigned reviewer cannot read contacts; removed member and revoked access fail immediately; disclosure responses are `no-store`; consent record exists for each grant; log, audit, event and error capture across the whole suite contains no phone, email, address, exact coordinate, code or signed URL
    - Files: `apps/services/organization-service/tests/privacy/*.test.ts`
    - Acceptance: AC-006, AC-029, `testing.md` Privacy tests
    - _Requirements: PRV-001 to PRV-009, SEC-004, SEC-012, NFR-004_
  - [x] 15.2 [REQUIRED] Write the messaging suite
    - Depends on: 14.1
    - Correlation ID from the request header appears in service logs, in the Outbox row, in the AMQP header and in the event envelope; replayed publish creates no duplicate effect for a consumer using the inbox; poison message reaches the dead-letter queue (using the RabbitMQ container and the PL-000 relay)
    - Files: `apps/services/organization-service/tests/messaging/*.test.ts`
    - Acceptance: AC-031
    - _Requirements: EVT-001, EVT-006, EVT-008, `testing.md` Messaging tests_
  - [x] 15.3 [REQUIRED] Write the lifecycle and idempotency suite
    - Depends on: 14.1
    - Replayed registration, repeated approve, repeated suspend, repeated invitation acceptance and repeated role change create no duplicate membership, event or audit row. Invalid actor, state and deadline transitions fail with stable errors
    - Files: `apps/services/organization-service/tests/lifecycle/*.test.ts`
    - Acceptance: AC-002, AC-016, AC-017, AC-032
    - _Requirements: NFR-006, EVT-008, FR-003, FR-086_
  - [x] 15.4 [REQUIRED] Add metrics and readiness dependency for Storage
    - Depends on: 14.1
    - Register the proposed metrics through `createMetricsRegistry` with no identifying labels and add Storage as a non-critical dependency check in `src/observability/dependency-checks.ts`
    - Files: `.../src/observability/{observability,dependency-checks}.ts`, `.../src/app.ts` (readiness registration only)
    - Tests: metric names and label sets, readiness `degraded` when Storage is down and `down` only when the database is down
    - _Requirements: NFR-004, FS-023, FS-027_
  - [x] 15.5 [REQUIRED] Add a local Docker Compose smoke script
    - Depends on: 14.1
    - A script under `tools/scripts/` that runs migration with `organization_mig` against the Compose PostGIS container, starts the service with the runtime role and checks `/health`, `/ready` and one authenticated round trip with test tokens. Local only, no cloud call
    - Files: `tools/scripts/organization-service-smoke.ts`
    - _Requirements: SEC-009, DO-002_
  - [x] 15.6 [REQUIRED] Add the no-cloud and no-secret check for this spec
    - Depends on: 14.1
    - Extend or reuse the existing secret scan (`apps/frontend/e2e/guard/scan.mjs` pattern) so CI fails on a real secret or cloud provisioning artifact under the service, its migrations and its tests
    - Files: `tools/scripts/` (new check script) and its CI registration in `.github/workflows/ci.yml` (job entry only)
    - Acceptance: AC-038
    - _Requirements: `tech.md`, `security.md` Secrets_

- [x] 16. Final checkpoint: completion gate
  - Ensure all tests pass, ask the user if questions arise. Run format, lint, strict typecheck, unit, integration, concurrency, contract, privacy, messaging and lifecycle suites, OpenAPI and event contract validation, migration validation and the Nx build for `organization-service`. Report the actual output. Do not merge with failing privacy, lifecycle or concurrency tests.

## Completion criteria

PL-003 is complete only when all of the following hold. This file marks no task complete. The implementing agent marks tasks as work lands.

1. Every REQUIRED task is done and its tests pass with output reported (never assumed).
2. Every acceptance criterion AC-001 to AC-038 maps to at least one passing test (see the traceability table).
3. Every PO-APPROVAL task has a recorded Product Owner decision, or the dependent endpoint demonstrably fails closed with `POLICY_NOT_CONFIGURED` and the open decision is listed in the final report.
4. Every BLOCKED task either is unblocked and done, or is listed in the final report with its blocking dependency. Task 13.2 stays blocked until ADR-0002 is Accepted.
5. The mandatory suites (privacy, concurrency, lifecycle, messaging, database roles, contract) pass.
6. No cloud resource was provisioned, no real secret is in git, and no undecided value from `business-rules.md` was invented.
7. Optional tasks left undone are listed in the final report.

## Notes

- Tasks marked `*` are optional. Property tests use `fast-check` (already a workspace dependency), at least 100 iterations, and a tag comment of the form `// Feature: pl-003-organization-membership-verification, Property N: <title>`.
- Mandatory suites required by `testing.md` are REQUIRED even though they are tests.
- New dependencies (Prisma runtime client and adapter, multipart parser, image sanitizer) need approval under OD-20. No task installs anything before that approval.
- Gateway changes belong to PL-002 and happen only through approved change requests (task 14.4).
- Reference documents: `docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md` for headers, pagination and error codes, and ADR-0002, ADR-0003, ADR-0005 and ADR-0007 (all Proposed).

## Acceptance criteria traceability

| Criterion | Verified by |
|---|---|
| AC-001, AC-002, AC-003 | 7.1, 7.5, 15.3 |
| AC-004, AC-005 | 7.2, 7.5 |
| AC-006 | 6.3, 15.1 |
| AC-007 | 6.3, 9.2, 9.3 |
| AC-008, AC-009 | 2.5, 9.3 |
| AC-010 | 9.3, 13.3 |
| AC-011, AC-012, AC-013 | 9.1, 9.3 |
| AC-014 | 10.2, 10.5 |
| AC-015 | 10.1, 10.5 |
| AC-016 | 10.5, 15.3 |
| AC-017 | 2.5, 15.3 |
| AC-018, AC-019 | 11.1, 11.4 |
| AC-020, AC-021 | 10.1, 10.5 |
| AC-022 | 10.3, 10.5 |
| AC-023 | 1.1, 10.5 |
| AC-024, AC-025, AC-026 | 6.3, 13.1, 13.3 |
| AC-027, AC-028 | 7.4, 7.5 |
| AC-029 | 15.1 |
| AC-030 | 3.4 |
| AC-031 | 4.7, 15.2 |
| AC-032 | 4.7, 15.3 |
| AC-033, AC-034 | 10.4, 10.5 |
| AC-035 | 6.3, 11.4, 13.3 |
| AC-036 | 14.3 |
| AC-037 | 14.4 |
| AC-038 | 15.6 |

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2", "2.1", "2.2", "2.3", "2.4", "3.1", "3.5", "4.4"] },
    { "id": 1, "tasks": ["1.3", "2.5", "2.6", "2.7", "2.8", "3.2", "4.1", "4.5"] },
    { "id": 2, "tasks": ["3.3", "4.2", "4.3"] },
    { "id": 3, "tasks": ["3.4", "4.6"] },
    { "id": 4, "tasks": ["4.7"] },
    { "id": 5, "tasks": ["5"] },
    { "id": 6, "tasks": ["6.1", "6.2"] },
    { "id": 7, "tasks": ["6.3", "7.1", "11.2"] },
    { "id": 8, "tasks": ["7.2", "7.3", "7.4", "8.1", "8.2", "9.1", "9.2", "10.1", "11.1", "11.3"] },
    { "id": 9, "tasks": ["7.5", "8.3", "9.3", "10.2", "11.4"] },
    { "id": 10, "tasks": ["7.6", "9.4", "10.3", "11.5"] },
    { "id": 11, "tasks": ["10.4"] },
    { "id": 12, "tasks": ["10.5"] },
    { "id": 13, "tasks": ["10.6"] },
    { "id": 14, "tasks": ["12"] },
    { "id": 15, "tasks": ["13.1"] },
    { "id": 16, "tasks": ["13.2", "13.3", "13.4", "14.1"] },
    { "id": 17, "tasks": ["14.2", "15.1", "15.2", "15.3", "15.4", "15.5", "15.6"] },
    { "id": 18, "tasks": ["14.3", "14.4"] },
    { "id": 19, "tasks": ["16"] }
  ]
}
```
