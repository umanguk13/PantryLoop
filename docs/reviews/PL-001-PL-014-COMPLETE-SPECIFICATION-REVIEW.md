# PL-001 to PL-014 Complete Specification Review

Date: 2026-11-30. Branch `spike/pl-001-angular-baseline`, HEAD `12f11a0`.
Scope: documentation review only. No spec, ADR, steering file or code was edited. Nothing was installed, built, migrated or provisioned. No test suite was run.
Checked first: `docs/reviews/` did not exist and no review with this name existed. The related earlier reviews are `docs/architecture/PL-000-REVIEW-REPORT.md` and `docs/architecture/PL-001-PL-002-REVIEW-REPORT.md`. They cover PL-000 to PL-002 only. This is the first review of the whole PL-001 to PL-014 set.

## Overall result

**Overall status: BLOCKED** for starting implementation of the integrated product. The document set is complete and mostly format-valid. The block comes from decisions and spec corrections, not from missing documents.

| Reason | Evidence |
|---|---|
| Seven S1 integration defects (F-01 to F-07) are open in the specs. F-01 and F-02 were re-confirmed against the spec text during this review, and F-03 on the PL-010 side only | section 19 |
| No Product Owner approval of any spec is recorded, and all ten ADRs are `Proposed`. ADR-0002 must be Accepted before PL-007 or PL-008 implementation starts | sections 3, 20 |
| PL-001 close-out is blocked by the CUBA decision (OD-F20, OD-F21) and the archive is not in the workspace | section 5 |
| No spec owns the donor, NGO, delivery, marketplace, reservation, fulfillment, notification and impact screens (N-09) | section 18 |
| PL-002 is the critical path for eight specs and its checkbox state is not backed by source files | section 6 |

What can proceed before the decisions land: pure domain layers of PL-003 to PL-010, PL-005 (apart from the blocked tasks), PL-013 tooling tasks and PL-014 asset tasks. See section 22.

### Per-spec status

Status meaning used in this review. PASS: the spec is consistent, validates and can start without a decision outside its own scope. PASS WITH CHANGES: usable after the named corrections or decisions, and parts can start now. BLOCKED: cannot start or close until a named decision, external input or upstream correction exists. A spec is never PASS only because its files exist.

| Spec | Status | Main reasons |
|---|---|---|
| PL-001 Frontend foundation | **BLOCKED** | Tasks 1 to 44 are checked (188 done), but close-out is blocked. Task 45 (full CI green) is unchecked. Amendment A1 tasks 49 to 55 wait on OD-F20, OD-F21 and the CUBA archive. Scope excludes the domain screens (N-09). |
| PL-002 Gateway, auth, authorization | **PASS WITH CHANGES** | Requirements and design validate. `tasks.md` fails validation (37 errors, Amendment A1 tasks 19 to 31 are missing from the dependency graph). 47 tasks are marked partial but the files they name do not exist. 5 High conflicts (C-01, C-02, C-03, C-04, C-09). Critical path for eight specs. |
| PL-003 Organization | **PASS WITH CHANGES** | Valid documents. Needs Prisma runtime approval (OD-20), ADR-0002 for 13.2, Gateway route classes, CR-ORG-1 to CR-ORG-3, and tests for FR-113, FR-120, SEC-011. |
| PL-004 Donation | **PASS WITH CHANGES** | Valid. Needs CR-004-B (availability event, F-05), CR-004-E (`publicView`, F-10), CR-004-F (Image_Reference, F-18), a fix for N-01 (hold on every incident), tests for FR-110, FR-111, and ADR-0002 for 15.3. |
| PL-005 AI intelligence | **PASS WITH CHANGES** | Valid and the safest spec for early work. Needs a fix for ACC-12 (membership claim taken from a header, conflicts with `security.md`), tests for the uncertainty rules FR-011 and FR-012, the Image_Reference contract and OD-08 (JWKS library). |
| PL-006 Marketplace and matching | **PASS WITH CHANGES** | Valid. F-04 (version-space collision) and F-05 change its projection. Scoring weights and catalogs (OD-01 to OD-04) are undecided. Reserve-time contract must match PL-012. |
| PL-007 Reservation | **BLOCKED** | ADR-0002 is a stated precondition. No `COMPLETED` status, so a finished reservation can later expire (F-01). `DonationReserved` lacks `validatedDonationVersion` (F-02). `REJECTED` emits nothing (F-03). |
| PL-008 Fulfillment | **BLOCKED** | ADR-0002 is a stated precondition. Event payloads lack keys other specs read (F-09). FR-090 and FR-091 (grant fields and creation points) have no citing task. N-01, N-02, N-12 and SO-04 are unresolved. |
| PL-009 Notification | **PASS WITH CHANGES** | Valid. Recipient model is undecided because no event carries user ids (F-15). No Template admin route (ACC-04). No internal audit route (C-10). |
| PL-010 Impact | **PASS WITH CHANGES** | Valid. Duplicate audit route with PL-011 (SO-02, ACC-05). Does not consume `ReservationRejectedByDonation` (F-03). Stale blockers on tasks 5.4 and 5.5 (N-08). Correction recorded twice (SO-06). |
| PL-011 Admin, audit, incidents | **BLOCKED** | Host of the admin read model is decision D9 (task 1.1 is PO-APPROVAL). Depends on 12 change requests to other specs that are not applied. Three events have no producer (EC-03). Gateway prefixes are denied until D9 and OD-11. |
| PL-012 Integration and reliability | **PASS WITH CHANGES** | Valid and the right place for the fixes, but it changes accepted PL-000 code (OD-19) and its own tasks do not cover FR-030 to FR-038 (outbox relay). Five acceptance criteria unmapped. Table and prose disagree on Matching (N-13, EC-02). |
| PL-013 Security, release, deployment | **PASS WITH CHANGES** | Valid. Task 7.3 is blocked on PL-007 and PL-008. FR-015, FR-024 and FR-053 have no citing task. ADR-0001 database validation is not complete. Scan tool needs approval (OD-05). |
| PL-014 Mobile and desktop packaging | **PASS WITH CHANGES** | Valid. It has no acceptance criteria section and no BLOCKED or PO-APPROVAL tags, although signed builds depend on accounts and certificates that do not exist (OD-11, OD-12, OD-18, OD-19). Depends on PL-001, which is not closed. |

Counts: 4 BLOCKED, 10 PASS WITH CHANGES, 0 PASS.

## 1. Repository baseline

Verified by read-only commands on 2026-11-30.

| Item | Result |
|---|---|
| Branch and HEAD | `spike/pl-001-angular-baseline`, `12f11a0` ("push the code will 44 task"). Same as `origin/spike/pl-001-angular-baseline`. 4 commits in history |
| Working tree | 26 status entries. 6 modified files (PL-001 and PL-002 `design.md`, `requirements.md`, `tasks.md`). 12 untracked spec folders (PL-003 to PL-014). 8 untracked files in `docs/architecture/` |
| Spec folders | `.kiro/specs/pl-000` to `pl-014`: 15 folders. PL-003 to PL-014 each hold `.config.kiro`, `requirements.md`, `design.md`, `tasks.md` (48 files) |
| Toolchain pins | `packageManager` `pnpm@12.5.1`, `engines.node` `>=24 <25`, `.nvmrc` `24`, `.python-version` `3.13` |
| Node services | 7 under `apps/services/` (organization, donation, matching, reservation, fulfillment, notification, impact). Each has 11 source files, 1 test file, `prisma/`, `openapi.yaml`, `Dockerfile`. Skeleton only |
| Gateway | `apps/api-gateway`: `app.ts`, `server.ts`, `config/config.ts`, `middleware/downstream-proxy.ts`, two observability files. `package.json` lists only `express`. No authentication, CORS, rate-limit or route-policy module exists |
| AI service | `services/ai-intelligence-service/app` and `tests` (4 pytest files). Skeleton |
| Shared libraries | `libs/backend/common/src` (service identity, inbox, outbox, messaging, topology, correlation, redaction, and `auth/jwks-cache.ts`). `libs/contracts/{api,events,schemas}` |
| Frontend | `apps/frontend/{web,mobile,desktop,e2e}`. `libs/frontend/core` 157 TypeScript files, `libs/frontend/shared` 61, `libs/frontend/features` 0 (README only) |
| Local environment | `docker-compose.yml` defines postgres (PostGIS 17-3.5), redis and rabbitmq only. No application service is in Compose |
| `infrastructure/` | Only `rabbitmq/definitions.json`. `structure.md` also lists docker, compose, redis, postgres, monitoring, deployment |
| `database/` | Bootstrap SQL for 8 schemas (ai, donation, fulfillment, impact, matching, notification, organization, reservation) plus `_shared` |
| CI | `.github/workflows/ci.yml` jobs: affected, frontend-platform, frontend-changes, lighthouse, contracts, database, rabbitmq, python, audit. Plus `desktop-unpacked.yml` |
| `docs/` | `architecture`, `deployment`. `docs/workflows` and the other folders in `structure.md` do not exist |
| Not run | Unit, integration, E2E, build and lint were not run. Every "done" statement below comes from checkboxes and file presence, not from execution |

## 2. PL-000 completion status verified from the repository

PL-000 is **complete by its own record, not re-executed**.

| Check | Result |
|---|---|
| Tasks | 24 of 24 checked in `tasks.md` |
| Format validation | `requirements.md` and `design.md` pass. `tasks.md` has 1 error: its dependency graph has a wave without a numeric `id` (line 36). The format predates the validator |
| Artifacts present | 7 service skeletons with Prisma folders, OpenAPI and Dockerfiles. Gateway skeleton. Python AI skeleton. Contracts folders. Per-service bootstrap SQL. Compose with 3 infrastructure services. RabbitMQ definitions. CI workflow. ADRs 0001 to 0007 |
| Artifacts absent | `infrastructure/{docker,compose,redis,postgres,monitoring,deployment}` from `structure.md`. Application containers in Compose |
| Approval | The PL-000 review report says "PASS (documents), waiting for Product Owner approval" (revision 2, written before implementation). No approval is recorded in the repository |
| Open from PL-000 | D7 to D12. D9 (audit read model host) gates PL-010 and PL-011. ADR-0001 database validation (PostGIS, per-service roles, pooling with Prisma, Data API restriction) did not pass in full per the PL-001/PL-002 review (see DM-05) |
| Change control | PL-012 changes `Inbox.process`, `AmqpConsumer.emit` and the outbox in PL-000 code (F-07, F-26). That needs Product Owner approval (PL-012 OD-19) |

## 3. Existing decisions and ADRs reused

Steering rules reused as the authority: `product.md`, `tech.md`, `structure.md`, `architecture.md`, `security.md`, `business-rules.md`, `testing.md`, `coding-standards.md`.

| ADR | Title | Status in repo | Used by |
|---|---|---|---|
| 0001 | Hosting and environment | Proposed (baseline approved, Supabase subject to validation) | PL-013 |
| 0002 | Cross-service address disclosure | Proposed. Must be Accepted before PL-007 or PL-008 implementation | PL-003 13.2, PL-004 15.3, PL-007, PL-008, PL-013 7.3 |
| 0003 | Cross-service interaction | Proposed | PL-002, PL-004, PL-006, PL-007, PL-008, PL-012 |
| 0004 | Angular cross-platform packaging | Proposed | PL-001, PL-014 |
| 0005 | Microservice boundaries and data ownership | Proposed | all service specs |
| 0006 | Reservation integrity | Proposed | PL-007, PL-012 |
| 0007 | Event reliability | Proposed | PL-012 and all consumers |
| 0008 | Frontend session model | Proposed | PL-001, PL-002 |
| 0009 | Frontend state, i18n, PWA caching | Proposed | PL-001 |
| 0010 | Electron and Capacitor security baseline | Proposed | PL-001, PL-014 |

- ADRs 0001 to 0010 all exist and all are `Proposed`. None is Accepted.
- No ADR-0011 exists. PL-001 task 49.1 plans `0011-frontend-ui-foundation-cuba.md`.
- Decisions reused without change: Angular plus Nx, Capacitor and Electron around one Angular app, Node/Express services, Python FastAPI for AI, PostgreSQL/PostGIS with Prisma, Supabase Auth and Storage, Redis, RabbitMQ, Leaflet/OSM, pnpm 12.5.1, Node 24, Python 3.13, `fulfillment` spelling.
- No spec reviewed here changes a LOCKED item in `tech.md`. Widening of responsibility is proposed in one place: D9 (Impact hosts the consolidated audit read model), which the specs mark as needing approval.

## 4. PL-001 status

**BLOCKED.**

| Measure | Value (counted from `tasks.md`) |
|---|---|
| Task lines | 223 |
| Done `[x]` | 188 |
| Partial `[~]` | 7 (46.1, 46.2, 47.1 to 47.4, 48) |
| In progress `[-]` | 1 (task 45, "Checkpoint, full CI green") |
| Open `[ ]` | 27 (46, 47, 49 to 55 and their sub-tasks) |
| Requirements | 42 numbered requirements, 284 acceptance-criteria lines |
| Validation | all three documents pass |
| Amendment A1 | Draft, appended after tasks 1 to 44. Existing text is unedited. The only deleted line in the diff is one dependency-graph line |

- Implementation evidence exists in HEAD: 157 and 61 TypeScript files in `libs/frontend/core` and `shared`, three app folders, an E2E project and platform guard scripts. This review did not run them. Whether task 45 would pass is unknown.
- The dependency map counts 222 tasks and omits the `[-]` line. The difference is task 45.
- Tasks 46.1 and 46.2 need PL-002's published OpenAPI. Tasks 47.1 to 47.4 are marked partial, and `docs/architecture/frontend.md`, ADR-0009 and ADR-0010 exist.
- The brief's UI foundation (CUBA) is undecided. See section 5.
- Gap: the donor, NGO, delivery, marketplace, reservation, fulfillment, notification and impact screens are outside PL-001. See N-09 in section 18.

## 5. CUBA Theme source inspection findings

**Inspection is blocked.** The CUBA archive is not in the workspace (`D:\Project\PantryLoop`). A search of the workspace for `*.zip` files outside `node_modules` and for folders named `*cuba*` (depth 3) found none. This review opened no archive and describes no CUBA content.

| Item | Where recorded |
|---|---|
| PL-001 Amendment A1.1 states the archive is not in the workspace and that every CUBA statement is "a question to be answered by inspection, not a finding" | `.kiro/specs/pl-001-frontend-foundation/requirements.md` line 631 |
| OD-F20: choose (a) adopt CUBA fully, (b) use it as styling and layout reference over Angular Material, (c) keep Angular Material and document the exception. Supersedes OD-F3 only when decided | same file, open decisions |
| OD-F21: whether the CUBA licence allows committing theme files and shipping them in web, Capacitor and Electron builds | same file |
| Tasks 49 to 55: 49.2 and 52.3 are PO-APPROVAL. 50 to 54 are BLOCKED. 49.4 adds a guard test that no file references CUBA names while OD-F20 is undecided | PL-001 `tasks.md` |
| The inspection report planned by task 50.1 (`docs/architecture/frontend-cuba-inspection.md`) | does not exist |

**Inconsistency the Product Owner must resolve.** `docs/architecture/PL-001-CUBA-THEME-ASSESSMENT.md` (tracked, in HEAD) and an addendum in `PL-001-PL-002-REVIEW-REPORT.md` say an earlier session inspected an archive at `D:\Project\angular.zip`, outside the workspace. A file exists at that path now. This review did not open it. That claim conflicts with Amendment A1.1 and the dependency map ("No inspection has been done"). The two documents also name the decisions OD-T1 and OD-T2, while the spec uses OD-F20 and OD-F21. Until the Product Owner says which record is authoritative, this review treats the inspection as not performed for the purposes of PL-001, and does not rely on or repeat the assessment's content.

Effect: PL-001 tasks 49.3, 50 to 54 cannot start. No code change to the UI foundation is allowed until OD-F20 and OD-F21 are decided.

## 6. PL-002 status

**PASS WITH CHANGES.** It is the critical path for eight specs.

| Measure | Value |
|---|---|
| Task lines | 106: 2 done, 47 partial, 57 open. 13 optional |
| `requirements.md`, `design.md` | pass |
| `tasks.md` | **37 errors**. Tasks 19, 20.1 to 20.5, 21.1 to 21.4, 22.1, 22.2, 23.1 to 23.6, 24.1 to 24.4, 25.1 to 25.3, 26.1 to 26.3, 27.1 to 27.3, 28, 29.1 to 29.3, 30, 31 (Amendment A1) are not in the Task Dependency Graph |
| Conflicts | C-01 to C-20 in the spec's A1.8: 5 High, 10 Medium, 5 Low |
| Open decisions | 16 (OD-1 to OD-16) |

Findings:

1. **Partial marks are not backed by source.** Tasks 2.2 (`auth-provider.ts`), 3.1 (`authn.ts`), 3.2 (`user-token-middleware.ts`), 5.1 (`cors.ts`, `security-headers.ts`) and 6.1 (`rate-limit.ts`) are marked `[~]`. None of those files exists. Only `libs/backend/common/src/auth/jwks-cache.ts` and the gateway config exist. The gateway `package.json` has `express` only. Treat the `[~]` marks as unverified until the Product Owner or the task owner reconciles them. The marks were already in HEAD.
2. **High conflicts.** C-01 (authorization policy lacks an access mode for registration and invitation acceptance), C-02 (blanket block of a suspended organization hides the suspension from its members), C-03 (one `sensitive` class and about 20 more route entries wanted), C-04 (one JSON body limit versus multipart documents, images and evidence), C-09 (PL-005 accepts a forwarded membership claim, which breaks `security.md`).
3. Other consumers are blocked on PL-002 tasks 3.2 and 13.1 (user-token middleware and service-identity verifier). The Gateway has no RabbitMQ publisher (C-11).
4. Task 23.3 is PO-APPROVAL (OD-13). Task 25.1 is BLOCKED on PL-011 CR-CON-1.

Required changes: fix the dependency graph; reconcile the checkbox state with the repository; decide OD-6, OD-11, OD-12, OD-16.

## 7. PL-003 to PL-014 status

Counts are from my own parse of each `tasks.md` and `requirements.md`. "BLOCKED" and "PO" count task lines carrying that tag. No task in any of these specs is checked.

| Spec | Tasks | Optional | BLOCKED-tagged | PO-tagged | FR | SEC | PRV | OD | Document validation |
|---|---|---|---|---|---|---|---|---|---|
| PL-003 | 80 | 9 | 6 | 12 | 87 | 12 | 9 | 24 | req, tasks pass. design 21 warnings |
| PL-004 | 86 | 12 | 6 | 6 | 89 | 13 | 10 | 24 | req, tasks pass. design 34 warnings |
| PL-005 | 59 | 8 | 3 | 2 | 46 | 9 | 5 | 12 | req, tasks pass. design 15 warnings |
| PL-006 | 61 | 8 | 3 | 1 | 41 | 8 | 4 | 15 | req, tasks pass. design 14 warnings |
| PL-007 | 72 | 13 | 4 | 1 | 46 | 9 | 4 | 10 | req, tasks pass. design 24 warnings |
| PL-008 | 92 | 15 | 3 | 1 | 74 | 9 | 4 | 16 | req, tasks pass. design 20 warnings |
| PL-009 | 52 | 7 | 5 | 2 | 34 | 8 | 5 | 11 | req, tasks pass. design 11 warnings |
| PL-010 | 73 | 22 | 3 | 0 | 33 | 5 | 3 | 11 | req, tasks pass. design 14 warnings |
| PL-011 | 67 | 9 | 10 | 2 | 68 | 10 | 7 | 25 | req, tasks pass. design 8 warnings |
| PL-012 | 81 | 16 | 7 | 2 | 87 | 6 | 5 | 19 | req, tasks pass. design 14 warnings |
| PL-013 | 60 | 4 | 2 | 1 | 54 | 7 | 3 | 12 | req, tasks pass. design 4 warnings |
| PL-014 | 64 | 12 | 0 | 0 | 31 | 5 | 3 | 10 | req, tasks pass. design 10 warnings |
| Total | 847 | 135 | 52 | 30 | 690 | 101 | 62 | 189 | 189 design warnings |

About the warnings: every one is `design/missing-property-validates`. In PL-003 the property blocks do carry `**Validates: Requirements FR-001, ...**` lines (24 `Validates` lines). The validator expects numeric `X.Y` references, and these specs cite `FR-nnn`, `AC-nnn`. I spot-checked only PL-003. The warnings are a format mismatch, not proof that the references are missing.

Per-spec detail (status as in the table at the top):

- **PL-003 Organization.** Owns organizations, memberships, verification, service areas, capabilities. Internal membership and eligibility routes are what PL-004, PL-006, PL-007, PL-008 consume. Gaps: FR-113, FR-120, SEC-011 have no citing task. Platform_Admin bootstrap is undecided (OD-07). `ConsentRecord` has no read route (DM-08). Several specs say PL-003 is "delivered" (N-07). It is not: only the skeleton exists.
- **PL-004 Donation.** Owns listings, images, public and private location, quantity history. FR-110, FR-111 (donor permissions, read-only Platform_Admin) have no citing task. Emits nothing when availability changes (F-05). `DonationPublished` lacks the public view Matching needs (F-10). Holds an admin-release-only hold on every incident (N-01).
- **PL-005 AI.** Advisory only. Suggested items carry no safety, expiry, temperature, quantity or allergen field. FR-011, FR-012 (uncertainty on low confidence and unknown items) are not cited by any task. No `audit_event` table or `AuditEventRecorded` (SO-11).
- **PL-006 Matching.** Eligibility checks and deterministic scoring are pure, which suits early work. Weights, catalogs and thresholds (OD-01 to OD-04) are not set and the code must fail closed. Its projection is changed by F-04, F-05, F-10, F-17.
- **PL-007 Reservation.** One active reservation per donation. The three reserve-time dependencies fail closed. No completion state (F-01), `REJECTED` emits nothing (F-03), no end on donation cancel or organization suspension (F-12). No timeout on acceptance or donor approval (N-03).
- **PL-008 Fulfillment.** Largest spec (92 tasks, 74 FR). FR-090 and FR-091 (grant fields and the only creation points) are not cited by any task; FR-093 and later are cited in range form. Events lack the donation and reservation keys consumers read (F-09). Failed pickup versus no-show is unlinked (N-02). `Disputed` has no owner (N-12, SO-05).
- **PL-009 Notification.** In-app only. Other channels are stored toggles. Recipient resolution cannot work as written (F-15). Fulfillment events are deferred although PL-008 defines them (OD-06).
- **PL-010 Impact.** Only recipient-confirmed quantity counts. It does not consume `ReservationRejectedByDonation` or `VerifiedQuantityCorrected` (F-03, F-09). Funnel ends when a reservation ends, but the donation can be reserved again (F-14).
- **PL-011 Admin.** Read models and links to owner routes. Depends on D9, 12 change requests (CR-ORG-1 to CR-ORG-3, CR-DON-1, CR-RES-1, CR-FUL-1, CR-MAT-1, CR-ALL-1, CR-CON-1, CR-GW-1, CR-IMP-1, CR-FE-1) and a frontend admin library.
- **PL-012 Integration.** Findings register F-01 to F-26, canonical catalog, topology generator, sagas, DLQ replay. Tasks do not cover FR-030 to FR-038, FR-049, FR-054, FR-055, FR-079, FR-095, FR-100, FR-105 and others (section 17).
- **PL-013 Security and release.** Verification only. Its tests for privacy depend on PL-007 and PL-008 existing.
- **PL-014 Packaging.** Has no acceptance criteria section (AC count 0). It declares no BLOCKED or PO-APPROVAL tags, while signed release needs store accounts and certificates that do not exist.

## 8. Files created and modified

From `git status --porcelain` (26 entries) and file listings. All of this work existed before this review, except the last row.

| Change | Files |
|---|---|
| Modified (tracked), 6 | `.kiro/specs/pl-001-frontend-foundation/{design,requirements,tasks}.md` (+106, +126, +95/-1 lines). `.kiro/specs/pl-002-api-gateway-auth-authorization/{design,requirements,tasks}.md` (+238, +300, +227) |
| Untracked, 12 folders, 48 files | `.kiro/specs/pl-003-organization-membership-verification`, `pl-004-donation-management`, `pl-005-ai-intelligence`, `pl-006-marketplace-matching`, `pl-007-reservation-management`, `pl-008-fulfillment-delivery`, `pl-009-notification-activity`, `pl-010-impact-dashboards`, `pl-011-admin-audit-incidents`, `pl-012-cross-service-integration-reliability`, `pl-013-security-release-deployment`, `pl-014-mobile-desktop-packaging` |
| Untracked, 8 files | `docs/architecture/PANTRYLOOP-{API-CONTRACT-CATALOG,CROSS-SERVICE-INTEGRATION-MAP,DATA-OWNERSHIP-MATRIX,END-TO-END-WORKFLOWS,EVENT-CATALOG,REQUIREMENTS-TRACEABILITY,SERVICE-OWNERSHIP-MATRIX,SPECIFICATION-DEPENDENCY-MAP}.md` |
| Created by this review | `docs/reviews/PL-001-PL-014-COMPLETE-SPECIFICATION-REVIEW.md` (this file) and the folder `docs/reviews/` |

Sizes of the new spec folders (bytes, requirements / design / tasks): PL-003 62,970 / 72,647 / 43,925. PL-004 74,125 / 72,699 / 48,141. PL-005 51,529 / 60,093 / 34,100. PL-006 50,454 / 38,632 / 35,367. PL-007 51,031 / 60,748 / 38,942. PL-008 63,848 / 64,048 / 48,508. PL-009 43,706 / 37,390 / 29,576. PL-010 43,725 / 52,947 / 32,705. PL-011 59,479 / 47,678 / 36,554. PL-012 64,355 / 64,677 / 36,733. PL-013 47,170 / 26,685 / 37,766. PL-014 31,138 / 35,179 / 22,607.

The 26 changes are not committed. A lost working tree would lose PL-003 to PL-014 and the eight architecture documents.

## 9. Architecture consistency

| Area | Result |
|---|---|
| Locked stack (`tech.md`) | No spec changes it. No spec introduces Kubernetes, Kafka, a service mesh or Next.js |
| Service set | Eight domain services plus Gateway, as in `architecture.md`. No new service is added. PL-011 hosts admin read models in Impact (D9, proposal) |
| Naming | `fulfillment` is used consistently. The `Fulfilment` spelling appears only in the naming note |
| Interaction model | REST for synchronous calls, `/internal/v1` for service-to-service, RabbitMQ events with an outbox and inbox. All specs follow it. The shared library does not yet implement the inbox rule (F-07) |
| Cross-spec drift | Eight spec-state drifts: PL-003 "delivered", PL-008 "not yet specced", Donation called PL-005, `admin_inbox`, the PL-012 catalog table versus prose, `holdType` versus `holdKind`, "seven" versus eight consumed events, and no PL-012 task for FR-030 to FR-038 |
| Documents produced earlier | The eight `PANTRYLOOP-*` documents agree with the specs on the points I re-checked (sections 10 to 12). They were written before this review and were re-verified here only in the places named |
| Repository structure | `libs/frontend/features` exists but is empty. `infrastructure/` has one of seven folders. `docs/` has two of seven |

## 10. Service ownership

Source: `PANTRYLOOP-SERVICE-OWNERSHIP-MATRIX.md` (14 findings, verified count: 8 S2, 6 S3) checked against `architecture.md` and the specs.

- Ownership follows the blueprint: Organization, Donation, Matching, Reservation, Fulfillment, Notification, Impact, AI each own their aggregate and status. Fulfillment is the only emitter of `DonationCompleted`.
- Open ownership problems: consolidated audit read model host (SO-01, D9). Two audit routes in Impact (SO-02). Gateway audit has no durable source if RabbitMQ is down (SO-03). Cross-fulfillment incident routes missing (SO-04). `Disputed` has no owner (SO-05). Verified-quantity correction recorded in two services (SO-06). Image_Reference issuance unowned (SO-09). Routing adapter (`tech.md`) unowned (SO-12). Three meanings of "Hold" (SO-13). Reservation completion unowned (F-01).
- The reservation `NO_SHOW` and fulfillment `FAILED_PICKUP` both describe a missed pickup with no link (N-02).

## 11. Database ownership

Source: `PANTRYLOOP-DATA-OWNERSHIP-MATRIX.md` (9 findings: 3 S2, 6 S3).

- One schema, one runtime role and one migration role per service, as in `architecture.md`. `database/` has bootstrap SQL for eight schemas. No Prisma migration for PL-003 to PL-010 data exists.
- Open: columns and tables that PL-012 needs are absent from the PL-004, PL-007 and PL-008 data models (DM-03). `IdempotencyRecord.responseBody` can store secrets, for example a plaintext invitation code returned once (DM-02). Per-service roles on Supabase are not validated (DM-05). Retention is undecided for every entity (DM-04). `ConsentRecord` has no read path (DM-08). The hashing secret for invitation codes has no variable name (DM-07). Audit `metadata` is free JSON (DM-06).
- Prisma runtime client and adapter need approval before any persistence task: PL-003 OD-20, PL-004 OD-17. Database-layer tasks of PL-003, PL-004, PL-007, PL-008 and PL-009 are BLOCKED on it.
- The database rules in `testing.md` (cross-schema read denied, no DDL for runtime role, audit tables reject update and delete) are assigned to PL-000 and PL-013. No domain schema exists to test them against yet.

## 12. API and event contract review

Counts re-derived from the catalogs.

| Item | Result |
|---|---|
| API catalog rows | 167 endpoint rows: 152 public (GW 5, ORG 47, DON 20, AI 7, MAT 8, RES 10, FUL 29, NTF 8, IMP 10, ADM 8) and 15 internal. Plus 16 findings (ACC-01 to ACC-16: 1 S1, 7 S2, 8 S3) |
| Event catalog | 37 events across Organization, Donation, Reservation, Fulfillment and one cross-cutting event. 11 findings (EC-01 to EC-11: 5 S2, 6 S3) |
| Integration map | 11 findings (CSI-01 to CSI-11: 6 S2, 5 S3) |
| Contract files | `libs/contracts/api/<service>` holds placeholders. No event schema file exists (EC-08). No domain `openapi.yaml` has routes (ACC-16). So no contract test can run for PL-003 to PL-011 |

Key contract problems:

1. Reserve-time contracts disagree among PL-004, PL-003, PL-006, PL-007 (F-08, ACC-06).
2. Fulfillment payloads lack `donationId` and the correlation block other specs read (F-09). `DonationReserved` lacks the version Donation checks (F-02).
3. Three events have no producer spec: `AccountStatusChanged`, `NoShowAppealSubmitted`, `NoShowAppealResolved` (EC-03). Three have no consumer: `OrganizationRegistered`, `OrganizationPublicProfileChanged`, `DeliveryTaskCreated` (F-24).
4. Topology generated from the PL-012 catalog would bind Matching to events the prose removes (N-13, EC-02).
5. Scope names differ across specs (C-08, F-22, ACC-07). Field `collectionDeadlineAt` versus `collectionDeadline` (EC-07).
6. Gateway cannot rate-limit the internal evaluate route (C-07, ACC-15). `sensitive` is one class with an undecided threshold (C-03, ACC-11).
7. Two audit read routes (ACC-05) and a missing `GET /internal/v1/audit-events` in PL-009 and PL-010 (ACC-08).
8. Retry, backoff, prefetch and retention numbers are PL-012 proposals (EC-09, EC-10).

## 13. Security and privacy

What the specs get right (as written, not as tested): ownership comes from the authenticated context; each service re-validates the token; internal routes sit under `/internal/v1` and the Gateway never routes them; public and private location are separate; exact address release goes through a purpose-bound, expiring, revocable grant with a consent record; disclosure responses are `no-store`; audit is append-only per service; OTPs are hashed.

Open issues:

| Issue | Reference |
|---|---|
| ADR-0002 is Proposed. PL-007 and PL-008 cannot start, and PL-003 13.2, PL-004 15.3 are blocked | CSI-01 |
| PL-005 takes membership from a forwarded header and the organization from the request | C-09, ACC-12 (S1) |
| Gateway caches membership for a short TTL. `testing.md` requires a removed member and a reassigned operator to lose access immediately. Services re-check live, so no domain action is exposed, but the Gateway decision can be stale | C-14, CSI-05 |
| Gateway blanket-blocks a suspended organization, which also hides the suspension from its members | C-02, ACC-13 |
| Idempotency store can hold secrets | DM-02 |
| Nothing authenticates the producer of an event beyond broker credentials | CSI-07 |
| No data-processing terms for the external AI provider | CSI-11 |
| Service-token mechanism is a proposal. Python service has no token format | CSI-02 |
| Mandatory privacy tests with no planned test: PL-005 PRV-001, PRV-005. PL-007 PRV-004. PL-008 PRV-004 (PRV-003 only by acceptance mapping). PL-009 PRV-003. PL-010 PRV-002, PRV-003. PL-011 PRV-005 to PRV-007. PL-012 PRV-001, PRV-003 to PRV-005. PL-013 PRV-001, PRV-003. PL-013 FR-024 ("removed member loses access immediately") is not cited by any task | traceability 6.4 |
| Frontend: no secrets in bundles is tested by PL-001 guards and planned by PL-013 FR-015, which no task cites | traceability 6.1 |
| `.env` exists in the workspace root. It is git-ignored and not tracked. This review did not read it | `git check-ignore .env` |

## 14. AI safety

- PL-005 is advisory: the donor confirms every value before it reaches a donation (donor-confirmed values override AI). Suggested items carry no food-safety, expiry, temperature, quantity or allergen field. Matching and eligibility never read AI output.
- Manual listing creation must work when the provider fails. `testing.md` requires a manual-fallback E2E test. No UI owner exists to drive that test (N-09). PL-012 A-10 substitutes API-level tests.
- Gaps: FR-011 and FR-012 (low confidence and unknown items return uncertainty, not a guess) have no citing task. FR-008 (a suggestion has no effect until the donor confirms) has no planned test. SEC-004, SEC-005, SEC-009, PRV-001, PRV-005 have no planned test.
- The Gateway uses one upstream timeout for AI calls, while PL-005 retries a provider chain. The client could see `UPSTREAM_TIMEOUT` instead of the stable AI error and the manual fallback (C-13).
- No real provider is chosen (PL-005 OD-01). Provider terms for donor-derived content are undecided (CSI-11). Demo data is synthetic.
- `product.md` lists "AI assistant" as P1 scope. PL-005 is built as optional, which is consistent. PL-004 does not depend on it (F-18).

## 15. End-to-end workflow

Sequence in `PANTRYLOOP-END-TO-END-WORKFLOWS.md` section 3: register and verify organization (PL-002, PL-003), create donation with images and optional AI suggestions, donor confirms and publishes (PL-004, PL-005), Matching projects and ranks (PL-006), whole-donation reservation (PL-007), fulfillment mode, self-pickup or delivery with address disclosure (PL-008, ADR-0002), recipient receipt, reconciliation and verified completion, impact (PL-010), notifications (PL-009) and audit (PL-011).

Where it breaks as specified today:

| Step | Problem |
|---|---|
| Reserve | `validatedDonationVersion` missing (F-02). Contracts differ (F-08). Release can arrive before reserve (F-06) |
| Between reserve and complete | Reservation has no completion state and can expire after custody (F-01). No timeout for acceptance or donor approval (N-03) |
| Matching view | Version-space collision (F-04). Released donation never becomes visible again (F-05) |
| Disclosure | ADR-0002 not accepted. `consentRecordId` on `PickupDetailsAuthorized` is a proposal |
| Receipt and impact | Fulfillment payloads lack keys (F-09). Rejected reservation stays counted (F-03). Correction counted twice (SO-06) |
| Notifications | No recipient resolution (F-15) |
| Every consumer | Inbox is not inside the effect transaction (F-07) |
| The user | No spec builds the donor, NGO, delivery, marketplace, reservation, fulfillment, notification or impact screens (N-09). No person can run the workflow in a UI, and the Playwright lifecycle tests required by `testing.md` have nothing to drive |

Exception flows (cancel, expire, no-show, failed pickup or delivery, reassignment, dispute, discrepancy, AI failure, RabbitMQ failure, downstream outage) are documented in section 4 of the workflows document. Two are undecided: system-initiated reservation cancellation (PL-012 OD-06) and the effect of a fulfillment failure on Reservation and Donation (PL-008 OD-10).

## 16. Dependency graph

Source: `PANTRYLOOP-SPECIFICATION-DEPENDENCY-MAP.md`, checked against the "Depends on" and BLOCKED lines in the tasks files. Solid arrows are hard dependencies. Dotted arrows are soft.

```mermaid
flowchart TD
    PL000["PL-000 (done)"]
    PL001["PL-001 Frontend"]
    PL002["PL-002 Gateway and auth"]
    PL003["PL-003 Organization"]
    PL004["PL-004 Donation"]
    PL005["PL-005 AI"]
    PL006["PL-006 Matching"]
    PL007["PL-007 Reservation"]
    PL008["PL-008 Fulfillment"]
    PL009["PL-009 Notification"]
    PL010["PL-010 Impact"]
    PL011["PL-011 Admin and audit"]
    PL012["PL-012 Integration"]
    PL013["PL-013 Security and release"]
    PL014["PL-014 Packaging"]
    PL000 --> PL002
    PL002 --> PL003
    PL002 --> PL004
    PL002 --> PL006
    PL002 --> PL007
    PL002 --> PL008
    PL002 --> PL009
    PL002 --> PL010
    PL002 --> PL011
    PL002 -.-> PL005
    PL001 <--> PL002
    PL001 --> PL014
    PL001 --> PL011
    PL003 --> PL004
    PL003 --> PL006
    PL003 --> PL007
    PL004 --> PL006
    PL004 --> PL007
    PL006 --> PL007
    PL007 --> PL008
    PL008 -.-> PL007
    PL004 --> PL008
    PL007 --> PL009
    PL008 --> PL009
    PL004 --> PL010
    PL008 --> PL010
    PL010 --> PL011
    PL012 ==> PL004
    PL012 ==> PL007
    PL012 ==> PL008
    PL012 ==> PL010
    PL012 ==> PL011
    PL004 -.-> PL005
    PL007 -.-> PL013
    PL008 -.-> PL013
```

- The edge `PL008 -.-> PL007` is the event cycle behind F-01 (`DonationCompleted`, `FulfillmentPickedUp` must flow back to Reservation). It is broken by freezing the PL-007 and PL-008 event contracts together.
- Critical path: PL-002 (middleware and service identity), PL-012 tasks 1 to 5 (catalog, topology, inbox and outbox fix), then PL-003, then PL-004 and PL-006, then PL-007, then PL-008, then PL-009, PL-010, PL-011.
- Decision gates on the graph: ADR-0002 before PL-007 and PL-008. D9 before PL-010 and PL-011. PL-012 OD-01 and OD-19 before every consumer. CUBA decision before PL-001 close-out.
- Tasks that write the same shared files (`libs/contracts/events/*`, `infrastructure/rabbitmq/definitions.json`, `libs/backend/common/src/*`, `apps/api-gateway/openapi.yaml`) must not run in the same wave.

## 17. Traceability results

Source: `PANTRYLOOP-REQUIREMENTS-TRACEABILITY.md` (1,826 lines). Counts of FR, SEC, PRV and AC were re-derived from the requirements files and match (section 7). Citation gaps were re-checked by searching the task files for the exact IDs listed below.

Confirmed by my search:

| Gap | Result |
|---|---|
| PL-012 FR-030 to FR-038 (outbox additions, advisory-lock relay) | No task cites any `FR-03x`. N-06 holds. Ordering and relay safety are specified but unplanned |
| PL-008 FR-090, FR-091 | Not cited by id in any task. Other FR-09x ids are cited |
| PL-005 FR-011, FR-012 | Not cited |
| PL-007 FR-020 | Not cited |

Reused from the traceability document (not re-derived): the full uncited list in its section 6.1 (PL-004 FR-110, FR-111; PL-010 FR-013; PL-011 FR-053, FR-060, FR-063, FR-064; PL-012 FR-011, FR-012, FR-025, FR-049, FR-054, FR-055, FR-079, FR-095, FR-100, FR-105, FR-110, FR-111, FR-115; PL-013 FR-015, FR-024, FR-053; PL-014 FR-035, FR-055), and the list of critical IDs with no planned verification (its 6.4). PL-012 AC-004, AC-005, AC-011, AC-015 and AC-021 are not mapped to a task.

Caveats from the document itself: no `design.md` cites a requirement id, so FR-level design coverage cannot be shown mechanically, and a requirement cited only through a range appears as a gap and needs a human check.

Mandatory test layers from `testing.md` and where they stand:

| Layer | Planned? |
|---|---|
| Unit, property-based, contract, concurrency, database, messaging | Yes in task lists, no execution evidence for PL-003 to PL-014 |
| Privacy tests | Planned in part. Gaps listed in section 13 |
| Impact acceptance tests | PL-010 plans them. Rejected-reservation and correction handling depend on F-03, F-09, SO-06 |
| AI tests | PL-005 plans schema and provider-failure tests. Uncertainty tests are uncited |
| E2E donor to verified impact, both modes | No UI owner (N-09). PL-012 plans API-level substitutes |
| Platform tests (PL-001, PL-014) | PL-001 has Playwright and Electron specs in the repo. PL-014 adds more |

Format validation (45 documents, 15 specs times 3): 43 have no errors. Errors: PL-000 `tasks.md` (1), PL-002 `tasks.md` (37). Warnings: 12 design files (189 warnings).

## 18. Missing requirements

| ID | Missing item | Impact |
|---|---|---|
| N-09 | No spec owns the Angular feature libraries for donor, NGO, delivery, marketplace, reservation, fulfillment, notification and impact screens. Only PL-011 plans `libs/frontend/features/admin`. Confirmed: no `tasks.md` of PL-003 to PL-010, PL-012, PL-013 mentions `libs/frontend/features`, and the folder has no TypeScript | The product cannot be used or demonstrated end to end. E2E lifecycle tests cannot run |
| N-06 | No PL-012 task for FR-030 to FR-038 | Outbox ordering and relay safety unplanned |
| 18.1 | PL-014 has no acceptance criteria section | Nothing to verify its completion against |
| 18.2 | Reservation completion and custody guard (F-01) | Defect, no requirement in PL-007 |
| 18.3 | Reservation end on donation cancel, organization suspension or fulfillment failure (F-12, PL-008 OD-10) | Reservation stays active until its deadline |
| 18.4 | Notification recipient model (F-15) | Notification cannot address users |
| 18.5 | Template create and edit route or seeding rule (ACC-04) | Templates have no authoring path |
| 18.6 | `GET /internal/v1/audit-events` in PL-009 and PL-010 (C-10, ACC-08) | PL-011 backfill has gaps |
| 18.7 | Image_Reference issuance contract (F-18) | AI image analysis cannot validate references |
| 18.8 | Owner of `Disputed` (N-12, SO-05) and of the routing adapter (SO-12) | Lifecycle and `tech.md` gaps |
| 18.9 | Read path for `ConsentRecord` (DM-08). Variable names for invitation hashing secret and the new storage buckets (DM-07, SO-10) | `testing.md` privacy test and environment inventory |
| 18.10 | Platform_Admin bootstrap (PL-003 OD-07) | No way to create the first admin |
| 18.11 | Retention for audit, outbox, inbox, DLQ, notifications, AI records, evidence (DM-04, EC-10) | `security.md` "DESIGN IN SPEC" is unanswered |
| 18.12 | Cross-fulfillment incident and discrepancy routes (SO-04, ACC-03), member list and forced removal (PL-011 CR-ORG-1, CR-ORG-2) | PL-011 views have no source |
| 18.13 | Missing `infrastructure/` folders and Compose services for application containers | Local run of the services is not defined beyond the three infrastructure services |
| 18.14 | Backup and restore verification (PL-013 FR-053 uncited) | `testing.md` and `security.md` require a tested restore |

## 19. Contradictions and duplication

### PL-012 Findings register (verified: 26 findings)

| Severity | Count | IDs |
|---|---|---|
| S1 | 7 | F-01 reservation never completes. F-02 `validatedDonationVersion` missing. F-03 rejected reservation not announced. F-04 version-space collision in Matching. F-05 no event on availability change. F-06 release-before-reserve race. F-07 inbox outside the effect transaction |
| S2 | 13 | F-08 to F-20: reserve-time contracts, Fulfillment payload keys, `DonationPublished` public view, topology gaps, system-initiated release, Hold release, funnel end, notification recipients, admin dependencies with no producer, organization type missing from status events, Image_Reference, Gateway prefixes and audit route, expiry ordering |
| S3 | 6 | F-21 to F-26: route naming, scope names, `admin_inbox`, events with no consumer, documentation drift, outbox baseline |

Re-confirmed in the spec text by search: PL-007 has no `COMPLETED` status, no `validatedDonationVersion`, and does not consume `DonationCompleted` or `RecipientReceiptConfirmed` (F-01, F-02). PL-004 requires `validatedDonationVersion` (3 mentions). PL-010 does not mention `ReservationRejectedByDonation` (F-03, consumer side). The PL-007 side of F-03 (`REJECTED` emits nothing) was not re-read. All 26 findings are OPEN, and no downstream spec has been edited to apply the resolutions. They depend on PL-012 OD-01.

### PL-002 conflicts (verified: 20)

C-01 to C-20: 5 High (C-01, C-02, C-03, C-04, C-09), 10 Medium, 5 Low. They are recorded in PL-002 Amendment A1.8 and the Gateway now proposes route entries (RT-nn) and classes for them. They stay open until each downstream owner confirms (ACC-11) and the Product Owner decides OD-11, OD-12, OD-16.

### Ownership, API, event and other findings

| Source | Findings | Notes |
|---|---|---|
| Service ownership matrix | SO-01 to SO-14 | 8 S2, 6 S3. Duplicates: audit route (SO-02), verified-quantity correction (SO-06), consent writers (SO-07), Hold (SO-13) |
| Data ownership matrix | DM-01 to DM-09 | 3 S2, 6 S3 |
| API catalog | ACC-01 to ACC-16 | 1 S1, 7 S2, 8 S3 |
| Event catalog | EC-01 to EC-11 | 5 S2, 6 S3 |
| Integration map | CSI-01 to CSI-11 | 6 S2, 5 S3 |
| End-to-end workflows | N-01 to N-13 | N-01 hold on every incident, N-02 no-show versus failed pickup, N-03 no timeout for approval, N-04 `FulfillmentPickedUp` meaning, N-05 `admin_inbox`, N-06 no outbox tasks, N-07 PL-003 "delivered", N-08 stale PL-010 blocker, N-09 no UI owner, N-10 two confirmation records, N-11 Donation named PL-005, N-12 `Disputed`, N-13 catalog table versus prose |

New or confirmed in this review (not previously recorded as such):

1. PL-002 `[~]` marks reference files that do not exist (section 6).
2. PL-002 `tasks.md` fails validation with 37 errors, PL-000 `tasks.md` with 1.
3. Five specs share one `specId` in `.config.kiro`: PL-003, PL-004, PL-008, PL-011, PL-012 (`47159658-ee9f-426e-b710-1a6a031692b3`). Any tool that keys specs by this id will treat the five as one. PL-001, PL-002, PL-005, PL-006, PL-007, PL-009, PL-010, PL-013, PL-014 have unique ids.
4. PL-001 `tasks.md` has one `[-]` task (45) that the dependency map does not count. The map shows PL-012 with 6 BLOCKED-tagged tasks, this review counts 7.
5. The CUBA record conflict and the OD-T1/OD-T2 versus OD-F20/OD-F21 naming (section 5).
6. PL-014 has no acceptance criteria and no blocker tags.
7. Known drift also appears in the earlier documents: the traceability report counts 232 open decisions, and my count agrees (234 pattern matches minus two `D9` bullets that are not separate entries).

## 20. Open Product Owner decisions

Full register: `docs/architecture/PANTRYLOOP-REQUIREMENTS-TRACEABILITY.md` section 8. I counted 232 entries by spec: PL-000 5, PL-001 22, PL-002 16, PL-003 24, PL-004 24, PL-005 12, PL-006 15, PL-007 10, PL-008 16, PL-009 11, PL-010 11, PL-011 25, PL-012 19, PL-013 12, PL-014 10. IDs repeat across specs, so cite them with the spec prefix. Unnumbered "not decided yet" items in `business-rules.md` (timeouts, OTP format, categories, weights, retention, SLOs, signed-URL expiry) remain open, and code must fail closed with `POLICY_NOT_CONFIGURED`.

Top gating decisions:

| # | Decision | Unblocks |
|---|---|---|
| 1 | Approve the PL-001 to PL-014 spec sets | every task |
| 2 | PL-012 OD-01 (accept the Findings resolutions and the canonical catalog) and OD-19 (change PL-000 inbox and outbox) | all consumers, closes F-01 to F-07 |
| 3 | Accept ADR-0002 (address disclosure), and PL-008 OD-01 to OD-03 | PL-007, PL-008, PL-003 13.2, PL-004 15.3 |
| 4 | Accept ADR-0003, ADR-0005, ADR-0006, ADR-0007 | PL-012 and every service spec |
| 5 | D9 (PL-011 OD-01, PL-012 OD-08): host of audit and admin read models | PL-010, PL-011 |
| 6 | PL-001 OD-F20 and OD-F21 (UI foundation, CUBA licence) and which CUBA record is authoritative | PL-001 close-out |
| 7 | Who builds the donor, NGO, delivery, marketplace, reservation, fulfillment, notification and impact screens (N-09) | every user-facing flow |
| 8 | PL-002 OD-11 (suspended organization), OD-12 (rate classes), OD-16 (scope catalog), OD-6 (thresholds) | Gateway and eight service specs |
| 9 | Prisma runtime client and adapter approval (PL-003 OD-20, PL-004 OD-17) | persistence tasks of five specs |
| 10 | PL-012 OD-06 (system-initiated cancellation) and PL-008 OD-10 (failure effect) | PL-007, PL-008 lifecycle |
| 11 | PL-012 OD-07 (notification recipients) | PL-009 |
| 12 | PL-005 OD-01, OD-08 (provider, JWKS library) | real AI, Python authentication |
| 13 | PL-013 OD-05 (container scan tool), ADR-0001 database validation | release gate |
| 14 | PL-014 OD-11, OD-12, OD-18, OD-19 (store accounts, signing) | signed releases |

## 21. External dependencies

| Dependency | Needed by | State |
|---|---|---|
| CUBA archive | PL-001 tasks 50 to 54 | Not in the workspace. See section 5 |
| Product Owner approvals and ADR acceptance | all | Not recorded |
| Supabase project, buckets, Auth settings | PL-003, PL-004, PL-008 | Not provisioned. Provisioning needs Product Owner approval |
| AWS ap-south-1 resources | PL-013 | None created. None to be created without approval |
| New packages: Prisma runtime client and adapter, multipart parser, image re-encoder, Python JWKS library, AI provider SDK, container scan tool | PL-003, PL-004, PL-005, PL-013 | None approved or installed |
| Real AI provider and key | PL-005 | Not selected |
| Push provider | PL-009, PL-014 | Not selected |
| Google Play account, Android keystore, Apple Developer Program, Windows and macOS signing | PL-014 | None exist |
| Brand assets, reviewed Gujarati and Hindi text | PL-001, PL-014 | Placeholders, not supplied |
| Policy catalogs and values (categories, tags, service-area limits, weights, OTP, TTLs, thresholds, retention) | PL-003 to PL-010 | Not decided |

## 22. Recommended implementation sequence

This is a recommendation, not an instruction. It follows the dependency map and the tasks files.

1. **Decisions, no code.** Approvals, ADR acceptance, PL-012 OD-01 and OD-19, ADR-0002, D9, PL-002 OD-11, OD-12, OD-16, N-09 owner, OD-F20 and OD-F21.
2. **Spec corrections, no code.** Apply the PL-012 change requests to PL-004, PL-006, PL-007, PL-008, PL-010, PL-011. Fix PL-002 `tasks.md`. Reconcile PL-002 checkbox state. Add acceptance criteria to PL-014. Give each spec a unique `specId`. Add PL-012 tasks for FR-030 to FR-038.
3. **Platform layer.** PL-002 core (user-token middleware, route policy, service identity, then A1 tasks). PL-012 tasks 1 to 5 (catalog, topology, inbox and outbox fix). PL-001 close-out tasks 46 to 48.
4. **In parallel with step 3, no shared files.** PL-005 (except blocked tasks), PL-013 tooling tasks, PL-014 asset and release-profile tasks, pure domain layers of PL-003 to PL-010.
5. **PL-003 Organization**, then **PL-004 and PL-006**, then **PL-007**, then **PL-008**. PL-007 and PL-008 freeze their event schemas together.
6. **PL-009, PL-010, PL-011** after their event sources and D9.
7. **PL-012 adoption tasks**, **PL-013 verification and release gates**, **PL-014 signed release** last.
8. **Screens** for the user-facing flows once the owner is decided, so the E2E tests in `testing.md` can run.

## 23. Risks and recommendations

| Risk | Recommendation |
|---|---|
| Critical path is PL-002, and its checkboxes overstate progress | Reconcile task state with the repository before planning against it |
| PL-012 changes accepted PL-000 code | Decide OD-19 first. Do not write a consumer against the two-argument `Inbox.process` |
| PL-007 and PL-008 event cycle | Freeze both event contracts together |
| No UI owner | Decide N-09 before scheduling E2E work, or record API-level tests as the accepted substitute |
| Seven S1 findings open | Apply PL-012 resolutions to the specs before implementation, not during |
| Stale text (PL-003 "delivered", "PL-008 not yet specced", Donation as PL-005, PL-010 tasks 5.4 and 5.5) can send implementers to wait on, or assume, the wrong work | Treat checkboxes and the repository as the state. Correct the text |
| Privacy tests without a planned task | Cite PRV and SEC ids in the PL-012 contract test and PL-013 task 7, or add tasks |
| Duplicate `specId` values | Fix before any tool relies on the id |
| Working tree is uncommitted (26 entries) | Commit after Product Owner review. No commit was made here |
| Supabase suitability unvalidated | Finish the ADR-0001 checklist before creating schemas on Supabase. Fallback is RDS in ap-south-1 |
| Unsigned builds only | PL-014 must label unsigned builds until accounts and certificates exist |
| Claims | Impact figures remain labelled estimates. No real NGO partnership or meals-delivered claim appears in any spec |

## 24. Confirmation: no implementation code or cloud resources

Verified with `git status --porcelain` (26 entries) and folder listings before writing this file.

- Every changed or untracked path is under `.kiro/specs/` (6 modified files, 12 new folders) or `docs/architecture/` (8 new files). They were created by earlier documentation work, not by this review. No `.ts`, `.py`, `.sql`, `.json` (other than spec metadata), `Dockerfile`, workflow or config file is among them.
- This review created one file, `docs/reviews/PL-001-PL-014-COMPLETE-SPECIFICATION-REVIEW.md`, and the folder `docs/reviews/`. `git status --porcelain` after writing shows 27 entries: the same 26 plus `docs/reviews/`. No path outside `.kiro/specs/`, `docs/architecture/` and `docs/reviews/` is changed.
- No spec, ADR or steering file was edited by this review.
- Nothing was installed. No migration, build, test, container or cloud command was run. The commands used were `git status`, `git diff --numstat`, `git log`, `git check-ignore`, directory listings, file reads, pattern counts and `validate_spec_format`.
- No cloud resource, account, certificate or key was created. No secret was read: `.env` exists in the workspace root and was not opened.
- Non-spec observations found, not caused by this review: implementation code for PL-000 and PL-001 is committed in HEAD (services, gateway skeleton, libraries, `apps/frontend`, `libs/frontend`, CI). Ignored build folders (`.angular`, `.nx`, `coverage`, `dist`, `tmp`) exist in the workspace.
- **PL-015 is not created.** This review awaits Product Owner review.
