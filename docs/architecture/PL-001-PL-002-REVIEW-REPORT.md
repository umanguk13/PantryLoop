# PL-001 / PL-002 Cross-Review Report

Stage 3 of 3. Specification review only. No application code was written, no package was installed, `package.json` and the lockfile are unchanged, and no cloud or Supabase resource was created.

**Status: PASS WITH CHANGES.** The two specs and the integration contract are now consistent with each other and with the repository, every requirement and acceptance criterion traces to a design element and a task, and all six spec files pass `validate_spec_format`. The status is not PASS because the package is not implementation-ready in full. Ten decisions need Product Owner approval (section 10), ADRs 0001 to 0010 are all still Proposed, PL-000 approval is not evidenced in the repository, and PL-003 does not exist, so the Organization Service snapshot shape rests on a stub. It is not BLOCKED because PL-001 can start immediately on contract fixtures, and PL-002 tasks 1 to 8 can start on the defaults stated in the specs without waiting for any open decision.

Date of review: 2026-11-26. Review tools: read-only repository inspection, a throwaway traceability script kept outside the repository (`%TEMP%\trace.mjs`), and `validate_spec_format`.

## 1. Repository and PL-000 baseline inspected

Verified by reading the repository, not the task checkboxes (details in `PL-001-PL-002-BASELINE-INSPECTION.md`):

- `package.json`: `packageManager` `pnpm@12.5.1`, `engines.node` `>=24 <25`, TypeScript `^5.9.3`, Nx `^24.0.6`. `.nvmrc` is `24`, `.python-version` is `3.13`. The dev machine runs Node v26.13.1, outside the `engines` range. A version manager is needed, as `tech.md` already says.
- `apps/api-gateway` is a skeleton: `/health`, `/ready`, `/metrics`, correlation ID, one hardcoded GET/HEAD proxy route to `organization-service`, no authentication, no CORS, no rate limit.
- `libs/backend/common` provides correlation, logger, redaction, `AppError`/`errorHandler` (codes in use: `VALIDATION_FAILED` with `details.issues[{path,message}]`, `UNAUTHENTICATED`, `FORBIDDEN`, `NOT_FOUND`, `PAYLOAD_TOO_LARGE`, `BAD_REQUEST`, `INTERNAL_ERROR`), health, metrics, shutdown, config, and the `ServiceIdentityVerifier` interface with an in-memory test double only.
- `tools/eslint/boundaries.mjs` still lets `scope:frontend` depend on `scope:shared`, which includes `libs/backend/common` and `libs/contracts`. PL-001 tightens this.
- `apps/frontend/{web,mobile,desktop}` hold only a no-op `project.json` and a README. The gateway `serve` target uses `PORT=3000`.
- `.env.example` already has `SUPABASE_*`, `SUPABASE_JWKS_URL`, `SERVICE_IDENTITY_*`, `INTERNAL_TOKEN_TTL_SECONDS`, `CORS_ALLOWED_ORIGINS` (empty).
- Angular compatibility re-checked against [angular.dev/reference/versions](https://angular.dev/reference/versions): Angular 22 needs TypeScript `>=6.0 <6.1` and Node `^22.22.3 || ^24.15.0 || ^26.0.0`. Angular 21 needs TypeScript `>=5.9.0 <6.0.0` and Node `^20.19.0 || ^22.12.0 || ^24.0.0`.

## 2. Architecture and decisions reused

- Locked baseline kept: Angular PWA, Capacitor, Electron in one Nx workspace, Node/Express gateway, pnpm 12.5.1, Node 24, Python 3.13, Supabase Auth, Redis, no Kubernetes. Nothing in `tech.md` was changed.
- PL-000 mechanisms reused rather than rebuilt: correlation ID middleware, redacting logger, error envelope, health and metrics routers, graceful shutdown, `assertIdentityMatches`, the Nx boundary fixture pattern, `x-correlation-id` pattern `^[A-Za-z0-9._-]{1,128}$`.
- ADR-0002 (disclosure routes go to Fulfillment, `no-store`), ADR-0003 (services re-validate tokens, service tokens, `/internal/v1` never routed), ADR-0004 (adapter ports) are honored. ADR-0008 to 0010 are new and Proposed.

## 3. PL-001 files

`.kiro/specs/pl-001-frontend-foundation/`: `requirements.md` (37 requirements, 257 acceptance criteria, 6 NFRs), `design.md` (11 correctness properties, library catalogue, cross-spec change requests), `tasks.md` (48 top-level tasks, 150 sub-tasks, 32 marked optional, 102 waves), `.config.kiro`.

## 4. PL-002 files

`.kiro/specs/pl-002-api-gateway-auth-authorization/`: `requirements.md` (41 functional requirements R1 to R41, N1 to N6, S1 to S6, A1 to A30), `design.md` (21 correctness properties), `tasks.md` (18 top-level tasks, 42 sub-tasks, 23 marked optional, 26 waves), `.config.kiro`.

## 5. Integration contract

`docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md`. This review added section 13.1 (credential delivery modes), section 17 (header and error-code catalogue), section 18 (pagination), section 19 (change log), the ten open decisions table, and corrected sections 1, 8, 12, 14 and 16.

## 6. ADRs created or updated and why

| ADR                                  | Action               | Why                                                                                                                                                                                                                                                                                    |
| ------------------------------------ | -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0008 Frontend session model          | Corrected (Proposed) | Added decisions 7 and 8: `X-Client-Platform` header, the rule that a cookie-presented refresh never returns the credential in a body, and the CSRF mechanism. Without decision 7 a script in the web app could ask for body delivery and read the credential the httpOnly cookie hides |
| 0009 State, i18n, PWA caching        | Unchanged            | Consistent with both specs                                                                                                                                                                                                                                                             |
| 0010 Electron and Capacitor baseline | Corrected (Proposed) | Electron main-process calls carry no `Origin` and use body mode; Capacitor needs an explicit `server.hostname` so the CORS allowlist is specific                                                                                                                                       |
| 0001 to 0007                         | Not edited           | One correction is reported in section 12                                                                                                                                                                                                                                               |

Nothing was marked Accepted.

## 7. Cross-spec consistency results

Contradictions found and fixed:

| #   | Contradiction                                                                                                                                                                                                                                                                                       | Resolution                                                                                                 |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| 1   | PL-001 requirements recommended Angular 22.3.x with a 21.2.x fallback, while the design recommended 21.2.x. 22.x would force TypeScript 6 on the backend                                                                                                                                            | Requirements table now says 21.2.x. 22.x is a separate decision                                            |
| 2   | PL-001 allowed `@supabase/*` in one named file. ADR-0008 and Requirement 4.7 say the Gateway proxies Supabase and the frontend holds no Supabase key. Task 18.2 itself says no import is needed                                                                                                     | `@supabase/*` forbidden everywhere in the frontend (Req 2.4, catalogue, tasks 4.5)                         |
| 3   | PL-001 assumed the Gateway proxies auth endpoints. PL-002 had no task that builds them                                                                                                                                                                                                              | PL-002 tasks 9.4 to 9.7 and requirements R35 to R39, R41 added                                             |
| 4   | PL-002 R12 said the endpoint "sets" the active organization, but the Gateway owns no data                                                                                                                                                                                                           | Endpoint made stateless: validates and returns the `/me` shape. The client carries the value in the header |
| 5   | `/me` shape differed: contract omitted `provider`, PL-002 included it. `activeOrganizationId` null handling undefined                                                                                                                                                                               | Contract and R11 aligned, null when unresolved                                                             |
| 6   | PL-001 Req 19.5 discarded `details` that is not a flat map. The repository's `errorHandler` emits `details.issues[{path,message}]`, so field errors (Req 11.3) would be lost                                                                                                                        | Req 19.5, design and task 19.1 keep `issues` for `VALIDATION_FAILED`                                       |
| 7   | PL-001 error mapping omitted `BAD_REQUEST` and `INTERNAL_ERROR`, which the repository emits                                                                                                                                                                                                         | Added to Req 19.3, design, Property 1                                                                      |
| 8   | PL-002 CORS did not expose `x-correlation-id` or `Retry-After`. Neither is CORS-safelisted, so Req 18.3 and 19.4 could not work cross-origin                                                                                                                                                        | R38, task 5.1                                                                                              |
| 9   | PL-001 Req 17.3 sent every `UNAUTHENTICATED` to login, including a wrong password at sign-in                                                                                                                                                                                                        | Exception for `/auth/session` added (Req 17.3, task 23.2)                                                  |
| 10  | PL-002 design said JWKS outage makes `/ready` fail even with a valid cached key                                                                                                                                                                                                                     | R27, Property 18, task 15.1                                                                                |
| 11  | PL-002 N6 cited "R7-equivalent" (R7 is the JWKS cache)                                                                                                                                                                                                                                              | Reference corrected                                                                                        |
| 12  | PL-001 Req 33.1 pointed to budget numbers in `design.md` that do not exist                                                                                                                                                                                                                          | Task 28.7 records them as proposals; no value invented                                                     |
| 13  | PL-001 task order errors: 25.3 used `SessionScope` built later; 18.4 used `core/api` built later; 10.4 cited tasks 24 and 27 (checkpoints); checkpoint 34 cited task 42 for Lighthouse; PL-002 tasks 5.1 and 6.1 edited `app.ts` in one wave; PL-001 tasks 44.3 to 44.5 edited `ci.yml` in one wave | Waves reordered, references fixed                                                                          |

Cross-spec change requests from the PL-001 design, as resolved:

| #   | Request                                  | Result                                                                                                                                                      |
| --- | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `Idempotency-Key`                        | Applied (R34, R38, contract 17)                                                                                                                             |
| 2   | `permissions` in `/me`                   | Reviewed, not applied. No permission catalog exists, route policies use roles only, and permission names would be invented values. Deferred as PL-002 OD-10 |
| 3   | Pagination                               | Applied as a proposal (contract 18): `limit`, `cursor`, `{ items, nextCursor }`                                                                             |
| 4   | CORS headers incl. `Accept-Language`     | Applied (R38). The Gateway forwards it and does not localize `message`                                                                                      |
| 5   | `X-Client-Platform`                      | Applied (R35 to R37, ADR-0008)                                                                                                                              |
| 6   | Electron and Capacitor origins           | Applied as proposals (contract 14, ADR-0010)                                                                                                                |
| 7   | No error code for frontend-only failures | Standing note, correct as is                                                                                                                                |

Duplicated responsibilities: none found. The contract section 16 ownership table has no capability with two owners. One near-duplicate was removed: PL-001 and PL-002 both described JWT claim handling, but PL-001 never decodes tokens for decisions (Req 15.6).

## 8. Traceability results

Method: a script (`%TEMP%\trace.mjs`) parsed requirements, design and tasks of both specs and listed orphans.

| Check                                          | PL-001 before      | PL-001 after | PL-002 before                                     | PL-002 after      |
| ---------------------------------------------- | ------------------ | ------------ | ------------------------------------------------- | ----------------- |
| Requirement or criterion not cited by any task | 62 of 256 criteria | 0 of 257     | 0 of 30 R                                         | 0 of 41 R         |
| Acceptance criteria (A) with a verifying task  | n/a                | n/a          | 0 of 20                                           | 30 of 30          |
| Requirement not in design traceability         | 0                  | 0            | R10 (R5 to R9, R12, R15, R16, R29 only as ranges) | 0 (explicit rows) |
| Design properties with a task                  | 11 of 11           | 11 of 11     | 20 of 20                                          | 21 of 21          |
| Leaf tasks missing from the wave graph         | 0                  | 0            | 0                                                 | 0                 |
| Waves contiguous, no duplicates                | yes                | yes          | yes                                               | yes               |

Gaps closed by new tasks:

- PL-001: 3.5 catalogue, README and API-surface test; 3.6 strict templates, template a11y lint, prettier ignores; 3.7 Vitest and fast-check setup; 4.5 import restrictions (split from 4.1); 6.3 location and contact type tests; 10.5 Telemetry_Port (Req 33.4, 33.5 had no task); 11.8 pseudo-locale test; 19.14 retry policy (split from 19.6); 21.4 fixture-to-OpenAPI validation; 25.7 switcher and offline banner (split from 25.2); 28.7 bundle budgets; 28.8 component gallery; 28.9 disclosure-in-URL/title test; 39.7 Electron Playwright smoke test (Req 32.3 had none); 40.8 Capacitor smoke script; 44.6 Linux package job; 44.7 Lighthouse; 44.8 secret-scan script (CI referenced it but nothing created it).
- PL-002: 3.2 and 3.3 shared user-token middleware; 8.3 context resolver (split from 8.1); 9.4 to 9.7 auth endpoints; 12.5 and 12.6 route table and per-route timeout (split from 12.1).

Oversize tasks split: PL-001 4.1, 19.6, 25.2; PL-002 3, 8.1, 12.1. Remaining large tasks that were left as they are: PL-001 37.4 (Electron SessionStrategy), 40.2 (generate two native projects), 44.2 (CI wiring); PL-002 16.1 (audit emitter and wiring). Each touches one concern, so they were not split further.

Limits of this check: the matrix is mechanical at the level of "criterion cited by a task". It does not judge whether a task is sufficient for a criterion. PL-001's design traceability is at requirement level, not criterion level.

Verification approach for critical acceptance criteria: every PL-002 acceptance criterion A1 to A30 maps to a named test task (table in `tasks.md`). PL-001 security criteria map to: Properties 4, 8 to 11 (redaction, no-store, IPC, navigation), fixture-based boundary tests (Req 2), `ngsw.json` configuration test (23.3), secret scan (4.6), Electron Playwright smoke (32.3), fuse inspection (32.4), Capacitor smoke (32.1), and the E2E suite (31). Caveat: the workflow marks test sub-tasks optional with `*`. `testing.md` makes privacy, lifecycle and reservation tests merge-blocking. The privacy-critical PL-001 tasks 28.9, 39.7 and 40.8 are not marked optional. Property tests such as PL-002 Property 21 are optional in the file but should be treated as required gates (see section 12).

## 9. Security review findings

Fixed in the specs:

1. **Platform-header downgrade of the cookie protection.** A client-declared platform value selects body or cookie delivery. A script in the web app could claim `electron` and read the refresh credential. Fixed: body delivery only for sign-in or a request that already carried the credential in its body (R36, ADR-0008 decision 7, Property 21).
2. **Signature-only JWT check accepts anon and service-role tokens.** Both are signed by the same Supabase project. Fixed: `sub` required and `role` must be `authenticated` (R32, Properties 1 and 2).
3. **Rate limiter failed open for everything**, including sign-in, when Redis is down. Fixed: in-memory fallback for the sensitive class (R40, Property 14).
4. **Sensitive class omitted AI and the disclosure routes**, which `security.md` says to rate-limit. Fixed (R21).
5. **No active-account check**, required by `security.md`. Fixed (R31). The source of the flag is OD-9.
6. **Services could not re-validate user tokens**, because the verifier lived in the gateway app. Fixed: shared in `libs/backend/common` with a middleware (R33, tasks 2.1, 2.2, 3.2).
7. **CSRF mechanism for the cookie flow was deferred** by ADR-0008. Fixed: exact `Origin` match, custom header forcing a preflight, `SameSite`, path-scoped cookie (R37).
8. **`jku`/`x5u`/`jwk` token header key references** now explicitly ignored (R5).
9. **Auth and `/me` responses** now carry `no-store` (R41).
10. **Issuer and audience** had no configuration variables in task 1. Added `SUPABASE_JWT_ISSUER` and `SUPABASE_JWT_AUDIENCE`.
11. **Stateful "set active organization"** could have implied server-side session data in a component that owns no data. Made stateless.
12. **Frontend Supabase SDK** removed from the permitted imports.

Risks recorded, not removable by a spec change:

- Access tokens cannot be revoked before expiry. Logout and account disablement take effect at the next refresh or snapshot lookup. The Supabase access-token lifetime must be confirmed short (a Supabase project setting, not set here).
- The Gateway sees sign-in passwords in transit because it proxies Supabase Auth. Mitigation: TLS, no body logging, redaction, sensitive limit.
- Cookie mode works only if the web app and the Gateway are same-site (PL-001 OD-F10). A different registrable domain breaks it.
- Two tabs can race on the single-use refresh cookie. Mitigation: cross-tab lock in PL-001 task 18.3.
- During a Redis outage the effective sensitive limit is multiplied by the instance count.
- If the Supabase project uses the legacy HS256 shared secret, anon and service-role JWTs verify unless the claim check from item 2 is applied. The check makes that safe. A migration to asymmetric keys remains advisable.
- Electron sign-in sends the password through IPC to the main process. The channel schema must not log payloads (already stated: only the channel name is logged).
- The CORS allowlist for Capacitor on Android is `https://<hostname>`. A generic `https://localhost` would be shared with any local server, hence the explicit hostname.
- PWA, Electron and Capacitor settings in ADR-0009 and ADR-0010 are verified by CI checks in the plan, but none of those checks has been run, because nothing is implemented.

## 10. Open decisions requiring Product Owner approval

Deduplicated. PL-001 `OD-F*`, PL-002 `OD-*` and contract `OD-*` overlap, and are merged here.

| #   | Decision                                                                                                                                                                                            | Options                                            | Recommendation                                                                                                                                                                          |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Session and storage model (OD-1 / ADR-0008)                                                                                                                                                         | A everywhere, B full BFF, C hybrid                 | C: native secure storage on Capacitor and Electron, httpOnly cookie on web, Gateway proxies auth                                                                                        |
| 2   | Gateway proxies sign-in, refresh, logout (OD-3)                                                                                                                                                     | Proxy, or frontend calls Supabase                  | Proxy. No silent exception to "gateway only"                                                                                                                                            |
| 3   | Angular version (OD-F1)                                                                                                                                                                             | 21.2.x, 22.3.x                                     | 21.2.x. 22.x only with its own TypeScript 6 upgrade decision                                                                                                                            |
| 4   | Web and Gateway share a registrable domain (OD-F10)                                                                                                                                                 | Same-site, or cross-site cookie                    | Same-site. Needs domain ownership confirmation                                                                                                                                          |
| 5   | Active-organization header name and rule (OD-2)                                                                                                                                                     | `X-Active-Organization-Id`, or implicit            | Explicit header                                                                                                                                                                         |
| 6   | Snapshot and `/me` shape for `PLATFORM_ADMIN` and disabled accounts (OD-9, OD-F19)                                                                                                                  | Decided by PL-003                                  | PL-003 decides. Stub tolerates both meanwhile                                                                                                                                           |
| 7   | `permissions` on `/me` (OD-10, OD-F16)                                                                                                                                                              | Add now, or defer                                  | Defer                                                                                                                                                                                   |
| 8   | Numeric values: JWT clock skew (OD-4), organization-context cache TTL (OD-5), rate-limit thresholds (OD-6), JWKS TTL                                                                                | Task level                                         | Conservative defaults at task time. Not invented in specs                                                                                                                               |
| 9   | Service-token keys (OD-7) and gateway audit emit (OD-8)                                                                                                                                             | Per service vs shared; local outbox or best effort | Per service keypair. Best-effort emit pending D9                                                                                                                                        |
| 10  | Frontend choices (OD-F3 component kit, F5 i18n, F6 API typing, F7 packager, F8 secure-storage plugin, F9 origins, F11 extra libraries, F12 Storybook, F13 budgets, F14 telemetry vendor, F15 brand) | See PL-001 requirements                            | Material + CDK, Transloco, types-only generation, electron-builder, plugin chosen in task 40.3, `app://pantryloop`, accept three added libraries, no Storybook, no vendor, placeholders |

Also still open from PL-000 and not decided here: approval of PL-000 itself, ADR-0001 Supabase PostgreSQL validation (it did not pass in full), D9 (audit read-model host), ADR-0002 and ADR-0003 acceptance.

## 11. Dependencies and recommended execution order

1. Product Owner approves PL-000 (approval is not evidenced in the repository) and the two specs, and decides items 1 to 4 and 10 in section 10 (or accepts the defaults).
2. **PL-001 tasks 1 to 17** (spike, boundaries, shared libraries, platform ports, i18n, Test_Kit, forms, UI) have no PL-002 dependency. **PL-002 tasks 1 to 8** (config, JWKS provider, authN, CORS, rate limit, organization client, context resolver, service-token signer) have no PL-001 dependency. The two tracks can run in parallel.
3. **PL-001 runs on contract fixtures before PL-002 completes.** The Test_Kit (task 13.2) holds fixtures for every auth endpoint, `/me`, and each error code, shaped from contract sections 1, 8, 13.1 and 17. PL-001 tasks 18 to 48 build and test against them, including E2E with a mocked Gateway. Each fixture task is flagged in the plan. The mismatches that matter are header casing, real CORS behavior and real cookie attributes. These only surface against a running Gateway, so PL-001 cannot claim end-to-end proof alone.
4. PL-002 tasks 9 to 18 (me routes, auth endpoints, authz, proxy, readiness, audit, OpenAPI) follow. The OpenAPI delta (task 18) is the publication point.
5. **PL-001 task 46** reconciles fixtures and `TEMPORARY` models against the published OpenAPI delta and records every difference as a PL-002 change request, not an edit.
6. **PL-003 dependency.** PL-002 builds against `StubOrganizationServiceClient` and a contract stub. PL-003 must implement the internal snapshot endpoint to the stub's contract (the stub is written as a contract fixture for that purpose), decide OD-9, and be the first spec to apply the pagination convention. Until PL-003 exists, `/api/v1/me` returns stub data in tests only, and no real user can complete sign-in plus context resolution end to end.
7. Later specs (PL-004 onward) mount the shared user-token middleware and add route policy entries.

## 12. Gaps, risks, assumptions

PL-000 documents: reported, not edited.

- ADR-0004 decision 4 says mobile and desktop projects "may import `libs/frontend` and `libs/contracts`". PL-001 deliberately narrows this (frontend never imports `libs/contracts`; the mobile wrapper imports nothing; the desktop wrapper imports only the `desktop-contract` entry point). Recommend amending ADR-0004 when it is accepted.
- `tools/eslint/boundaries.mjs` (implementation) and its comment still permit `scope:frontend` to depend on `scope:shared`. PL-001 task 4.1 changes it.
- The PL-000 review report states both that no task was executed and that a Supabase validation run was done (baseline inspection section 8). Not re-litigated here.

Gaps and assumptions:

- Assumption: Supabase uses asymmetric JWKS signing. The `AuthProvider` port allows an HS256 strategy if not. The claim check makes either safe.
- Assumption: the Supabase access-token lifetime is short. Not verifiable from the repository.
- Not verified by execution: nothing was built or run. No test, lint or typecheck result is claimed for any implementation. Only `validate_spec_format` and the read-only script were run.
- The pagination convention and the Capacitor and Electron origins are proposals until PL-003 and PL-001 task 1 confirm them.
- Property tests and most unit tests are optional (`*`) in the task files, following the workflow rule. `testing.md` CI gates mean the reservation, privacy and lifecycle tests must not be skipped at merge. The Product Owner should confirm that optional tasks marked with a Property number are required before merge.
- PL-001 has no task to run the manual accessibility checklist (Req 10.9). It is documented in `frontend.md` (task 47.2) and remains a manual gate.
- A new third-party dependency (a JOSE/JWT library) is implied by PL-002 task 2.2, plus the PL-001 Angular, Transloco, Material, Playwright, Capacitor and Electron packages. All of these changes need the Product Owner's review at install time.

## 13. Confirmation: no implementation code or cloud resources

`git status --short` at the end of the review:

```
 M docs/architecture/adr/README.md
?? .kiro/specs/pl-001-frontend-foundation/
?? .kiro/specs/pl-002-api-gateway-auth-authorization/
?? docs/architecture/PL-001-PL-002-BASELINE-INSPECTION.md
?? docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md
?? docs/architecture/PL-001-PL-002-REVIEW-REPORT.md
?? docs/architecture/adr/0008-frontend-session-model.md
?? docs/architecture/adr/0009-frontend-state-i18n-pwa-caching.md
?? docs/architecture/adr/0010-electron-capacitor-security-baseline.md
```

Only `docs/` and `.kiro/specs/` paths changed. `git diff --name-only` shows `docs/architecture/adr/README.md` as the only modified tracked file (the index rows for ADR-0008 to 0010, added in stage 1; stage 3 did not touch it). `package.json`, the lockfile, `apps/`, `libs/`, `tools/`, `infrastructure/`, `.env.example` and the PL-000 spec are unchanged. No install, build, test or deploy command was run. No Supabase or cloud call was made.

`validate_spec_format` result for all six spec files: "No format issues found."

## Addendum — 2026-11-28: CUBA Angular Theme input

The Product Owner supplied the CUBA Angular Theme (`D:\Project\angular.zip`) as an authoritative PL-001 input. The inspection is in [PL-001-CUBA-THEME-ASSESSMENT.md](PL-001-CUBA-THEME-ASSESSMENT.md).

**Revised PL-001 readiness: BLOCKED.**

- The ZIP has no licence file. Envato's Regular Licence, clause 8, forbids making the item available with source files, and the PantryLoop GitHub repository is public. No theme file may enter the repository until OD-T1 (licence and repository visibility) is decided.
- The theme uses Angular 19, Bootstrap 5 and ng-bootstrap 18. PL-001 proposes Angular 21.2.x and Angular Material (OD-F3). OD-T2 decides the component kit.
- The PL-001 spec documents were not rewritten. They will be updated with the reuse matrix, vendoring layout and new tasks once OD-T1 and OD-T2 are decided.

PL-002 is unaffected. The theme's mock login and `localStorage` guard are discarded, and the contract's auth model stands. Removing the theme's remote fonts and Google Maps script keeps the CSP and CORS origins in the contract unchanged.
