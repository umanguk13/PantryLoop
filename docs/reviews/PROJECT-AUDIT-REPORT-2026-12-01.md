# PantryLoop Project Audit Report

Date: 2026-12-01. Branch `pl-005`, HEAD `a5932c6`. Working tree: one uncommitted change (`tsconfig.base.json`, 21 insertions and 22 deletions: removes `baseUrl`, prefixes every `paths` entry with `./`).

Scope: read-only audit. Nothing was edited, installed, migrated or provisioned except this file. Task checkboxes were cross-checked against source files, git history and a fresh test run. Where a number comes from a command, the command is named.

Environment during the audit: Node v26.13.1 (project pins 24), pnpm 12.5.1, Python venv present in `services/ai-intelligence-service/.venv`, **Docker daemon not running** (no PostgreSQL on port 5432, no RabbitMQ, no Redis).

---

## Update after the follow-up work (same day)

Sections 1 to 10 below are the original audit and are kept as written. This section records what changed afterwards. Nothing is committed yet. All checks ran against the local Compose stack (project `pantryloop-n1`).

### Task status now

| Spec   | Done | Open | Notes                                                                                                                                                                           |
| ------ | ---- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PL-000 | 24   | 0    |                                                                                                                                                                                 |
| PL-001 | 200  | 23   | Open: 45 and 48 (full CI checkpoints, E2E, Lighthouse and packaging not run), and the CUBA tasks 49.2, 49.3, 50 to 52, 53.3, 54, 55 (blocked on the CUBA ZIP and OD-F20/OD-F21) |
| PL-002 | 106  | 0    | Tasks 27.3 to 31 finished                                                                                                                                                       |
| PL-003 | 80   | 0    | Now verified: 733 of 734 tests pass (1 skipped)                                                                                                                                 |
| PL-004 | 86   | 0    | Task 18 completion gate passed                                                                                                                                                  |
| PL-005 | 59   | 0    | 563 of 563 Python tests pass                                                                                                                                                    |
| PL-006 | 61   | 0    | Built from the skeleton. 380 of 380 tests pass                                                                                                                                  |

Final run: `nx run-many -t lint typecheck test` over all 27 projects succeeded. `validate:openapi`, `contracts:validate`, `db:validate-migrations` and `test:db` (217 tests, 4248 privilege checks) pass.

### Defects found and fixed

- Gateway registry did not match organization-service verification routes (F-A). Applied the approved PL-003 change requests CR-3, CR-4 and CR-5.
- Gateway never mounted path normalization (R42, R43), and parsed JSON bodies before authorization. Fixed in the A1 middleware order (task 28). New end-to-end negative suite `apps/api-gateway/tests/security-negative.test.ts` (67 cases, including forged trusted headers on every registry route).
- `database/_shared/00-admin.sql` had a merge collision (two `WHERE` clauses), so bootstrap failed and organization append-only tables were writable by `organization_rt` locally.
- `generate:prisma:client` did not generate the organization client (F-B, F-C). `validate-migrations.mjs` lacked donation (and now matching) tables. `database-privileges.test.mjs` assumed baseline tables only.
- Flaky tests: Python Hypothesis cross-thread false positive (F-G), donation-service integration cleanup deleting rows of a parallel test file.
- Matching rebuild route wrote a duplicate audit row.

### Still open or needing a decision

- `pnpm audit --audit-level=high` fails: 1 critical and 11 high, all in transitive build/test tooling (Nx/ESLint, Angular CLI, Prisma CLI, Lighthouse, Vitest). CI's audit job fails until dependencies are upgraded or overridden. Needs approval because it rewrites the lockfile.
- PL-001 CR-1 (`docs/api/pl-002-change-requests-from-pl-001.md`): mobile sign-out sends a body the gateway rejects, so the server session is not ended on Capacitor.
- PL-006 change requests to PL-002 (`docs/api/pl-002-change-requests-from-pl-006.md`) and OD-14 rate class: proposals only.
- PL-006 projections: PL-003 and PL-004 events are thin, so matching rows are created and fully refreshed only by the rebuild. `DonationReserved`/`DonationCompleted` use a local fixture until PL-007/PL-008 publish schemas. EVT-001 omits `OrganizationReactivated` and `OrganizationRejected`.
- PL-006 scoring factor formulas (`distance`, `capacityMatch`) and check semantics are implementation choices that need Product Owner confirmation with OD-01 to OD-09. No weights or thresholds were invented; with no active policy every dependent route answers 503 `POLICY_NOT_CONFIGURED`.
- `libs/backend/common` error handler logs `err.message` for 5xx, which could carry private data if a service puts it in an exception.
- Uncommitted `tsconfig.base.json` change (F-H) is still uncommitted.

---

## 1. Executive summary

| Area                       | State                                                                                                                                                   |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PL-000 Foundation          | Done (24/24 tasks)                                                                                                                                      |
| PL-001 Frontend foundation | 188 of 223 tasks done. Close-out blocked by a Product Owner decision and a missing CUBA archive                                                         |
| PL-002 API gateway, auth   | 97 of 106 tasks done. Amendment A1 tail (9 tasks) open, and the gateway test suite has real failures                                                    |
| PL-003 Organization        | 80/80 checked. Fresh run shows failures (Prisma client missing, no database)                                                                            |
| PL-004 Donation            | 85 checked, task 18 (completion gate) in progress. Same environment failures                                                                            |
| PL-005 AI intelligence     | 59/59 checked. 562 of 563 Python tests pass                                                                                                             |
| PL-006 to PL-014           | Specs written, **0 of 622 tasks started**. Service folders for matching, reservation, fulfillment, notification and impact are skeletons (9 files each) |

Overall: the foundation, gateway, organization, donation and AI services have code. The core business loop (match, reserve, fulfill, notify, impact, admin audit) has no implementation. Checked boxes overstate readiness in three places (section 4).

---

## 2. Spec-by-spec status

Counts come from `- [x]`, `- [-]` and `- [ ]` lines in each `tasks.md`.

| Spec                                 | Done | In progress | Open | Verdict                                          |
| ------------------------------------ | ---- | ----------- | ---- | ------------------------------------------------ |
| PL-000 Foundation                    | 24   | 0           | 0    | Complete                                         |
| PL-001 Frontend foundation           | 188  | 0           | 35   | Blocked (section 3.1)                            |
| PL-002 Gateway, auth, authorization  | 97   | 0           | 9    | Partly open, defects found                       |
| PL-003 Organization and verification | 80   | 0           | 0    | Checked complete, not reproducible here          |
| PL-004 Donation management           | 85   | 1           | 0    | Completion gate not passed                       |
| PL-005 AI intelligence               | 59   | 0           | 0    | Complete with two named blocked extension points |
| PL-006 Marketplace and matching      | 0    | 0           | 61   | Not started                                      |
| PL-007 Reservation                   | 0    | 0           | 72   | Not started, blocked                             |
| PL-008 Fulfillment and delivery      | 0    | 0           | 92   | Not started, blocked                             |
| PL-009 Notification and activity     | 0    | 0           | 52   | Not started                                      |
| PL-010 Impact dashboards             | 0    | 0           | 73   | Not started                                      |
| PL-011 Admin, audit, incidents       | 0    | 0           | 67   | Not started, blocked                             |
| PL-012 Cross-service integration     | 0    | 0           | 81   | Not started                                      |
| PL-013 Security, release, deployment | 0    | 0           | 60   | Not started                                      |
| PL-014 Mobile and desktop packaging  | 0    | 0           | 64   | Not started                                      |

### Code present per component

Source and test file counts (excluding `node_modules`, `dist`, coverage):

| Component                                                         | Files                         | Test files | Prisma migrations    |
| ----------------------------------------------------------------- | ----------------------------- | ---------- | -------------------- |
| api-gateway                                                       | 82                            | 54         | n/a                  |
| organization-service                                              | 188                           | 90         | yes                  |
| donation-service                                                  | 204                           | 73         | yes                  |
| ai-intelligence-service (Python)                                  | 82                            | 41         | SQL in `migrations/` |
| matching, reservation, fulfillment, notification, impact services | 9 each                        | 1 each     | skeleton only        |
| frontend web                                                      | 54                            | 17         | n/a                  |
| frontend desktop (Electron)                                       | 26                            | 12         | n/a                  |
| frontend mobile (Capacitor)                                       | 3                             | 2          | n/a                  |
| `libs/frontend/*`                                                 | 14 libraries, each with tests |            |                      |

---

## 3. What is done

### PL-000 Foundation (complete)

Nx workspace, backend common library (correlation ID, redacting logger, error envelope, health, metrics, shutdown, config), gateway and service skeletons, AI service skeleton, contracts library (OpenAPI and event JSON schemas), Docker Compose, per-service database roles and bootstrap SQL under `database/<service>`, CI workflow, ADRs 0001 to 0007, developer setup guide.

### PL-001 Frontend foundation (tasks 1 to 44 done)

Shared and core Angular libraries (`auth`, `api`, `permissions`, `layout`, `platform`, `i18n`, `shared/{ui,forms,models,utilities,validation,testing}`), generated API types with contract fixtures, route guards, session model (ADR-0008), Transloco i18n with pseudo-locale, PWA service worker, Capacitor and Electron adapters with security baseline (ADR-0010), Playwright E2E, Lighthouse CI step, bundle budgets, secret scan. Docs in `docs/architecture/frontend.md` already exist.

### PL-002 Gateway (tasks 1 to 27.2 done)

Token validation, user context, organization membership resolution, route registry and policy engine, rate limiting, CORS and security headers, service-token signing, audit publisher, secret validation at startup, access log fields. Amendment A1 hardening is partly in.

### PL-003 Organization service (all tasks checked)

Domain state machines, Prisma schema and migration, repositories, registration, profiles, locations and storefront designation, service areas, NGO capabilities, invitations, verification cases and document access, suspension and reactivation, account status, internal snapshot API, private-location read (ADR-0002 is Accepted), gateway compatibility fixtures, secret scan.

### PL-004 Donation service (tasks 1 to 17 checked)

Domain (status machine, holds, edit lock, validators, location helpers, reservation saga), migration and roles, repositories, idempotency, audit and outbox, drafts, publish, pause, resume, cancel, pickup location and private read, images (upload, sanitize, signed access), internal reservability API, event consumers, metrics, readiness, smoke script, secret scan. Property tests recorded as passed in `tasks.meta.json`.

### PL-005 AI intelligence (all tasks checked)

Analysis endpoint, provider chain with stub provider, quota, prompt-injection guard, authentication port with in-memory double, repository, routes, contracts, tests. `ruff` and `mypy` pass through Nx. `pytest` result: 562 passed, 1 failed (section 5).

---

## 4. Findings: where the checkboxes disagree with the repository

These matter most. Each was observed in this audit.

### F-A. Gateway and organization-service route registry has drifted (PL-002 and PL-003)

`pnpm nx run api-gateway:test` reported 376 tests: 366 passed, 2 failed, 6 cancelled.
Failing test: `tests/registry-consistency.test.ts`.

- Registry entries with no source route: `RT-08 GET /api/v1/organizations/{id}/documents/{documentId}/access` and `RT-09 GET /api/v1/organizations/verification-cases/{caseId}/private-contacts`.
- Source routes with no registry entry (organization-service): `GET /api/v1/verification-cases`, `POST /api/v1/verification-cases/{caseId}/start-review`, `.../approve`, `.../reject`, `GET .../private-contacts`, `GET .../documents/{documentId}/access`.
  The service mounts verification-case routes at `/api/v1/verification-cases/...`. The gateway registry expects `/api/v1/organizations/verification-cases/...`. Verification endpoints are not reachable through the gateway as registered. Fix needs a decision on the canonical path (PL-003 OD-18) and a registry or router change.

### F-B. Gateway correlation test cannot start the organization service

Six tests in `tests/correlation.test.ts` were cancelled. The test spawns `organization-service`, which exited with `ERR_MODULE_NOT_FOUND` for `src/generated/prisma/client.ts`. The Prisma client is generated and git-ignored. CI generates it (workflow step "Generate Prisma runtime client"). It was not generated on this machine. Not a code defect, but the gateway test suite depends on a step that is not in `developer-setup.md` as a prerequisite for `nx test`. Not confirmed whether the docs mention it.

### F-C. organization-service does not typecheck on this machine

`nx run-many -t typecheck lint` over 27 projects: one failure, `organization-service:typecheck`. Cause: the same missing generated Prisma client (TS2307 and cascading TS7006 implicit `any`). All other projects passed typecheck and lint, including the Python service.

### F-D. Database-backed suites could not run

- donation-service: 611 tests, 265 passed, 25 failed, 321 cancelled. All causes seen are `ECONNREFUSED 127.0.0.1:5432`.
- organization-service: 290 tests, 182 passed, 67 failed, 40 cancelled, 1 skipped. The failures sampled are `ECONNREFUSED` on 5432; I did not classify every one of the 67.
  Because Docker is down, the mandatory suites in `testing.md` (privacy, concurrency, database role, messaging, lifecycle against real PostgreSQL and RabbitMQ) were **not verified in this audit**. The PL-003 and PL-004 completion criteria say "output reported, never assumed". Their checked boxes cannot be confirmed from this run.

### F-E. PL-004 completion gate (task 18) is not closed

Marked in progress. It is the gate that runs every suite, OpenAPI and event contract validation, migration validation and the Nx build. It has not been recorded as passing.

### F-F. PL-002 checkbox state was previously flagged as not backed by files

`docs/reviews/PL-001-PL-014-COMPLETE-SPECIFICATION-REVIEW.md` (2026-11-30) stated 47 PL-002 tasks were marked partial while their files did not exist. Since then commit `87d90ac` landed the gateway code (82 source files, 54 test files). That concern is mostly resolved. The registry drift in F-A shows the remaining gap.

### F-G. Flaky Python property tests (PL-005)

Two runs of `pytest` each failed a different `tests/integration/test_properties_repository.py` test with `HypothesisDeprecationWarning: Do not use the random module inside strategies`. The failure is in the test strategy, not in service logic. Fix: replace `random` use with `st.randoms()` or `st.sampled_from()`.

### F-H. Uncommitted `tsconfig.base.json` change

Removes `baseUrl` and rewrites path aliases to `./`. Typecheck passes with it, but it is untracked work. Commit it or revert it deliberately.

### F-I. ADR status

ADR-0002 is Accepted. ADRs 0001, 0003 to 0010 are all `Proposed`. The ADR-0001 database choice (Supabase PostgreSQL) is not validated (PostGIS, per-service roles, Prisma pooling, Data API restriction).

---

## 5. Test and build results from this audit

| Command                                                                                             | Result                                                                                                                                  |
| --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `nx run-many -t test -p api-gateway,organization-service,donation-service,backend-common,contracts` | `contracts` and `backend-common` passed. `api-gateway`, `donation-service` and `organization-service` failed (numbers in F-A, F-B, F-D) |
| `nx run-many -t typecheck lint` (27 projects)                                                       | 26 passed, `organization-service:typecheck` failed (F-C)                                                                                |
| `pytest` in `services/ai-intelligence-service`                                                      | 562 passed, 1 failed (F-G). A second run with `-x` stopped at a different failing test                                                  |
| Frontend unit tests, Playwright E2E, Lighthouse, Capacitor and Electron packaging                   | **Not run** in this audit                                                                                                               |
| PL-001 task 45 (full CI green)                                                                      | Not evidenced. No CI run was inspected                                                                                                  |

---

## 6. What is pending

### 6.1 PL-001 (35 open tasks)

- Task 45 Checkpoint, full CI green.
- Task 46 Reconcile frontend models and fixtures against the published PL-002 OpenAPI. 46.1 resolve every `TEMPORARY` model, 46.2 validate fixtures and record mismatches as PL-002 change requests. Unblocked now that PL-002 has code, but PL-002 A1 OpenAPI (task 30) is not done.
- Task 47 Documentation: 47.1 developer-setup frontend commands and mobile/desktop toolchain prerequisites, 47.2 `frontend.md` (a file exists, completeness unchecked), 47.3 remove "placeholder" wording from the three app READMEs, 47.4 ADR-0009 and ADR-0010 (files exist as Proposed, so 47.4 is probably done but unchecked).
- Task 48 Final checkpoint.
- Task 49 Amendment A1 CC-PL001-01: 49.1 write ADR-0011 (file does not exist), 49.2 Product Owner decision, 49.3 migration list, 49.4 guard test.
- Tasks 50 to 54: CUBA theme work (see blockers).
- Task 53.1 and 53.2 design-system doc and its coverage test are not blocked.
- Task 55 Checkpoint.

### 6.2 PL-002 (9 open tasks)

- 27.3 log-content tests (cursor and path parameters must not appear in logs).
- 28 Wire the Amendment A1 middleware order in `app.ts`.
- 29.1 negative security suite. 29.2 trusted-header spoof test over the whole registry. 29.3 verify dependency and security CI gate.
- 30 Extend `apps/api-gateway/openapi.yaml` (platformRoles in `/me`, 400, 413, 502 `UPSTREAM_INVALID_RESPONSE`).
- 31 Checkpoint.
- Plus fix F-A.
- Task 25.1 is checked but its schema depends on PL-011 change request CR-CON-1. Task 23.3 is checked but its 502 part awaits OD-13.

### 6.3 PL-003 and PL-004

- Re-run all suites against a running Compose stack and record output (F-D).
- PL-004 task 18 completion gate.
- Gateway change requests CR-ORG-1 to CR-ORG-3 and CR-004-B, -E, -F are recorded but not applied in PL-002.
- Review-report items: tests for FR-113, FR-120, SEC-011 (PL-003), FR-110, FR-111 (PL-004), hold on every incident (N-01).
- Reference catalogs are empty by design, so publication and verification submission fail closed with `POLICY_NOT_CONFIGURED` until decisions land (section 7).

### 6.4 PL-005

- Task 4.5 `HttpDonationServiceImageReferenceValidator`: placeholder only.
- Task 7.2 `JwksAuthVerifier`: the factory uses `InMemoryAuthVerifier` in every environment. **The AI service has no real token verification.** It must not be exposed beyond a trusted network until 7.2 is built.
- Review flagged ACC-12: the membership claim is read from a header, which conflicts with `security.md`.

### 6.5 PL-006 to PL-014 (622 tasks, none started)

| Spec   | Tasks | Purpose                                                           | Main pre-conditions                                                                            |
| ------ | ----- | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| PL-006 | 61    | Eligibility policy, deterministic scoring, marketplace projection | Weights and catalogs undecided (OD-01 to OD-04). F-04, F-05 projection changes                 |
| PL-007 | 72    | Reservation, partial unique index, deadlines, release             | ADR-0002 Accepted (done). Spec defects F-01, F-02, F-03                                        |
| PL-008 | 92    | Fulfillment modes, OTP, evidence, grants, receipt, completion     | Spec defects F-09, N-01, N-02, N-12, SO-04. FR-090 and FR-091 uncited                          |
| PL-009 | 52    | Templates, preferences, delivery                                  | Recipient model undecided (F-15)                                                               |
| PL-010 | 73    | Impact projections from verified events                           | Duplicate audit route with PL-011 (SO-02)                                                      |
| PL-011 | 67    | Admin, consolidated audit, incidents                              | Decision D9 (audit read-model host), 12 change requests to other specs                         |
| PL-012 | 81    | Outbox relay, inbox, DLQ, saga reliability                        | OD-19 (changes accepted PL-000 code). FR-030 to FR-038 uncited by any task                     |
| PL-013 | 60    | Security, release, deployment                                     | Task 7.3 needs PL-007 and PL-008. ADR-0001 DB validation, scan tool approval (OD-05)           |
| PL-014 | 64    | Mobile and desktop packaging                                      | Signing accounts and certificates (OD-11, OD-12, OD-18, OD-19). No acceptance criteria section |

Also from the 2026-11-30 review: no spec owns the donor, NGO, delivery, marketplace, reservation, fulfillment, notification and impact **screens** (N-09). Without that, the product has no end-user UI beyond the shell and auth.

---

## 7. Blocked items and what unblocks them

### 7.1 Blocked on Product Owner decisions

| Blocker                                                                                                                                                                                                                               | Blocks                                                                                                         | Needed                                                               |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| OD-F20 and OD-F21 (CUBA theme: adopt, reference, or keep Angular Material; licence terms)                                                                                                                                             | PL-001 tasks 49.2, 49.3, 52.3, 53.3, 54.x, 55                                                                  | Decision, after the inspection report exists                         |
| ADRs 0001, 0003 to 0010 still Proposed                                                                                                                                                                                                | Formal approval of every cross-service contract                                                                | Product Owner acceptance                                             |
| ADR-0001 database validation                                                                                                                                                                                                          | Choice between Supabase PostgreSQL and RDS. PL-013                                                             | Validate PostGIS, custom roles, Prisma pooling, Data API restriction |
| D9 audit read-model host                                                                                                                                                                                                              | PL-011 task 1.1, gateway audit routes                                                                          | Decision                                                             |
| PL-003 OD-01 verification evidence rules, OD-02, OD-03 invitation values, OD-05 suspension policy, OD-07 admin bootstrap, OD-12 signed-URL expiry, OD-14 retention                                                                    | Real verification, invitations, production admin bootstrap. Endpoints fail closed with `POLICY_NOT_CONFIGURED` | Values                                                               |
| PL-003 OD-09 and PL-004 OD-01 to OD-03 food category, unit, handling catalogs                                                                                                                                                         | Donation publication, NGO capability matching, PL-006                                                          | Catalogs                                                             |
| PL-004 OD-04, PL-003 OD-10 public coordinate precision                                                                                                                                                                                | Public location on listings                                                                                    | Method and precision                                                 |
| PL-004 OD-05 declaration policy text                                                                                                                                                                                                  | Donor confirmation at publication                                                                              | Text and version                                                     |
| PL-004 OD-06, OD-07 image policy and signed-URL TTL                                                                                                                                                                                   | Image upload and access                                                                                        | Limits and TTL                                                       |
| PL-004 OD-09, OD-10, OD-11 material edit approval, cancellation windows, expiry                                                                                                                                                       | Edits after reservation, cancellation                                                                          | Rules                                                                |
| PL-002 OD-6 rate-limit thresholds, OD-5 cache TTL, OD-11 suspended-org mode, OD-13 502 code, OD-16 scope catalog                                                                                                                      | Gateway final config                                                                                           | Values                                                               |
| PL-005 OD-08 JWKS library, OD-10 Image_Reference contract                                                                                                                                                                             | Task 7.2, task 4.5                                                                                             | Approval and Donation contract                                       |
| `business-rules.md` "Not decided yet" list: timeouts, reminders, cancellation windows, OTP format, retry values, evidence rules, categories, distance rules, matching weights, incident severity, retention, notification scope, SLOs | PL-006 to PL-011 policy values                                                                                 | Values. Do not invent                                                |

### 7.2 Blocked on missing external input

- CUBA theme ZIP is not in the workspace. Blocks PL-001 tasks 50.1, 50.2, 51.1 to 51.4, 52.1, 52.2.
- Brand assets (OD-F15) and reviewed Gujarati and Hindi translations (OD-F5). Placeholders only.
- Android, iOS and code-signing accounts and certificates (PL-014).

### 7.3 Blocked on upstream spec corrections

- PL-007 and PL-008: seven S1 integration defects F-01 to F-07 recorded in the 2026-11-30 review (no `COMPLETED` reservation status, `DonationReserved` lacks `validatedDonationVersion`, `ReservationRejected` emits nothing, version-space collision, availability event). The PL-007 and PL-008 event contracts must be frozen together.
- PL-012 must decide OD-19 before consumers are written, because it changes the accepted two-argument `Inbox.process`.
- PL-011 depends on change requests to other specs that are not applied.

### 7.4 Blocked on environment (this machine)

- Docker Desktop not running: no PostgreSQL 5432, RabbitMQ, Redis. Integration, concurrency, privacy, database role and messaging suites cannot run.
- Prisma client not generated for organization-service (and likely donation-service: its tests failed only on the database, so it appears generated).
- Node v26.13.1 vs pinned Node 24. Use `nvm` or equivalent. Moving to 26 needs a Product Owner decision.
- ESLint, Nx and Playwright browsers for E2E not verified here.

---

## 8. Risks

1. **Core loop absent.** No reservation, fulfillment, notification or impact code exists. Invariants 1 to 5 in `architecture.md` (single active reservation, completion on recipient receipt, verified impact only) have no implementation to test.
2. **Unverified privacy claims.** Mandatory privacy tests (NGO A cannot read NGO B's address, grants expire, `no-store`, and so on) are checked off for PL-003 and PL-004 but could not be re-run here.
3. **AI service authentication is a test double** in every environment (PL-005 7.2).
4. **Gateway verification routes mismatch** the organization service (F-A). Admin verification through the gateway fails today.
5. **Merge state.** Branch `pl-005` is a merge of `pl-003` and earlier work. `pl-004` has no branch or remote ref, and its work lives in HEAD only. `main` is still at "Initial commit". Nothing from PL-000 to PL-005 is on `main`.
6. **Spec validity.** The 2026-11-30 review reported `tasks.md` of PL-002 failing format validation (37 errors) at that time. Not re-validated.
7. **Environment dependence in CI.** Gateway tests spawn services and need generated Prisma clients and databases.

---

## 9. Recommended order

1. Start Docker, run the Prisma generate step, then re-run the backend suites. Record real output for PL-003, PL-004 and the PL-004 task 18 gate.
2. Fix F-A (registry drift) and the F-G flaky property tests. Commit or revert `tsconfig.base.json`.
3. Finish PL-002 tasks 27.3 to 31.
4. Get Product Owner decisions in this order: ADR acceptance batch, D9, catalogs and policy values for PL-003 and PL-004, OD-F20 and OD-F21 plus the CUBA ZIP.
5. Apply the spec corrections F-01 to F-09 to PL-007 and PL-008, then start PL-006, PL-007, PL-012 and PL-008.
6. Build PL-005 task 7.2 before exposing the AI service.
7. Assign an owner spec for the domain screens (N-09).
8. Merge finished work to `main` through reviewed PRs.

---

## 10. Limits of this audit

- Frontend tests, E2E, Lighthouse and Electron and Capacitor packaging were not run.
- Failure counts for organization-service (67) were sampled, not fully classified. The first failing cause seen is the unreachable database.
- No cloud, GitHub CI or Supabase state was inspected.
- Spec quality conclusions for PL-006 to PL-014 rely on the existing 2026-11-30 review, which I did not re-verify.
