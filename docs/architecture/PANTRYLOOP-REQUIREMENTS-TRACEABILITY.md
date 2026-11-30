# PantryLoop Requirements Traceability and Gap Report

Status: documentation only. No spec, ADR or code was edited. Every statement about "planned verification" describes what a `tasks.md` says it will do. No task in PL-003 to PL-014 is checked, so there is no verification evidence for any of them, and none is claimed. The checkbox marks of PL-000 to PL-002 are copied from their spec files and were not re-run.

Companions: `PANTRYLOOP-END-TO-END-WORKFLOWS.md` (flows, exception paths, disagreements N-01 to N-13) and `PANTRYLOOP-SPECIFICATION-DEPENDENCY-MAP.md` (order, contracts, blockers).

## 1. Scope, method and limits

Existing documents checked first: `docs/architecture/` has no traceability or gap report. The PL-000 review report and the PL-001/PL-002 review report each contain a traceability section for their own specs, and the `tasks.md` files of PL-000, PL-001 and PL-002 contain requirement-to-task tables. Those tables are reused in section 3 rather than rebuilt. `docs/workflows/` does not exist.

Granularity delivered:

- Sections 3 and 4: every spec, at requirement-group level (PL-003 to PL-014 use the `####` group headings of each `requirements.md`, plus one row per cross-cutting block: NFR, SEC, PRV, DO, API, EVT). PL-000 to PL-002 are per requirement as in their own tables.
- Section 5: full granularity (one row per ID) for every security (`SEC-*`) and privacy (`PRV-*`) requirement of PL-003 to PL-014, and for every functional requirement in a group that carries a lifecycle, privacy, impact or AI-safety rule. The groups included per spec are named at the start of section 5.

How the columns were produced (script-assisted parse of the spec files, then reviewed):

| Column | Source and rule |
|---|---|
| Requirement IDs | `FR-nnn` lines under each `####` group of `requirements.md` |
| Design component | Chosen by judgement from the "Components and Interfaces" and "Data Models" headings of `design.md`. **No `design.md` cites an FR, SEC, PRV, API or EVT identifier** (checked by search: zero hits), so FR-level design coverage cannot be proven mechanically. The mapping is group-level and is an interpretation |
| Task IDs | Tasks whose `_Requirements:` or `**Validates:` line cites the ID, with "A to B" ranges expanded. A task that cites only an enclosing range counts for every ID in it |
| Planned verification | Subset of those tasks that are test-like: the title says test, verify, check or validator, or the task body has a `Tests:`, `Acceptance:` or `Verification:` line. Also tasks listed against an acceptance criterion in the spec's "Acceptance criteria traceability" table when that criterion cites the ID. This overcounts when an implementation task has a `Tests:` bullet, and undercounts when a test is described in prose without a citation |
| Kinds | Keyword classification of the verifying tasks' titles and `Tests:` text: unit, property, integration, contract, concurrency, privacy, lifecycle, e2e, database, messaging |
| `none` | No task cites the ID, or no test-like task does. This is a gap in the written plan, not proof that nothing will test it |

Task numbering is the spec's own (`1.2`, `7.4`). Task state is not repeated per row: all PL-003 to PL-014 tasks are unchecked.

Limits to keep in mind:

- A requirement cited only through an enclosing range, or covered by a task whose citation was written differently, appears as a gap here and needs a human check. The gap lists in section 6 are therefore "to confirm", ranked by risk.
- Acceptance criteria (`AC-*`) and open decisions (`OD-*`, `A-*` assumptions) are not rows in sections 4 and 5. AC mapping is used only as verification evidence for the IDs it cites. OD are in section 8.
- PL-001 and PL-002 are summarized from their own traceability tables including the Amendment A1 tables. PL-014 uses `FR-nnn` but no `API`, `EVT` or `DO` classes.

## 2. Specification inventory

| Spec | Area | FR | NFR | SEC | PRV | DO | API | EVT | AC | OD | Tasks (sub-tasks and parents) |
|---|---|---|---|---|---|---|---|---|---|---|---|
| PL-003 | Organization | 87 | 10 | 12 | 9 | 7 | 8 | 8 | 38 | 24 | 80 |
| PL-004 | Donation | 89 | 12 | 13 | 10 | 8 | 9 | 10 | 36 | 24 | 86 |
| PL-005 | AI intelligence | 46 | 10 | 9 | 5 | 5 | 7 | 0 | 15 | 12 | 59 |
| PL-006 | Matching | 41 | 11 | 8 | 4 | 5 | 6 | 6 | 20 | 15 | 61 |
| PL-007 | Reservation | 46 | 11 | 9 | 4 | 5 | 7 | 8 | 20 | 10 | 72 |
| PL-008 | Fulfillment | 74 | 11 | 9 | 4 | 5 | 5 | 7 | 32 | 16 | 92 |
| PL-009 | Notification | 34 | 10 | 8 | 5 | 5 | 6 | 0 | 20 | 11 | 52 |
| PL-010 | Impact | 33 | 6 | 5 | 3 | 5 | 7 | 6 | 16 | 11 | 73 |
| PL-011 | Admin and audit | 68 | 11 | 10 | 7 | 6 | 7 | 6 | 26 | 25 | 67 |
| PL-012 | Integration | 87 | 7 | 6 | 5 | 4 | 7 | 6 | 29 | 19 | 81 |
| PL-013 | Security and release | 54 | 6 | 7 | 3 | 3 | 2 | 1 | 35 | 12 | 60 |
| PL-014 | Packaging | 31 | 4 | 5 | 3 | 0 | 0 | 0 | 0 | 0 | 64 |

PL-000, PL-001 and PL-002 use their own numbering (R, N, A, numbered requirements, NFR, S) and are covered in section 3. PL-014 defines OD-11 to OD-20 in a table that the parse did not count above. Counts are of IDs found at the start of a requirement line, so a requirement written as prose without an ID is not counted.



## 3. PL-000, PL-001 and PL-002 (per requirement, from the specs' own tables)

These three specs predate the FR, SEC, PRV scheme. Their `tasks.md` files carry a "Requirement to tasks" table, and PL-001 and PL-002 add an Amendment A1 table. The rows below are those tables with the state of each task as recorded (`x` done, `~` partial, blank open). Requirement text is abridged from the spec. Verification for these specs is described inside each task (`Tests:` lines, property tests, the PL-001 review script that checks every acceptance criterion is cited). It is not repeated here.

Reading notes:

- PL-000 is complete as recorded. PL-001 is complete except tasks 46 to 48 (partial) and the Amendment A1 tasks 49 to 55 (PO-APPROVAL or BLOCKED on the CUBA archive and OD-F20).
- PL-002 has one task recorded done (task 1). Most of the rest are partial or open. Its Amendment A1 requirements R42 to R68 map to tasks 19 to 31, all open.
- Requirement text of PL-000 requirements "R1 to R16" and N, A rows is in its `requirements.md`.


### PL-000 foundation

Task checkboxes as recorded in tasks.md (counting parents and sub-tasks): done 24, partial 0, open 0. These marks come from the spec file. This traceability work did not re-verify them against the code.

| Requirement | Tasks (state: x done, ~ partial, blank open) |
|---|---|
| **Traceability** | |
| R1: .kiro/steering has the eight steering files, and .kiro is tracked by Git and no... | 2(x) |
| R2: Nx workspace matches the target tree in structure.md, with module boundaries en... | 1(x), 3(x), 4(x) |
| R3: Placeholder Nx projects web, mobile and desktop exist with a no-op build target... | 4(x) |
| R4: Skeletons for the gateway and seven Node services: Express, Dockerfile, /health... | 8(x), 12(x) |
| R5: The Python service is a registered Nx project (project.json run-commands target... | 13(x) |
| R6: libs/contracts holds the error envelope and event envelope JSON Schemas, a vali... | 5(x) |
| R7: libs/backend/common provides: config loader, JSON logger, correlation ID (HTTP... | 6(x), 7(x) |
| R8: OpenAPI skeleton per Node service and the gateway, linted in CI. Runtime respon... | 9(x) |
| R9: Docker Compose starts PostgreSQL+PostGIS, Redis and RabbitMQ with health checks... | 14(x), 15(x) |
| R10: Runtime role has DML on its own schema only and no DDL. Migration role has DDL... | 15(x), 17(x) |
| R11: Per-service Prisma baseline migration creates outbox, inbox and append-only aud... | 16(x) |
| R12: RabbitMQ definitions create a topic exchange, consumer queues and dead-letter q... | 11(x) |
| R13: .env.example lists every variable. .gitignore exists. A LICENSE placeholder exi... | 2(x), 19(x) |
| R14: CI runs format, lint, typecheck, tests, OpenAPI and event schema validation, mi... | 20(x) |
| R15: ADRs 0001 to 0007 exist in docs/architecture/adr. ADR-0001 to 0003 are written... | 22(x) |
| R16: Developer setup documentation and updated README. | 23(x) |
| A1 to A12 | A1:14, A2:8, A3:10, A4:4, A5:20, A6:17, A7:11, A8:9, A9:13, A10:2, A11:7, A12:4 |

### PL-001 frontend-foundation

Task checkboxes as recorded in tasks.md (counting parents and sub-tasks): done 188, partial 7, open 27. These marks come from the spec file. This traceability work did not re-verify them against the code.

| Requirement | Tasks (state: x done, ~ partial, blank open) |
|---|---|
| **Traceability** | |
| 1: Frontend project structure and ownership | 3.2(x), 3.5(x) |
| 2: Module boundary enforcement | 4.1(x), 4.2(x), 4.3(x), 4.5(x) |
| 3: Build, type-check, lint, format and test conventions | 1(x), 3.1(x), 3.2(x), 3.3(x), 3.6(x), 21.1(x) |
| 4: Configuration and environments | 8.1(x), 8.2(x), 18.2(x), 28.2(x), 28.3(x), 28.6(x), 44.2(x), 44.8(x) |
| 5: Angular and tooling baseline | 1(x), 3.2(x), 28.1(x) |
| 6: Application shell and routing | 22.1(x), 22.2(x), 23.1(x), 23.3(x), 25.1(x), 25.2(x), 25.4(x), 25.6(x), 28.4(x), 28.9(x) |
| 7: Layout, navigation and responsive behavior | 25.2(x), 25.3(x), 25.5(x), 25.7(x), 33.1(x), 40.4(x) |
| 8: Error handling, loading and empty states | 10.5(x), 16.1(x), 16.2(x), 28.5(x) |
| 9: Theming and design tokens | 15.1(x), 15.2(x), 15.3(x), 15.4(x) |
| 10: Accessibility baseline | 11.1(x), 14.3(x), 16.3(x), 25.2(x), 25.6(x), 30.1(x), 30.4(x), 42.3(x), 47.2(~) |
| 11: Form validation conventions | 8.1(x), 14.1(x), 14.2(x), 19.7(x) |
| 12: State management | 25.3(x), 26.1(x), 26.2(x), 26.3(x) |
| 13: Internationalization readiness | 11.1(x), 11.2(x), 11.3(x), 11.4(x), 11.5(x), 11.6(x), 11.7(x), 11.8(x) |
| 14: Library contracts and dependency hygiene | 3.4(x), 3.5(x), 4.2(x), 4.4(x), 6.1(x), 6.2(x), 7.1(x) |
| 15: Authentication adapter boundary | 18.1(x), 18.3(x), 18.4(x), 30.1(x), 30.2(x) |
| 16: Session and token handling | 18.1(x), 18.2(x), 18.3(x), 18.5(x), 19.13(x), 23.1(x), 30.3(x), 37.4(x), 37.5(x), 40.3(x) |
| 17: Route guards and 401 and 403 handling | 22.1(x), 23.1(x), 23.2(x), 23.3(x) |
| 18: Central API client | 7.1(x), 18.2(x), 19.5(x), 19.9(x), 19.10(x) |
| 19: Error normalization | 19.1(x), 19.2(x), 19.3(x), 19.4(x) |
| 20: Timeouts, cancellation, retries and idempotency | 7.1(x), 7.3(x), 19.6(x), 19.7(x), 19.8(x), 19.14(x) |
| 21: Pagination and typed API contracts | 4.1(x), 18.4(x), 19.1(x), 19.11(x), 19.12(x), 21.1(x), 21.2(x), 21.3(x) |
| 22: Progressive web app installability and update lifecycle | 31.1(x), 31.2(x), 44.7(x) |
| 23: Offline behavior and cache exclusion | 31.2(x), 32.1(x), 32.2(x), 32.3(x), 33.1(x), 33.2(x) |
| 24: Platform adapter ports | 10.1(x), 10.2(x), 10.3(x), 40.4(x) |
| 25: Capacitor integration | 40.1(x), 40.2(x), 40.5(x), 40.7(x), 40.8(x) |
| 26: Electron process security | 36.1(x), 36.2(x), 36.3(x), 36.4(x), 36.5(x), 37.1(x), 39.4(x), 39.7(x) |
| 27: Electron IPC and bridge | 35.1(x), 35.2(x), 37.1(x), 37.2(x), 37.3(x), 37.4(x), 37.5(x), 39.7(x) |
| 28: Electron packaging and update readiness | 39.1(x), 39.2(x), 39.3(x), 39.5(x), 44.6(x) |
| 29: Client-side privacy and disclosure handling | 6.1(x), 6.3(x), 7.1(x), 7.2(x), 10.5(x), 19.5(x), 19.9(x), 19.10(x), 25.2(x), 28.9(x) |
| 30: Unit, component and shared test tooling | 3.7(x), 13.1(x), 13.3(x), 21.4(x) |
| 31: End-to-end testing | 42.1(x), 42.2(x), 42.3(x), 42.4(x), 42.5(x), 44.3(x) |
| 32: Platform smoke and security tests | 10.4(x), 36.3(x), 37.2(x), 39.6(x), 39.7(x), 40.6(x), 40.8(x) |
| 33: Performance and monitoring readiness | 10.5(x), 28.7(x), 44.7(x) |
| 34: Continuous integration | 44.1(x), 44.2(x), 44.3(x), 44.4(x), 44.5(x) |
| 35: Storybook decision and component gallery | 28.4(x), 28.8(x), 47.2(~) |
| 36: Parallel development against PL-002 contracts | 13.2(x), 46.1(~), 46.2(~) |
| 37: Documentation and developer setup | 47.1(~), 47.2(~), 47.3(~), 47.4(~) |
| NFR-5 | 10.5(x) |
| NFR-1 | 28.7(x), 44.7(x) |
| NFR-2 | 1(x), 40.1(x), 39.1(x) |
| NFR-3 | 3.6(x), 4.5(x) |
| NFR-4 | 11.2(x) |
| NFR-6 | 42.5(x), 44.5(x) |
| **Amendment A1 traceability** | |
| 38: Change control for the UI foundation conflict | 49.1( ), 49.2( ), 49.3( ), 49.4( ), 52.3( ) |
| 39: CUBA source inspection | 50.1( ), 50.2( ), 51.1( ), 51.2( ), 51.3( ), 51.4( ) |
| 40: Reuse matrix and integration recommendation | 52.1( ), 52.2( ), 52.3( ) |
| 41: Design system documentation | 53.1( ), 53.2( ), 53.3( ) |
| 42: Conformance after a UI foundation change | 54.1( ), 54.2( ) |

### PL-002 api-gateway-auth-authorization

Task checkboxes as recorded in tasks.md (counting parents and sub-tasks): done 2, partial 47, open 57. These marks come from the spec file. This traceability work did not re-verify them against the code.

| Requirement | Tasks (state: x done, ~ partial, blank open) |
|---|---|
| **Traceability** | |
| R1: THE Gateway SHALL route every request under /api/v1/organizations, /api/v1/dona... | 12.5(~) |
| R2: THE Gateway SHALL reject any request whose path contains /internal (including p... | 12.1(~), 12.4(~) |
| R3: THE Gateway SHALL validate its own request bodies and query parameters (/api/v1... | 9.1(~), 9.5(~), 18(~) |
| R4: THE Gateway SHALL verify the signature, issuer, audience, expiry and signing al... | 1(x), 2.2(~), 2.3(~), 3.1(~) |
| R5: THE Gateway SHALL allow only a configured allowlist of JWT signing algorithms a... | 2.2(~), 2.3(~) |
| R6: WHEN the JWKS key referenced by a token's kid is not present in the Gateway's c... | 2.1(x), 2.4(~) |
| R7: THE Gateway SHALL cache JWKS keys for a configurable duration and SHALL serve v... | 2.1(x), 2.4(~) |
| R8: WHEN a presented access token is expired, THE Gateway SHALL reject the request... | 2.2(~), 2.3(~), 3.1(~), 18(~) |
| R9: WHEN a presented access token is malformed, has an invalid signature, a disallo... | 2.2(~), 2.3(~), 3.1(~) |
| R10: WHEN no Authorization header is present on a route whose policy requires authen... | 2.5(~), 3.1(~) |
| R11: THE Gateway SHALL expose GET /api/v1/me, which SHALL return the caller's userId... | 8.1(~), 8.3(~), 9.1(~), 9.2(~), 9.3(~) |
| R12: THE Gateway SHALL expose POST /api/v1/me/active-organization, which SHALL accep... | 8.2(~), 8.3(~), 9.1(~), 9.3(~) |
| R13: WHILE a request includes an active-organization context header, THE Gateway SHA... | 8.2(~), 8.3(~) |
| R14: THE Gateway SHALL enforce default-deny: a route with no declared route policy S... | 10.1(~), 10.2(~) |
| R15: THE Gateway SHALL enforce role-based access control for the seven platform role... | 10.1(~), 10.3(~) |
| R16: WHEN a request passes authentication but fails the declared role/permission pol... | 10.1(~), 10.3(~) |
| R17: WHEN a request references an organization that is suspended, THE Gateway SHALL... | 10.1(~), 10.4(~), 18(~) |
| R18: THE Gateway SHALL strip any client-supplied header that matches a trusted-conte... | 12.1(~), 12.2(~) |
| R19: THE Gateway SHALL sign and SHALL verify service-to-service tokens using the Ser... | 13.1(~), 13.2(~), 12.4(~) |
| R20: THE Gateway SHALL NOT route any /internal/v1 request originating from outside t... | 13.1(~), 13.3(~) |
| R21: THE Gateway SHALL apply Redis-backed rate limits to every route, with a stricte... | 6.1(~), 6.2(~) |
| R22: WHEN the configured rate limit for a route and caller is exceeded, THE Gateway... | 6.1(~), 6.2(~), 18(~) |
| R23: THE Gateway SHALL allow cross-origin requests only from an explicitly configure... | 1(x), 5.1(~), 5.2(~) |
| R24: THE Gateway SHALL apply a maximum request body size and SHALL reject a request... | 6.1(~), 6.3(~) |
| R25: THE Gateway SHALL apply a configurable per-route timeout to every downstream ca... | 1(x), 12.3(~), 12.6(~) |
| R26: WHEN a downstream service is unreachable or refuses the connection, THE Gateway... | 12.4(~), 12.5(~) |
| R27: THE Gateway SHALL extend its readiness endpoint to report JWKS reachability and... | 15.1(~), 15.2(~) |
| R28: THE Gateway SHALL emit an AuditEventRecorded event, carrying no private address... | 16.1(~), 16.3(~) |
| R29: THE Gateway SHALL NOT provide any administrator-impersonation capability; every... | 16.1(~), 16.4(~) |
| R30: THE Gateway SHALL NOT log, cache, or place in a URL any value from a response t... | 16.2(~), 16.3(~) |
| R31: IF the Organization Service snapshot reports the caller's account as not active... | 8.1(~), 8.3(~), 10.1(~), 10.3(~) |
| R32: THE Gateway SHALL accept an access token only when it carries a non-empty sub c... | 2.2(~), 2.3(~), 3.1(~) |
| R33: THE libs/backend/common library SHALL export the JWKS-backed AuthProvider and a... | 3.2(~), 3.3(~) |
| R34: THE Gateway SHALL forward the Idempotency-Key, Accept-Language and x-correlatio... | 12.1(~), 12.2(~) |
| R35: WHEN a request to an auth endpoint carries the X-Client-Platform header with th... | 1(x), 9.5(~), 9.6(~), 18(~) |
| R36: THE Gateway SHALL return a refresh credential in a response body only in body m... | 9.5(~), 9.6(~) |
| R37: WHEN the Gateway serves /api/v1/auth/refresh or /api/v1/auth/logout in cookie m... | 5.1(~), 5.2(~), 9.5(~), 9.6(~) |
| R38: THE Gateway CORS middleware SHALL allow the request headers Authorization, Cont... | 5.1(~), 5.2(~) |
| R39: THE Gateway SHALL expose POST /api/v1/auth/session, POST /api/v1/auth/refresh a... | 9.4(~), 9.5(~), 9.7(~), 18(~) |
| R40: IF Redis is unavailable, THEN THE Gateway SHALL enforce the sensitive limits th... | 6.1(~), 6.2(~) |
| R41: THE Gateway SHALL set Cache-Control: no-store on every response from /api/v1/au... | 9.1(~), 9.5(~), 9.7(~), 18(~) |
| N1: THE Gateway SHALL validate every inbound Supabase JWT independently, without tr... | 3.1(~) |
| N2: THE Gateway SHALL perform JWT verification using cached JWKS keys for the commo... | 2.1(x), 2.4(~) |
| N3: ALL log lines produced by Gateway authentication and authorization code SHALL b... | 16.1(~), 16.3(~) |
| N4: THE Gateway's TypeScript code SHALL compile under the workspace's existing stri... | 1(x), enforced, 7(~), 11(~), 14(~), 17) |
| N5: THE Gateway SHALL NOT provision any cloud resource as part of its implementatio... | every, checked |
| N6: THE Gateway's authorization checks SHALL re-derive role and membership data fro... | 8.1(~), 8.3(~) |
| S1: THE Gateway SHALL NOT expose the Supabase service-role key to any client, and S... | 9.4(~), 9.5(~) |
| S2: THE Gateway SHALL NOT forward an Authorization header or any identity-bearing h... | 3.1(~), 12.1(~) |
| S3: THE Gateway SHALL apply the existing redaction rules (libs/backend/common/src/r... | 16.1(~), 16.3(~) |
| S4: THE Gateway SHALL NOT bypass, shorten, or remove the Cache-Control: no-store he... | 16.2(~), 16.3(~) |
| S5: THE Gateway SHALL rate-limit authentication endpoints more strictly than genera... | 6.1(~), 9.5(~) |
| S6: THE Gateway's service-to-service signing keys SHALL be held outside source cont... | 13.1(~) |
| Criterion | Verified |
| A1: WHEN a request carries a valid, unexpired Supabase JWT signed with an allowed a... | 2.3(~), 3.1(~) |
| A2: WHEN a request carries an expired Supabase JWT, THE Gateway SHALL respond 401 w... | 2.3(~) |
| A3: WHEN a request carries a JWT with a wrong issuer, wrong audience, invalid signa... | 2.3(~) |
| A4: WHEN a request to a route with a declared policy carries no Authorization heade... | 2.5(~) |
| A5: WHEN the JWKS signing keys are rotated and the Gateway's cache still holds only... | 2.4(~) |
| A6: WHEN an authenticated request's caller role does not satisfy a route's declared... | 10.3(~) |
| A7: WHEN an authenticated request references an organization whose status is suspen... | 10.4(~) |
| A8: WHEN a request carries an active-organization header whose value is not among t... | 8.2(~) |
| A9: WHEN a route has no declared policy, THE Gateway SHALL NOT serve it as if it we... | 10.2(~) |
| A10: WHEN the same caller and route exceed the configured rate limit within the conf... | 6.2(~) |
| A11: WHEN a request's Origin header is not in the configured CORS allowlist, THE Gat... | 5.2(~) |
| A12: WHEN every log line produced during a request that carries a token, password, a... | 16.3(~) |
| A13: WHEN a request's x-correlation-id header is present and valid, THE Gateway SHAL... | 12.4(~) |
| A14: WHEN a configured downstream service does not respond within its configured tim... | 12.3(~) |
| A15: WHEN a configured downstream service refuses the connection or is unreachable,... | 12.4(~) |
| A16: WHEN a service-to-service call presents a service token whose audience does not... | 13.3(~) |
| A17: WHEN a service-to-service call presents a service token missing a required scop... | 13.3(~) |
| A18: WHEN a service-to-service call presents an expired service token, THE Gateway's... | 13.3(~) |
| A19: WHEN any request path contains /internal in any case or percent-encoded form, T... | 12.4(~) |
| A20: WHEN a response the Gateway forwards carries Cache-Control: no-store, THE Gatew... | 16.3(~) |
| A21: WHEN the Organization Service snapshot reports an inactive account for an other... | 10.3(~) |
| A22: WHEN a request carries a validly signed token whose role claim is not authentic... | 2.3(~) |
| A23: WHEN a request carries an Idempotency-Key and an Accept-Language value, THE Gat... | 12.2(~) |
| A24: WHEN POST /api/v1/auth/refresh is called with X-Client-Platform: electron and t... | 9.6(~) |
| A25: WHEN POST /api/v1/auth/refresh is called in cookie mode with a missing or non-a... | 9.6(~), 9.7(~) |
| A26: WHEN a preflight request comes from an allowlisted origin, THE Gateway SHALL an... | 5.2(~) |
| A27: WHEN Supabase Auth rejects a sign-in or refresh, THE Gateway SHALL respond 401... | 9.7(~) |
| A28: WHEN Redis is unavailable and the sensitive-class limit is exceeded, THE Gatewa... | 6.2(~) |
| A29: WHEN a response from /api/v1/auth/* or /api/v1/me is returned, THE Gateway SHAL... | 9.7(~) |
| A30: WHEN a downstream service mounts the libs/backend/common user-token middleware... | 3.3(~) |
| **Amendment A1 Traceability** | |
| R42: THE Gateway SHALL route application requests only under the base path /api/v1 a... | 20.2( ), 20.4( ), 28( ), 30( ) |
| R43: WHEN a request path contains a dot segment, a duplicate slash, a NUL byte, an e... | 20.2( ), 20.4( ), 28( ), 30( ) |
| R44: THE Gateway SHALL derive routing, access mode, active-organization mode, rate c... | 20.1( ), 20.3( ), 28( ) |
| R45: WHEN more than one registry entry matches a request, THE Gateway SHALL apply th... | 20.1( ), 20.3( ), 20.5( ), 28( ) |
| R46: THE Gateway SHALL evaluate each registry entry under exactly one access mode of... | 20.1( ), 21.2( ), 21.3( ), 21.4( ) |
| R47: WHEN the Organization Service snapshot contains platformRoles, THE Gateway SHAL... | 21.1( ), 21.2( ), 21.3( ), 21.4( ), 30( ) |
| R48: WHERE a registry entry declares the suspended-organization mode BLOCK_UNSAFE_ME... | 21.2( ), 21.3( ), 21.4( ) |
| R49: THE Gateway SHALL assign every registry entry exactly one rate class and SHALL... | 22.1( ) |
| R50: THE Gateway SHALL derive the client address used as the rate-limit key of an un... | 19( ), 22.1( ), 22.2( ) |
| R51: THE Gateway SHALL enforce the body-limit class of the matching registry entry b... | 19( ), 23.1( ), 23.4( ), 23.6( ), 30( ) |
| R52: THE Gateway SHALL apply the timeout class of the matching registry entry to the... | 19( ), 23.2( ) |
| R53: THE Gateway SHALL NOT retry a forwarded request automatically, because idempote... | 23.3( ), 23.5( ), 23.6( ) |
| R54: WHEN the Gateway returns a downstream response, THE Gateway SHALL pass through... | 23.3( ), 23.5( ), 23.6( ), 30( ) |
| R55: (proposal, OD-13) IF a downstream response has a status of 400 or above and its... | 23.3( ), 23.5( ), 23.6( ), 30( ) |
| R56: THE Gateway and libs/backend/common SHALL define the service token in a languag... | 24.1( ), 24.2( ), 24.4( ) |
| R57: THE Gateway SHALL send service tokens only for GET /internal/v1/users/{userId}/... | 24.3( ) |
| R58: THE libs/contracts library SHALL hold a catalog of service audiences and scopes... | 24.1( ) |
| R59: THE Gateway SHALL publish AuditEventRecorded to RabbitMQ on a best-effort basis... | 19( ), 25.1( ), 25.3( ) |
| R60: THE Gateway SHALL NOT store membership, organization, donation, reservation, fu... | 20.1( ), 29.1( ) |
| R61: THE Gateway SHALL refresh the JWKS cache at most once per configured minimum in... | 19( ), 26.1( ), 26.2( ), 26.3( ) |
| R62: IF a required secret or signing key is missing or unparsable at startup, THEN T... | 19( ), 27.1( ) |
| R63: THE Gateway SHALL record for each authorization decision the registry entry ide... | 27.2( ), 27.3( ) |
| R64: THE Gateway readiness check SHALL include organization-service reachability as... | 25.2( ), 25.3( ) |
| R65: THE Gateway test suite SHALL fail when a registry entry has no matching path in... | 20.5( ) |
| R66: THE Gateway test suite SHALL include the negative tests listed in the A1 accept... | 29.1( ), 29.2( ), 29.3( ) |
| R67: (proposal, OD-15) WHERE a registry entry belongs to a rate class marked sensiti... | 21.2( ) |
| R68: THE Gateway SHALL set X-Active-Organization-Id on a forwarded request to the va... | 21.1( ), 29.2( ) |
| Criterion | Verified |
| A31: WHEN a request path begins with /api/v2/, THE Gateway SHALL respond 404 with co... | 20.3( ), 20.4( ) |
| A32: WHEN a request path contains /../, //, %2e%2e, %2f, %5c or a NUL byte, THE Gate... | 20.4( ) |
| A33: WHEN a request for GET /api/v1/reservations/{id}/pickup-details is routed, THE... | 20.5( ) |
| A34: WHEN a caller who holds no membership and a valid account calls POST /api/v1/or... | 21.4( ) |
| A35: WHEN a caller holding only platformRoles containing PLATFORM_ADMIN calls GET /a... | 21.4( ) |
| A36: WHERE an entry declares BLOCK_UNSAFE_METHODS and the active organization is sus... | 21.4( ) |
| A37: WHEN a request to a body class with an override carries a multipart body of one... | 23.6( ) |
| A38: WHEN a downstream service responds 429 with Retry-After, THE Gateway SHALL retu... | 23.6( ) |
| A39: WHEN a downstream service fails on the first attempt, THE Gateway SHALL make no... | 23.6( ) |
| A40: WHEN a token signed with an HMAC algorithm using the public key text as secret,... | 26.3( ), 29.1( ) |
| A41: WHEN more tokens with unknown kid values than the refresh limit allows arrive w... | 26.3( ), 29.1( ) |
| A42: WHEN a request supplies every trusted-context header name with arbitrary values... | 29.2( ) |
| A43: WHEN a request carries a forged X-Forwarded-For list longer than the configured... | 22.2( ), 29.1( ) |
| A44: WHEN the RABBITMQ_URL broker is unreachable, THE Gateway SHALL still answer the... | 25.3( ) |
| A45: WHEN a downstream service returns a 500 response with a non-JSON body, THE Gate... | 23.6( ) |


## 4. PL-003 to PL-014 at requirement-group level

Each spec has one row per `####` group of functional requirements, followed by one row per cross-cutting block (NFR, SEC, PRV, DO, API, EVT). Task IDs are truncated to 14 entries per cell (`+n more` marks the rest). All tasks are unchecked. `none` marks a cell where nothing cites or tests the requirements (see section 1 for how to read it).


### PL-003 organization-membership-verification

Tasks parsed: 80 (parent/none 16, REQUIRED 37, OPTIONAL 9, PO-APPROVAL 12, BLOCKED 6). All unchecked.

| Req group | Requirement IDs | Design component (design.md) | Task IDs | Planned verification (test tasks) | Verification kinds |
|---|---|---|---|---|---|
| Registration | FR-001..007 | Domain status machines; Idempotency; Tenant isolation | 4.3, 7.1, 7.5, 7.6, 15.3 | 7.1, 7.5, 7.6, 15.3 | integration, unit, lifecycle, messaging, property |
| Profiles | FR-010..017 | Domain status machines; Tenant isolation | 3.1, 4.2, 7.2, 7.3, 7.5, 7.6 | 3.1, 7.2, 7.5, 7.6 | contract, unit, property |
| Locations | FR-020..027 | Tenant isolation; public and private location models (Data Models) | 1.1, 2.3, 2.8, 3.1, 7.4, 7.5 | 1.1, 2.8, 3.1, 7.4, 7.5, 10.5 | contract, unit, property |
| Service areas and capabilities | FR-030..037 | Domain status machines (capability versions); catalog port | 1.1, 2.4, 3.2, 8.1, 8.2, 8.3 | 1.1, 3.2, 8.3, 10.5 | unit, contract, database |
| Membership, invitations and roles | FR-040..056 | Domain status machines; Tenant isolation | 1.1, 2.1, 2.2, 2.5, 2.7, 3.1, 3.2, 3.4, 9.1, 9.2, 9.3, 9.4, 11.1, 11.4, +1 more | 1.1, 2.1, 2.2, 2.5, 2.7, 3.1, 3.2, 3.4, 6.3, 9.1, +8 more | database, unit, property, concurrency, contract, integration |
| Organization context | FR-060..068 | Organization context (Internal_API) | 2.4, 6.1, 7.2, 11.2, 13.1, 13.3 | 6.1, 6.3, 7.2, 11.2, 11.4, 13.1, 13.3 | unit, database |
| Verification | FR-070..090; FR-097 | Verification workflow sequence; Verification document access | 1.1, 2.1, 2.5, 2.6, 4.5, 10.1, 10.2, 10.3, 10.4, 10.5, 10.6, 11.1, 11.4, 15.3 | 1.1, 2.1, 2.5, 2.6, 10.1, 10.2, 10.3, 10.4, 10.5, 10.6, +3 more | unit, property, lifecycle, messaging |
| Account status and platform roles | FR-100..102 | Domain status machines; Tenant isolation | 11.2, 11.4 | 6.3, 11.2, 11.4, 13.3 | database, unit |
| Audit | FR-110..113 | Error handling building blocks; audit writer (Data Models) | 3.1, 4.3, 6.1, 11.3, 11.4 | 3.1, 6.1, 6.3, 11.4, 15.1 | contract, unit, privacy |
| Disclosure to the owner-side internal endpoint | FR-120 | Organization context (Internal_API): private-location read | 13.2 | **none** | - |
| NFR block | NFR-001..010 | Architecture; Testing Strategy | 1.1, 1.2, 1.3, 2.1, 2.5, 4.1, 4.3, 4.7, 10.3, 15.1, 15.3, 15.4 | 1.1, 1.2, 1.3, 2.1, 2.5, 4.7, 10.3, 15.1, 15.3, 15.4 | unit, concurrency, privacy, database, integration, messaging, lifecycle |
| SEC block | SEC-001..012 | Tenant isolation; Idempotency; Verification document access | 1.1, 1.2, 2.4, 3.3, 3.4, 4.2, 4.5, 4.6, 4.7, 6.1, 6.2, 6.3, 7.3, 9.1, +9 more | 1.1, 1.2, 3.3, 3.4, 4.6, 4.7, 6.1, 6.2, 6.3, 7.4, +13 more | unit, contract, integration, messaging, privacy, property, concurrency, database |
| PRV block | PRV-001..009 | Tenant isolation; Data Models (private tables) | 4.4, 4.5, 7.2, 7.3, 7.4, 7.6, 9.2, 10.1, 13.2, 15.1 | 4.4, 6.3, 7.2, 7.4, 7.5, 7.6, 9.2, 9.3, 10.1, 10.5, +3 more | property, privacy, unit, concurrency, contract |
| DO block | DO-001..007 | Data Models (schema organization) | 3.1, 3.2, 3.3, 4.1, 4.5, 15.5 | 3.1, 3.2, 3.3, 15.5 | contract, database, unit |
| API block | API-001..008 | Organization context (Internal_API); Error handling building blocks | 1.2, 1.3, 7.1, 14.1, 14.2, 14.3, 14.4 | 1.2, 1.3, 7.1, 14.1, 14.3, 14.4 | unit, contract, integration, concurrency |
| EVT block | EVT-001..008 | Data Models (event schemas, outbox writer) | 4.1, 4.3, 4.4, 4.7, 11.5, 14.3, 15.2, 15.3 | 4.4, 4.7, 10.2, 10.5, 11.5, 14.3, 15.1, 15.2, 15.3 | integration, messaging, property, unit, contract, privacy, lifecycle |

### PL-004 donation-management

Tasks parsed: 86 (parent/none 18, REQUIRED 44, OPTIONAL 12, PO-APPROVAL 6, BLOCKED 6). All unchecked.

| Req group | Requirement IDs | Design component (design.md) | Task IDs | Planned verification (test tasks) | Verification kinds |
|---|---|---|---|---|---|
| Creation and drafts | FR-001..009 | Domain status and hold model; Organization context client | 4.3, 7.1, 7.5, 7.6, 17.3 | 6.3, 7.1, 7.5, 7.6, 17.3 | integration, unit, property, lifecycle, messaging |
| Editing | FR-010..017 | Edit lock and publication completeness; Domain status and hold model | 2.2, 2.7, 7.2, 7.5, 7.6 | 2.2, 2.7, 4.8, 7.2, 7.5, 7.6, 8.2, 11.2 | unit, property, integration, messaging |
| Field rules | FR-020..031 | Domain status and hold model (declarations, provenance) | 1.1, 2.3, 2.8, 7.2, 7.3, 7.5, 7.6 | 1.1, 1.3, 2.3, 2.8, 7.2, 7.3, 7.5, 7.6 | unit, property |
| Pickup location | FR-040..048 | Pickup location split | 1.1, 2.4, 2.9, 3.1, 8.1, 8.2, 8.3 | 1.1, 1.3, 2.9, 3.1, 8.1, 8.2, 8.3 | contract, unit, property |
| Images | FR-050..058 | Image pipeline | 1.1, 4.5, 11.1, 11.2, 11.3 | 1.1, 1.3, 11.1, 11.2, 11.3 | unit, property |
| Publication, pause, resume, cancel | FR-060..071 | Domain status and hold model; Edit lock and publication completeness | 1.1, 2.1, 2.2, 2.6, 2.7, 9.1, 9.2, 9.3, 9.4 | 1.1, 1.3, 2.1, 2.2, 2.6, 2.7, 7.5, 9.1, 9.2, 9.3, +1 more | unit, lifecycle, property |
| Reservation interplay | FR-080..089 | Reservation saga decision (consumer of DonationReserved); Domain status and hold model | 2.1, 2.10, 2.5, 2.6, 3.1, 3.2, 12.1, 12.2, 12.3, 12.4, 17.3 | 2.1, 2.10, 2.5, 2.6, 3.1, 3.2, 12.1, 12.2, 12.3, 12.4, +1 more | lifecycle, property, unit, contract, database, messaging |
| Internal contracts | FR-090..094 | Reservation saga decision; Pickup location split (private read) | 2.1, 15.1, 15.2, 15.3, 15.4, 15.5 | 2.1, 15.1, 15.2, 15.4, 15.5 | unit, property |
| Public reads and history | FR-100..106 | Data Models (public view, history) | 2.4, 4.2, 4.6, 6.1, 7.4, 14.1, 14.3, 14.4 | 4.8, 6.1, 6.3, 7.4, 14.1, 14.3, 14.4 | unit, property, integration, messaging |
| Authorization and audit | FR-110..113; FR-120..123 | Organization context client; audit writer | 3.1, 4.3, 4.6, 6.1, 14.2, 14.3 | 3.1, 6.1, 7.5, 8.2, 11.2, 14.3 | unit, contract |
| NFR block | NFR-001..012 | Architecture; Testing Strategy | 1.1, 1.2, 1.3, 2.1, 2.2, 2.3, 2.5, 2.6, 4.1, 4.3, 4.8, 17.1, 17.3, 17.4, +1 more | 1.1, 1.2, 1.3, 2.1, 2.2, 2.3, 2.5, 2.6, 4.8, 7.5, +5 more | unit, lifecycle, concurrency, privacy, database, integration, messaging |
| SEC block | SEC-001..013 | Organization context client; Pickup location split; Image pipeline | 1.2, 3.3, 3.4, 4.2, 4.5, 4.6, 4.7, 4.8, 6.1, 6.2, 6.3, 14.4, 15.1, 15.4, +2 more | 1.2, 3.3, 3.4, 4.7, 4.8, 6.1, 6.2, 6.3, 14.3, 14.4, +4 more | unit, contract, property, integration, messaging, privacy, database, concurrency |
| PRV block | PRV-001..010 | Pickup location split; Image pipeline | 4.4, 4.5, 7.2, 9.1, 11.1, 15.3, 17.1 | 4.4, 7.2, 7.5, 9.1, 9.3, 11.1, 14.3, 16.3, 17.1 | privacy, unit, lifecycle, contract |
| DO block | DO-001..008 | Data Models (schema donation) | 3.1, 3.2, 3.3, 4.1, 4.5 | 3.1, 3.2, 3.3, 17.6 | contract, database, unit |
| API block | API-001..009 | Error handling building blocks; Data Models | 1.2, 1.3, 7.1, 16.1, 16.2, 16.3, 16.4 | 1.2, 1.3, 7.1, 16.1, 16.3 | unit, integration, concurrency, contract |
| EVT block | EVT-001..010 | Data Models (event schemas, outbox writer); Reservation saga decision | 4.1, 4.3, 4.4, 4.8, 12.1, 16.3, 17.2, 17.3 | 4.4, 4.8, 12.1, 12.3, 16.3, 17.1, 17.2, 17.3 | integration, messaging, contract, privacy, unit, lifecycle |

### PL-005 ai-intelligence

Tasks parsed: 59 (parent/none 15, REQUIRED 31, OPTIONAL 8, PO-APPROVAL 2, BLOCKED 3). All unchecked.

| Req group | Requirement IDs | Design component (design.md) | Task IDs | Planned verification (test tasks) | Verification kinds |
|---|---|---|---|---|---|
| Analysis operations and advisory boundary | FR-001..008 | Provider abstraction (extended); Provider chain; response schemas | 2.1, 2.2, 2.3, 3.1, 10.1, 10.3 | 2.2, 2.3, 10.2, 10.3, 14.2 | integration, unit, property, contract |
| Confidence and uncertainty | FR-010..013 | Provider abstraction (extended); response schemas | 2.1, 2.3, 3.1, 10.3 | 2.3, 3.5, 10.2, 10.3 | property, contract, unit, integration |
| Provider abstraction, timeout, retry and fallback | FR-020..026 | Provider chain (new) | 3.2, 3.3, 3.4, 3.5, 10.3 | 3.3, 3.4, 10.3 | unit, property, integration |
| Model and usage metadata | FR-030..033 | AiAnalysisRecord | 2.1, 3.1, 3.4, 8.5 | 3.4, 8.5 | property |
| Authorized image retrieval | FR-040..044 | Image reference validation (new) | 4.1, 4.2, 4.3, 4.4, 10.3, 11.4 | 4.2, 4.3, 4.4, 10.3, 11.4, 13.2 | unit, property, integration, privacy |
| Quotas | FR-050..053 | Quota gate (new) | 1.2, 3.5, 5.1, 5.2, 5.3, 10.3 | 1.2, 3.5, 5.2, 5.3, 10.3 | concurrency, unit, property, integration |
| Prompt-injection protection | FR-060..063 | Injection guard (new) | 5.4, 5.5, 5.6 | 5.5, 5.6 | unit, property |
| AI analysis records | FR-070..075 | AiAnalysisRecord | 8.3, 8.4, 8.5, 10.1, 10.3, 11.1, 11.2, 11.3, 11.4 | 8.4, 8.5, 10.3, 11.1, 11.2, 11.3, 11.4 | integration, messaging, property, unit |
| Manual fallback | FR-080..082 | Provider chain (new); Error Handling | 10.1, 13.3 | 13.3 | unit |
| Internal contract expected of the Donation service (consume... | FR-090 | Image reference validation (new) | 4.1, 4.3, 4.4, 4.5 | 4.3, 4.4, 4.5 | unit, property |
| NFR block | NFR-001..010 | Architecture; Testing Strategy | 1.1, 1.2, 11.2, 13.1, 13.2 | 1.1, 1.2, 11.2, 13.1, 13.2 | unit, privacy, database |
| SEC block | SEC-001..009 | Authentication and authorization; Injection guard | 7.1, 7.2, 7.3, 8.1, 8.2, 8.3, 8.4, 8.5, 10.2, 10.3, 10.4, 11.2, 11.3, 14.3 | 4.3, 4.4, 7.1, 7.2, 7.3, 8.1, 8.2, 8.4, 8.5, 10.2, +4 more | unit, database, integration, messaging, property, contract |
| PRV block | PRV-001..005 | AiAnalysisRecord; Authentication and authorization | 11.4, 13.2 | 11.4, 13.2 | property, privacy |
| DO block | DO-001..005 | AiAnalysisRecord (schema ai) | 8.1 | 8.1 | contract, database |
| API block | API-001..007 | Error Handling; OpenAPI (Data Models) | 1.3, 8.3, 8.5, 10.2, 10.3, 14.1, 14.2, 14.3 | 1.3, 8.4, 8.5, 10.2, 10.3, 14.2 | unit, concurrency, contract, property, integration, messaging |

### PL-006 marketplace-matching

Tasks parsed: 61 (parent/none 13, REQUIRED 36, OPTIONAL 8, BLOCKED 3, PO-APPROVAL 1). All unchecked.

| Req group | Requirement IDs | Design component (design.md) | Task IDs | Planned verification (test tasks) | Verification kinds |
|---|---|---|---|---|---|
| Marketplace discovery and projections | FR-001..008 | Projection merge (version-guarded, pure) | 2.4, 2.8, 3.1, 4.2, 4.4, 4.5, 7.1, 7.2, 7.4, 7.5, 8.1, 8.2, 8.3, 8.4, +1 more | 2.8, 3.1, 4.4, 4.5, 7.4, 7.5, 8.4 | contract, property, integration, messaging, unit |
| Marketplace search and filtering | FR-010..018 | Marketplace query (projection-sourced); PostGIS geo query | 3.2, 3.4, 4.2, 6.2, 10.1, 10.5, 10.6 | 3.2, 3.4, 6.2, 6.3, 10.1, 10.5, 10.6 | unit, contract, database, integration, property |
| Eligibility evaluation | FR-020..026 | Domain layer: eligibility and scoring (pure); Internal eligibility endpoint | 1.2, 2.2, 2.5, 2.6, 10.4, 10.5 | 2.5, 2.6, 2.7, 10.4, 10.5 | unit, property |
| Scoring | FR-030..035 | Domain layer: eligibility and scoring (pure) | 2.3, 2.5, 2.7, 10.5 | 2.5, 2.6, 2.7, 10.4, 10.5 | property, unit |
| Recommendations | FR-040..043 | Marketplace query (projection-sourced) | 10.2, 10.5, 10.6 | 10.2, 10.5, 10.6 | unit, property |
| Policy configuration and versioning | FR-050..056 | Policy version | 1.1, 2.1, 2.5, 2.9, 3.1, 3.2, 3.4, 4.3, 10.3, 10.4, 10.5, 10.6 | 1.1, 2.5, 2.9, 3.1, 3.2, 3.4, 10.3, 10.4, 10.5, 10.6 | contract, database, unit, integration, property |
| NFR block | NFR-001..011 | Architecture; Testing Strategy | 1.1, 1.3, 1.4, 2.5, 4.1, 12.1, 12.3 | 1.1, 1.3, 1.4, 2.5, 12.1 | unit, privacy |
| SEC block | SEC-001..008 | Internal eligibility endpoint; Marketplace query | 1.3, 3.3, 3.4, 6.1, 6.2, 6.3, 10.4, 12.1, 12.4 | 1.3, 3.4, 6.1, 6.2, 6.3, 10.4, 12.1, 12.4 | unit, privacy, integration, database |
| PRV block | PRV-001..004 | Projection merge (public fields only); Marketplace query | 4.4, 4.5, 12.1, 12.2 | 4.4, 4.5, 12.1, 12.2 | privacy, property, messaging, integration |
| DO block | DO-001..005 | Data Models (schema matching) | 3.1, 3.2, 3.3, 4.1, 12.4 | 3.1, 3.2, 12.4 | contract, database, unit |
| API block | API-001..006 | Error handling building blocks | 1.3, 11.1, 11.2, 11.3, 11.4 | 1.3, 11.1, 11.3 | unit, contract |
| EVT block | EVT-001..006 | Projection merge; Data Models (consumer registry) | 4.1, 4.4, 7.1, 7.2, 7.3, 7.4, 11.3 | 4.4, 7.4, 11.3 | contract, messaging, integration, unit |

### PL-007 reservation-management

Tasks parsed: 72 (parent/none 17, REQUIRED 37, OPTIONAL 13, BLOCKED 4, PO-APPROVAL 1). All unchecked.

| Req group | Requirement IDs | Design component (design.md) | Task IDs | Planned verification (test tasks) | Verification kinds |
|---|---|---|---|---|---|
| Reservation creation | FR-001..013 | Synchronous dependency ports; Reserve orchestration; Idempotency | 2.2, 2.3, 2.6, 3.1, 3.2, 3.4, 4.3, 4.5, 7.1, 7.3, 7.4, 7.5 | 2.6, 3.1, 3.2, 3.4, 7.1, 7.3, 7.4, 7.5 | integration, unit, property, contract, database, concurrency, lifecycle, messaging |
| Reserve saga and compensation | FR-020..023 | Reserve saga sequence; Reserve saga compensation (consumed path) | 4.6, 4.8, 4.9, 7.2 | 4.8, 4.9, 7.2 | lifecycle, integration, messaging, property |
| Acceptance and donor approval | FR-030..035 | Acceptance and donor approval | 2.1, 2.4, 2.5, 9.1, 9.2, 9.3, 9.4 | 2.4, 2.5, 9.1, 9.2, 9.3, 9.4 | lifecycle, unit, property |
| Cancellation and release | FR-040..045 | Cancellation, expiry and no-show | 2.1, 2.4, 2.5, 4.2, 4.7, 10.1, 10.2, 10.3 | 2.4, 2.5, 4.7, 10.1, 10.2, 10.3 | lifecycle, unit, property, concurrency, database, contract |
| Expiry | FR-050..053 | Cancellation, expiry and no-show | 1.1, 2.1, 2.4, 2.5, 11.1, 11.2, 11.3 | 1.1, 2.4, 2.5, 11.1, 11.2, 11.3, 12.3 | lifecycle, unit, property, integration, database |
| No-show | FR-060..065 | Cancellation, expiry and no-show | 1.1, 2.1, 2.2, 2.4, 2.5, 12.1, 12.2, 12.3, 12.4 | 1.1, 2.4, 2.5, 11.1, 12.1, 12.2, 12.3, 12.4 | lifecycle, unit, property |
| Status, history and reads | FR-070..074 | Domain layer: status machines; Tenant and role resolution | 6.2, 6.5, 14.1, 14.2, 14.4, 14.5 | 6.5, 14.1, 14.4, 14.5 | property, unit |
| Consumed projection events | FR-080, FR-081 | Reserve saga compensation (consumed path) | 4.6, 4.9 | 4.9 | property, messaging |
| NFR block | NFR-001..011 | Architecture; Testing Strategy | 1.1, 1.2, 1.3, 2.1, 2.4, 4.1, 4.3, 4.8, 15.1, 15.3 | 1.1, 1.2, 1.3, 2.4, 4.8, 15.1, 15.3 | lifecycle, unit, concurrency, contract, privacy, property, integration, messaging |
| SEC block | SEC-001..009 | Tenant and role resolution; Synchronous dependency ports | 2.3, 3.3, 3.4, 4.2, 4.5, 4.7, 6.1, 6.2, 6.3, 6.4, 6.5, 14.3, 14.4 | 3.4, 4.7, 6.1, 6.3, 6.4, 6.5, 14.1, 14.4 | unit, contract, property, integration, database |
| PRV block | PRV-001..004 | Acceptance and donor approval (consent record) | 9.2, 9.4, 14.2, 15.1, 15.3 | 9.2, 9.4, 15.1, 15.3 | contract, privacy, property, unit |
| DO block | DO-001..005 | Data Models (schema reservation) | 3.1, 3.2, 3.3, 4.1 | 3.1, 3.2 | contract, database |
| API block | API-001..007 | Error handling building blocks; Idempotency | 1.2, 1.3, 7.1, 14.3, 15.2, 16.1 | 1.2, 1.3, 7.1, 15.2 | contract, integration, unit, concurrency |
| EVT block | EVT-001..008 | Data Models (event schemas, outbox writer) | 4.1, 4.3, 4.4, 4.6, 4.8, 4.9, 15.1, 15.2, 15.3 | 4.4, 4.8, 4.9, 7.1, 15.1, 15.2, 15.3 | integration, messaging, property, contract, unit, privacy |

### PL-008 fulfillment-delivery

Tasks parsed: 92 (parent/none 23, REQUIRED 50, OPTIONAL 15, BLOCKED 3, PO-APPROVAL 1). All unchecked.

| Req group | Requirement IDs | Design component (design.md) | Task IDs | Planned verification (test tasks) | Verification kinds |
|---|---|---|---|---|---|
| Creation and consumed events | FR-001..009 | Reservation-accepted and consumed-event handling | 2.1, 2.6, 2.7, 3.2, 4.5, 4.6, 4.9, 7.1, 7.2, 7.3, 7.4 | 2.6, 2.7, 4.9, 7.1, 7.2, 7.3, 7.4, 18.3 | property, messaging, integration, unit, concurrency, lifecycle, privacy, database |
| NGO self-collection | FR-010..013 | Domain layer: fulfillment status machine; Assignment and disclosure sequence | 2.1, 2.6, 2.7, 4.5, 9.1 | 2.6, 2.7, 9.1 | lifecycle, unit, property, privacy, integration |
| Delivery task and assignment | FR-020..028 | Delivery task, assignment and the single-current-assignment rule | 2.1, 2.6, 2.7, 3.2, 4.5, 10.1, 10.2, 10.3, 10.4, 10.5, 10.6 | 2.6, 2.7, 10.2, 10.4, 10.5, 10.6 | integration, unit, concurrency, property, lifecycle, privacy, database |
| Consent | FR-030..032 | Assignment and disclosure sequence (consent records) | 9.2, 9.3, 18.4 | 9.3, 18.4 | property, database, privacy |
| OTP | FR-040..045 | Custody, reconciliation and completion (OTP) | 1.1, 2.3, 2.6, 2.7, 4.7, 12.1, 12.2, 12.3 | 1.1, 2.6, 2.7, 12.1, 12.2, 12.3 | lifecycle, unit, property, privacy, integration |
| Pickup, handover, partner pickup, drop-off and receipt | FR-050..057 | Custody, reconciliation and completion | 2.1, 2.2, 2.5, 2.6, 2.7, 4.3, 13.1, 13.2, 13.3, 14.1, 14.4 | 2.6, 2.7, 13.1, 13.2, 13.3, 14.1, 14.3, 14.4, 16.3 | lifecycle, unit, property, privacy, integration, concurrency |
| Reconciliation | FR-058, FR-059 | Custody, reconciliation and completion | 2.2, 2.6, 2.7, 3.4, 13.1, 13.2, 13.3, 14.1, 16.3, 16.4 | 2.6, 2.7, 3.4, 13.1, 13.2, 13.3, 14.1, 16.3, 16.4 | lifecycle, unit, property, privacy, integration |
| Completion | FR-060..063 | Custody, reconciliation and completion | 2.1, 2.6, 2.7, 3.2, 14.1, 14.2, 14.3, 14.4 | 2.6, 2.7, 14.1, 14.3, 14.4, 16.1 | integration, unit, property, lifecycle, privacy, concurrency |
| Evidence | FR-070..073 | Evidence | 1.1, 4.10, 4.8, 17.1, 17.2 | 1.1, 4.10, 17.1, 17.2 | property, integration, unit |
| Incidents, failed pickup, failed delivery | FR-080..086 | Incidents and hold | 2.1, 2.6, 2.7, 10.3, 16.1, 16.2, 16.4, 20.4 | 2.6, 2.7, 16.1, 16.4, 20.4 | integration, unit, lifecycle, property, privacy |
| Location access grants and disclosure | FR-090..102 | Assignment and disclosure sequence | 1.1, 2.4, 2.6, 2.7, 4.5, 6.2, 18.1, 18.2, 18.3, 18.4 | 1.1, 2.6, 2.7, 7.3, 10.4, 14.1, 16.1, 18.1, 18.2, 18.3, +2 more | unit, lifecycle, property, privacy, integration, database |
| Reads, tracking and history | FR-110..114 | Domain layer: fulfillment status machine (tracking view) | 6.2, 6.4, 20.1, 20.2, 20.3, 20.4 | 6.4, 20.1, 20.2, 20.4 | property, integration, unit |
| NFR block | NFR-001..011 | Architecture; Testing Strategy | 1.1, 1.2, 1.3, 4.1, 4.3, 6.1, 12.3, 21.1, 21.3, 22.1 | 1.1, 1.2, 1.3, 6.1, 12.3, 21.1, 21.3 | concurrency, unit, property, privacy, contract |
| SEC block | SEC-001..009 | Assignment and disclosure sequence; Evidence | 2.5, 3.3, 4.2, 4.7, 4.8, 6.1, 6.2, 6.3, 18.2 | 3.3, 6.1, 6.3, 18.2 | unit, integration, contract, database |
| PRV block | PRV-001..004 | Assignment and disclosure sequence; Evidence | 21.1, 21.3 | 1.2, 12.1, 17.1, 18.1, 21.1, 21.3 | contract, privacy, property, concurrency, unit, integration |
| DO block | DO-001..005 | Data Models (schema fulfillment) | 3.1, 4.2 | **none** | - |
| API block | API-001..005 | Error handling building blocks | 1.2, 1.3, 21.2, 22.1 | 1.2, 1.3, 21.2 | contract, concurrency, unit |
| EVT block | EVT-001..007 | Reservation-accepted and consumed-event handling; Data Models | 4.4, 4.6, 4.9, 21.1, 21.2, 21.3 | 4.4, 4.9, 21.1, 21.2, 21.3 | contract, property, messaging, privacy |

### PL-009 notification-activity

Tasks parsed: 52 (parent/none 12, REQUIRED 26, OPTIONAL 7, BLOCKED 5, PO-APPROVAL 2). All unchecked.

| Req group | Requirement IDs | Design component (design.md) | Task IDs | Planned verification (test tasks) | Verification kinds |
|---|---|---|---|---|---|
| Event consumption and notification creation | FR-001..009 | Event consumption and recipient resolution | 2.1, 2.5, 2.6, 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 11.3 | 2.1, 2.5, 2.6, 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 11.3 | unit, property, concurrency, integration, messaging, database |
| Templates and rendering | FR-020..024 | Domain layer: recipient resolution and rendering | 1.1, 2.3, 2.4, 2.5, 2.7, 3.1, 7.1, 7.5, 9.8 | 1.1, 2.3, 2.4, 2.5, 2.7, 3.1, 7.1, 7.5, 9.8, 11.1 | property, contract, unit, privacy |
| Activity feed, read state and history | FR-030..036 | Public API shapes (illustrative) | 4.2, 9.1, 9.2, 9.3, 9.4, 9.5 | 9.1, 9.2, 9.3, 9.4, 9.5 | unit, property, concurrency |
| Preferences | FR-040..045 | Preferences | 1.1, 2.2, 3.1, 4.3, 9.6, 9.7 | 1.1, 3.1, 6.2, 9.6, 9.7 | contract, unit, integration |
| Delivery attempts, retry and dead-letter | FR-050..054 | Channel extension port | 3.1, 4.3, 4.5, 7.1, 7.2, 7.5, 7.6 | 3.1, 4.3, 4.5, 7.1, 7.5, 7.6 | contract, integration, unit, property, concurrency, messaging |
| Audit | FR-060, FR-061 | Error handling building blocks; audit writer | 4.4, 9.6, 9.8, 11.2 | 9.6, 9.8, 11.2 | unit, integration |
| NFR block | NFR-001..010 | Architecture; Testing Strategy | 1.1, 2.5, 4.1, 9.3, 9.4, 9.5 | 1.1, 2.5, 9.3, 9.4, 9.5 | unit, property, concurrency |
| SEC block | SEC-001..008 | Event consumption and recipient resolution; Preferences | 3.3, 4.2, 4.5, 6.1, 6.2, 9.1, 9.2, 11.2 | 3.3, 4.5, 6.1, 6.2, 9.1, 9.2, 11.2 | unit, property, integration, database |
| PRV block | PRV-001..005 | Domain layer: recipient resolution and rendering (private-data guard) | 2.4, 2.7, 2.8, 7.4, 11.1 | 2.3, 2.4, 2.7, 2.8, 11.1 | property, privacy |
| DO block | DO-001..005 | Data Models (schema notification) | 3.1, 3.2, 4.1 | 3.1, 3.2 | contract, database |
| API block | API-001..006 | Public API shapes (illustrative) | 1.2, 10.1, 10.2, 11.3 | 1.2, 10.2 | contract, concurrency, unit |

### PL-010 impact-dashboards

Tasks parsed: 73 (parent/none 17, REQUIRED 31, OPTIONAL 22, BLOCKED 3). All unchecked.

| Req group | Requirement IDs | Design component (design.md) | Task IDs | Planned verification (test tasks) | Verification kinds |
|---|---|---|---|---|---|
| Event consumption and projection integrity | FR-001..013 | Idempotent event consumption; Domain layer: funnel state machine | 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 2.9, 4.3, 4.4, 5.1, 5.2, 5.6, +3 more | 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 2.9, 5.1, 5.2, +4 more | messaging, property, lifecycle, unit |
| Dashboards | FR-020..025 | Dashboard and report use cases | 2.10, 2.13, 4.2, 7.2, 10.1, 10.2, 11.1 | 2.10, 2.13, 4.2, 7.1, 7.2, 7.3, 7.4, 10.1, 10.2, 11.1, +1 more | integration, messaging, property, database, contract, unit, privacy |
| Reporting and filters | FR-030..035 | Dashboard and report use cases | 2.10, 2.11, 2.12, 2.13, 4.2, 4.4, 7.2, 8.1, 8.2, 11.1 | 2.10, 2.11, 2.12, 2.13, 4.2, 7.2, 8.1, 8.2, 11.1 | unit, property, integration, messaging, database |
| Estimates | FR-040..042 | Dashboard and report use cases (estimate assumptions) | 2.14, 2.15, 4.3 | 2.14, 2.15 | unit, property |
| Role scoping and access | FR-050..052 | Role scoping | 7.1, 7.2, 7.3, 7.4, 10.2, 11.2 | 7.1, 7.2, 7.3, 7.4, 10.1, 10.2, 11.2, 13.2 | database, property, contract, integration, unit, privacy |
| Audit | FR-060, FR-061 | Idempotent event consumption (audit signal); superseded by PL-011 per DUP-03 | 2.7, 5.5, 10.2, 13.1, 13.2, 13.3 | 2.7, 5.5, 7.1, 7.3, 7.4, 10.2, 13.2, 13.3 | property, unit, privacy, database, integration |
| NFR block | NFR-001..006 | Architecture; Testing Strategy | 1.1, 1.2, 1.3, 4.5, 14.1, 14.2, 16.2 | 1.1, 1.2, 1.3, 4.5, 14.1, 14.2, 16.2 | concurrency, unit, contract, privacy, property, integration, e2e |
| SEC block | SEC-001..005 | Role scoping | 1.2, 4.1, 7.1, 7.4, 13.2, 15.4 | 1.2, 4.1, 7.1, 7.4, 13.2, 15.4 | database, integration, unit, contract, messaging, concurrency, privacy |
| PRV block | PRV-001..003 | Role scoping; Dashboard and report use cases | 14.1, 14.2 | 14.1, 14.2 | contract, privacy, property |
| DO block | DO-001..005 | Data Models (schema impact) | 4.1, 4.2 | 4.1, 4.2 | contract, database, messaging, integration |
| API block | API-001..007 | Dashboard and report use cases | 10.3, 11.2, 11.3, 13.2, 15.1, 15.3, 16.1 | 10.3, 11.2, 11.3, 13.2, 15.1, 15.2, 15.3 | contract, privacy, unit |
| EVT block | EVT-001..006 | Idempotent event consumption | 5.1, 5.2, 5.3, 5.4, 5.5, 5.7, 5.9, 13.1, 15.2, 16.1 | 5.1, 5.2, 5.3, 5.4, 5.5, 5.9, 15.1, 15.2, 15.3 | messaging, property, integration, contract, unit |

### PL-011 admin-audit-incidents

Tasks parsed: 67 (parent/none 15, PO-APPROVAL 2, REQUIRED 31, OPTIONAL 9, BLOCKED 10). All unchecked.

| Req group | Requirement IDs | Design component (design.md) | Task IDs | Planned verification (test tasks) | Verification kinds |
|---|---|---|---|---|---|
| Admin access and identity | FR-001..008 | Authorization of read routes | 2.1, 6.4, 7.1, 7.2, 7.3 | 2.1, 6.4, 7.1, 7.2, 14.3 | unit, property |
| Organization verification and status orchestration | FR-010..016 | Owner registry and action flow (frontend) | 2.2, 12.1 | 2.2, 12.1 | unit, messaging |
| User and membership administration | FR-020..024 | Owner registry and action flow (frontend) | 2.2, 12.2 | 2.2, 12.2 | messaging, unit |
| Monitoring of donations, reservations and fulfillments | FR-030..035 | Case projection | 12.3 | 14.1 | - |
| Incidents and disputes | FR-040..048 | Case projection; Owner registry and action flow | 3.1, 3.4, 3.5, 6.1, 6.3, 9.1, 9.3, 9.4, 9.5, 10.2, 12.4 | 3.4, 3.5, 6.3, 9.1, 9.3, 12.4, 14.3 | contract, unit, property, messaging |
| Consolidated audit read model and search | FR-050..059 | Audit ingestion and search; Consumer registry and inbox; Backfill | 3.3, 3.4, 3.6, 4.3, 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 10.1, 10.5, 10.6, 12.5 | 3.4, 3.6, 4.2, 4.3, 6.1, 6.2, 6.3, 6.5, 6.6, 10.1, +5 more | database, contract, privacy, unit, messaging, property |
| Moderation | FR-060..065 | Owner registry and action flow (frontend) | 2.2, 2.3 | 2.2, 2.3, 12.1 | messaging, unit, property |
| Operational dashboard | FR-070..076 | Dashboard summary | 10.3, 10.4, 12.7 | 10.3, 10.4 | property |
| Policy registry | FR-080..084 | Owner registry and action flow (frontend) | 12.8 | 12.8 | - |
| Access restrictions | FR-090..094 | Restriction projection | 3.2, 3.4, 3.5, 4.3, 6.1, 9.1, 9.2, 9.3, 10.2, 12.7 | 3.4, 3.5, 4.3, 9.1, 9.3, 10.2 | unit, property, database, contract |
| NFR block | NFR-001..011 | Architecture; Testing Strategy | 1.1, 2.1, 2.4, 3.1, 3.2, 3.3, 3.4, 6.1, 6.3, 10.6 | 1.1, 2.1, 2.4, 3.4, 6.3, 10.5, 10.6, 14.1 | unit, messaging, property |
| SEC block | SEC-001..010 | Authorization of read routes; Adapters | 2.4, 4.2, 6.4, 7.1, 10.1, 11.1, 14.5 | 2.4, 4.2, 6.4, 7.1, 11.1, 14.1, 14.3, 14.5 | unit, contract, database |
| PRV block | PRV-001..007 | Audit ingestion and search (private-data guard) | 6.2, 6.6, 14.1 | 6.2, 6.6, 14.1 | contract, privacy, unit, property |
| DO block | DO-001..006 | Data Models (derived tables only) | 4.1 | **none** | - |
| API block | API-001..007 | Authorization of read routes; Error handling building blocks | 11.1, 11.2, 11.3, 14.4 | 11.2, 11.3, 14.4 | contract |
| EVT block | EVT-001..006 | Consumer registry and inbox; Adapters | 6.2, 6.3, 6.4, 9.1, 9.6, 14.2, 14.4 | 6.1, 6.2, 6.3, 6.5, 9.1, 11.2, 14.2, 14.4 | contract, messaging, property, privacy, unit |

### PL-012 cross-service-integration-reliability

Tasks parsed: 81 (parent/none 18, REQUIRED 39, OPTIONAL 16, PO-APPROVAL 2, BLOCKED 6). All unchecked.

| Req group | Requirement IDs | Design component (design.md) | Task IDs | Planned verification (test tasks) | Verification kinds |
|---|---|---|---|---|---|
| Event catalog and contracts | FR-001..014 | The Integration_Catalog; Catalog content | 1.1, 1.2, 1.3, 1.4, 1.5, 13.2, 13.3, 13.4, 13.5 | 1.3, 1.4, 1.5, 13.1, 13.4, 13.5 | unit, property, contract |
| Topology | FR-020..027 | Topology generation | 1.4, 1.5, 2.1, 2.2, 2.3, 2.4, 2.5 | 1.4, 1.5, 2.1, 2.2, 2.3, 2.4, 2.5 | property, unit |
| Outbox and relay | FR-030..038 | Shared library changes (F-07, F-26); Outbox row additions | **none** | 3.2, 3.3, 3.6, 3.8 | property, messaging, integration |
| Inbox and consumer runtime | FR-040..049 | Shared library changes (F-07, F-26) | 3.2, 3.3, 3.5, 3.6, 3.7, 3.8, 4.1, 4.2, 8.5 | 3.2, 3.3, 3.5, 3.6, 3.7, 3.8, 4.1, 4.2, 8.5 | unit, property, messaging, integration, lifecycle |
| Ordering and disorder tolerance | FR-050..056 | Ordering categories (FR-056) | 6.1, 6.2, 6.3, 6.4 | 6.1, 6.2, 6.3, 6.4 | unit, property |
| Internal API contracts | FR-060..066 | Internal API register and timeouts; libs/backend/integration | 1.3, 7.1, 7.2, 7.3, 7.4 | 7.1, 7.2, 7.3 | property, unit |
| Sagas and compensation | FR-070..080 | Reserve, Cancel, Expire and Complete sagas | 8.1, 8.2, 8.3, 8.4, 8.5, 8.6, 8.7, 8.8 | 8.1, 8.2, 8.3, 8.4, 8.5, 8.6, 16.2 | property, lifecycle, unit, messaging |
| Lifecycle | FR-085..087 | The donation-to-verified-receipt lifecycle | 8.1, 8.4, 8.8 | 8.1, 8.4, 8.5, 8.6, 16.2 | property, lifecycle, messaging, unit |
| Recovery and reconciliation | FR-090..095 | Reconciliation jobs | 10.1, 10.2, 10.3, 10.4, 10.5, 10.6 | 10.1, 10.2, 10.3, 10.4, 10.5, 10.6 | property, messaging, unit, integration |
| Health and observability | FR-100..105 | Modified libs/backend/common components | 11.1, 11.2, 11.3, 11.4, 11.5 | 11.1, 11.2, 11.3, 11.5 | messaging, property, unit |
| Tests | FR-110..115 | Testing Strategy | 16.1, 16.2, 17.1, 17.2, 17.3 | 16.1, 16.2, 16.3, 17.1, 17.2, 17.3 | concurrency, property, lifecycle, e2e |
| NFR block | NFR-001..007 | Architecture; Testing Strategy | 3.4 | **none** | - |
| SEC block | SEC-001..006 | Internal API register and timeouts; DLQ replay tool | 10.3, 10.5, 14.2 | 10.5, 14.2, 14.3, 14.4 | contract, property, messaging, unit |
| PRV block | PRV-001..005 | Catalog content (private-data contract gate) | 13.4 | 13.4, 13.5 | contract |
| DO block | DO-001..004 | Data Models (catalog delta, outbox additions) | **none** | **none** | - |
| API block | API-001..007 | Internal API register and timeouts; OpenAPI consistency rules | 14.1, 14.2, 14.3, 14.4, 14.5 | 14.2, 14.3, 14.4 | contract, property |
| EVT block | EVT-001..006 | The Integration_Catalog; Catalog content | 1.2, 13.2 | **none** | - |

### PL-013 security-release-deployment

Tasks parsed: 60 (parent/none 16, REQUIRED 37, OPTIONAL 4, BLOCKED 2, PO-APPROVAL 1). All unchecked.

| Req group | Requirement IDs | Design component (design.md) | Task IDs | Planned verification (test tasks) | Verification kinds |
|---|---|---|---|---|---|
| Threat model | FR-001..005 | Threat_Model documents | 1.1 | 1.1 | unit |
| Verification tasks mapped to security.md | FR-010..015 | Database security verification; Release-readiness aggregation | 6.1, 6.2, 6.3, 6.4, 14.6 | 3.3, 6.1, 6.2, 6.3, 6.4, 14.6 | concurrency, unit, property, privacy |
| Verification tasks mapped to testing.md privacy tests | FR-020..024 | Database security verification; Release-readiness aggregation | 7.1, 7.2, 7.3 | 7.1, 7.2, 7.3 | contract, privacy |
| Dependency, container and secret scanning | FR-030..035 | Extended secret-pattern scanner; Container_Scan CI job (new) | 1.2, 3.1, 3.2, 3.4, 3.5, 9.1, 9.3 | 3.1, 3.4, 3.5, 9.3 | integration, unit, property |
| Database security verification | FR-040..044 | Database security verification (parameterized, extends existing suite) | 5.1, 5.2, 5.3 | 5.1, 5.2 | contract, unit |
| Backup and restore | FR-050..053 | Backup and restore procedure | 12.1, 12.2 | 12.1, 12.2 | unit |
| Disaster recovery | FR-060..062 | Backup and restore procedure | 12.3 | 12.3 | unit |
| Observability | FR-070..074 | Alert catalog (Architecture) | 13.1, 13.2, 13.3, 13.4 | 13.1, 13.2, 13.3, 13.4 | unit, messaging |
| Deployment automation | FR-080..085 | Hackathon demo deployment script | 10.1, 10.2, 15.1, 15.2, 15.3 | 10.1, 10.2, 15.1, 15.2, 15.3 | unit |
| Release readiness and rollback | FR-090..094 | Release-readiness aggregation (pure core) | 14.1, 14.2, 14.3, 14.4, 14.5, 15.4 | 14.2, 14.3, 14.4, 15.4 | property, unit |
| Production configuration validation | FR-100..103 | Production configuration validator (pure core) | 2.1, 2.2, 2.3, 2.4 | 2.3, 2.4 | unit, property |
| NFR block | NFR-001..006 | Architecture; Testing Strategy | 2.2 | **none** | - |
| SEC block | SEC-001..007 | Production configuration validator; Container image hardening review | 1.1, 2.1, 3.1, 3.3, 3.5, 5.4, 6.3, 9.3, 10.1, 10.2, 12.3 | 1.1, 3.1, 3.5, 6.3, 9.3, 10.1, 12.3 | property, integration, unit |
| PRV block | PRV-001..003 | Extended secret-pattern scanner; Database security verification | 12.1 | 12.1 | unit |
| DO block | DO-001..003 | Architecture (documentation ownership) | 10.2 | **none** | - |
| API block | API-001, API-002 | Architecture | 2.2 | **none** | - |
| EVT block | EVT-001 | Architecture | **none** | **none** | - |

### PL-014 mobile-desktop-packaging

Tasks parsed: 64 (parent/none 64). All unchecked.

| Req group | Requirement IDs | Design component (design.md) | Task IDs | Planned verification (test tasks) | Verification kinds |
|---|---|---|---|---|---|
| Capacitor Icon_Set and Splash_Asset_Set | FR-001..005 | Icon and splash generation | 1.1, 1.2, 1.3, 1.4, 1.5 | 1.1, 1.2, 1.3, 1.4, 1.5 | unit, property |
| Native permissions | FR-010..013 | Permission_Set justification and parity check | 2.1, 2.2, 2.3, 2.4 | 2.1, 2.2, 2.3, 2.4 | property, unit |
| Camera, location, secure storage, push readiness and networ... | FR-020..025 | Permission_Set justification and parity check | 3.1, 3.2, 3.3, 3.4, 3.5, 13.1, 13.2, 13.3 | 3.1, 3.2, 3.3, 3.4, 3.5, 13.1, 13.2, 13.3 | unit, property |
| Build, signing and release packaging | FR-030..037 | Release profile (fail-closed production parameters); Unsigned/signed labelling; Signing material cleanup; Checksum recording | 5.1, 5.2, 6.1, 6.2, 6.3, 7.1, 7.2, 7.3, 7.4, 7.5, 8.1, 8.2, 8.3, 8.4, +5 more | 5.1, 5.2, 6.1, 6.2, 6.3, 7.1, 7.2, 7.3, 7.4, 7.5, +9 more | unit, property, messaging |
| Update channel readiness | FR-040, FR-041 | Update channel threading (inert field only) | 3.1, 3.2, 10.3, 10.4, 10.5 | 10.3, 10.4, 10.5 | property |
| Platform testing | FR-050..055 | Icon and splash generation; Permission_Set justification and parity check | 1.2, 1.5, 2.2, 2.3, 2.4, 11.1, 11.2, 14.1, 14.2, 14.3, 14.4 | 1.2, 1.5, 2.2, 2.3, 2.4, 6.2, 11.1, 11.2, 14.1, 14.2, +2 more | property, unit, messaging |
| NFR block | NFR-001..004 | Architecture; Testing Strategy | 1.3 | 1.1, 1.3, 2.1, 3.1, 14.1 | unit, property |
| SEC block | SEC-001..005 | Release profile; Signing material cleanup | 5.3, 5.4, 5.5, 10.1, 10.2, 11.1, 11.2, 14.5 | 5.3, 5.4, 5.5, 10.1, 10.2, 11.1, 11.2, 14.5 | property, unit |
| PRV block | PRV-001..003 | Permission_Set justification and parity check | 2.2, 11.2, 11.4, 13.1 | 2.2, 11.2, 11.4, 13.1 | property, unit |


## 5. Critical requirements at full granularity

Critical means: every `SEC-*` and `PRV-*` requirement, plus every `FR-*` in a group that carries a lifecycle, privacy, impact or AI-safety rule. Groups included per spec:

| Spec | FR groups included |
|---|---|
| PL-003 | Locations, Verification, Account status and platform roles, Audit, Disclosure to the owner-side internal endpoint, Organization context |
| PL-004 | Pickup location, Images, Publication/pause/resume/cancel, Reservation interplay, Internal contracts, Authorization and audit |
| PL-005 | Analysis operations and advisory boundary, Confidence and uncertainty, Provider abstraction/timeout/retry/fallback, Authorized image retrieval, Prompt-injection protection, Manual fallback |
| PL-006 | Marketplace discovery and projections, Eligibility evaluation, Scoring |
| PL-007 | Reservation creation, Reserve saga and compensation, Acceptance and donor approval, Cancellation and release, Expiry, No-show |
| PL-008 | every group except Reads, tracking and history |
| PL-009 | Event consumption, Templates and rendering, Audit |
| PL-010 | Event consumption and projection integrity, Dashboards, Reporting, Estimates, Role scoping, Audit |
| PL-011 | Admin access, Organization verification and status, Incidents and disputes, Consolidated audit read model, Moderation, Access restrictions |
| PL-012 | Outbox and relay, Inbox and consumer runtime, Ordering, Internal API contracts, Sagas, Lifecycle, Recovery and reconciliation |
| PL-013 | Threat model, both Verification groups, Dependency/container/secret scanning, Database security, Backup and restore, Production configuration |
| PL-014 | Native permissions, Camera/location/secure storage, Build/signing/release |

Rows with `none` in the last two columns are the critical gaps summarized in section 6.4. The "Class" column shows the group for FR rows and SEC or PRV for those classes.


#### PL-003 organization-membership-verification (68 critical rows)

| ID | Class | Requirement (abridged) | Task IDs | Planned verification tasks | Kinds |
|---|---|---|---|---|---|
| FR-020 | Locations | WHEN an Admin_Role member creates an Organization location with an exact address and exact coordinates,... | 3.1, 7.4, 7.5 | 3.1, 7.4, 7.5 | contract, unit |
| FR-021 | Locations | THE Organization_Service SHALL derive the approximate public coordinates from the exact coordinates by a... | 2.3, 2.8, 7.4, 7.5 | 2.8, 7.4, 7.5 | property, unit |
| FR-022 | Locations | IF the configured public-coordinate precision is not set, THEN THE Organization_Service SHALL reject loc... | 1.1, 2.3, 7.4, 7.5 | 1.1, 7.4, 7.5, 10.5 | unit |
| FR-023 | Locations | THE Organization_Service SHALL return Private_Location only to Admin_Role members of the owning Organiza... | 7.4, 7.5 | 7.4, 7.5 | unit |
| FR-024 | Locations | WHEN an Admin_Role member designates a storefront address as public and supplies the consent confirmatio... | 7.4, 7.5 | 7.4, 7.5 | unit |
| FR-025 | Locations | IF a Storefront_Designation is requested without a consent confirmation or while no consent policy versi... | 7.4, 7.5 | 7.4, 7.5 | unit |
| FR-026 | Locations | WHEN an Admin_Role member revokes a Storefront_Designation, THE Organization_Service SHALL stop returnin... | 7.4, 7.5 | 7.4, 7.5 | unit |
| FR-027 | Locations | THE Organization_Service SHALL treat a Storefront_Designation as independent of any private-address disc... | 7.4, 7.5 | 7.4, 7.5 | unit |
| FR-060 | Organization context | WHEN the Internal_API receives a Membership_Snapshot request for a user with a valid Service_Token of th... | 13.1, 13.3 | 6.3, 13.1, 13.3 | unit |
| FR-061 | Organization context | THE Organization_Service SHALL return accountStatus ACTIVE for a user with no account-status record and... | 11.2, 13.1, 13.3 | 6.3, 11.2, 11.4, 13.1, 13.3 | database, unit |
| FR-062 | Organization context | WHEN a Membership is REMOVED, THE Organization_Service SHALL omit it from the Membership_Snapshot immedi... | 13.1, 13.3 | 13.1, 13.3 | unit |
| FR-063 | Organization context | WHEN the Internal_API receives an Eligibility_Snapshot request for an Organization, THE Organization_Ser... | 13.1, 13.3 | 6.3, 13.1, 13.3 | unit |
| FR-064 | Organization context | WHEN the Internal_API receives a membership check for an Organization and user, THE Organization_Service... | 13.1, 13.3 | 13.1, 13.3 | unit |
| FR-065 | Organization context | WHEN the Internal_API receives a paged bulk-snapshot request, THE Organization_Service SHALL return Elig... | 13.1, 13.3 | 13.1, 13.3 | unit |
| FR-066 | Organization context | WHEN an authenticated user requests their organizations, THE Organization_Service SHALL return only Orga... | 7.2 | 7.2 | unit |
| FR-067 | Organization context | THE Organization_Service SHALL derive Tenant_Scope from the authenticated user's own ACTIVE Membership i... | 2.4, 6.1 | 6.1 | unit |
| FR-068 | Organization context | THE Organization_Service SHALL re-validate the user token itself through the shared user-token middlewar... | 6.1 | 6.1 | unit |
| FR-070 | Verification | WHEN an Admin_Role member opens a Verification_Case for an Organization whose Verification_Status is PEN... | 2.1, 10.1, 10.5 | 2.1, 10.1, 10.5 | unit |
| FR-071 | Verification | WHEN an Admin_Role member uploads a Verification_Document to a DRAFT case, THE Organization_Service SHAL... | 10.1, 10.5, 10.6 | 10.1, 10.5, 10.6 | unit, property |
| FR-072 | Verification | IF an uploaded file fails content-type, size or magic-byte validation, THEN THE Organization_Service SHA... | 10.1, 10.5, 10.6 | 10.1, 10.5, 10.6 | unit, property |
| FR-073 | Verification | IF the configured allowed document types or maximum document size are not set, THEN THE Organization_Ser... | 1.1, 10.1, 10.5 | 1.1, 10.1, 10.5 | unit |
| FR-074 | Verification | WHEN an Admin_Role member submits a DRAFT case that satisfies the configured document requirements, THE... | 2.1, 10.2, 10.5 | 2.1, 10.1, 10.2, 10.5 | unit |
| FR-075 | Verification | IF a submission does not satisfy the configured document requirements, THEN THE Organization_Service SHA... | 10.2, 10.5 | 10.2, 10.5 | unit |
| FR-076 | Verification | WHEN a Platform_Admin requests the review queue, THE Organization_Service SHALL return SUBMITTED and IN_... | 10.2, 10.5 | 10.2, 10.5 | unit |
| FR-077 | Verification | WHEN a Platform_Admin starts review of a SUBMITTED case, THE Organization_Service SHALL set the case to... | 2.1, 10.2, 10.5 | 2.1, 10.2, 10.5 | unit |
| FR-078 | Verification | WHEN the Reviewer approves an IN_REVIEW case of a PENDING Organization, THE Organization_Service SHALL s... | 2.1, 10.2, 10.5 | 2.1, 10.2, 10.5 | unit |
| FR-079 | Verification | WHEN the Reviewer rejects an IN_REVIEW case with a reason, THE Organization_Service SHALL set the case R... | 2.1, 10.2, 10.5 | 2.1, 10.1, 10.2, 10.5 | unit |
| FR-080 | Verification | IF a rejection carries no reason, THEN THE Organization_Service SHALL reject it with VALIDATION_FAILED. | 10.2, 10.5 | 10.2, 10.5 | unit |
| FR-081 | Verification | WHEN two decisions on the same case are submitted concurrently, THE Organization_Service SHALL commit at... | 10.2, 10.5, 10.6 | 10.2, 10.5, 10.6, 15.3 | unit, property, lifecycle, messaging |
| FR-082 | Verification | IF the Reviewer holds an ACTIVE Membership in the Organization under review, THEN THE Organization_Servi... | 10.2, 10.5, 10.6 | 10.2, 10.4, 10.5, 10.6 | unit, property |
| FR-083 | Verification | WHEN a Platform_Admin suspends a VERIFIED or PENDING Organization with a reason, THE Organization_Servic... | 2.1, 2.6, 10.5, 11.1, 11.4 | 2.1, 2.6, 10.5, 11.1, 11.4 | unit, property |
| FR-084 | Verification | WHEN a Platform_Admin reactivates a SUSPENDED Organization with a reason, THE Organization_Service SHALL... | 2.1, 2.6, 10.5, 11.1, 11.4 | 2.1, 2.6, 10.5, 11.1, 11.4 | unit, property |
| FR-085 | Verification | IF a decision is attempted on a case of a SUSPENDED Organization, THEN THE Organization_Service SHALL re... | 2.1, 10.2, 10.5, 11.1, 11.4 | 2.1, 10.2, 10.5, 11.1, 11.4 | unit |
| FR-086 | Verification | THE Organization_Service SHALL apply only these Verification_Status transitions: PENDING to VERIFIED; PE... | 2.1, 2.5, 2.6, 10.5, 11.1, 11.4, 15.3 | 2.1, 2.5, 2.6, 10.5, 11.1, 11.4, 15.3 | unit, property, lifecycle, messaging |
| FR-087 | Verification | THE Organization_Service SHALL make the decision reason visible to the Organization's Admin_Role members... | 10.2, 10.5 | 10.2, 10.5 | unit |
| FR-088 | Verification | WHEN an Admin_Role member or a Platform_Admin requests access to a Verification_Document, THE Organizati... | 4.5, 10.3, 10.5 | 10.3, 10.5 | unit |
| FR-089 | Verification | IF the signed-URL expiry is not configured, THEN THE Organization_Service SHALL reject document access w... | 1.1, 10.3, 10.5 | 1.1, 10.3, 10.5 | unit |
| FR-090 | Verification | WHEN an Admin_Role member deletes a document of a DRAFT case, THE Organization_Service SHALL remove the... | 10.1, 10.5 | 10.1, 10.5 | unit |
| FR-097 | Verification | WHILE a case of an Organization is IN_REVIEW, WHEN the Reviewer requests the Private_Contacts of that Or... | 10.4, 10.5 | 10.4, 10.5 | unit |
| FR-100 | Account status and plat... | WHEN a Platform_Admin disables or enables a user account with a reason, THE Organization_Service SHALL r... | 11.2, 11.4 | 6.3, 11.2, 11.4, 13.3 | database, unit |
| FR-101 | Account status and plat... | THE Organization_Service SHALL expose no public API that grants PLATFORM_ADMIN. The Platform_Admin boots... | 11.2 | 11.2 | database |
| FR-102 | Account status and plat... | THE Organization_Service SHALL record every Platform_Admin action under that administrator's own verifie... | 11.2 | 11.2 | database |
| FR-110 | Audit | THE Organization_Service SHALL write an Audit_Event, in the same transaction as the change, for every re... | 3.1, 4.3 | 3.1 | contract |
| FR-111 | Audit | IF an authenticated caller attempts a cross-tenant access, an unauthorized role action or an Invitation... | 6.1, 11.3 | 6.1, 6.3, 15.1 | unit, privacy |
| FR-112 | Audit | WHEN an Admin_Role member requests audit history for their Organization, THE Organization_Service SHALL... | 11.3, 11.4 | 11.4 | unit |
| FR-113 | Audit | THE Organization_Service SHALL emit AuditEventRecorded through the Outbox for every Audit_Event, with a... | 4.3 | **none** | - |
| FR-120 | Disclosure to the owner... | WHERE ADR-0002 is Accepted, WHEN Fulfillment calls the Internal_API for the private location of an Organ... | 13.2 | **none** | - |
| SEC-001 | SEC | THE Organization_Service SHALL authenticate every /api/v1 request through the shared user-token middlewa... | 6.1, 6.3 | 6.1, 6.3 | unit |
| SEC-002 | SEC | THE Organization_Service SHALL authorize every /api/v1 request on account status, Membership, role, Orga... | 6.1, 6.3 | 6.1, 6.3, 11.4, 13.3, 14.4 | unit, contract |
| SEC-003 | SEC | THE Organization_Service SHALL scope every organization-owned query by Tenant_Scope through repository m... | 2.4, 4.2, 4.6 | 4.6 | contract |
| SEC-004 | SEC | IF a caller references an Organization, Membership, Invitation, Verification_Case, Verification_Document... | 4.2, 4.7, 6.1, 6.3, 15.1 | 4.7, 6.1, 6.3, 15.1 | integration, messaging, unit, privacy |
| SEC-005 | SEC | THE Organization_Service SHALL authenticate every /internal/v1 request through a Service_Token verified... | 6.2, 6.3, 13.1, 13.3, 13.4 | 6.2, 6.3, 13.1, 13.3, 13.4 | unit, property |
| SEC-006 | SEC | THE Organization_Service SHALL store Invitation_Codes only as keyed hashes using a server-side secret an... | 9.1, 9.3, 9.4 | 9.1, 9.3, 9.4 | unit, concurrency, property |
| SEC-007 | SEC | THE Organization_Service SHALL limit failed Invitation acceptance attempts per authenticated user using... | 9.1 | 9.1 | unit |
| SEC-008 | SEC | THE Organization_Service SHALL keep the Supabase service-role key on the server only, use it only for St... | 1.1, 4.5 | 1.1 | unit |
| SEC-009 | SEC | THE Organization_Service SHALL configure the organization_rt role with DML on its own schema and no DDL,... | 3.3, 3.4, 15.5 | 3.3, 3.4, 15.5 | unit, integration, database |
| SEC-010 | SEC | THE Organization_Service SHALL grant organization_rt only INSERT and SELECT on audit_event, status_histo... | 3.3, 3.4, 11.5 | 3.3, 3.4, 11.5 | unit, integration, database, property |
| SEC-011 | SEC | THE Organization_Service SHALL rate-limit document upload, Invitation creation and acceptance, and Priva... | **none** | **none** | - |
| SEC-012 | SEC | THE Organization_Service SHALL set Cache-Control: no-store on every response that contains Private_Profi... | 1.2, 7.3, 10.3, 15.1 | 1.2, 7.4, 7.5, 10.3, 15.1 | concurrency, unit, privacy |
| PRV-001 | PRV | THE Organization_Service SHALL never return Private_Contact data or Private_Location data in a marketpla... | 7.3, 7.6, 15.1 | 6.3, 7.2, 7.5, 7.6, 13.1, 13.3, 15.1 | property, privacy, unit |
| PRV-002 | PRV | THE Organization_Service SHALL release a Private_Location to a collector or operator only through the Fu... | 13.2, 15.1 | 15.1 | privacy |
| PRV-003 | PRV | THE Organization_Service SHALL record a Consent_Record containing user, purpose, policy version, timesta... | 7.4, 15.1 | 7.4, 7.5, 15.1 | unit, privacy |
| PRV-004 | PRV | THE Organization_Service SHALL strip EXIF and GPS metadata from uploaded images before storing them, and... | 10.1, 15.1 | 10.1, 10.5, 15.1 | unit, privacy |
| PRV-005 | PRV | THE Organization_Service SHALL keep the Verification_Document private bucket unreadable by clients and r... | 4.5, 15.1 | 15.1 | privacy |
| PRV-006 | PRV | THE Organization_Service SHALL keep decision notes, document names and legal names out of events, logs a... | 15.1 | 15.1 | privacy |
| PRV-007 | PRV | THE Organization_Service SHALL show a non-member only the Public_Profile of a VERIFIED Organization. | 7.2, 15.1 | 7.2, 7.5, 15.1 | unit, privacy |
| PRV-008 | PRV | WHEN a Membership is removed, THE Organization_Service SHALL end that user's access to the Organization'... | 9.2, 15.1 | 9.2, 9.3, 13.3, 15.1 | unit, privacy, concurrency |
| PRV-009 | PRV | THE Organization_Service SHALL keep event payload field names clear of the forbidden names recognised by... | 4.4, 15.1 | 4.4, 15.1 | contract, privacy |

#### PL-004 donation-management (76 critical rows)

| ID | Class | Requirement (abridged) | Task IDs | Planned verification tasks | Kinds |
|---|---|---|---|---|---|
| FR-040 | Pickup location | WHEN a Donor_Role member writes a pickup location with exact address, exact coordinates, pickup instruct... | 3.1, 8.1, 8.2 | 3.1, 8.1, 8.2 | contract, unit |
| FR-041 | Pickup location | THE Donation_Service SHALL derive the approximate public coordinates by a deterministic function of the... | 2.4, 2.9, 8.1, 8.2 | 2.9, 8.1, 8.2 | property, unit |
| FR-042 | Pickup location | IF the configured public-coordinate precision is not set, THEN THE Donation_Service SHALL reject locatio... | 1.1, 8.1, 8.2 | 1.1, 1.3, 8.1, 8.2 | unit |
| FR-043 | Pickup location | IF the public label or locality label contains the normalized exact address line or the postal code verb... | 2.4, 2.9, 8.1, 8.2 | 2.9, 8.1, 8.2 | property, unit |
| FR-044 | Pickup location | THE Donation_Service SHALL return the Private_Location only through the dedicated private-location read... | 8.1, 8.2, 8.3 | 8.1, 8.2, 8.3 | unit, property |
| FR-045 | Pickup location | THE Donation_Service SHALL refuse every Platform_Admin and every NGO member a read of the Private_Locati... | 8.1, 8.2, 8.3 | 8.1, 8.2, 8.3 | unit, property |
| FR-046 | Pickup location | THE Donation_Service SHALL use response shapes in which Public_Location fields and Private_Location fiel... | 8.1, 8.2 | 8.1, 8.2 | unit |
| FR-047 | Pickup location | IF coordinates are non-finite, or latitude is outside -90 to 90, or longitude is outside -180 to 180, or... | 2.4, 2.9, 8.1, 8.2 | 2.9, 8.1, 8.2 | property, unit |
| FR-048 | Pickup location | WHEN a location write changes a PUBLISHED Donation, THE Donation_Service SHALL increment the Donation ve... | 8.1, 8.2 | 8.1, 8.2 | unit |
| FR-050 | Images | WHEN a Donor_Role member uploads an image to an editable Donation, THE Donation_Service SHALL validate d... | 11.1, 11.2, 11.3 | 11.1, 11.2, 11.3 | unit, property |
| FR-051 | Images | IF an uploaded file fails content-type, size or magic-byte validation, THEN THE Donation_Service SHALL r... | 11.1, 11.2 | 11.1, 11.2 | unit |
| FR-052 | Images | IF the allowed image types, maximum image size or maximum image count is not configured, THEN THE Donati... | 1.1, 11.1, 11.2 | 1.1, 1.3, 11.1, 11.2 | unit |
| FR-053 | Images | WHEN an image passes validation, THE Donation_Service SHALL strip EXIF and GPS metadata by re-encoding t... | 11.1, 11.2, 11.3 | 11.1, 11.2, 11.3 | unit, property |
| FR-054 | Images | WHEN a caller allowed by FR-056 requests image access, THE Donation_Service SHALL return a Signed_URL wi... | 1.1, 4.5, 11.1, 11.2 | 1.1, 1.3, 11.1, 11.2 | unit |
| FR-055 | Images | WHEN a Donor_Role member deletes an image of an editable Donation, THE Donation_Service SHALL remove the... | 11.1, 11.2 | 11.1, 11.2 | unit |
| FR-056 | Images | THE Donation_Service SHALL allow image access only to Donor_Role members of the Donor_Organization, to a... | 11.1, 11.2, 11.3 | 11.1, 11.2, 11.3 | unit, property |
| FR-057 | Images | WHEN an image change alters the image set of a PUBLISHED Donation, THE Donation_Service SHALL increment... | 11.1, 11.2 | 11.1, 11.2 | unit |
| FR-058 | Images | IF the database commit fails after the object was stored, THEN THE Donation_Service SHALL delete the sto... | 11.1, 11.2 | 11.1, 11.2 | unit |
| FR-060 | Publication, pause, res... | WHEN a Donor_Role member publishes a Donation in Listing_Status DRAFT with the current expectedVersion a... | 9.1, 9.3 | 7.5, 9.1, 9.3 | unit, lifecycle |
| FR-061 | Publication, pause, res... | THE Donation_Service SHALL permit publication only when the food name, a configured-Catalog category, a... | 2.2, 2.6, 9.1, 9.3, 9.4 | 2.2, 2.6, 7.5, 9.1, 9.3, 9.4 | unit, lifecycle, property |
| FR-062 | Publication, pause, res... | IF the Donor_Organization status is not VERIFIED at publication or resumption, THEN THE Donation_Service... | 9.1, 9.3 | 9.1, 9.3 | unit, lifecycle |
| FR-063 | Publication, pause, res... | IF the declaration policy version is not configured, THEN THE Donation_Service SHALL reject publication... | 1.1, 9.1, 9.3 | 1.1, 1.3, 7.5, 9.1, 9.3 | unit, lifecycle |
| FR-064 | Publication, pause, res... | WHEN a Donor_Role member pauses a PUBLISHED Donation whose Availability_Status is AVAILABLE, THE Donatio... | 9.1, 9.3 | 9.1, 9.3 | unit, lifecycle |
| FR-065 | Publication, pause, res... | WHEN a Donor_Role member resumes a Donation paused by DONOR, THE Donation_Service SHALL re-run FR-061 an... | 9.1, 9.3 | 9.1, 9.3 | unit, lifecycle |
| FR-066 | Publication, pause, res... | WHEN a Donor_Role member cancels a Donation in Listing_Status DRAFT, PUBLISHED or PAUSED that is not in... | 9.1, 9.3, 9.4 | 9.1, 9.3, 9.4 | unit, lifecycle, property |
| FR-067 | Publication, pause, res... | THE Donation_Service SHALL apply only the Listing_Status transitions of the table "Listing_Status transi... | 2.1, 2.6, 2.7, 9.1, 9.3 | 2.1, 2.6, 2.7, 9.1, 9.3 | unit, lifecycle, property |
| FR-068 | Publication, pause, res... | WHEN the current time reaches the Collection_Deadline of a Donation in Listing_Status PUBLISHED or PAUSE... | 2.1, 9.2, 9.3, 9.4 | 2.1, 9.2, 9.3, 9.4 | unit, lifecycle, property |
| FR-069 | Publication, pause, res... | WHILE the current time is not earlier than the Collection_Deadline, THE Donation_Service SHALL report th... | 2.1, 9.2, 9.3 | 2.1, 9.2, 9.3 | unit, lifecycle |
| FR-070 | Publication, pause, res... | WHEN two expiration sweepers run concurrently, THE Donation_Service SHALL expire each eligible Donation... | 2.1, 9.2, 9.3, 9.4 | 2.1, 9.2, 9.3, 9.4 | unit, lifecycle, property |
| FR-071 | Publication, pause, res... | THE Donation_Service SHALL keep CANCELLED and EXPIRED terminal: no edit, publish, resume or reservation... | 2.1, 9.3 | 2.1, 9.3 | unit, lifecycle |
| FR-080 | Reservation interplay | WHEN the Donation_Service consumes DonationReserved, THE Donation_Service SHALL lock the Donation row, a... | 2.10, 2.5, 12.1, 12.3 | 2.10, 2.5, 12.1, 12.3 | lifecycle, property, unit |
| FR-081 | Reservation interplay | WHEN the Donation_Service consumes ReservationCancelled or ReservationExpired whose reservation identifi... | 12.1, 12.3, 12.4 | 12.1, 12.3, 12.4 | unit, property |
| FR-082 | Reservation interplay | WHEN the Donation_Service consumes DonationCompleted for a RESERVED Donation, THE Donation_Service SHALL... | 12.1, 12.3, 12.4 | 12.1, 12.3, 12.4 | unit, property |
| FR-083 | Reservation interplay | WHEN the Donation_Service consumes OrganizationSuspended for a Donor_Organization, THE Donation_Service... | 12.2, 12.3 | 12.2, 12.3 | unit |
| FR-084 | Reservation interplay | WHEN the Donation_Service consumes OrganizationReactivated for a Donor_Organization, THE Donation_Servic... | 12.2, 12.3 | 12.2, 12.3 | unit |
| FR-085 | Reservation interplay | WHEN the Donation_Service consumes IncidentOpened that names a Donation, THE Donation_Service SHALL plac... | 3.1, 3.2, 12.2, 12.3 | 3.1, 3.2, 12.2, 12.3 | contract, database, unit |
| FR-086 | Reservation interplay | WHEN a Platform_Admin places a moderation Hold with a reason code, THE Donation_Service SHALL place an A... | 12.2, 12.3 | 12.2, 12.3 | unit |
| FR-087 | Reservation interplay | THE Donation_Service SHALL permit release of FOOD_SAFETY_CONCERN and ADMIN_MODERATION Holds only to a Pl... | 12.2, 12.3, 12.4 | 12.2, 12.3, 12.4 | unit, property |
| FR-088 | Reservation interplay | WHILE any Hold is active, THE Donation_Service SHALL report the Donation as not Reservable and SHALL rej... | 2.1, 2.6, 12.2, 12.3 | 2.1, 2.6, 12.2, 12.3 | unit, lifecycle |
| FR-089 | Reservation interplay | WHEN the Donation_Service consumes an event for an unknown Donation, an event it has already processed,... | 12.1, 12.3, 12.4, 17.3 | 12.1, 12.3, 12.4, 17.3 | unit, property, lifecycle, messaging |
| FR-090 | Internal contracts | WHEN the Internal_API receives a Reservability_Snapshot request with a Service_Token of scope donation:r... | 2.1, 15.1, 15.4, 15.5 | 2.1, 15.1, 15.4, 15.5 | unit, property |
| FR-091 | Internal contracts | WHEN the Internal_API receives a Donation_Snapshot request with scope donation:read-snapshot, THE Donati... | 15.1, 15.4 | 15.1, 15.4 | unit |
| FR-092 | Internal contracts | WHEN the Internal_API receives a bulk-snapshot request, THE Donation_Service SHALL return Donation_Snaps... | 15.2, 15.4, 15.5 | 15.2, 15.4, 15.5 | unit, property |
| FR-093 | Internal contracts | WHERE ADR-0002 is Accepted, WHEN Fulfillment calls the Internal_API for the Private_Location with a Serv... | 15.3, 15.4 | 15.4 | unit |
| FR-094 | Internal contracts | IF the Donation_Service cannot read the authoritative row or the Donor_Organization status for a Reserva... | 15.1, 15.4 | 15.1, 15.4 | unit |
| FR-110 | Authorization and audit | THE Donation_Service SHALL permit DONOR_ADMIN and DONOR_STAFF the same Donation actions on their own Don... | **none** | **none** | - |
| FR-111 | Authorization and audit | THE Donation_Service SHALL permit a Platform_Admin only to read Donations (declared record and Public_Lo... | **none** | **none** | - |
| FR-112 | Authorization and audit | THE Donation_Service SHALL check, on every protected request, authentication, active account, Membership... | 4.6, 6.1 | 6.1 | unit |
| FR-113 | Authorization and audit | IF the Organization_Service is unavailable or returns an indeterminate answer, THEN THE Donation_Service... | 4.6, 6.1 | 6.1 | unit |
| FR-120 | Authorization and audit | THE Donation_Service SHALL write an Audit_Event, in the same transaction as the change, for every creati... | 3.1, 4.3 | 3.1 | contract |
| FR-121 | Authorization and audit | IF an authenticated caller attempts a cross-tenant access, an unauthorized role action or an edit while... | 4.3 | 7.5, 8.2, 11.2 | unit |
| FR-122 | Authorization and audit | WHEN a Donor_Role member with DONOR_ADMIN or a Platform_Admin requests audit history for a Donation, THE... | 14.2, 14.3 | 14.3 | unit |
| FR-123 | Authorization and audit | THE Donation_Service SHALL emit AuditEventRecorded through the Outbox for every Audit_Event, with a payl... | 14.2 | **none** | - |
| SEC-001 | SEC | THE Donation_Service SHALL authenticate every /api/v1 request through the shared user-token middleware,... | 6.1, 6.3 | 6.1, 6.3 | unit |
| SEC-002 | SEC | THE Donation_Service SHALL authorize every /api/v1 request on account status, Membership, role, Organiza... | 6.1, 6.3 | 6.1, 6.3 | unit |
| SEC-003 | SEC | THE Donation_Service SHALL scope every Donation query on a user-initiated path by Tenant_Scope through r... | 4.2, 4.7, 14.4 | 4.7, 14.4 | contract, property |
| SEC-004 | SEC | IF a caller references a Donation, image or history row of a tenant in which the caller holds no permitt... | 4.2, 4.8, 6.1, 6.3, 14.4, 17.1 | 4.8, 6.1, 6.3, 14.3, 14.4, 17.1 | integration, messaging, unit, property, privacy |
| SEC-005 | SEC | THE Donation_Service SHALL authenticate every /internal/v1 request through a Service_Token verified by S... | 6.2, 6.3, 15.1, 15.4, 15.5 | 6.2, 6.3, 15.1, 15.4, 15.5 | unit, property |
| SEC-006 | SEC | THE Donation_Service SHALL authenticate its own calls to the Organization_Service with short-lived Servi... | 4.6 | **none** | - |
| SEC-007 | SEC | THE Donation_Service SHALL keep the Supabase service-role key on the server only, use it only for Storag... | 4.5 | **none** | - |
| SEC-008 | SEC | THE Donation_Service SHALL configure the donation_rt role with DML on its own schema and no DDL, donatio... | 3.3, 3.4 | 3.3, 3.4 | unit, integration, database |
| SEC-009 | SEC | THE Donation_Service SHALL grant donation_rt only INSERT and SELECT on audit_event, donation_status_hist... | 3.3, 3.4 | 3.3, 3.4 | unit, integration, database |
| SEC-010 | SEC | THE Donation_Service SHALL rate-limit image upload, private-location read and publication through the Ga... | **none** | **none** | - |
| SEC-011 | SEC | THE Donation_Service SHALL set Cache-Control: no-store on every response that contains a Private_Locatio... | 1.2, 17.1 | 1.2, 17.1 | concurrency, unit, privacy |
| SEC-012 | SEC | THE Donation_Service SHALL limit request body size per route, with a larger limit only on the image uplo... | **none** | **none** | - |
| SEC-013 | SEC | THE Donation_Service SHALL never use a client-supplied URL, path or object key when reading or writing S... | **none** | **none** | - |
| PRV-001 | PRV | THE Donation_Service SHALL never return a Private_Location, pickup instruction or exact coordinate in an... | 17.1 | 14.3, 17.1 | privacy, unit |
| PRV-002 | PRV | THE Donation_Service SHALL release a Private_Location to a collector or operator only through the Fulfil... | 15.3, 17.1 | 17.1 | privacy |
| PRV-003 | PRV | THE Donation_Service SHALL record a Donor_Declaration containing user, Donor_Organization, purpose DONAT... | 7.2, 9.1, 17.1 | 7.2, 7.5, 9.1, 9.3, 17.1 | unit, privacy, lifecycle |
| PRV-004 | PRV | THE Donation_Service SHALL strip EXIF and GPS metadata from uploaded images before storing them and befo... | 11.1, 17.1 | 11.1, 17.1 | unit, privacy |
| PRV-005 | PRV | THE Donation_Service SHALL keep the image bucket private and unreadable by clients, reachable only throu... | 4.5, 17.1 | 17.1 | privacy |
| PRV-006 | PRV | THE Donation_Service SHALL keep event payload field names clear of the forbidden names recognised by lib... | 4.4, 17.1 | 4.4, 16.3, 17.1 | contract, privacy |
| PRV-007 | PRV | THE Donation_Service SHALL reveal no donor staff identity (creator, editor) to NGO members or in any eve... | 17.1 | 17.1 | privacy |
| PRV-008 | PRV | WHEN a Membership is removed, THE Donation_Service SHALL end that user's access to the Donor_Organizatio... | 17.1 | 17.1 | privacy |
| PRV-009 | PRV | THE Donation_Service SHALL keep the donor's public display name out of Donation payloads and events, bec... | 17.1 | 17.1 | privacy |
| PRV-010 | PRV | THE Donation_Service SHALL treat pickup instructions as Private_Location data because instructions can c... | 17.1 | 17.1 | privacy |

#### PL-005 ai-intelligence (45 critical rows)

| ID | Class | Requirement (abridged) | Task IDs | Planned verification tasks | Kinds |
|---|---|---|---|---|---|
| FR-001 | Analysis operations and... | WHEN an authenticated Donor submits an IMAGE_FOOD_ANALYSIS request with a valid Image_Reference, THE AI_... | 3.1, 10.1, 10.3 | 10.2, 10.3 | integration, unit |
| FR-002 | Analysis operations and... | WHEN an authenticated Donor submits a NAME_CATEGORY_SUGGESTION request with donor-supplied text or a pri... | 3.1, 10.1, 10.3 | 10.3 | integration, unit |
| FR-003 | Analysis operations and... | WHEN an authenticated Donor submits a DESCRIPTION_GENERATION request with donor-supplied facts, THE AI_S... | 3.1, 10.1, 10.3 | 10.3 | integration, unit |
| FR-004 | Analysis operations and... | WHEN an authenticated Donor submits a STRUCTURED_LISTING_SUGGESTION request, THE AI_Service SHALL return... | 3.1, 10.1, 10.3 | 10.3 | integration, unit |
| FR-005 | Analysis operations and... | THE AI_Service SHALL mark every Listing_Suggestion response with a fixed isSuggestionOnly: true field th... | 2.1, 2.3 | 2.3, 10.2, 10.3 | property, contract, unit, integration |
| FR-006 | Analysis operations and... | THE AI_Service SHALL reject, at the Pydantic schema boundary, any response model field whose name or doc... | 2.1, 2.2, 2.3 | 2.2, 2.3, 14.2 | unit, property, contract |
| FR-007 | Analysis operations and... | THE AI_Service SHALL NOT expose any operation, field or response shape that publishes a donation, overri... | 2.2, 2.3 | 2.2, 2.3 | unit, property, contract |
| FR-008 | Analysis operations and... | WHILE no Donor_Confirmation has been recorded for a Listing_Suggestion, THE AI_Service SHALL treat that... | 10.1 | **none** | - |
| FR-010 | Confidence and uncertai... | THE AI_Service SHALL report Confidence as a number in the closed interval [0, 1] on every Suggested_Item... | 2.1, 2.3 | 2.3, 10.2, 10.3 | property, contract, unit, integration |
| FR-011 | Confidence and uncertai... | IF a Provider reports low confidence below a configured threshold for an Analysis_Operation, THEN THE AI... | **none** | **none** | - |
| FR-012 | Confidence and uncertai... | IF a Provider reports that it cannot identify any food item for an IMAGE_FOOD_ANALYSIS or NAME_CATEGORY_... | **none** | **none** | - |
| FR-013 | Confidence and uncertai... | THE AI_Service SHALL return Uncertainty no_suggestion and Confidence 0 whenever the stub Provider is sel... | 3.1, 10.3 | 3.5, 10.3 | integration, unit |
| FR-020 | Provider abstraction, t... | THE AI_Service SHALL define every Provider behind the existing AiProvider interface (suggest_listing, is... | 3.5 | **none** | - |
| FR-021 | Provider abstraction, t... | WHEN an Analysis_Operation is requested, THE AI_Service SHALL call the Providers of the configured Provi... | 3.2, 3.3, 3.4, 10.3 | 3.3, 3.4, 10.3 | unit, property, integration |
| FR-022 | Provider abstraction, t... | THE AI_Service SHALL apply a hard per-call timeout to every Provider call, using the existing call_with_... | 3.2, 3.3, 3.4 | 3.3, 3.4 | unit, property |
| FR-023 | Provider abstraction, t... | WHEN a Provider call fails with a retriable error (timeout, connection failure, rate limit reported by t... | 3.2, 3.3, 3.4 | 3.3, 3.4 | unit, property |
| FR-024 | Provider abstraction, t... | IF a Provider call fails with a non-retriable error (authentication failure, malformed request rejected... | 3.2, 3.3, 3.4 | 3.3, 3.4 | unit, property |
| FR-025 | Provider abstraction, t... | THE AI_Service SHALL convert every Provider failure into the stable ProviderError (AI_PROVIDER_UNAVAILAB... | 3.2, 3.3, 3.4 | 3.3, 3.4 | unit, property |
| FR-026 | Provider abstraction, t... | THE AI_Service SHALL record which Provider in the chain ultimately produced the returned Listing_Suggest... | 3.2, 3.3, 3.4 | 3.3, 3.4 | unit, property |
| FR-040 | Authorized image retrie... | THE AI_Service SHALL accept, for an image-based Analysis_Operation, only an Image_Reference that identif... | 4.1, 4.3, 4.4, 10.3 | 4.3, 4.4, 10.3 | unit, property, integration |
| FR-041 | Authorized image retrie... | WHEN the AI_Service receives an Image_Reference, THE AI_Service SHALL validate, before any Provider call... | 4.1, 4.2, 4.3, 4.4, 10.3 | 4.2, 4.3, 4.4, 10.3 | unit, property, integration |
| FR-042 | Authorized image retrie... | IF an Image_Reference is malformed, expired, or was not issued for the requesting Donor's own Donor_Orga... | 4.1, 4.2, 4.3, 4.4, 10.3 | 4.2, 4.3, 4.4, 10.3 | unit, property, integration |
| FR-043 | Authorized image retrie... | THE AI_Service SHALL retain no copy of fetched image bytes beyond the processing of the single request t... | 4.1, 11.4 | 11.4, 13.2 | property, privacy |
| FR-044 | Authorized image retrie... | THE AI_Service SHALL record, in the AiAnalysisRecord, only an opaque identifier of the Image_Reference u... | 4.1, 11.4 | 11.4 | property |
| FR-060 | Prompt-injection protec... | THE AI_Service SHALL keep the fixed system/developer instructions for every Provider call textually and... | 5.4, 5.5, 5.6 | 5.5, 5.6 | unit, property |
| FR-061 | Prompt-injection protec... | THE AI_Service SHALL treat every donor-supplied text field and every value derived from an analyzed imag... | 5.4, 5.5, 5.6 | 5.5, 5.6 | unit, property |
| FR-062 | Prompt-injection protec... | WHEN a Provider's output contains content that resembles an instruction directed at the AI_Service or at... | 5.4, 5.5, 5.6 | 5.5, 5.6 | unit, property |
| FR-063 | Prompt-injection protec... | THE AI_Service SHALL bound the length of donor-supplied text fields and the size of referenced images be... | 5.4, 5.5, 5.6 | 5.5, 5.6 | unit, property |
| FR-080 | Manual fallback | THE AI_Service SHALL expose every Analysis_Operation as independently optional: no interface this spec d... | 10.1, 13.3 | 13.3 | unit |
| FR-081 | Manual fallback | IF the AI_Service is unreachable, rate-limited, over Quota, mid-retry, or has exhausted its Provider_Cha... | 10.1, 13.3 | 13.3 | unit |
| FR-082 | Manual fallback | THE AI_Service SHALL document, in its OpenAPI contract, that every Analysis_Operation endpoint is option... | 10.1, 13.3 | 13.3 | unit |
| SEC-001 | SEC | THE AI_Service SHALL authenticate every /api/v1/ai/** request through the shared user-token verification... | 7.1, 7.2, 7.3 | 7.1, 7.2, 7.3 | unit, database |
| SEC-002 | SEC | THE AI_Service SHALL authorize every request by checking that the authenticated caller holds an ACTIVE M... | 7.1, 7.3 | 7.1, 7.3 | unit, database |
| SEC-003 | SEC | IF a caller's Image_Reference, AiAnalysisRecord identifier, or Donor_Organization identifier belongs to... | 8.3, 8.4, 8.5, 11.2, 11.3 | 4.3, 4.4, 8.4, 8.5, 11.2, 11.3 | integration, messaging, property, unit |
| SEC-004 | SEC | THE AI_Service SHALL keep every Provider API key on the server only (environment variable, never logged,... | **none** | **none** | - |
| SEC-005 | SEC | THE AI_Service SHALL rate-limit Analysis_Operation endpoints through the Gateway's sensitive class in ad... | 14.3 | **none** | - |
| SEC-006 | SEC | THE AI_Service SHALL set Cache-Control: no-store on every response that carries a Listing_Suggestion, an... | 10.2, 10.3, 10.4, 11.2 | 10.2, 10.3, 10.4, 11.2 | unit, integration, property |
| SEC-007 | SEC | THE AI_Service SHALL configure the ai_rt role with DML on schema ai and no DDL, ai_mig with DDL on schem... | 8.1, 8.2 | 8.1, 8.2 | contract, database, integration |
| SEC-008 | SEC | THE AI_Service SHALL grant ai_rt only INSERT and SELECT on the AiAnalysisRecord table and any other appe... | 8.1, 8.2 | 8.1, 8.2 | contract, database, integration |
| SEC-009 | SEC | THE AI_Service SHALL expose no behavior that requires the Gateway to be trusted as the only check (NFR-0... | **none** | **none** | - |
| PRV-001 | PRV | THE AI_Service SHALL never include a donation's exact pickup address, a private contact's phone number o... | **none** | **none** | - |
| PRV-002 | PRV | THE AI_Service SHALL fetch image bytes only for the duration of processing a single authorized request a... | 11.4, 13.2 | 11.4, 13.2 | property, privacy |
| PRV-003 | PRV | THE AI_Service SHALL keep donor-supplied free text given to a Provider out of structured logs, retaining... | 11.4, 13.2 | 11.4, 13.2 | property, privacy |
| PRV-004 | PRV | THE AI_Service SHALL keep Provider API keys and any Provider-specific account identifier out of every ev... | 11.4, 13.2 | 11.4, 13.2 | property, privacy |
| PRV-005 | PRV | THE AI_Service SHALL keep event payload field names (if this spec defines any event) clear of the forbid... | **none** | **none** | - |

#### PL-006 marketplace-matching (33 critical rows)

| ID | Class | Requirement (abridged) | Task IDs | Planned verification tasks | Kinds |
|---|---|---|---|---|---|
| FR-001 | Marketplace discovery a... | THE Matching_Service SHALL maintain one Donation_Projection row per donation, keyed by donationId, carry... | 3.1 | 3.1 | contract |
| FR-002 | Marketplace discovery a... | THE Matching_Service SHALL maintain one Ngo_Projection row per NGO organization, keyed by organizationId... | 3.1 | 3.1 | contract |
| FR-003 | Marketplace discovery a... | WHEN Matching_Service consumes a DonationPublished, DonationUpdated, DonationPaused, DonationCancelled,... | 2.4, 2.8, 4.2, 4.5, 7.2, 7.4 | 2.8, 4.5, 7.4 | property, integration, messaging, unit |
| FR-004 | Marketplace discovery a... | WHEN Matching_Service consumes an OrganizationVerified, OrganizationSuspended, NgoCapabilitiesChanged or... | 2.4, 2.8, 4.2, 4.5, 7.1, 7.4 | 2.8, 4.5, 7.4 | property, integration, messaging, unit |
| FR-005 | Marketplace discovery a... | THE Matching_Service SHALL record, for every consumed event, an Inbox row keyed by (eventId, consumer) i... | 4.4, 4.5, 7.1, 7.2, 7.4, 7.5 | 4.4, 4.5, 7.4, 7.5 | messaging, integration, unit, property |
| FR-006 | Marketplace discovery a... | IF a consumed event cannot be parsed against its registered schema, THEN THE Matching_Service SHALL rout... | 7.1, 7.2, 7.4, 7.5 | 7.4, 7.5 | integration, unit, property |
| FR-007 | Marketplace discovery a... | WHEN a Platform_Admin or an internal rebuild job requests a full projection rebuild for Donation or for... | 8.1, 8.2, 8.3, 8.4 | 8.4 | integration |
| FR-008 | Marketplace discovery a... | THE Matching_Service SHALL expose a readiness indicator of projection staleness (maximum observed Refres... | 12.3 | **none** | - |
| FR-020 | Eligibility evaluation | THE Matching_Service SHALL implement eligibility/evaluate as a pure function of one donation snapshot, o... | 1.2, 2.2, 10.4, 10.5 | 2.7, 10.4, 10.5 | unit, property |
| FR-021 | Eligibility evaluation | THE Matching_Service SHALL evaluate, for every call to eligibility/evaluate, exactly these six Eligibili... | 2.2, 2.5, 2.6, 10.4, 10.5 | 2.5, 2.6, 10.4, 10.5 | unit, property |
| FR-022 | Eligibility evaluation | THE Matching_Service SHALL treat the organization's Verification_Status being VERIFIED and active, and t... | 2.2, 2.6, 10.4, 10.5 | 2.6, 10.4, 10.5 | property, unit |
| FR-023 | Eligibility evaluation | IF any one of the six Eligibility_Checks fails, THEN THE Matching_Service SHALL return Eligibility_Resul... | 2.2, 2.6, 10.4, 10.5 | 2.6, 10.4, 10.5 | property, unit |
| FR-024 | Eligibility evaluation | WHEN all six Eligibility_Checks pass, THE Matching_Service SHALL return Eligibility_Result ELIGIBLE carr... | 2.2, 2.6, 10.4, 10.5 | 2.6, 2.7, 10.4, 10.5 | property, unit |
| FR-025 | Eligibility evaluation | THE Matching_Service SHALL expose eligibility/evaluate on the Internal_API for Reservation's authoritati... | 2.2, 10.4, 10.5 | 10.4, 10.5 | unit |
| FR-026 | Eligibility evaluation | THE Matching_Service SHALL make the identical eligibility/evaluate function available to its own marketp... | 2.2, 10.4, 10.5 | 10.4, 10.5 | unit |
| FR-030 | Scoring | THE Matching_Service SHALL compute a Match_Score only for an NGO with Eligibility_Result ELIGIBLE for th... | 2.3, 2.7, 10.5 | 2.6, 2.7, 10.4, 10.5 | property, unit |
| FR-031 | Scoring | THE Matching_Service SHALL compute the Match_Score as a deterministic function of the donation snapshot,... | 2.3, 2.7, 10.5 | 2.7, 10.5 | property, unit |
| FR-032 | Scoring | THE Matching_Service SHALL compute the Match_Score under the versioned weights of exactly one named Poli... | 2.3, 2.7, 10.5 | 2.7, 10.5 | property, unit |
| FR-033 | Scoring | WHEN two or more eligible NGOs for one donation receive an equal Match_Score, THE Matching_Service SHALL... | 2.3, 2.5, 2.7, 10.5 | 2.5, 2.7, 10.5 | unit, property |
| FR-034 | Scoring | THE Matching_Service SHALL return, with every Match_Score, a Match_Explanation listing each scoring fact... | 2.3, 2.7, 10.5 | 2.6, 2.7, 10.4, 10.5 | property, unit |
| FR-035 | Scoring | THE Matching_Service SHALL NOT delegate any part of the Eligibility_Check or Match_Score decision to a l... | 2.3, 10.5 | 10.5 | unit |
| SEC-001 | SEC | THE Matching_Service SHALL authenticate every /api/v1 request through the shared user-token middleware,... | 6.2, 6.3 | 6.2, 6.3 | unit |
| SEC-002 | SEC | THE Matching_Service SHALL authorize every /api/v1 marketplace and recommendation request on the caller'... | 6.2, 6.3 | 6.2, 6.3 | unit |
| SEC-003 | SEC | THE Matching_Service SHALL authenticate every /internal/v1 request through a Service_Token verified by S... | 6.1, 6.3, 10.4 | 6.1, 6.3, 10.4 | unit |
| SEC-004 | SEC | THE Matching_Service SHALL NOT expose any route that accepts an exact address or exact coordinates as in... | 12.1 | 12.1 | privacy |
| SEC-005 | SEC | THE Matching_Service SHALL rate-limit the marketplace search route and the internal eligibility/evaluate... | **none** | **none** | - |
| SEC-006 | SEC | THE Matching_Service SHALL configure the matching_rt role with DML on its own schema and no DDL, matchin... | 3.3, 3.4, 12.4 | 3.4, 12.4 | integration, database, unit |
| SEC-007 | SEC | THE Matching_Service SHALL grant matching_rt only INSERT and SELECT on audit_event, so that update and d... | 3.3, 3.4 | 3.4 | integration, database |
| SEC-008 | SEC | THE Matching_Service SHALL set Cache-Control: no-store on every response from the internal eligibility/e... | 1.3, 10.4, 12.1 | 1.3, 10.4, 12.1 | unit, privacy |
| PRV-001 | PRV | THE Matching_Service SHALL never store, log, cache or return an exact address, exact coordinates, donor... | 12.1, 12.2 | 12.1, 12.2 | privacy, property |
| PRV-002 | PRV | THE Matching_Service SHALL derive Approximate_Location for every Marketplace_Listing only from the appro... | 12.1, 12.2 | 12.1, 12.2 | privacy, property |
| PRV-003 | PRV | THE Matching_Service SHALL keep event payload field names it consumes and emits clear of the forbidden n... | 4.4, 4.5, 12.1 | 4.4, 4.5, 12.1 | messaging, integration, privacy |
| PRV-004 | PRV | THE Matching_Service SHALL NOT participate in the ADR-0002 disclosure-grant flow and SHALL expose no end... | 12.1 | 12.1 | privacy |

#### PL-007 reservation-management (52 critical rows)

| ID | Class | Requirement (abridged) | Task IDs | Planned verification tasks | Kinds |
|---|---|---|---|---|---|
| FR-001 | Reservation creation | WHEN an authenticated NGO_Admin or NGO_Staff of a Membership in ACTIVE state submits a reserve request f... | 4.5, 7.1, 7.4 | 7.1, 7.4 | integration, unit, property |
| FR-002 | Reservation creation | THE Reservation_Service SHALL enforce at most one Active_Reservation per donation through a partial uniq... | 3.1, 3.2, 3.4, 7.1, 7.3, 7.5 | 3.1, 3.2, 3.4, 7.1, 7.3, 7.5 | contract, database, integration, unit, concurrency, lifecycle, property |
| FR-003 | Reservation creation | WHEN two reserve requests for the same donation are submitted concurrently, THE Reservation_Service SHAL... | 3.4, 7.1, 7.3, 7.5 | 3.4, 7.1, 7.3, 7.5 | integration, database, unit, concurrency, lifecycle, property |
| FR-004 | Reservation creation | THE Reservation_Service SHALL claim the whole quantity stated in the Reservability_Snapshot; no reservat... | 7.1, 7.4 | 7.1, 7.4 | integration, unit, property |
| FR-005 | Reservation creation | IF Donation_Service, Organization_Service or Matching_Service is unavailable, times out, or returns an e... | 4.5, 7.1, 7.4 | 7.1, 7.4 | integration, unit, property |
| FR-006 | Reservation creation | IF any of the six mandatory eligibility checks (service-area eligibility, food category acceptance, quan... | 2.2, 7.1, 7.4 | 7.1, 7.4 | integration, unit, property |
| FR-007 | Reservation creation | IF the Reservability_Snapshot reports a donation status other than reservable (not published, expired, c... | 7.1, 7.4 | 7.1, 7.4 | integration, unit, property |
| FR-008 | Reservation creation | IF a reserve request carries no Idempotency_Key, THEN THE Reservation_Service SHALL reject it with HTTP... | 7.1, 7.4 | 7.1, 7.4 | integration, unit, property |
| FR-009 | Reservation creation | WHEN a reserve request repeats an earlier Idempotency_Key from the same user with an identical payload,... | 2.3, 2.6, 4.3, 7.1, 7.4 | 2.6, 7.1, 7.4 | property, messaging, integration, unit |
| FR-010 | Reservation creation | IF a reserve request reuses an Idempotency_Key from the same user with a different payload, THEN THE Res... | 2.3, 2.6, 4.3, 7.1, 7.4 | 2.6, 7.1, 7.4 | property, messaging, integration, unit |
| FR-011 | Reservation creation | IF the Fulfillment_Mode field is missing or not one of NGO_SELF_PICKUP or DELIVERY_PARTNER, THEN THE Res... | 7.1, 7.4 | 7.1, 7.4 | integration, unit, property |
| FR-012 | Reservation creation | WHEN a Reservation is created, THE Reservation_Service SHALL record an Audit_Event and a Status_History... | 3.1, 4.3, 7.1, 7.4 | 3.1, 7.1, 7.4 | contract, integration, unit, property |
| FR-013 | Reservation creation | IF the caller's organization is not VERIFIED or the caller's Membership is not ACTIVE according to the E... | 2.2, 7.1, 7.4 | 7.1, 7.4 | integration, unit, property |
| FR-020 | Reserve saga and compen... | WHEN the Reserve_Saga's DonationReserved event is consumed and accepted by Donation_Service, THE Reserva... | **none** | **none** | - |
| FR-021 | Reserve saga and compen... | WHEN the Reservation_Service consumes a ReservationRejectedByDonation event referencing one of its own R... | 4.6, 7.2 | 7.2 | lifecycle |
| FR-022 | Reserve saga and compen... | THE Reservation_Service SHALL record eventId of every consumed event in its Inbox, in the same transacti... | 4.6, 4.8, 4.9 | 4.8, 4.9 | integration, messaging, property |
| FR-023 | Reserve saga and compen... | IF a consumed event's aggregateVersion for a donation is older than or equal to a version the Reservatio... | 4.6, 4.8, 4.9 | 4.8, 4.9 | integration, messaging, property |
| FR-030 | Acceptance and donor ap... | WHEN an NGO_Admin or NGO_Staff of the reserving organization confirms acceptance of a RESERVED reservati... | 2.1, 2.4, 2.5, 9.1, 9.3 | 2.4, 2.5, 9.1, 9.3 | lifecycle, unit, property |
| FR-031 | Acceptance and donor ap... | WHILE a RESERVED reservation's Fulfillment_Mode is NGO_SELF_PICKUP and donor approval is required by def... | 2.1, 2.4, 2.5, 9.2, 9.3 | 2.4, 2.5, 9.2, 9.3 | lifecycle, unit, property |
| FR-032 | Acceptance and donor ap... | WHEN a Donor_Admin or Donor_Staff records Donor_Approval for a RESERVED, NGO_SELF_PICKUP reservation, TH... | 9.2, 9.3, 9.4 | 9.2, 9.3, 9.4 | unit, property |
| FR-033 | Acceptance and donor ap... | IF a Donor_Admin or Donor_Staff withholds Donor_Approval (explicit denial, not mere inaction), THEN THE... | 9.2, 9.3, 9.4 | 9.2, 9.3, 9.4 | unit, property |
| FR-034 | Acceptance and donor ap... | IF an acceptance or Donor_Approval action targets a Reservation not in status RESERVED, THEN THE Reserva... | 2.1, 2.5, 9.1, 9.2, 9.3 | 2.5, 9.1, 9.2, 9.3 | property, unit |
| FR-035 | Acceptance and donor ap... | THE Reservation_Service SHALL NOT read, store or forward any exact pickup address or exact organization... | 9.2, 9.3, 9.4 | 9.2, 9.3, 9.4 | unit, property |
| FR-040 | Cancellation and release | WHEN an NGO_Admin or NGO_Staff of the reserving organization cancels a Reservation in status RESERVED or... | 2.1, 2.4, 2.5, 10.1, 10.3 | 2.4, 2.5, 10.1, 10.3 | lifecycle, unit, property |
| FR-041 | Cancellation and release | WHEN a Donor_Admin or Donor_Staff of the donating organization cancels a Reservation in status RESERVED... | 2.1, 2.4, 2.5, 10.1, 10.3 | 2.4, 2.5, 10.1, 10.3 | lifecycle, unit, property |
| FR-042 | Cancellation and release | IF a cancellation targets a Reservation not in status RESERVED or ACCEPTED, THEN THE Reservation_Service... | 2.1, 2.4, 2.5, 10.1 | 2.4, 2.5, 10.1 | lifecycle, unit, property |
| FR-043 | Cancellation and release | THE Reservation_Service SHALL NOT silently release or cancel a Reservation outside the transitions and t... | 10.1, 10.3 | 10.1, 10.3 | unit, property |
| FR-044 | Cancellation and release | WHEN two cancellation requests for the same Reservation are submitted concurrently, THE Reservation_Serv... | 4.2, 10.2, 10.3 | 10.2, 10.3 | concurrency, database, property |
| FR-045 | Cancellation and release | WHEN a Reservation is cancelled, THE Reservation_Service SHALL make the donation reservable again only i... | 4.7 | 4.7 | contract |
| FR-050 | Expiry | WHILE a Reservation is in status RESERVED or ACCEPTED and the configured collection deadline for that do... | 2.1, 2.4, 2.5, 11.1, 11.3 | 2.4, 2.5, 11.1, 11.2, 11.3 | lifecycle, unit, property, integration, database |
| FR-051 | Expiry | IF the configured deadline-check interval is not set, THEN THE Reservation_Service SHALL NOT run the sch... | 1.1, 11.1 | 1.1, 11.1, 12.3 | unit |
| FR-052 | Expiry | WHEN the scheduled process evaluates two Reservations whose deadlines have both passed, THE Reservation_... | 11.1, 11.2, 11.3 | 11.1, 11.2, 11.3 | unit, integration, database, property |
| FR-053 | Expiry | THE Reservation_Service SHALL run the expiry check idempotently, such that running it twice in immediate... | 11.1, 11.2, 11.3 | 11.1, 11.2, 11.3 | unit, integration, database, property |
| FR-060 | No-show | WHEN an NGO_Admin, NGO_Staff, Donor_Admin or Donor_Staff with a role permitted to report it records that... | 2.1, 2.4, 2.5, 12.1, 12.3, 12.4 | 2.4, 2.5, 12.1, 12.3, 12.4 | lifecycle, unit, property |
| FR-061 | No-show | THE Reservation_Service SHALL record a No_Show_Record as a fact only, with no automatic penalty, consequ... | 12.1, 12.3, 12.4 | 12.1, 12.3, 12.4 | unit, property |
| FR-062 | No-show | WHEN the organization recorded against a No_Show_Record submits an appeal with a statement within the co... | 2.2, 2.4, 12.2, 12.3, 12.4 | 2.4, 12.2, 12.3, 12.4 | lifecycle, unit, property |
| FR-063 | No-show | WHEN a Platform_Admin resolves an appeal by upholding or overturning the No_Show_Record, THE Reservation... | 2.2, 2.4, 12.2, 12.3, 12.4 | 2.4, 12.2, 12.3, 12.4 | lifecycle, unit, property |
| FR-064 | No-show | IF the configured appeal window or configured pickup window is not set, THEN THE Reservation_Service SHA... | 1.1, 12.1, 12.2, 12.3, 12.4 | 1.1, 11.1, 12.1, 12.2, 12.3, 12.4 | unit, property |
| FR-065 | No-show | THE Reservation_Service SHALL make repeated no-show patterns visible to Platform_Admin for manual review... | 12.2, 12.3, 12.4 | 12.2, 12.3, 12.4 | unit, property |
| SEC-001 | SEC | THE Reservation_Service SHALL authenticate every /api/v1 request through the shared user-token middlewar... | 6.1, 6.4 | 6.1, 6.4 | unit |
| SEC-002 | SEC | THE Reservation_Service SHALL authorize every /api/v1 request on account status, Membership, role, organ... | 6.4 | 6.4 | unit |
| SEC-003 | SEC | THE Reservation_Service SHALL scope every reservation-owned query by the caller's organization membershi... | 2.3, 4.2, 4.7, 6.2, 6.4, 6.5, 14.4 | 4.7, 6.4, 6.5, 14.4 | contract, unit, property |
| SEC-004 | SEC | IF a caller references a Reservation that belongs to neither their organization as NGO nor their organiz... | 4.2, 6.2, 6.4, 6.5, 14.4 | 6.4, 6.5, 14.1, 14.4 | unit, property |
| SEC-005 | SEC | THE Reservation_Service SHALL authenticate every /internal/v1 request through a Service_Token verified b... | 6.3, 6.4, 6.5, 14.3, 14.4 | 6.3, 6.4, 6.5, 14.4 | unit, property |
| SEC-006 | SEC | THE Reservation_Service SHALL authenticate every outbound call it makes to Donation_Service, Organizatio... | 4.5, 6.4, 6.5, 14.4 | 6.4, 6.5, 14.4 | unit, property |
| SEC-007 | SEC | THE Reservation_Service SHALL configure the reservation_rt role with DML on its own schema and no DDL, r... | 3.3, 3.4 | 3.4 | integration, database |
| SEC-008 | SEC | THE Reservation_Service SHALL grant reservation_rt only INSERT and SELECT on audit_event and status_hist... | 3.3, 3.4 | 3.4 | integration, database |
| SEC-009 | SEC | THE Reservation_Service SHALL rate-limit the reserve, accept, cancel and no-show-appeal routes through t... | **none** | **none** | - |
| PRV-001 | PRV | THE Reservation_Service SHALL NOT store, log, return in an event, or return in any API response, an exac... | 15.1, 15.3 | 15.1, 15.3 | contract, privacy, property |
| PRV-002 | PRV | THE Reservation_Service SHALL record a Consent_Record for every Donor_Approval grant (user, purpose, pol... | 9.2, 9.4 | 9.2, 9.4 | unit, property |
| PRV-003 | PRV | THE Reservation_Service SHALL keep decision reasons and appeal statements visible only to the reservatio... | 15.1, 15.3 | 15.1, 15.3 | contract, privacy, property |
| PRV-004 | PRV | THE Reservation_Service SHALL set Cache-Control: no-store on every response that contains a Status_Histo... | 14.2 | **none** | - |

#### PL-008 fulfillment-delivery (82 critical rows)

| ID | Class | Requirement (abridged) | Task IDs | Planned verification tasks | Kinds |
|---|---|---|---|---|---|
| FR-001 | Creation and consumed e... | WHEN the Fulfillment_Service consumes ReservationAccepted, THE Fulfillment_Service SHALL fetch the Donat... | 4.5, 4.9, 7.1 | 4.9, 7.1, 7.4 | property, messaging, integration, unit, concurrency |
| FR-002 | Creation and consumed e... | THE Fulfillment_Service SHALL enforce at most one Fulfillment per reservation through a unique constrain... | 3.2, 4.9, 7.1, 7.4 | 4.9, 7.1, 7.4 | property, messaging, integration, unit, concurrency |
| FR-003 | Creation and consumed e... | IF the Donation snapshot call fails while processing ReservationAccepted, THEN THE Fulfillment_Service S... | 7.1 | 7.1 | integration, unit |
| FR-004 | Creation and consumed e... | WHEN the Fulfillment_Service consumes PickupDetailsAuthorized, THE Fulfillment_Service SHALL store a Pic... | 4.6, 7.2 | 7.2 | unit |
| FR-005 | Creation and consumed e... | WHEN the Fulfillment_Service consumes ReservationCancelled or ReservationExpired for a Fulfillment in a... | 2.1, 2.6, 2.7, 4.6, 7.3 | 2.6, 2.7, 7.3, 18.3 | lifecycle, unit, property, privacy, integration, database |
| FR-006 | Creation and consumed e... | WHEN the Fulfillment_Service consumes ReservationCancelled, ReservationExpired or DonationCancelled for... | 2.1, 2.6, 2.7, 4.6, 7.3 | 2.6, 2.7, 7.3 | lifecycle, unit, property, privacy, integration |
| FR-007 | Creation and consumed e... | WHEN the Fulfillment_Service consumes OrganizationSuspended or a MembershipChanged that removes a member... | 2.1, 2.6, 2.7, 4.6, 7.3 | 2.6, 2.7, 7.3, 18.3 | lifecycle, unit, property, privacy, integration, database |
| FR-008 | Creation and consumed e... | WHEN the Fulfillment_Service consumes DonationPaused, THE Fulfillment_Service SHALL set the Hold on ever... | 2.1, 2.6, 2.7, 4.6, 7.3 | 2.6, 2.7, 7.3 | lifecycle, unit, property, privacy, integration |
| FR-009 | Creation and consumed e... | THE Fulfillment_Service SHALL record every consumed eventId in the Inbox in the same transaction as the... | 4.6, 4.9 | 4.9, 7.1, 7.4 | property, messaging, integration, unit, concurrency |
| FR-010 | NGO self-collection | WHEN an NGO_Admin or NGO_Staff with an ACTIVE Membership in the Recipient_Organization designates an ACT... | 2.1, 2.6, 2.7, 9.1 | 2.6, 2.7, 9.1 | lifecycle, unit, property, privacy, integration |
| FR-011 | NGO self-collection | IF the Pickup_Authorization for the reservation does not exist, THEN THE Fulfillment_Service SHALL rejec... | 9.1 | 9.1 | integration, unit |
| FR-012 | NGO self-collection | WHEN the Collector is replaced while the status is COLLECTOR_DESIGNATED, THE Fulfillment_Service SHALL r... | 9.1 | 9.1 | integration, unit |
| FR-013 | NGO self-collection | IF the designated user is not an ACTIVE member of the Recipient_Organization according to a live Organiz... | 4.5, 9.1 | 9.1 | integration, unit |
| FR-020 | Delivery task and assig... | WHEN a DELIVERY_PARTNER Fulfillment is created, THE Fulfillment_Service SHALL create one Delivery_Task i... | 10.1 | **none** | - |
| FR-021 | Delivery task and assig... | WHEN a Platform_Admin assigns a TASK_OPEN Delivery_Task to an ACTIVE Delivery_Operator of a VERIFIED Del... | 10.2 | 10.2 | integration, unit |
| FR-022 | Delivery task and assig... | WHEN a Delivery_Admin assigns a Delivery_Operator of the Delivery_Admin's own organization to a task tha... | 10.2 | 10.2 | integration, unit |
| FR-023 | Delivery task and assig... | WHERE the policy deliverySelfAssignmentEnabled is set to true, WHEN a Delivery_Admin of a VERIFIED Deliv... | 10.1 | **none** | - |
| FR-024 | Delivery task and assig... | THE Fulfillment_Service SHALL enforce at most one current Assignment per Delivery_Task through a partial... | 3.2, 10.2, 10.5, 10.6 | 10.2, 10.5, 10.6 | integration, unit, concurrency, property |
| FR-025 | Delivery task and assig... | WHEN the assigned Delivery_Operator accepts a TASK_ASSIGNED task, THE Fulfillment_Service SHALL set OPER... | 2.1, 2.6, 2.7, 10.3 | 2.6, 2.7 | lifecycle, unit, property, privacy |
| FR-026 | Delivery task and assig... | WHEN a Platform_Admin, or a Delivery_Admin of the assigned organization, reassigns a task in TASK_ASSIGN... | 2.1, 2.6, 2.7, 10.4 | 2.6, 2.7, 10.4 | lifecycle, unit, property, privacy, integration, database |
| FR-027 | Delivery task and assig... | THE Fulfillment_Service SHALL verify on every assignment, accept and operator action, through a live Org... | 4.5, 10.2 | 10.2 | integration, unit |
| FR-028 | Delivery task and assig... | IF a reassignment is requested for a task in PICKUP_CONFIRMED or any later status, THEN THE Fulfillment_... | 2.1, 2.6, 2.7, 10.4 | 2.6, 2.7, 10.4 | lifecycle, unit, property, privacy, integration, database |
| FR-030 | Consent | WHEN a Donor_Admin or Donor_Staff of the donating organization records pickup consent for a DELIVERY_PAR... | 9.2 | **none** | - |
| FR-031 | Consent | THE Fulfillment_Service SHALL create no LocationAccessGrant unless a Consent_Record for it exists, enfor... | 9.3, 18.4 | 9.3, 18.4 | property, database, privacy |
| FR-032 | Consent | IF the required consent for a grant is missing, THEN THE Fulfillment_Service SHALL create no grant, and... | 9.3, 18.4 | 9.3, 18.4 | property, database, privacy |
| FR-040 | OTP | WHEN the Collector or the assigned operator requests a PICKUP OTP, or an ACTIVE member of the Recipient_... | 2.3, 2.6, 2.7, 4.7, 12.1 | 2.6, 2.7, 12.1, 12.2 | lifecycle, unit, property, privacy, integration |
| FR-041 | OTP | IF the OTP policy (format, lifetime, maximum attempts) is not configured, THEN THE Fulfillment_Service S... | 1.1, 12.1 | 1.1, 12.1 | unit, integration |
| FR-042 | OTP | WHEN a verifier submits a code, THE Fulfillment_Service SHALL compare it to the stored hash in constant... | 2.3, 2.6, 2.7, 4.7, 12.2 | 2.6, 2.7, 12.2 | lifecycle, unit, property, privacy, integration |
| FR-043 | OTP | IF the attempt limit is reached, THEN THE Fulfillment_Service SHALL lock the OTP and respond OTP_ATTEMPT... | 2.3, 2.6, 2.7, 12.2 | 2.6, 2.7, 12.2 | lifecycle, unit, property, privacy, integration |
| FR-044 | OTP | WHEN a new OTP of the same purpose is issued, a Collector or operator changes, or the Fulfillment is can... | 12.1 | 12.1 | integration, unit |
| FR-045 | OTP | THE Fulfillment_Service SHALL keep the OTP plaintext and hash out of logs, events, audit metadata, notif... | 2.3, 4.7, 12.1, 12.2, 12.3 | 12.1, 12.2, 12.3 | integration, unit, property, privacy |
| FR-050 | Pickup, handover, partn... | WHEN a Donor_Admin or Donor_Staff of the donating organization submits a valid PICKUP OTP for a Fulfillm... | 2.1, 2.6, 2.7, 13.1 | 2.6, 2.7 | lifecycle, unit, property, privacy |
| FR-051 | Pickup, handover, partn... | WHEN a Donor_Admin or Donor_Staff confirms Handover for a PICKUP_CONFIRMED Fulfillment with a handed-ove... | 2.1, 2.2, 2.6, 2.7, 13.1, 13.3 | 2.6, 2.7, 13.3 | lifecycle, unit, property, privacy |
| FR-052 | Pickup, handover, partn... | WHEN the assigned operator confirms Partner_Pickup for a HANDED_OVER delivery Fulfillment with a quantit... | 2.1, 2.2, 2.6, 2.7, 13.2, 13.3 | 2.6, 2.7, 13.3 | lifecycle, unit, property, privacy |
| FR-053 | Pickup, handover, partn... | WHEN the assigned operator confirms Drop_Off for a PICKED_UP Fulfillment with a valid DROPOFF OTP and a... | 2.1, 2.2, 2.6, 2.7, 13.2, 13.3 | 2.6, 2.7, 13.2, 13.3, 14.1 | lifecycle, unit, property, privacy, integration |
| FR-054 | Pickup, handover, partn... | WHEN an NGO_Admin or NGO_Staff with an ACTIVE Membership in the Recipient_Organization confirms Receipt... | 2.1, 2.2, 2.6, 2.7, 13.3, 14.1 | 2.6, 2.7, 13.1, 13.2, 13.3, 14.1, 16.3 | lifecycle, unit, property, privacy, integration |
| FR-055 | Pickup, handover, partn... | IF a Handover, Partner_Pickup, Drop_Off or Receipt is submitted by a user who is not the party named for... | 13.1, 13.2, 14.1 | 14.1 | integration, unit |
| FR-056 | Pickup, handover, partn... | WHEN the same confirmation is replayed with the same Idempotency_Key and payload, THE Fulfillment_Servic... | 2.5, 4.3, 13.1, 13.2, 14.1, 14.4 | 14.1, 14.3, 14.4 | integration, unit, property, concurrency |
| FR-057 | Pickup, handover, partn... | IF a quantity violates the bounds of FR-051 to FR-054, THEN THE Fulfillment_Service SHALL respond VALIDA... | 2.2, 2.6, 2.7, 13.1, 13.2, 13.3, 14.1 | 2.6, 2.7, 13.1, 13.2, 13.3, 14.1 | lifecycle, unit, property, privacy, integration |
| FR-058 | Reconciliation | WHEN a declared quantity differs from the previous stage's declared quantity (handedOver against reserve... | 2.2, 2.6, 2.7, 13.1, 13.2, 13.3, 14.1 | 2.6, 2.7, 13.1, 13.2, 13.3, 14.1 | lifecycle, unit, property, privacy, integration |
| FR-059 | Reconciliation | WHEN a discrepancy is recorded, THE Fulfillment_Service SHALL store the reason in the Fulfillment schema... | 2.2, 2.7, 3.4, 13.1, 13.2, 13.3, 14.1, 16.3, +1 more | 2.7, 3.4, 13.1, 13.2, 13.3, 14.1, 16.3, 16.4 | property, privacy, integration, unit |
| FR-060 | Completion | WHEN Receipt is confirmed and no Hold is set and every required Reconciliation_Reason exists, THE Fulfil... | 14.1, 14.4 | 14.1, 14.4 | integration, unit, property |
| FR-061 | Completion | WHEN a Hold clears through Incident resolution with outcome RESUME on a Fulfillment in RECEIPT_CONFIRMED... | 2.1, 2.6, 2.7, 14.1, 14.2, 14.4 | 2.6, 2.7, 14.1, 14.4, 16.1 | lifecycle, unit, property, privacy, integration |
| FR-062 | Completion | THE Fulfillment_Service SHALL emit DonationCompleted only after a recorded Receipt, with verifiedQuantit... | 14.1, 14.4 | 14.1, 14.4 | integration, unit, property |
| FR-063 | Completion | THE Fulfillment_Service SHALL enforce at most one DonationCompleted per Fulfillment through a unique con... | 3.2, 14.1, 14.3, 14.4 | 14.1, 14.3, 14.4 | integration, unit, concurrency, property |
| FR-070 | Evidence | WHEN an authorized party of a Fulfillment uploads an Evidence_Item, THE Fulfillment_Service SHALL valida... | 4.10, 4.8, 17.1 | 4.10, 17.1 | property, integration, unit |
| FR-071 | Evidence | WHEN a party requests evidence, THE Fulfillment_Service SHALL return metadata and a short-lived Signed_U... | 4.8, 17.1 | 17.1 | integration, unit |
| FR-072 | Evidence | IF the evidence limits (maximum size, allowed content types, signed-URL lifetime) are not configured, TH... | 1.1, 4.10, 17.1 | 1.1, 4.10, 17.1 | unit, property, integration |
| FR-073 | Evidence | THE Fulfillment_Service SHALL NOT send evidence to the AI Intelligence Service and SHALL NOT derive any... | 17.1, 17.2 | 17.1, 17.2 | integration, unit |
| FR-080 | Incidents, failed picku... | WHEN a party of a Fulfillment opens an Incident with a type and a reason, THE Fulfillment_Service SHALL... | 16.1 | 16.1 | integration, unit |
| FR-081 | Incidents, failed picku... | WHEN a donor member, a Collector or the assigned operator reports a failed pickup in a status before HAN... | 2.1, 2.6, 2.7, 16.2, 20.4 | 2.6, 2.7, 20.4 | lifecycle, unit, property, privacy |
| FR-082 | Incidents, failed picku... | WHEN a Platform_Admin resolves an Incident with an outcome RESUME or TERMINATE and a reason, THE Fulfill... | 2.1, 2.6, 2.7, 16.1, 16.4 | 2.6, 2.7, 16.1, 16.4 | lifecycle, unit, property, privacy, integration |
| FR-083 | Incidents, failed picku... | WHERE the policy materialDiscrepancyThreshold is configured, WHEN a discrepancy exceeds it, THE Fulfillm... | 16.2 | **none** | - |
| FR-084 | Incidents, failed picku... | WHEN a Platform_Admin reopens a FAILED_PICKUP delivery Fulfillment, THE Fulfillment_Service SHALL set TA... | 2.1, 2.6, 2.7, 10.3 | 2.6, 2.7 | lifecycle, unit, property, privacy |
| FR-085 | Incidents, failed picku... | THE Fulfillment_Service SHALL apply no automatic penalty, exclusion or reputation change to any organiza... | 16.2 | **none** | - |
| FR-086 | Incidents, failed picku... | THE Fulfillment_Service SHALL NOT change a Reservation or a Donation directly after a terminal failure.... | 16.2 | **none** | - |
| FR-090 | Location access grants... | THE Fulfillment_Service SHALL store each LocationAccessGrant with the reservation and task identifiers,... | **none** | **none** | - |
| FR-091 | Location access grants... | THE Fulfillment_Service SHALL create grants only at these points: SELF_PICKUP_ADDRESS on Collector desig... | **none** | **none** | - |
| FR-092 | Location access grants... | THE Fulfillment_Service SHALL set expiresAt from the policy locationGrantTtlSeconds. IF the policy is un... | 1.1 | 1.1 | unit |
| FR-093 | Location access grants... | WHEN GET /api/v1/reservations/{id}/pickup-details or GET /api/v1/delivery-tasks/{id}/route-details is re... | 2.4, 2.6, 2.7, 4.5, 18.1, 18.4 | 2.6, 2.7, 7.3, 18.1, 18.3, 18.4 | lifecycle, unit, property, privacy, integration, database |
| FR-094 | Location access grants... | WHEN every check of FR-093 passes, THE Fulfillment_Service SHALL call the owner's /internal/v1 private-l... | 4.5, 18.1 | 18.1 | integration, privacy, unit |
| FR-095 | Location access grants... | THE Fulfillment_Service SHALL never log a Disclosure, place it in a URL, an event, a notification, an au... | 18.1 | 18.1 | integration, privacy, unit |
| FR-096 | Location access grants... | WHEN a Disclosure succeeds, THE Fulfillment_Service SHALL write an Audit_Event with actor, grant, purpos... | 18.2 | 18.2 | integration, database, unit |
| FR-097 | Location access grants... | WHEN a grant ends because of reassignment, operator or member removal, organization suspension, cancella... | 18.3, 18.4 | 10.4, 18.3, 18.4 | privacy, database, property, integration, unit |
| FR-098 | Location access grants... | IF the caller is not a party of the Fulfillment (not its Recipient_Organization, donor, assigned operato... | 2.4, 2.6, 2.7, 6.2, 18.1, 18.4 | 2.6, 2.7, 14.1, 16.1, 18.1, 18.4, 20.1 | lifecycle, unit, property, privacy, integration |
| FR-099 | Location access grants... | IF the owner service, Organization_Service or Reservation_Service is unavailable during a Disclosure, TH... | 4.5, 18.1 | 18.1 | integration, privacy, unit |
| FR-100 | Location access grants... | THE Fulfillment_Service SHALL disclose to a Delivery_Operator only the address belonging to the stage th... | 2.4, 2.6, 2.7, 18.1, 18.4 | 2.6, 2.7, 18.1, 18.4 | lifecycle, unit, property, privacy, integration |
| FR-101 | Location access grants... | THE Fulfillment_Service SHALL disclose the self-pickup address only to the designated Collector, not to... | 2.4, 2.6, 2.7, 18.1, 18.4 | 2.6, 2.7, 18.1, 18.4 | lifecycle, unit, property, privacy, integration |
| FR-102 | Location access grants... | THE Fulfillment_Service SHALL rate-limit the two Disclosure routes through the Gateway sensitive class a... | 18.1, 18.2 | 18.1, 18.2 | integration, privacy, unit, database |
| SEC-001 | SEC | THE Fulfillment_Service SHALL authenticate every /api/v1 request with the shared user-token middleware a... | 6.1, 6.2 | 6.1 | unit |
| SEC-002 | SEC | THE Fulfillment_Service SHALL scope every Fulfillment-owned query by the caller's party relationship, wi... | 2.5, 4.2, 6.2 | **none** | - |
| SEC-003 | SEC | THE Fulfillment_Service SHALL authenticate every /internal/v1 request with a Service_Token checked for a... | 6.3 | 6.3 | unit |
| SEC-004 | SEC | THE Fulfillment_Service SHALL configure fulfillment_rt with DML on its own schema and no DDL, fulfillmen... | 3.3 | 3.3 | integration, contract, database |
| SEC-005 | SEC | THE Fulfillment_Service SHALL grant fulfillment_rt only INSERT and SELECT on audit_event, status_history... | 3.3 | 3.3 | integration, contract, database |
| SEC-006 | SEC | THE Fulfillment_Service SHALL store OTPs only as HMAC hashes with a server-side secret that never appear... | 4.7 | **none** | - |
| SEC-007 | SEC | THE Fulfillment_Service SHALL accept evidence only through the validation of FR-070 and SHALL keep Stora... | 4.8 | **none** | - |
| SEC-008 | SEC | THE Fulfillment_Service SHALL rate-limit OTP issuance, OTP verification, Disclosure and evidence upload... | 18.2 | 18.2 | integration, database, unit |
| SEC-009 | SEC | THE Fulfillment_Service SHALL perform no administrator impersonation. A Platform_Admin acts under their... | **none** | **none** | - |
| PRV-001 | PRV | THE Fulfillment_Service SHALL NOT store, log, return (outside the two Disclosure routes), or put in an e... | 21.1, 21.3 | 21.1, 21.3 | contract, privacy, property |
| PRV-002 | PRV | THE Fulfillment_Service SHALL keep Reconciliation_Reasons, Incident reasons and failure reasons visible... | 21.1, 21.3 | 21.1, 21.3 | contract, privacy, property |
| PRV-003 | PRV | THE Fulfillment_Service SHALL set Cache-Control: no-store on every Disclosure, every OTP issuance respon... | **none** | 1.2, 12.1, 17.1, 18.1 | concurrency, unit, integration, privacy |
| PRV-004 | PRV | THE Fulfillment_Service SHALL give a Delivery_Partner view of an open task that carries only approximate... | **none** | **none** | - |

#### PL-009 notification-activity (29 critical rows)

| ID | Class | Requirement (abridged) | Task IDs | Planned verification tasks | Kinds |
|---|---|---|---|---|---|
| FR-001 | Event consumption and n... | WHEN the Notification_Service receives a Source_Event of a type listed in "Event consumption inventory"... | 7.1, 7.5 | 7.1, 7.5, 7.6 | unit, property, concurrency, integration, messaging |
| FR-002 | Event consumption and n... | IF an incoming event's (eventId, consumer) pair is already recorded in the Inbox, THEN THE Notification_... | 7.1, 7.5 | 7.1, 7.5, 7.6 | unit, property, concurrency, integration, messaging |
| FR-003 | Event consumption and n... | IF an incoming event fails JSON Schema validation against its registered libs/contracts/events/<EventTyp... | 7.2, 7.3, 7.4, 7.6, 11.3 | 7.2, 7.3, 7.4, 7.6, 11.3 | concurrency, integration, messaging |
| FR-004 | Event consumption and n... | WHEN a Source_Event is successfully consumed, THE Notification_Service SHALL resolve zero, one or more R... | 2.6, 7.1, 7.3, 7.4 | 2.6, 7.1, 7.6 | property, database, unit, concurrency, integration, messaging |
| FR-005 | Event consumption and n... | WHEN at least one Recipient is resolved for a Source_Event and that Recipient's Preference for the Notif... | 7.1 | 7.1, 7.6 | unit, concurrency, integration, messaging |
| FR-006 | Event consumption and n... | IF a Recipient's Preference for the Notification_Type's Notification_Category disables the IN_APP Channe... | 2.6, 7.1 | 2.6, 7.1 | property, database, unit |
| FR-007 | Event consumption and n... | THE Notification_Service SHALL apply exactly the Role_Target of each Notification_Type, so that a Notifi... | 2.1, 2.5, 2.6 | 2.1, 2.5, 2.6 | database, unit, property |
| FR-008 | Event consumption and n... | WHEN an event handler throws (for example on a transient database error) rather than failing schema vali... | 7.2, 7.6 | 7.6 | concurrency, integration, messaging |
| FR-009 | Event consumption and n... | THE Notification_Service SHALL process redelivery of the same event after a Dead_Letter or retry exhaust... | 7.1, 7.5 | 7.1, 7.5, 7.6 | unit, property, concurrency, integration, messaging |
| FR-020 | Templates and rendering | THE Notification_Service SHALL store one or more Template versions per Notification_Type and Locale, eac... | 2.3, 2.7, 3.1, 9.8 | 2.7, 3.1, 9.8 | property, contract, unit |
| FR-021 | Templates and rendering | IF a Template references a Placeholder_Field not on that Notification_Type's reviewed allow-list, THEN T... | 2.4, 2.5, 2.7, 9.8 | 2.4, 2.5, 2.7, 9.8 | unit, property |
| FR-022 | Templates and rendering | THE Notification_Service SHALL render a Notification's title and body at creation time from the Template... | 2.3, 2.7, 9.8 | 2.7, 9.8 | property, unit |
| FR-023 | Templates and rendering | WHEN no Template exists for a Notification_Type and the Recipient's resolved Locale, THE Notification_Se... | 1.1, 7.1, 7.5 | 1.1, 7.1, 7.5 | unit, property |
| FR-024 | Templates and rendering | THE Notification_Service SHALL construct every Deep_Link from a fixed per-Notification_Type route patter... | 2.3, 2.4, 2.5, 2.7, 9.8 | 2.3, 2.5, 2.7, 9.8, 11.1 | unit, property, privacy |
| FR-060 | Audit | THE Notification_Service SHALL write an Audit_Event, in the same transaction as the change, for every Pr... | 4.4, 9.6, 9.8, 11.2 | 9.6, 9.8, 11.2 | unit, integration |
| FR-061 | Audit | THE Notification_Service SHALL emit AuditEventRecorded through the Outbox for every Audit_Event, with a... | 4.4, 9.6, 9.8, 11.2 | 9.6, 9.8, 11.2 | unit, integration |
| SEC-001 | SEC | THE Notification_Service SHALL authenticate every /api/v1 request through the shared user-token middlewa... | 6.1, 6.2 | 6.1, 6.2 | unit |
| SEC-002 | SEC | THE Notification_Service SHALL authorize every /api/v1 request on the caller's own Recipient identity an... | 6.1, 6.2 | 6.1, 6.2 | unit |
| SEC-003 | SEC | THE Notification_Service SHALL scope every Notification and Preference query by the authenticated caller... | 4.2, 6.1, 9.1, 9.2 | 6.1, 9.1, 9.2 | unit, property |
| SEC-004 | SEC | IF a caller references a Notification that belongs to another Recipient, THEN THE Notification_Service S... | 4.2, 4.5, 9.1, 9.2 | 4.5, 9.1, 9.2 | integration, unit, property |
| SEC-005 | SEC | THE Notification_Service SHALL authenticate any future /internal/v1 route it adds through a Service_Toke... | **none** | **none** | - |
| SEC-006 | SEC | THE Notification_Service SHALL configure the notification_rt role with DML on its own schema and no DDL,... | 3.3 | 3.3 | integration, database |
| SEC-007 | SEC | THE Notification_Service SHALL grant notification_rt only INSERT and SELECT on audit_event, so that upda... | 3.3, 11.2 | 3.3, 11.2 | integration, database |
| SEC-008 | SEC | THE Notification_Service SHALL rate-limit the Preference-write and mark-all-read routes through the Gate... | **none** | **none** | - |
| PRV-001 | PRV | THE Notification_Service SHALL never include a private address, phone number, email address, Invitation_... | 2.7, 2.8, 7.4, 11.1 | 2.3, 2.7, 2.8, 11.1 | property, privacy |
| PRV-002 | PRV | THE Notification_Service SHALL validate every rendered Notification and every registered Template agains... | 2.4, 2.7, 2.8, 11.1 | 2.3, 2.4, 2.7, 2.8, 11.1 | property, privacy |
| PRV-003 | PRV | THE Notification_Service SHALL keep every Notification Projection non-authoritative: creating, updating... | **none** | **none** | - |
| PRV-004 | PRV | THE Notification_Service SHALL never return a Recipient's Notification, Activity_Feed entry or Preferenc... | 11.1 | 11.1 | privacy |
| PRV-005 | PRV | THE Notification_Service SHALL keep event payload field names it consumes or emits clear of the forbidde... | 11.1 | 11.1 | privacy |

#### PL-010 impact-dashboards (41 critical rows)

| ID | Class | Requirement (abridged) | Task IDs | Planned verification tasks | Kinds |
|---|---|---|---|---|---|
| FR-001 | Event consumption and p... | THE Impact_Service SHALL consume DonationPublished, DonationReserved, FulfillmentPickedUp, FulfillmentDe... | 5.1, 5.2 | 5.1, 5.2 | messaging, property |
| FR-002 | Event consumption and p... | WHEN an already-processed eventId is delivered again to the same consumer, THE Impact_Service SHALL appl... | 5.1, 5.2 | 5.1, 5.2 | messaging, property |
| FR-003 | Event consumption and p... | THE Impact_Service SHALL store Listed_Quantity, Reserved_Quantity, Handed_Over_Quantity, Partner_Collect... | 2.1, 2.2, 2.3 | 2.2, 2.3 | lifecycle, property |
| FR-004 | Event consumption and p... | WHEN FulfillmentDelivered is consumed, THE Impact_Service SHALL update Delivered_Quantity and SHALL NOT... | 2.2, 2.3 | 2.2, 2.3 | lifecycle, property |
| FR-005 | Event consumption and p... | WHEN RecipientReceiptConfirmed is consumed, THE Impact_Service SHALL set Recipient_Confirmed_Quantity fo... | 2.3, 2.4 | 2.2, 2.3, 2.4 | property, unit, lifecycle |
| FR-006 | Event consumption and p... | WHEN DonationCompleted is consumed for a donation whose Recipient_Confirmed_Quantity is set, THE Impact_... | 2.4, 2.5, 4.4, 5.8 | 2.2, 2.3, 2.4, 2.5 | unit, property, lifecycle |
| FR-007 | Event consumption and p... | IF DonationCompleted is consumed for a donation whose Recipient_Confirmed_Quantity is not set, THEN THE... | 2.4, 2.5, 11.2 | 2.4, 2.5, 11.2 | unit, property |
| FR-008 | Event consumption and p... | WHEN QuantityDiscrepancyReported is consumed for a donation whose Verified_Completed_Quantity is already... | 2.6, 2.7, 4.3 | 2.6, 2.7, 13.3 | unit, property |
| FR-009 | Event consumption and p... | WHEN QuantityDiscrepancyReported is consumed for a donation whose Verified_Completed_Quantity is not yet... | 2.6, 2.7 | 2.6, 2.7 | unit, property |
| FR-010 | Event consumption and p... | WHEN ReservationCancelled, ReservationExpired, DonationCancelled or DonationExpired is consumed for a do... | 2.6, 2.8, 5.6 | 2.6, 2.8, 5.6 | unit, property |
| FR-011 | Event consumption and p... | THE Impact_Service SHALL derive every Dashboard_Projection and report figure only from consumed Source_E... | 14.3 | 14.3 | unit |
| FR-012 | Event consumption and p... | THE Impact_Service SHALL record, for each Dashboard_Projection row, the source event's occurredAt and ag... | 2.2, 2.9 | 2.2, 2.9 | lifecycle, property |
| FR-013 | Event consumption and p... | IF a message fails schema validation or exhausts bounded retries, THEN THE Impact_Service SHALL route it... | **none** | **none** | - |
| FR-020 | Dashboards | THE Impact_Service SHALL serve a donor dashboard limited to donations whose donorOrganizationId is in th... | 4.2, 7.2, 10.1 | 4.2, 7.1, 7.2, 10.1 | integration, messaging, property, database, contract |
| FR-021 | Dashboards | THE Impact_Service SHALL serve an NGO dashboard limited to reservations whose ngoOrganizationId is in th... | 4.2, 7.2, 10.1 | 4.2, 7.2, 10.1 | integration, messaging, property, database, contract |
| FR-022 | Dashboards | THE Impact_Service SHALL serve a delivery-partner dashboard limited to fulfillment tasks whose assigned... | 4.2, 7.2, 10.1 | 4.2, 7.2, 10.1 | integration, messaging, property, database, contract |
| FR-023 | Dashboards | THE Impact_Service SHALL serve a platform-admin dashboard showing cross-organization totals of every tra... | 4.2, 7.2, 10.2 | 4.2, 7.1, 7.2, 7.3, 7.4, 10.2, 13.2 | integration, messaging, property, database, unit, privacy |
| FR-024 | Dashboards | WHERE the caller holds an Admin_Role or Platform_Admin role, THE Impact_Service SHALL include the labell... | 10.2 | 10.2 | unit |
| FR-025 | Dashboards | THE Impact_Service SHALL apply Report_Scope filters (time range, geography, fulfillment mode, category w... | 2.10, 2.13, 10.1, 11.1 | 2.10, 2.13, 10.1, 11.1 | unit, property, contract |
| FR-030 | Reporting and filters | THE Impact_Service SHALL aggregate every tracked quantity and completed-donation count by Time_Bucket (d... | 2.10, 2.11, 4.4, 11.1 | 2.10, 2.11, 11.1 | unit, property |
| FR-031 | Reporting and filters | THE Impact_Service SHALL aggregate every tracked quantity and completed-donation count by Geographic_Buc... | 2.10, 11.1 | 2.10, 11.1 | unit |
| FR-032 | Reporting and filters | THE Impact_Service SHALL aggregate every tracked quantity and completed-donation count by organization,... | 4.2, 7.2, 11.1 | 4.2, 7.2, 11.1 | integration, messaging, property, database, unit |
| FR-033 | Reporting and filters | THE Impact_Service SHALL aggregate by Fulfillment_Mode (NGO_SELF_PICKUP or DELIVERY_PARTNER) wherever Ha... | 2.10, 2.12, 11.1 | 2.10, 2.12, 11.1 | unit, property |
| FR-034 | Reporting and filters | WHEN a report request combines a time range, organization, geography and fulfillment-mode filter, THE Im... | 2.10, 2.13, 11.1 | 2.10, 2.13, 11.1 | unit, property |
| FR-035 | Reporting and filters | IF a report request's time range exceeds the configured maximum range, THEN THE Impact_Service SHALL rej... | 8.1, 8.2 | 8.1, 8.2 | unit, property |
| FR-040 | Estimates | THE Impact_Service SHALL compute an Estimate only by applying a stored, versioned Estimation_Assumption... | 2.14, 2.15, 4.3 | 2.14, 2.15 | unit, property |
| FR-041 | Estimates | IF no Estimation_Assumption is configured for the requested estimate type, THEN THE Impact_Service SHALL... | 2.14, 2.15, 4.3 | 2.14, 2.15 | unit, property |
| FR-042 | Estimates | THE Impact_Service SHALL never present an Estimate field as equal to, or visually indistinguishable from... | 2.14, 2.15 | 2.14, 2.15 | unit, property |
| FR-050 | Role scoping and access | THE Impact_Service SHALL derive the caller's Role_Scope from the authenticated user's Membership_Snapsho... | 7.1, 7.2 | 7.1, 7.2, 10.1 | database, property, contract |
| FR-051 | Role scoping and access | IF a caller requests a dashboard or report for an organization not in their Role_Scope, THEN THE Impact_... | 7.3 | 7.1, 7.2, 7.3, 10.1 | property, database, contract |
| FR-052 | Role scoping and access | THE Impact_Service SHALL restrict the platform-admin dashboard and cross-organization reports to callers... | 7.3, 7.4, 10.2, 11.2 | 7.1, 7.3, 7.4, 10.2, 11.2, 13.2 | property, integration, database, unit, privacy |
| FR-060 | Audit | THE Impact_Service SHALL write an Audit_Event for every Quantity_Discrepancy_Adjustment, every unreconci... | 2.7, 5.5, 10.2, 13.1, 13.3 | 2.7, 5.5, 10.2, 13.3 | property, unit |
| FR-061 | Audit | THE Impact_Service SHALL expose its own audit history to Platform_Admin only, through a dedicated route,... | 13.2 | 7.1, 7.3, 7.4, 10.2, 13.2 | privacy, database, property, integration, unit |
| SEC-001 | SEC | THE Impact_Service SHALL authenticate every /api/v1 request through the shared user-token middleware, ac... | 7.1 | 7.1 | database |
| SEC-002 | SEC | THE Impact_Service SHALL re-derive Role_Scope from the Organization_Service-backed membership facts on e... | 7.1 | 7.1 | database |
| SEC-003 | SEC | THE Impact_Service SHALL enforce that every dashboard and report route requires authentication and an in... | 7.4 | 7.4 | integration, database, unit |
| SEC-004 | SEC | THE database runtime role impact_rt SHALL have INSERT and SELECT only on audit_event, and SHALL have no... | 4.1, 15.4 | 4.1, 15.4 | contract, database, messaging |
| SEC-005 | SEC | THE Impact_Service SHALL set Cache-Control: no-store on every response from the audit-history route (SEC... | 1.2, 13.2 | 1.2, 13.2 | concurrency, unit, privacy |
| PRV-001 | PRV | THE Impact_Service SHALL never store, project or return an exact address, exact coordinate, phone number... | 14.1, 14.2 | 14.1, 14.2 | contract, privacy, property |
| PRV-002 | PRV | THE Impact_Service SHALL derive Geographic_Bucket aggregation only from Public_Location fields already p... | **none** | **none** | - |
| PRV-003 | PRV | THE Impact_Service SHALL scope every dashboard and report response to the caller's Role_Scope before any... | **none** | **none** | - |

#### PL-011 admin-audit-incidents (62 critical rows)

| ID | Class | Requirement (abridged) | Task IDs | Planned verification tasks | Kinds |
|---|---|---|---|---|---|
| FR-001 | Admin access and identi... | THE Admin_Read_Model_Module SHALL authenticate every /api/v1/admin and /api/v1/audit request through the... | 7.1, 7.2 | 7.1, 7.2 | unit, property |
| FR-002 | Admin access and identi... | IF an authenticated caller who is not an active Platform_Admin requests any /api/v1/admin or /api/v1/aud... | 7.1, 7.2, 7.3 | 7.1, 7.2, 14.3 | unit, property |
| FR-003 | Admin access and identi... | THE Admin_Read_Model_Module SHALL re-check the Platform_Admin role through the Organization_Service Memb... | 7.1, 7.2 | 7.1, 7.2, 14.3 | unit, property |
| FR-004 | Admin access and identi... | THE Admin_Console SHALL send the Platform_Admin's own access token on every request and SHALL send no ac... | 2.1 | 2.1 | unit |
| FR-005 | Admin access and identi... | THE Admin_Console SHALL provide no control that acts as another user, switches into another user's sessi... | 2.1 | 2.1 | unit |
| FR-006 | Admin access and identi... | WHEN an Owning_Service executes an Owner_Action for a Platform_Admin, THE Owning_Service SHALL record th... | 6.4 | 6.4, 14.3 | - |
| FR-007 | Admin access and identi... | WHERE the Admin_Console is shown, THE Admin_Console SHALL show it only to a session whose /api/v1/me res... | 2.1 | 2.1 | unit |
| FR-008 | Admin access and identi... | IF the Organization_Service is unavailable or returns an indeterminate answer for the Membership_Snapsho... | 7.1 | 7.1 | unit |
| FR-010 | Organization verificati... | WHEN a Platform_Admin opens the verification queue, THE Admin_Console SHALL list cases by calling the PL... | 12.1 | 12.1 | unit |
| FR-011 | Organization verificati... | WHEN a Platform_Admin starts review, approves or rejects a case, THE Admin_Console SHALL call the corres... | 2.2, 12.1 | 2.2, 12.1 | messaging, unit |
| FR-012 | Organization verificati... | WHEN a Platform_Admin suspends or reactivates an Organization, THE Admin_Console SHALL call POST /api/v1... | 12.1 | 2.2, 12.1 | unit, messaging |
| FR-013 | Organization verificati... | WHEN a Platform_Admin disables or enables an account, THE Admin_Console SHALL call the PL-003 account ro... | 12.1 | 12.1 | unit |
| FR-014 | Organization verificati... | IF the Organization_Service responds INVALID_STATE_TRANSITION, ORGANIZATION_SUSPENDED, VERSION_CONFLICT... | 12.1 | 12.1 | unit |
| FR-015 | Organization verificati... | WHERE a Platform_Admin needs a verification document or the Private_Contacts of an Organization under re... | 12.1 | 12.1 | unit |
| FR-016 | Organization verificati... | THE Admin_Console SHALL hold no Organization status, and THE Admin_Read_Model_Module SHALL expose no rou... | 12.1 | 12.1 | unit |
| FR-040 | Incidents and disputes | THE Admin_Read_Model_Module SHALL maintain one Case_View row per Case_Key for each of these source types... | 3.1, 9.1, 9.3, 9.4, 9.5, 12.4 | 9.1, 9.3 | contract |
| FR-041 | Incidents and disputes | WHEN the Admin_Read_Model_Module consumes a Source_Event for a Case_Key with an Aggregate_Version higher... | 3.1, 3.4, 3.5, 6.1, 6.3 | 3.4, 3.5, 6.3 | unit, property, messaging |
| FR-042 | Incidents and disputes | WHEN the Admin_Read_Model_Module consumes a Source_Event for a Case_Key with an Aggregate_Version lower... | 3.1, 3.4, 3.5, 6.3 | 3.4, 3.5, 6.3 | unit, property, messaging |
| FR-043 | Incidents and disputes | THE Admin_Read_Model_Module SHALL store the owner's status as supplied by the Source_Event without remap... | 3.1, 3.5, 9.5 | 3.5 | property |
| FR-044 | Incidents and disputes | WHEN a Platform_Admin requests the case list, THE Admin_Read_Model_Module SHALL return Case_View rows fi... | 10.2, 12.4 | **none** | - |
| FR-045 | Incidents and disputes | WHEN a Platform_Admin opens a case, THE Admin_Console SHALL fetch the live owner record through the owne... | 12.4 | 12.4 | - |
| FR-046 | Incidents and disputes | WHEN a Platform_Admin resolves an incident, a quantity discrepancy or an appeal, THE Admin_Console SHALL... | 12.4 | 12.4, 14.3 | - |
| FR-047 | Incidents and disputes | THE Admin_Read_Model_Module SHALL store in a Case_View only identifiers (case key, source identifiers, o... | 10.2, 12.4 | **none** | - |
| FR-048 | Incidents and disputes | WHERE a Platform_Admin views a case that references a disputed donation or fulfillment, THE Admin_Consol... | 12.4 | **none** | - |
| FR-050 | Consolidated audit read... | WHEN the Admin_Read_Model_Module consumes AuditEventRecorded, THE Admin_Read_Model_Module SHALL validate... | 4.3, 6.1, 6.2, 6.3, 6.5 | 4.3, 6.2, 6.3, 6.5 | database, contract, privacy, unit, messaging, property |
| FR-051 | Consolidated audit read... | WHEN the Admin_Read_Model_Module consumes an AuditEventRecorded event whose Source_Audit_Reference alrea... | 6.1, 6.3, 6.5 | 6.1, 6.3, 6.5, 14.2 | messaging, property |
| FR-052 | Consolidated audit read... | IF an AuditEventRecorded payload fails schema validation or the Private_Data_Guard, THEN THE Admin_Read_... | 6.3, 6.6 | 6.2, 6.3, 6.6, 14.1 | messaging, property, contract, privacy, unit |
| FR-053 | Consolidated audit read... | THE Admin_Read_Model_Module SHALL accept AuditEventRecorded from these producers: Organization, Donation... | **none** | **none** | - |
| FR-054 | Consolidated audit read... | WHEN a Platform_Admin searches audit history, THE Admin_Read_Model_Module SHALL support these filters: s... | 3.3, 3.4, 3.6, 10.1, 12.5 | 3.4, 3.6, 10.1 | unit, property |
| FR-055 | Consolidated audit read... | WHEN a Platform_Admin opens one audit result, THE Admin_Read_Model_Module SHALL return the stored fields... | 10.1, 12.5 | **none** | - |
| FR-056 | Consolidated audit read... | WHEN a Platform_Admin runs an audit search, THE Admin_Read_Model_Module SHALL write an Audit_Event with... | 6.4, 10.1, 12.5 | 10.1 | - |
| FR-057 | Consolidated audit read... | THE Admin_Read_Model_Module SHALL make admin_audit_event append-only for the runtime role: INSERT and SE... | 12.5 | 4.2, 14.5 | contract, database |
| FR-058 | Consolidated audit read... | WHEN a Platform_Admin requests Backfill for a source service, THE Admin_Read_Model_Module SHALL page thr... | 6.1, 10.5, 10.6, 12.5 | 10.5, 10.6 | property, messaging |
| FR-059 | Consolidated audit read... | THE Admin_Read_Model_Module SHALL state in every audit search response that the read model is derived an... | 10.1, 12.5 | **none** | - |
| FR-060 | Moderation | THE Admin_Console SHALL execute each moderation action only as an Owner_Action: donation Hold place and... | **none** | **none** | - |
| FR-061 | Moderation | WHEN a Platform_Admin submits a moderation action, THE Admin_Console SHALL require a confirmation step t... | 2.2 | 2.2 | messaging, unit |
| FR-062 | Moderation | THE Admin_Console SHALL submit exactly one request per confirmed action, SHALL reuse the same Idempotenc... | 2.2, 2.3 | 2.2, 2.3, 12.1 | messaging, unit, property |
| FR-063 | Moderation | THE Admin_Console SHALL offer no bulk action and no action on a list selection of more than one subject. | **none** | **none** | - |
| FR-064 | Moderation | WHERE the food-safety concern applies, THE Admin_Console SHALL present the donation Hold as the moderati... | **none** | **none** | - |
| FR-065 | Moderation | IF the owner's reason-code catalog is not configured, THEN THE Admin_Console SHALL show the owner's POLI... | 2.2 | 2.2 | messaging, unit |
| FR-090 | Access restrictions | THE Admin_Read_Model_Module SHALL maintain admin_restriction_view rows of kind ORGANIZATION_SUSPENDED, A... | 3.2, 3.4, 3.5, 4.3, 6.1, 9.1, 9.2, 9.3, +1 more | 3.4, 3.5, 4.3, 9.1, 9.3, 10.2 | unit, property, database, contract |
| FR-091 | Access restrictions | WHEN a Platform_Admin requests the restriction register, THE Admin_Read_Model_Module SHALL return rows f... | 10.2, 12.7 | **none** | - |
| FR-092 | Access restrictions | WHEN a Platform_Admin opens a restriction, THE Admin_Console SHALL fetch the owner's live record, includ... | 10.2, 12.7 | **none** | - |
| FR-093 | Access restrictions | THE Admin_Read_Model_Module SHALL create no restriction kind other than the three listed, and SHALL prov... | 3.2, 12.7 | **none** | - |
| FR-094 | Access restrictions | THE Admin_Read_Model_Module SHALL never use a Restriction_View row to authorize or deny any request. | 3.2, 12.7 | **none** | - |
| SEC-001 | SEC | THE Admin_Read_Model_Module SHALL treat UI hiding and Gateway routing as non-authoritative and SHALL enf... | 7.1 | 7.1 | unit |
| SEC-002 | SEC | THE Admin_Read_Model_Module SHALL authenticate every /internal/v1 request through a Service_Token verifi... | 7.1 | 7.1 | unit |
| SEC-003 | SEC | THE Admin_Read_Model_Module SHALL authenticate every outbound call to an Owning_Service with its own sho... | **none** | **none** | - |
| SEC-004 | SEC | THE Admin_Read_Model_Module SHALL configure impact_rt with INSERT and SELECT only on admin_audit_event,... | 4.2, 14.5 | 4.2, 14.5 | contract, database |
| SEC-005 | SEC | THE Admin_Read_Model_Module SHALL rate-limit audit search and Backfill through the Gateway and through i... | **none** | **none** | - |
| SEC-006 | SEC | THE Admin_Read_Model_Module SHALL set Cache-Control: no-store on every response of /api/v1/audit and /ap... | 2.4, 10.1, 11.1 | 2.4, 11.1, 14.1 | unit |
| SEC-007 | SEC | THE Admin_Console SHALL not persist any admin response beyond the current view, SHALL exclude every /api... | 2.4 | 2.4, 11.1, 14.1 | unit |
| SEC-008 | SEC | WHERE the Admin_Console runs inside Electron or Capacitor, THE Admin_Console SHALL use the same Gateway... | **none** | **none** | - |
| SEC-009 | SEC | THE Admin_Read_Model_Module SHALL keep the Supabase service-role key out of every response, log and even... | **none** | **none** | - |
| SEC-010 | SEC | THE Admin_Read_Model_Module SHALL write the actor of every Audit_Event it creates from the verified toke... | 6.4 | 6.4, 14.3 | - |
| PRV-001 | PRV | THE Admin_Read_Model_Module SHALL never store or return an exact address, exact coordinate, private cont... | 14.1 | 14.1 | - |
| PRV-002 | PRV | THE Admin_Read_Model_Module SHALL apply the Private_Data_Guard to every consumed payload before any writ... | 6.2, 6.6, 14.1 | 6.2, 6.6, 14.1 | contract, privacy, unit, property |
| PRV-003 | PRV | THE Admin_Read_Model_Module SHALL store audit metadata only as the allow-listed keys defined by the cano... | 6.2, 14.1 | 6.2 | contract, privacy, unit |
| PRV-004 | PRV | THE Admin_Console SHALL give a Platform_Admin no view of a Private_Location, a Private_Contact outside t... | 14.1 | 14.1 | - |
| PRV-005 | PRV | THE Admin_Console SHALL keep decision reasons, appeal statements and verification documents out of lists... | 14.1 | **none** | - |
| PRV-006 | PRV | THE Admin_Read_Model_Module SHALL expose no endpoint that returns the personal identity (email, phone, l... | 14.1 | **none** | - |
| PRV-007 | PRV | THE Admin_Read_Model_Module SHALL include no private data in any AuditEventRecorded event it emits, and... | 14.1 | **none** | - |

#### PL-012 cross-service-integration-reliability (64 critical rows)

| ID | Class | Requirement (abridged) | Task IDs | Planned verification tasks | Kinds |
|---|---|---|---|---|---|
| FR-030 | Outbox and relay | THE Producer_Service SHALL write the Outbox row in the same database transaction as the state change, an... | **none** | **none** | - |
| FR-031 | Outbox and relay | THE Outbox SHALL order rows by a monotonically increasing sequence (seq) and SHALL store aggregate_id, a... | **none** | **none** | - |
| FR-032 | Outbox and relay | THE Outbox_Relay SHALL publish rows in seq order and SHALL mark a row published only after the broker co... | **none** | **none** | - |
| FR-033 | Outbox and relay | THE Outbox_Relay SHALL ensure that only one relay instance per service publishes at a time, using a data... | **none** | **none** | - |
| FR-034 | Outbox and relay | WHEN the broker is unavailable, THE Outbox_Relay SHALL leave unsent rows in place, SHALL back off expone... | **none** | **none** | - |
| FR-035 | Outbox and relay | IF the relay crashes after the broker confirms a row and before the row is marked published, THEN THE Ou... | **none** | 3.2, 3.3, 3.6, 3.8 | property, messaging, integration |
| FR-036 | Outbox and relay | THE Outbox_Relay SHALL poll every OUTBOX_POLL_INTERVAL_MS and SHALL also wake after a local commit that... | **none** | **none** | - |
| FR-037 | Outbox and relay | THE Producer_Service SHALL provide an internal operation that republishes one or more Outbox rows by eve... | **none** | **none** | - |
| FR-038 | Outbox and relay | WHERE OUTBOX_PUBLISHED_RETENTION_DAYS is unset, THE Producer_Service SHALL delete no published Outbox ro... | **none** | **none** | - |
| FR-040 | Inbox and consumer runt... | THE Consumer_Service SHALL insert the Inbox row (eventId, consumer) in the same database transaction as... | 3.2, 3.5, 3.6, 3.8, 8.5 | 3.2, 3.3, 3.5, 3.6, 3.8, 8.5 | unit, property, messaging, integration, lifecycle |
| FR-041 | Inbox and consumer runt... | THE Consumer_Service SHALL write every event that a consumed event causes to its own Outbox in the same... | 3.2, 3.3, 3.5, 3.6, 3.8 | 3.5, 3.6, 3.8 | unit, property, messaging, integration |
| FR-042 | Inbox and consumer runt... | THE Consumer_Runtime SHALL acknowledge a message only after the handler transaction commits. | 3.2, 3.6, 3.8 | 3.6, 3.8 | property, messaging, integration |
| FR-043 | Inbox and consumer runt... | THE Consumer_Runtime SHALL classify a handler failure as PERMANENT (schema-invalid, forbidden field, uns... | 3.7, 3.8 | 3.3, 3.7, 3.8 | property, integration, messaging |
| FR-044 | Inbox and consumer runt... | WHEN a failure is PERMANENT, THE Consumer_Runtime SHALL dead-letter the message at once without retry an... | 3.7, 3.8 | 3.3, 3.7, 3.8 | property, integration, messaging |
| FR-045 | Inbox and consumer runt... | WHEN a failure is TRANSIENT, THE Consumer_Runtime SHALL retry up to CONSUMER_MAX_RETRIES times with expo... | 3.7, 3.8 | 3.3, 3.7, 3.8 | property, integration, messaging |
| FR-046 | Inbox and consumer runt... | WHEN an event is a duplicate or is older than the state it targets, THE Consumer_Runtime SHALL acknowled... | 8.5 | 8.5 | property, lifecycle, messaging |
| FR-047 | Inbox and consumer runt... | THE Consumer_Runtime SHALL read the AMQP header correlationId into its logging context, SHALL generate o... | 3.3, 4.1, 4.2 | 4.1, 4.2 | messaging, property |
| FR-048 | Inbox and consumer runt... | THE Consumer_Runtime SHALL set causationId of every event written by a handler to the eventId of the con... | 3.3, 4.1, 4.2 | 4.1, 4.2 | messaging, property |
| FR-049 | Inbox and consumer runt... | THE Consumer_Runtime SHALL expose consumer metrics per event type and result (processed, duplicate, stal... | **none** | **none** | - |
| FR-050 | Ordering and disorder t... | THE Consumer_Service SHALL NOT assume delivery order across event types, across aggregates or across red... | 6.1, 6.4 | 6.4 | unit |
| FR-051 | Ordering and disorder t... | WHEN a Consumer_Service projects an event of the owner's aggregate, THE Consumer_Service SHALL apply it... | 6.1, 6.4 | 6.4 | unit |
| FR-052 | Ordering and disorder t... | WHEN a Consumer_Service applies a Cross_Aggregate_Event, THE Consumer_Service SHALL guard it by the refe... | 6.1, 6.3, 6.4 | 6.3, 6.4 | property, unit |
| FR-053 | Ordering and disorder t... | WHEN a Consumer_Service receives a release or terminal event (ReservationCancelled, ReservationExpired,... | 6.2, 6.3, 6.4 | 6.1, 6.2, 6.3, 6.4 | property, unit |
| FR-054 | Ordering and disorder t... | THE Consumer_Service SHALL keep per-source watermarks keyed by (sourceAggregateId, eventType) and SHALL... | **none** | **none** | - |
| FR-055 | Ordering and disorder t... | WHERE a queue carries order-sensitive handlers, THE Consumer_Runtime SHALL process messages of that queu... | **none** | **none** | - |
| FR-056 | Ordering and disorder t... | THE Consumer_Service SHALL document, in its design, which of three ordering categories each consumed eve... | 6.1 | **none** | - |
| FR-060 | Internal API contracts | THE Integration_Catalog SHALL include an Internal_API register listing every /internal/v1 operation with... | 1.3 | **none** | - |
| FR-061 | Internal API contracts | THE Internal_API register SHALL define every scope as <provider>:<verb>-<noun> and SHALL reject a scope... | 1.3 | **none** | - |
| FR-062 | Internal API contracts | WHEN a service calls an Internal_API, THE calling service SHALL send a Service_Token with the provider a... | 7.1 | **none** | - |
| FR-063 | Internal API contracts | WHEN a synchronous dependency is unavailable or exceeds its timeout during a state-changing request, THE... | 7.1, 7.2, 7.3 | 7.1, 7.2, 7.3 | property, unit |
| FR-064 | Internal API contracts | THE Reservation_Service SHALL obtain reservability from Donation, the eligibility snapshot from Organiza... | 7.2, 7.4 | 7.2 | property |
| FR-065 | Internal API contracts | THE Internal_API register SHALL list one canonical response shape per snapshot operation, and every cons... | 7.4 | **none** | - |
| FR-066 | Internal API contracts | WHILE a provider returns a snapshot for a decision, THE provider SHALL compute it from authoritative row... | 7.1 | **none** | - |
| FR-070 | Sagas and compensation | THE Reserve_Saga SHALL follow the steps and compensation defined in the design, with the Reservation's D... | 8.1 | **none** | - |
| FR-071 | Sagas and compensation | WHEN Donation cannot apply DonationReserved (version mismatch, not reservable, hold, deadline passed, Te... | 8.1, 8.2 | 8.1, 8.2, 8.6 | property, lifecycle, unit |
| FR-072 | Sagas and compensation | WHEN Reservation consumes ReservationRejectedByDonation for a Reservation in status RESERVED, THE Reserv... | 8.1, 8.2 | 8.1, 8.2, 8.6 | property, lifecycle, unit |
| FR-073 | Sagas and compensation | WHEN Donation changes availabilityStatus (to RESERVED, back to AVAILABLE, or to COMPLETED), THE Donation... | 8.1 | **none** | - |
| FR-074 | Sagas and compensation | THE Cancel_Saga SHALL release a Donation only after Reservation emits ReservationCancelled, ReservationE... | 8.1 | **none** | - |
| FR-075 | Sagas and compensation | THE Expire_Saga SHALL expire a Reservation only while it is in RESERVED or ACCEPTED, SHALL NOT expire a... | 8.1, 8.3, 8.7 | 8.1, 8.3, 8.6 | property, lifecycle, unit |
| FR-076 | Sagas and compensation | WHEN Reservation consumes DonationCompleted for one of its Reservations in ACCEPTED, THE Reservation_Ser... | 8.1, 8.3, 8.7 | 8.1, 8.3, 8.6 | property, lifecycle, unit |
| FR-077 | Sagas and compensation | WHEN Reservation consumes FulfillmentPickedUp for one of its Reservations in ACCEPTED, THE Reservation_S... | 8.1, 8.3, 8.7 | 8.3 | property |
| FR-078 | Sagas and compensation | THE Complete_Saga SHALL emit DonationCompleted only from Fulfillment, only after RecipientReceiptConfirm... | 8.1, 8.4, 8.5, 8.8 | 8.1, 8.4, 8.5, 8.6, 16.2 | property, lifecycle, messaging, unit |
| FR-079 | Sagas and compensation | WHERE a saga rule releases or cancels a Reservation without a user action (on DonationCancelled, on Orga... | **none** | **none** | - |
| FR-080 | Sagas and compensation | THE saga definitions SHALL list for every step the owner service, the local transaction, the event writt... | 8.6 | 8.6 | lifecycle, unit |
| FR-085 | Lifecycle | THE design SHALL define the end-to-end event lifecycle from DonationPublished to Verified_Receipt and Do... | 8.1 | **none** | - |
| FR-086 | Lifecycle | THE lifecycle SHALL keep listed, reserved, handed-over, partner-collected, delivered, recipient-received... | 8.1, 8.4, 8.8 | 8.1, 8.4, 8.5, 8.6, 16.2 | property, lifecycle, messaging, unit |
| FR-087 | Lifecycle | THE lifecycle SHALL treat FulfillmentDelivered alone as insufficient for completion and for impact. | 8.1, 8.4, 8.8 | 8.1, 8.4, 8.6 | property, lifecycle, unit |
| FR-090 | Recovery and reconcilia... | THE Reconciliation_Job register SHALL define the jobs RJ-01 to RJ-07 of the design, each with owner serv... | 10.1, 10.2 | 10.1, 10.2, 10.5 | property, messaging, unit |
| FR-091 | Recovery and reconcilia... | THE Reconciliation_Job SHALL perform only these repairs: republish of an unchanged Outbox row, rebuild o... | 10.1, 10.2, 10.5 | 10.1, 10.2, 10.5 | property, messaging, unit |
| FR-092 | Recovery and reconcilia... | WHEN a Reconciliation_Job detects drift that only a business-status change can repair, THE Reconciliatio... | 10.1, 10.2 | 10.2 | property |
| FR-093 | Recovery and reconcilia... | THE DLQ_Replay_Tool SHALL re-publish selected DLQ messages to their original queue through the main exch... | 10.3, 10.4, 10.6 | 10.3, 10.4, 10.6 | property, messaging, integration |
| FR-094 | Recovery and reconcilia... | THE DLQ_Replay_Tool SHALL support a dry-run mode that lists messages without moving them. | 10.3, 10.5, 10.6 | 10.5, 10.6 | messaging, unit, integration |
| FR-095 | Recovery and reconcilia... | THE Consumer_Service SHALL rebuild a broken projection from the owner's paged snapshot API without servi... | **none** | **none** | - |
| SEC-001 | SEC | THE Internal_API register SHALL require a Service_Token on every /internal/v1 operation and SHALL record... | **none** | **none** | - |
| SEC-002 | SEC | THE Gateway SHALL NOT route /internal/v1, and a contract test SHALL fail if any Gateway route table entr... | 14.2 | 14.2, 14.3, 14.4 | contract, property |
| SEC-003 | SEC | THE DLQ_Replay_Tool and the republish operation SHALL run only on the private network with operator cred... | 10.3, 10.5 | 10.5 | messaging, unit |
| SEC-004 | SEC | THE Event_Bus credentials SHALL come from environment configuration, never from source control, and .env... | **none** | **none** | - |
| SEC-005 | SEC | THE service-token verifier SHALL reject a token whose audience differs from the receiving service or who... | **none** | **none** | - |
| SEC-006 | SEC | THE consumers SHALL treat event content as data and SHALL NOT execute or interpolate payload text into q... | **none** | **none** | - |
| PRV-001 | PRV | THE event schemas, fixtures, Outbox rows, DLQ messages, logs, metrics labels and audit records SHALL car... | 13.4 | **none** | - |
| PRV-002 | PRV | THE Integration_Catalog validation SHALL run findPrivateData over every schema property name and every f... | 13.4 | 13.4, 13.5 | contract |
| PRV-003 | PRV | THE DLQ_Replay_Tool and monitoring SHALL print event identifiers and types but SHALL NOT print payloads... | **none** | **none** | - |
| PRV-004 | PRV | THE metrics labels SHALL use event types, queue names and result codes, and SHALL NOT use organization i... | **none** | **none** | - |
| PRV-005 | PRV | THE Notification payload rule of security.md (no private address or contact in notifications) SHALL hold... | **none** | **none** | - |

#### PL-013 security-release-deployment (45 critical rows)

| ID | Class | Requirement (abridged) | Task IDs | Planned verification tasks | Kinds |
|---|---|---|---|---|---|
| FR-001 | Threat model | THE Threat_Model SHALL enumerate, for the Gateway, every delivered Node service, the AI service and the... | 1.1 | 1.1 | unit |
| FR-002 | Threat model | THE Threat_Model SHALL classify at least one threat per STRIDE category (spoofing, tampering, repudiatio... | 1.1 | 1.1 | unit |
| FR-003 | Threat model | THE Threat_Model SHALL state, for every identified threat, the existing mitigation already specified in... | 1.1 | 1.1 | unit |
| FR-004 | Threat model | THE Threat_Model SHALL list the exact address and private contact disclosure flow of ADR-0002 as a disti... | 1.1 | 1.1 | unit |
| FR-005 | Threat model | WHEN a new trust boundary is introduced by a later PL spec, THE Threat_Model SHALL be the named document... | 1.1 | 1.1 | unit |
| FR-010 | Verification tasks mapp... | THE Verification_Task set SHALL include at least one automated test for every bullet of security.md's "A... | 14.6 | 14.6 | concurrency |
| FR-011 | Verification tasks mapp... | THE Verification_Task set SHALL include an automated test confirming that every /internal/v1 route of a... | 6.1 | 6.1 | unit |
| FR-012 | Verification tasks mapp... | THE Verification_Task set SHALL include an automated test confirming that a request to a delivered servi... | 6.2, 6.3 | 6.2, 6.3 | unit, property |
| FR-013 | Verification tasks mapp... | THE Verification_Task set SHALL include an automated test confirming that Supabase Storage buckets refer... | 6.4 | 6.4 | privacy |
| FR-014 | Verification tasks mapp... | THE Verification_Task set SHALL include an automated test confirming the OTP-handling code of a delivere... | 6.4 | 6.4 | privacy |
| FR-015 | Verification tasks mapp... | THE Verification_Task set SHALL include an automated test confirming no delivered service's Electron or... | **none** | 3.3, 6.4 | privacy |
| FR-020 | Verification tasks mapp... | THE Verification_Task set SHALL include an automated test, against PL-003 (the only service with locatio... | 7.1 | 7.1 | contract |
| FR-021 | Verification tasks mapp... | THE Verification_Task set SHALL include an automated test confirming a response carrying Private_Locatio... | 7.2 | 7.2 | privacy |
| FR-022 | Verification tasks mapp... | THE Verification_Task set SHALL include an automated test confirming a disclosure of private data is wri... | 7.2 | 7.2 | privacy |
| FR-023 | Verification tasks mapp... | THE Verification_Task set SHALL mark as blocked, with the blocking spec (PL-007, PL-008) named, every pr... | 7.3 | 7.3 | privacy |
| FR-024 | Verification tasks mapp... | THE Verification_Task set SHALL include an automated test confirming a removed Organization member's nex... | **none** | **none** | - |
| FR-030 | Dependency, container a... | THE CI_Gate set SHALL continue to run pnpm audit --audit-level=high and pip-audit --strict on every push... | 9.1 | **none** | - |
| FR-031 | Dependency, container a... | THE CI_Gate set SHALL add one Container_Scan job per Container_Image, run on every push and pull request... | 9.3 | 9.3 | integration |
| FR-032 | Dependency, container a... | IF a Container_Scan finds a vulnerability at or above the configured failure severity, THEN THE CI_Gate... | 9.3 | 9.3 | integration |
| FR-033 | Dependency, container a... | IF the Container_Scan's configured failure severity is not set, THEN the Container_Scan job SHALL run in... | 9.3 | 9.3 | integration |
| FR-034 | Dependency, container a... | THE Secret_Scan SHALL be extended to scan every Dockerfile, Compose file and deployment script added by... | 3.1, 3.2, 3.4, 3.5 | 3.1, 3.4, 3.5 | unit, property |
| FR-035 | Dependency, container a... | THE CI_Gate set SHALL document a severity-exception process: an accepted-risk entry with reviewer, reaso... | 1.2, 9.1 | **none** | - |
| FR-040 | Database security verif... | THE Verification_Task set SHALL extend tools/scripts/db/database-privileges.test.mjs-style checks to ass... | 5.1 | 5.1 | contract |
| FR-041 | Database security verif... | THE Verification_Task set SHALL assert that every Runtime_Role is rejected when attempting CREATE TABLE,... | 5.1 | 5.1 | contract |
| FR-042 | Database security verif... | THE Verification_Task set SHALL assert that every Migration_Role is rejected when attempting to read or... | 5.1 | 5.1 | contract |
| FR-043 | Database security verif... | THE Verification_Task set SHALL assert that every Append_Only_Table's Runtime_Role grant is exactly SELE... | 5.2 | 5.2 | unit |
| FR-044 | Database security verif... | THE Verification_Task set SHALL assert that database/_shared/00-admin.sql's PUBLIC-privilege lockdown an... | 5.3 | **none** | - |
| FR-050 | Backup and restore | THE Backup_Restore_Test SHALL seed a throwaway PostgreSQL/PostGIS container with representative fixture... | 12.1, 12.2 | 12.1, 12.2 | unit |
| FR-051 | Backup and restore | THE Backup_Restore_Test SHALL assert that the restored database's per-service roles and their privileges... | 12.1, 12.2 | 12.1, 12.2 | unit |
| FR-052 | Backup and restore | THE Backup_Restore_Test script SHALL be runnable on demand (pnpm script) and SHALL document why it is no... | 12.1 | 12.1 | unit |
| FR-053 | Backup and restore | THE Disaster_Recovery_Runbook SHALL document the backup method, restore procedure, and verification step... | **none** | **none** | - |
| FR-100 | Production configuratio... | THE Production_Config_Validator SHALL check that every required technical environment variable named in... | 2.1, 2.3, 2.4 | 2.3, 2.4 | unit, property |
| FR-101 | Production configuratio... | IF a candidate configuration's value for a secret-shaped variable matches a known placeholder pattern fr... | 2.1, 2.3, 2.4 | 2.3, 2.4 | unit, property |
| FR-102 | Production configuratio... | THE Production_Config_Validator SHALL check that NODE_ENV is not development and that AUTH_COOKIE_SAME_S... | 2.1, 2.3, 2.4 | 2.3, 2.4 | unit, property |
| FR-103 | Production configuratio... | THE Production_Config_Validator SHALL exit non-zero on any finding and SHALL list all findings in one ru... | 2.1, 2.2, 2.3, 2.4 | 2.3, 2.4 | unit, property |
| SEC-001 | SEC | THE Container_Scan CI_Gate SHALL scan every published Container_Image and SHALL be configured to fail cl... | 6.3, 9.3 | 6.3, 9.3 | property, integration |
| SEC-002 | SEC | THE Secret_Scan extension SHALL cover every file path this spec adds under infrastructure/, tools/script... | 3.1, 3.3, 3.5, 6.3 | 3.1, 3.5, 6.3 | unit, property |
| SEC-003 | SEC | THE database security Verification_Tasks SHALL run with PANTRYLOOP_DB_TESTS_SKIP_WITHOUT_DOCKER honored... | 5.4 | **none** | - |
| SEC-004 | SEC | THE Production_Config_Validator SHALL be runnable without Supabase, AWS or any other live credential, op... | 2.1 | **none** | - |
| SEC-005 | SEC | THE Disaster_Recovery_Runbook's secret-rotation procedure SHALL state that rotated values are written on... | 12.3 | 12.3 | unit |
| SEC-006 | SEC | THE Threat_Model SHALL be stored under docs/security/ and SHALL contain no real credential, real hostnam... | 1.1 | 1.1 | unit |
| SEC-007 | SEC | EACH Container_Image's Dockerfile correction under FR-085 SHALL preserve the existing HEALTHCHECK comman... | 10.1, 10.2 | 10.1 | unit |
| PRV-001 | PRV | THE Verification_Tasks of this spec SHALL themselves never log, print or persist a real private address,... | **none** | **none** | - |
| PRV-002 | PRV | THE Backup_Restore_Test's fixture data SHALL be synthetic and clearly labelled as such in the script, so... | 12.1 | 12.1 | unit |
| PRV-003 | PRV | THE Threat_Model's disclosure-flow analysis (FR-004) SHALL reference the Consent_Record and audit requir... | **none** | **none** | - |

#### PL-014 mobile-desktop-packaging (26 critical rows)

| ID | Class | Requirement (abridged) | Task IDs | Planned verification tasks | Kinds |
|---|---|---|---|---|---|
| FR-010 | Native permissions | THE Mobile_Wrapper SHALL declare in AndroidManifest.xml and Info.plist only the permissions and usage-de... | 2.1, 2.2 | 2.1, 2.2, 2.3 | property, unit |
| FR-011 | Native permissions | THE Mobile_Wrapper SHALL document, for every declared Android permission and iOS usage-description key,... | 2.1, 2.2, 2.3 | 2.1, 2.2, 2.3 | property, unit |
| FR-012 | Native permissions | WHEN a Platform_Port implementation that required a permission is removed or replaced with one that does... | 2.1, 2.2 | 2.1, 2.2, 2.3 | property, unit |
| FR-013 | Native permissions | THE Platform_Test_Suite SHALL fail WHEN the committed Android manifest or iOS property list declares a p... | 2.1, 2.2, 2.4 | 2.2, 2.4 | property, unit |
| FR-020 | Camera, location, secur... | THE Mobile_Wrapper's production Release_Profile SHALL set the native camera adapter's photo quality, ori... | 3.1 | 3.1, 3.2 | - |
| FR-021 | Camera, location, secur... | THE Mobile_Wrapper's production Release_Profile SHALL set the native geolocation adapter's accuracy and... | 3.1 | 3.1, 3.2 | - |
| FR-022 | Camera, location, secur... | THE Mobile_Wrapper and Desktop_Wrapper SHALL set the Secure_Storage_Port's platform-specific production... | 3.1, 3.2 | 3.1, 3.2 | - |
| FR-023 | Camera, location, secur... | THE Mobile_Wrapper's production Release_Profile SHALL confirm no push-provider configuration file (googl... | 13.1, 13.2 | 13.1, 13.2 | unit |
| FR-024 | Camera, location, secur... | THE Mobile_Wrapper and Desktop_Wrapper production Release_Profile SHALL set the NetworkStatusPort-driven... | 3.1, 3.2, 13.3 | 3.1, 3.2, 13.3 | - |
| FR-025 | Camera, location, secur... | IF a production Release_Profile parameter from FR-020 through FR-024 is absent, THEN THE build SHALL fai... | 3.1, 3.2, 3.3, 3.4, 3.5 | 3.3, 3.4, 3.5 | property, unit |
| FR-030 | Build, signing and rele... | THE Release_Procedure SHALL read every Signing_Material value from environment variables populated by th... | 7.1, 11.1, 11.2 | 7.1, 11.1, 11.2 | unit, property |
| FR-031 | Build, signing and rele... | WHEN a build runs with no Signing_Material configured, THE Release_Procedure SHALL produce an Unsigned_B... | 5.1, 5.2, 7.1, 14.2, 14.3 | 5.1, 5.2, 7.1, 14.2, 14.3 | property, unit |
| FR-032 | Build, signing and rele... | WHEN a build runs with Signing_Material configured for a given target, THE Release_Procedure SHALL produ... | 5.1, 5.2, 7.1 | 5.1, 5.2, 7.1, 14.2, 14.3 | property, unit |
| FR-033 | Build, signing and rele... | THE Release_Procedure SHALL document, for Android, the keystore and key-alias environment variable names... | 8.1, 8.2, 8.3, 8.4, 8.5 | 8.1, 8.2, 8.3, 8.4, 8.5 | unit |
| FR-034 | Build, signing and rele... | THE Release_Procedure SHALL remove any Signing_Material written to a CI runner's filesystem (for example... | 6.1, 6.2, 6.3, 7.1, 7.5 | 6.1, 6.2, 6.3, 7.1, 7.5 | unit, property, messaging |
| FR-035 | Build, signing and rele... | THE Desktop_Wrapper's electron-builder configuration SHALL continue to define unsigned local package tar... | **none** | **none** | - |
| FR-036 | Build, signing and rele... | THE Mobile_Wrapper SHALL define an Android release Gradle build type and an iOS release scheme that prod... | 7.1, 7.2, 7.3, 7.4 | 7.1, 7.2, 7.3, 7.4 | unit |
| FR-037 | Build, signing and rele... | WHERE the Product Owner has not yet decided between an Android App Bundle and a universal APK for initia... | 7.1, 7.2, 7.4 | 7.1, 7.2, 7.3, 7.4 | unit |
| SEC-001 | SEC | THE Release_Procedure SHALL NOT read a Signing_Material value from a hardcoded default, a committed file... | 11.1, 11.2, 14.5 | 11.1, 11.2, 14.5 | property, unit |
| SEC-002 | SEC | THE Release_Procedure SHALL mask every Signing_Material value in CI logs, using the CI platform's own se... | 11.1, 11.2, 14.5 | 11.1, 11.2, 14.5 | property, unit |
| SEC-003 | SEC | THE Desktop_Wrapper's production Release_Profile SHALL continue to enable the Electron fuses PL-001 enab... | 10.1, 10.2 | 10.1, 10.2 | unit, property |
| SEC-004 | SEC | THE Mobile_Wrapper's production Release_Profile SHALL keep android:allowBackup="false", android:usesClea... | 10.1, 10.2 | 10.1, 10.2 | unit, property |
| SEC-005 | SEC | THE Release_Procedure SHALL verify the checksum (SHA-256) of a produced Release_Asset and record it in t... | 5.3, 5.4, 5.5 | 5.3, 5.4, 5.5 | property |
| PRV-001 | PRV | THE Mobile_Wrapper's production Release_Profile SHALL request only the Permission_Set documented under F... | 2.2 | 2.2 | property |
| PRV-002 | PRV | THE Push_Readiness configuration SHALL continue to carry only opaque identifiers in any notification pay... | 13.1 | 13.1 | unit |
| PRV-003 | PRV | THE Release_Procedure's documentation and any build script SHALL contain no example, placeholder or test... | 11.2, 11.4 | 11.2, 11.4 | property |


﻿## 6. Gap analysis

Read the lists as "confirm and close", not as proof of omission. Section 1 explains how each column was derived.

### 6.1 Functional requirements with no citing task

Every FR that no `_Requirements:` or `**Validates:` line cites. Groups of PL-003, PL-006 and PL-009 have no such gap.

| Spec | FR with no citing task | Group |
|---|---|---|
| PL-004 | FR-110, FR-111 | Authorization and audit |
| PL-005 | FR-011, FR-012 | Confidence and uncertainty |
| PL-007 | FR-020 | Reserve saga and compensation |
| PL-008 | FR-090, FR-091 | Location access grants and disclosure |
| PL-010 | FR-013 | Event consumption and projection integrity |
| PL-011 | FR-053 | Consolidated audit read model and search |
| PL-011 | FR-060; FR-063, FR-064 | Moderation |
| PL-012 | FR-011, FR-012 | Event catalog and contracts |
| PL-012 | FR-025 | Topology |
| PL-012 | FR-030..038 | Outbox and relay |
| PL-012 | FR-049 | Inbox and consumer runtime |
| PL-012 | FR-054, FR-055 | Ordering and disorder tolerance |
| PL-012 | FR-079 | Sagas and compensation |
| PL-012 | FR-095 | Recovery and reconciliation |
| PL-012 | FR-100; FR-105 | Health and observability |
| PL-012 | FR-110, FR-111; FR-115 | Tests |
| PL-013 | FR-015 | Verification tasks mapped to security.md |
| PL-013 | FR-024 | Verification tasks mapped to testing.md privacy tests |
| PL-013 | FR-053 | Backup and restore |
| PL-014 | FR-035 | Build, signing and release packaging |
| PL-014 | FR-055 | Platform testing |


Highest risk in this list, in order:

1. **PL-012 FR-030 to FR-038 (Outbox and relay) and FR-049, FR-054, FR-055.** No PL-012 task cites them. These carry the F-26 resolution (outbox sequence, aggregate id, attempt count, advisory-lock relay, CR-000-B) and the prefetch rule for order-sensitive queues. Both ordering safety and relay safety are specified but not planned. Also uncited: FR-011, FR-012 (catalog compatibility), FR-025, FR-079, FR-095, FR-100, FR-105, FR-110, FR-111, FR-115.
2. **PL-008 FR-090, FR-091 (location access grants: stored fields and the only points where grants are created).** These are the privacy core of ADR-0002. Other FRs of the group are cited, so the grant creation points may be covered through FR-010 and FR-025, but nothing cites FR-090 or FR-091 directly.
3. **PL-005 FR-011, FR-012 (low confidence and unidentifiable items return uncertainty, not a guess).** AI-safety rule from `testing.md`. FR-013 is cited and may cover the stub case only.
4. **PL-007 FR-020** (Donation applies reserved availability, Reservation takes no further action). Low risk in itself, but it is the step where F-02 and F-03 live.
5. **PL-004 FR-110, FR-111** (donor role permissions and the read-only limit on Platform_Admin) and **PL-011 FR-053** (accept `AuditEventRecorded` from eight producers, including the Gateway that has no publisher), **FR-060, FR-063, FR-064** (moderation only as owner actions, no bulk action, no control that marks food as safe).
6. **PL-013 FR-015** (test that no mobile or desktop bundle embeds a server secret), **FR-024** (test that a removed member's next request for private data is rejected, which `testing.md` makes mandatory) and **FR-053** (backup and restore runbook), and **PL-014 FR-035, FR-055**.
7. **PL-012 FR-054** (watermarks keyed per source aggregate, not by event type alone) and **FR-055** (prefetch 1 on order-sensitive queues) are the mitigation for F-04 and F-06. No task cites either.

### 6.2 Other requirement classes with no citing task

| Spec | Class | IDs with no citing task |
|---|---|---|
| PL-003 | NFR | NFR-001; NFR-005; NFR-007..009 |
| PL-003 | SEC | SEC-011 |
| PL-003 | DO | DO-004..007 |
| PL-003 | EVT | EVT-007 |
| PL-004 | NFR | NFR-001; NFR-005; NFR-007..009; NFR-012 |
| PL-004 | SEC | SEC-010; SEC-012, SEC-013 |
| PL-004 | DO | DO-004..008 |
| PL-004 | EVT | EVT-009, EVT-010 |
| PL-005 | NFR | NFR-002, NFR-003; NFR-005; NFR-007; NFR-010 |
| PL-005 | SEC | SEC-004; SEC-009 |
| PL-005 | PRV | PRV-001; PRV-005 |
| PL-005 | DO | DO-003..005 |
| PL-006 | NFR | NFR-001; NFR-005; NFR-007..009; NFR-011 |
| PL-006 | SEC | SEC-005 |
| PL-006 | DO | DO-003..005 |
| PL-007 | NFR | NFR-001; NFR-005; NFR-007..009 |
| PL-007 | SEC | SEC-009 |
| PL-007 | DO | DO-003..005 |
| PL-007 | EVT | EVT-007, EVT-008 |
| PL-008 | NFR | NFR-001, NFR-002; NFR-005..007 |
| PL-008 | SEC | SEC-009 |
| PL-008 | PRV | PRV-003, PRV-004 |
| PL-008 | DO | DO-002..005 |
| PL-009 | NFR | NFR-001; NFR-003..005; NFR-007..009 |
| PL-009 | SEC | SEC-005; SEC-008 |
| PL-009 | PRV | PRV-003 |
| PL-009 | DO | DO-003..005 |
| PL-009 | API | API-006 |
| PL-010 | NFR | NFR-001, NFR-002 |
| PL-010 | PRV | PRV-002, PRV-003 |
| PL-010 | DO | DO-003..005 |
| PL-010 | API | API-007 |
| PL-010 | EVT | EVT-006 |
| PL-011 | NFR | NFR-001; NFR-003..005; NFR-008, NFR-009 |
| PL-011 | SEC | SEC-003; SEC-005; SEC-008, SEC-009 |
| PL-011 | DO | DO-003..006 |
| PL-011 | EVT | EVT-002 |
| PL-012 | NFR | NFR-001..005; NFR-007 |
| PL-012 | SEC | SEC-001; SEC-004..006 |
| PL-012 | PRV | PRV-003..005 |
| PL-012 | DO | DO-001..004 |
| PL-013 | NFR | NFR-001, NFR-002; NFR-004..006 |
| PL-013 | PRV | PRV-001; PRV-003 |
| PL-013 | DO | DO-001; DO-003 |
| PL-013 | API | API-001 |
| PL-013 | EVT | EVT-001 |
| PL-014 | NFR | NFR-001, NFR-002; NFR-004 |


Notes:

- `DO-*` rows are statements of data ownership ("only writer of schema X"). They are verified by the shared database tests (runtime role cannot read another schema, cannot run DDL) in PL-000 and PL-013, not by per-spec tasks, so an empty citation is expected. PL-013 FR-040 to FR-044 should be confirmed to enumerate every schema.
- `NFR-*` rows (performance, structure, strictness) are mostly satisfied by CI gates. NFR rows that state a number, and any that no CI gate checks, still need a named task.
- `SEC-011` (PL-003) and `SEC-010`, `SEC-012`, `SEC-013` (PL-004) name sensitive-route lists that feed Gateway rate classes. They are also the "(candidate)" entries in PL-002 A1.4 [C-16]. No task confirms them.
- `EVT-009`, `EVT-010` (PL-004) are payload requirements (`originalQuantity` in `DonationPublished`, `reservable` and version in `DonationUpdated`). They are uncited, and they are exactly the fields PL-012 F-02, F-05 and F-10 change.

### 6.3 Functional requirements with no design component

No `design.md` cites a requirement ID, so absence of a component cannot be shown by search. At group level every group of PL-003 to PL-014 maps to at least one design component (section 4). Groups that map to a generic component only, and so need a design check:

| Spec | Group | Why |
|---|---|---|
| PL-010 | Audit (FR-060, FR-061, API-002) | PL-011 DUP-03 and CR-IMP-1 say PL-010 must not expose an audit route. PL-010 requires `GET /api/v1/impact/audit-events`. The requirement and the design contradict PL-011 [F-19, C-05] |
| PL-009 | Audit | `AuditEventRecorded` emission only. PL-009 API-002 defines no `/internal/v1` route, so the `audit:read-bulk` backfill source that PL-011 needs does not exist [C-10] |
| PL-011 | Policy registry, Moderation | Read-only links to owner routes. The design lists an owner registry but no data model, which is intended (DUP-05, DUP-07) |
| PL-013 | DO, API, EVT | PL-013 owns no data, route or event. The classes exist only as statements |
| PL-014 | Update channel readiness | Inert field only by design (PL-014 OD-17) |

### 6.4 Critical requirements with no planned verification

Critical here means every SEC and PRV requirement, and every FR in the lifecycle, privacy, impact and AI-safety groups listed at the start of section 5. "None" means no test-like task cites the ID and no acceptance criterion that cites it is mapped to a task.

| Spec | Critical IDs with no test-like task and no acceptance-criterion mapping | Critical IDs verified only through an acceptance-criterion mapping (no task cites them) |
|---|---|---|
| PL-003 | FR-113, FR-120, SEC-011 | - |
| PL-004 | FR-110, FR-111, FR-123, SEC-006, SEC-007, SEC-010, SEC-012, SEC-013 | - |
| PL-005 | FR-008, FR-011, FR-012, FR-020, SEC-004, SEC-005, SEC-009, PRV-001, PRV-005 | - |
| PL-006 | FR-008, SEC-005 | - |
| PL-007 | FR-020, SEC-009, PRV-004 | - |
| PL-008 | FR-020, FR-023, FR-030, FR-083, FR-085, FR-086, FR-090, FR-091, SEC-002, SEC-006, SEC-007, SEC-009, PRV-004 | PRV-003 |
| PL-009 | SEC-005, SEC-008, PRV-003 | - |
| PL-010 | FR-013, PRV-002, PRV-003 | - |
| PL-011 | FR-044, FR-047, FR-048, FR-053, FR-055, FR-059, FR-060, FR-063, FR-064, FR-091, FR-092, FR-093, FR-094, SEC-003, SEC-005, SEC-008, SEC-009, PRV-005, PRV-006, PRV-007 | - |
| PL-012 | FR-030, FR-031, FR-032, FR-033, FR-034, FR-036, FR-037, FR-038, FR-049, FR-054, FR-055, FR-056, FR-060, FR-061, FR-062, FR-065, FR-066, FR-070, FR-073, FR-074, FR-079, FR-085, FR-095, SEC-001, SEC-004, SEC-005, SEC-006, PRV-001, PRV-003, PRV-004, PRV-005 | FR-035 |
| PL-013 | FR-024, FR-030, FR-035, FR-044, FR-053, SEC-003, SEC-004, PRV-001, PRV-003 | FR-015 |
| PL-014 | FR-035 | - |


Items that matter most:

- **Privacy tests that `testing.md` makes mandatory.** PL-008 PRV-004, PL-009 PRV-003, PL-010 PRV-002 and PRV-003, PL-005 PRV-001 and PRV-005, PL-007 PRV-004, PL-011 PRV-005 to PRV-007, PL-012 PRV-001 and PRV-003 to PRV-005, PL-013 PRV-001 and PRV-003 have no planned test. Several are "no private data in logs, events, notifications" rules, which a single shared contract test (PL-012 task 13.4, PL-013 task 7) may cover once its citations include them.
- **Security requirements without a test:** PL-008 SEC-002, SEC-006, SEC-007, SEC-009, PL-005 SEC-004, SEC-005, SEC-009, PL-011 SEC-003, SEC-005, SEC-008, SEC-009, PL-009 SEC-005, SEC-008, PL-012 SEC-001, SEC-004 to SEC-006, PL-013 SEC-003, SEC-004, PL-004 SEC-006, SEC-007, SEC-010, SEC-012, SEC-013.
- **Lifecycle:** PL-008 FR-083, FR-085, FR-086 (discrepancy threshold, no automatic penalty, no direct change of Reservation or Donation), FR-020, FR-023 (delivery task creation and self-assignment), FR-030 (consent), PL-007 FR-020, PL-012 FR-070, FR-073, FR-074, FR-079, FR-085.
- **Admin mirrors and restrictions:** PL-011 FR-044, FR-047, FR-048 (incident and dispute case views show the owner's state and never set it), FR-091 to FR-094 (restriction register is a projection and never authorizes), FR-055, FR-059 (audit read model rules). **Internal API register:** PL-012 FR-060 to FR-062, FR-065, FR-066 (register, scope naming, canonical snapshot shapes) have no planned contract test, although PL-012 task 14 checks OpenAPI consistency.
- **AI safety:** PL-005 FR-008 (a suggestion has no effect until the donor confirms), FR-011, FR-012, FR-020.
- **Reservation integrity, messaging and impact:** PL-012 FR-030 to FR-034 and FR-036 to FR-038 (outbox relay) have no verification, FR-035 (relay crash republish) only through an acceptance-criterion mapping. PL-012 FR-070, FR-073, FR-074 (the reserve saga carries `validatedDonationVersion`, Donation emits `DonationUpdated` on every availability change, release only after a reservation end event) have no planned test although PL-012 tasks 8.x test the neighbouring FR-071 to FR-078. PL-010 FR-013 (a failing or exhausted message is dead-lettered and no partial projection is applied) has none.
- **Disclosure:** PL-008 FR-090, FR-091. PL-003 FR-120 (owner-side private-location read of an Organization) is blocked on ADR-0002 and has no verification task. The Donation equivalent, PL-004 FR-093, is cited. PL-003 FR-113 and PL-004 FR-123 (emit `AuditEventRecorded` without private data) have no test-like task.
- **Mandatory privacy test of `testing.md` "removed member loses access immediately":** PL-013 FR-024 is the verification row for it and no task cites it. PL-003 owns the behavior and has its own tests.

The rows are in section 5, ID by ID.

### 6.5 Acceptance criteria not mapped to a task

Only PL-012 reports unmapped acceptance criteria: AC-004, AC-005, AC-011, AC-015 and AC-021 are absent from its "Acceptance criteria traceability" table. All other specs map every acceptance criterion. PL-013 maps 35 and PL-008 maps 32 criteria including the AC-P series.

## 7. Ownership matrices

Overlap note: while this report was being prepared, the folder also gained `PANTRYLOOP-EVENT-CATALOG.md`, `PANTRYLOOP-API-CONTRACT-CATALOG.md`, `PANTRYLOOP-SERVICE-OWNERSHIP-MATRIX.md`, `PANTRYLOOP-DATA-OWNERSHIP-MATRIX.md` and `PANTRYLOOP-CROSS-SERVICE-INTEGRATION-MAP.md`. They were not written by this work and were not reviewed line by line. The tables below stay here because they are derived from the gap checks above (requirement coverage), not from a register of contracts. Where those documents and this one disagree on an event, route or owner, the spec text and PL-012 prevail, and the disagreement should be raised.

### 7.1 APIs without a clear owner or with an unreconciled definition

| API or route | Needed by | Problem |
|---|---|---|
| Image_Reference issuance between Donation and AI | PL-005 FR-090 | PL-004 defines no route or token. Until decided every real reference fails [F-18, PL-012 OD-16] |
| `GET /internal/v1/audit-events` in every Node service (`audit:read-bulk`) | PL-011 backfill (CR-ALL-1) | PL-009 API-002 defines no internal route and PL-010 defines none. No other spec accepts the request [C-10, F-16] |
| `/api/v1/audit/**` and `/api/v1/admin/**` Gateway prefixes | PL-011 | Not in PL-002 R1. PL-002 A1.4 lists them (RT-31 to RT-33) but keeps them denied until the Product Owner approves D9 and OD-11 [F-19] |
| `GET /api/v1/impact/audit-events` | PL-010 API-002 | Duplicates `GET /api/v1/audit/events` (PL-011) from the same service [F-19, C-05] |
| Reservation snapshot routes (`by-donation/{id}/active`, `{reservationId}`) | PL-004, PL-006, PL-008 | PL-007 inventory names `GET /internal/v1/reservations/{donationId}/active`. PL-008 needs status by reservation id [F-21, CR-007-G] |
| `GET /internal/v1/fulfillments/by-reservation/{id}` | listed with Reservation as consumer | PL-007 never calls it [F-21] |
| Events republish and DLQ replay operation | PL-012 | Shape is open: internal route with scope `events:republish`, or a CLI in the container (PL-012 OD-09). The scope is not in the PL-002 catalog |
| Member list and forced removal by Platform_Admin | PL-011 CR-ORG-1, CR-ORG-2 | Not in PL-003 route inventory |
| Cross-fulfillment incident list and resolve without a grant | PL-011 CR-FUL-1 | PL-008 incident routes are per fulfillment |
| Matching projection freshness read | PL-011 CR-MAT-1 | PL-006 exposes readiness only |
| Gateway entries and body classes for PL-007, PL-008 and PL-010 routes | PL-002 A1.4 | PL-007, PL-008 and PL-010 raise no change-request task. PL-002 derived the entries itself [C-03, GCR-09, GCR-10, GCR-12] |
| Platform_Admin grant | PL-003 FR-101 | Deliberately no public API. The bootstrap mechanism is undecided (PL-003 OD-07) |

### 7.2 Events: producers and consumers

Method: the 37 events of the PL-012 catalog table were compared with each spec's `requirements.md` by searching for the event name in a producing or consuming sentence. "Silent" means the named spec never mentions the event in that role. The notification inventory of PL-009 is a table, so its consumption claims were not matched by this search. For Notification the table below relies on PL-012 F-15 and F-24.

| Event | Producer claims it | Consumers named in the PL-012 catalog that do not claim it |
|---|---|---|
| `AccountStatusChanged` | **PL-003 does not emit it** (CR-ORG-3) | n/a, consumer is the admin read model |
| `NoShowAppealSubmitted`, `NoShowAppealResolved` | **PL-007 does not emit them** (CR-RES-1) | n/a |
| `AuditEventRecorded` | Gateway is listed as producer by PL-011 but PL-002 has no publisher (C-11) | n/a |
| `OrganizationReactivated` | yes | Matching (F-17) |
| `OrganizationSuspended`, `MembershipChanged` | yes | Reservation: bound by topology, mentioned only, no status effect (F-12) |
| `DonationUpdated` | yes | Fulfillment (F-13), Impact |
| `DonationPaused` | yes | Reservation (F-12) |
| `ReservationRejectedByDonation` | yes (Donation) | Impact (F-03) |
| `ReservationExpired`, `ReservationCancelled` | yes | Matching is listed in the catalog table but the prose of PL-012 removes it (F-04). The table and prose disagree [N-13] |
| `FulfillmentPickedUp`, `RecipientReceiptConfirmed`, `DonationCompleted` | yes | Reservation never consumes them (F-01) |
| `IncidentOpened`, `IncidentResolved` | yes | Reservation (bound, no handler). Donation consumes them but the payload lacks a donation id (F-09) |
| `VerifiedQuantityCorrected` | yes | Impact (F-09, F-24) |
| `DeliveryTaskReassigned` | yes | Notification (F-15) |
| `OrganizationRegistered`, `OrganizationPublicProfileChanged`, `DeliveryTaskCreated` | yes | **No consumer.** Flagged `expectedUnroutable` in the catalog (F-24) |

Events present in the topology generator but missing from its map (dropped silently today): seven, per F-11. The catalog and topology generation in PL-012 tasks 1 and 2 are the planned fix.

### 7.3 Entities and capabilities without a single owner

| Entity or rule | Competing or missing owner | Where it matters |
|---|---|---|
| Reservation completion | No service moves a reservation to a finished state (PL-007 has no `COMPLETED`) | S1 defect F-01 |
| `Disputed` lifecycle state | `business-rules.md` lists it. PL-011 OD-21 assumes Fulfillment. PL-008 has no such status or route | Receipt dispute has no home (N-12) |
| Consolidated audit read model | Impact service by proposal (D9). PL-010 and PL-011 both specify audit surfaces | Open decision D9, F-19, DUP-03 |
| Image_Reference | Donation by assumption, undefined | F-18 |
| Notification recipients (user ids and membership) | No service gives Notification a membership list | F-15, PL-012 OD-07 |
| Hold | Two unrelated holds share the name: Donation holds (`holdKind`, admin-release) and Fulfillment's Hold flag. Each consumes the other's events (PL-004 FR-085, PL-008 FR-008) | N-01, F-13 |
| Consent records | Three services write them: Organization (storefront designation), Reservation (donor approval), Fulfillment (grant consent). ADR-0002 ties them with a reference, which PL-008 OD-14 proposes as `consentRecordId` | Disclosure audit trail |
| Custody start | `custodyStartedAt` is proposed in Reservation but set by Fulfillment events | F-01, N-04 |
| Food, handling and storage category catalogs | PL-004 owns Donation fields, PL-006 evaluates them, the Product Owner owns the values | PL-004 and PL-006 open decisions |
| Platform_Admin identity records | PL-003 holds the records, bootstrap undecided | PL-003 OD-07 |
| Missed pickup | Reservation `NO_SHOW` and Fulfillment `FAILED_PICKUP` | N-02 |
| Frontend feature libraries (donor, NGO, delivery, marketplace, reservation, fulfillment, notification, impact) | **No spec.** PL-001 excludes them, only the admin library is planned by PL-011 | N-09 |

### 7.4 Cross-service dependencies not documented on both sides

| Dependency | One side documents it | The other side |
|---|---|---|
| Reservation must end on donation cancel, org suspension, fulfillment failure | PL-012 F-12 | PL-007 FR-080 records only. PL-008 OD-10 and FR-086 leave it undecided |
| Reservation must consume `FulfillmentPickedUp`, `DonationCompleted` | PL-012 F-01 | PL-007 has no such requirement |
| Fulfillment payload correlation block | PL-012 F-09 | PL-008 EVT-003 lists events without it |
| `DonationReserved` carries `validatedDonationVersion` | PL-004 FR-080 | PL-007 payload lacks it |
| Donation emits `DonationUpdated` on availability change | PL-012 F-05 | PL-004 FR-081 emits nothing |
| Impact consumes `ReservationRejectedByDonation`, `VerifiedQuantityCorrected`, `DeliveryTaskAssigned` | PL-012 F-03, F-09 | PL-010 FR-001 inventory |
| Notification consumes Fulfillment events | PL-008 EVT-003 | PL-009 defers them (OD-06) and the topology binds some |
| PL-003 internal membership route is used by Donation | PL-004 | PL-003's consumer column omits Donation [C-08] |
| Gateway route policy for PL-007, PL-008, PL-010 | PL-002 A1.4 | none of the three raises a change request [C-03] |
| Python AI service membership assurance | PL-002 OD-14 | PL-005 expects a header [C-09] |
| Shared library transaction contract | PL-012 F-07 | PL-006 FR-005, PL-008 FR-009, ADR-0007 already assume it |
| PL-011 change requests (12) | PL-011 | PL-003, PL-004, PL-006, PL-007, PL-008, PL-001, PL-002 are unchanged, and PL-011 OD-10 is open |
| ADR-0002 acceptance | PL-007, PL-008 | PL-003 13.2, PL-004 15.3, PL-013 7.3 wait on it |

### 7.5 Spec-state drift (documentation only)

| Item | Detail |
|---|---|
| "PL-003 (delivered)" | PL-007, PL-008, PL-011 and PL-013 describe PL-003 as delivered. No PL-003 task is checked and `apps/services/organization-service` has only the PL-000 skeleton [N-07] |
| "PL-008 not yet specced" | PL-009, PL-010 and PL-011 say so. PL-008 exists. PL-010 tasks 5.4, 5.5 are BLOCKED on it [N-08, F-25] |
| Donation named PL-005 | PL-006 and PL-007 refer to the Donation spec as PL-005. It is PL-004 [F-25, C-15] |
| `admin_inbox` | PL-012 RJ-07 still uses the name after F-23 [N-05] |
| Catalog table versus prose | PL-012 lists Matching as a consumer of reservation events that its prose removes [N-13] |
| `holdType` and `holdKind` | PL-011 uses one, PL-004 the other (F-16) |
| Task counts | PL-008 says "seven consumed event types" and lists eight (F-25) |
| PL-012 task coverage | No task for FR-030 to FR-038 (N-06) |

### 7.6 Summary of gaps for the Product Owner

1. Accept or amend PL-012 OD-01. Without it, S1 defects F-01 to F-07 stay in the specs and the lifecycle cannot complete (reservation never completes, availability versions collide, a lost release leaves a donation reserved, the shared inbox can lose events).
2. Accept ADR-0002 and decide the grant, consent and OTP values. PL-007 and PL-008 cannot start without it.
3. Assign an owner to the user-facing Angular screens. No workflow can be exercised end to end in the UI.
4. Decide D9 and the audit surface (PL-010 against PL-011).
5. Decide the system-initiated reservation cancellation policy (PL-012 OD-06) and the effect of a fulfillment failure (PL-008 OD-10).
6. Close the planning gaps of section 6: PL-012 outbox tasks, PL-008 grant requirements, PL-005 uncertainty requirements, and the privacy and security rows without a test.




## 8. Open decisions register

All open decisions found in the spec files, with their IDs. The text is abridged to the first 150 characters. The owning spec holds the options and the recommendation. The register counts 232 entries: PL-000 5, PL-001 22, PL-002 16, PL-003 24, PL-004 24, PL-005 12, PL-006 15, PL-007 10, PL-008 16, PL-009 11, PL-010 11, PL-011 25, PL-012 19, PL-013 12, PL-014 10. PL-001 and PL-002 identifiers repeat across specs (for example `OD-1`), so always cite them with the spec prefix.

Unnumbered decisions in the steering files remain open as well and are not listed: timeout and reminder defaults, cancellation windows, OTP format and limits, evidence rules, food categories, service-area and distance rules, matching weights, incident severity workflow, retention, notification scope, SLOs and the signed-URL expiry value (`business-rules.md`, "Not decided yet"). Each spec above turns some of these into its own OD entry. The code is meant to fail closed with `POLICY_NOT_CONFIGURED` for every one of them.

Decisions that gate the most work (see the dependency map): PL-012 OD-01 and OD-19, PL-011 OD-01 (D9), PL-002 OD-11, OD-12, OD-16, PL-003 OD-20, PL-004 OD-17, PL-001 OD-F20, OD-F21, PL-005 OD-01, OD-08, PL-008 OD-01 to OD-03, OD-10, PL-013 OD-05.


#### PL-000 foundation

| ID | Decision (abridged) |
|---|---|
| PL-000 D7 | Is the 15-minute setup target (N1) acceptable? |
| PL-000 D9 | Where to host the consolidated audit read model and admin dashboard read models. Proposal: Impact Service. This widens the blueprint's Impact Service... |
| PL-000 D10 | License choice. A placeholder is used until decided. |
| PL-000 D11 | Staging versus production under the budget. Options are in ADR-0001. |
| PL-000 D12 | Move to Node 26 LTS later? Not needed now. |

#### PL-001 frontend foundation

| ID | Decision (abridged) |
|---|---|
| PL-001 OD-1 | Session and token storage model (ADR-0008, integration contract OD-1) |
| PL-001 OD-F1 | Angular version: 22.3.x (needs TypeScript 6.0 workspace-wide and Node 24.15 or later) or 21.2.x (TypeScript 5.9, no workspace change, shorter remaini... |
| PL-001 OD-F3 | Component kit: Angular Material and CDK wrapped by shared/ui, or Angular Aria with custom components |
| PL-001 OD-F4 | State management: signals in services, or NgRx SignalStore from the start |
| PL-001 OD-F5 | i18n library (Transloco or @angular/localize) and who supplies reviewed Gujarati and Hindi text |
| PL-001 OD-F6 | API client: types-only generation plus typed wrapper, or full client generation |
| PL-001 OD-F7 | Electron packaging tool: electron-builder or Electron Forge |
| PL-001 OD-F8 | Capacitor secure-storage plugin |
| PL-001 OD-F9 | Renderer origin for Electron and Capacitor (custom protocol and hostnames) so the Gateway CORS allowlist can include them |
| PL-001 OD-F10 | Production web topology (same-site subdomains for the app and the Gateway) |
| PL-001 OD-F11 | Add libs/frontend/core/i18n, libs/frontend/shared/testing and apps/frontend/e2e, which structure.md does not list |
| PL-001 OD-F12 | Storybook |
| PL-001 OD-F13 | Performance budget numbers and Core Web Vitals thresholds |
| PL-001 OD-F14 | Telemetry and error-reporting vendor |
| PL-001 OD-F15 | Brand assets (logo, icon set, palette, typefaces) |
| PL-001 OD-F16 | Gateway-side conventions PL-001 needs: Idempotency-Key header, pagination shape, error-code catalogue, permissions in /me |
| PL-001 OD-F19 | How a PLATFORM_ADMIN and an account-disabled state appear in the /me response (PL-002 OD-9). The Membership type has an organization type that a plat... |
| PL-001 OD-F17 | Electron main process owns the session (stricter than ADR-0008 decision 3) |
| PL-001 OD-F18 | Minimum supported OS and browser versions |
| PL-001 OD-F20 | UI foundation: (a) adopt CUBA_Theme fully, (b) use CUBA_Theme as a styling and layout reference over the existing Angular Material kit, (c) keep Angu... |
| PL-001 OD-F21 | Whether CUBA_Theme licence terms allow committing theme files to this repository and shipping them in web, Capacitor and Electron builds |
| PL-001 OD-F22 | Scope of the notification adapter beyond push readiness (local notifications, in-app notification center) |

#### PL-002 gateway and authorization

| ID | Decision (abridged) |
|---|---|
| PL-002 OD-1 | session/storage model — gateway-mediated BFF session vs. Supabase-in-frontend-adapter with platform-appropriate refresh storage vs. a hybrid (recomme... |
| PL-002 OD-2 | exact header name for active-organization context (recommended: X-Active-Organization-Id). |
| PL-002 OD-3 | whether /api/v1/auth/session and /api/v1/auth/refresh are real gateway-proxied endpoints (recommended: yes, proxy them, to keep "gateway is the only... |
| PL-002 OD-4 | JWT clock-skew tolerance value (recommended: a small configurable default, exact seconds decided at task level). |
| PL-002 OD-5 | membership/role cache TTL and fail-closed behavior at the gateway (recommended: short TTL, fail closed on cache-miss-and-dependency-down). |
| PL-002 OD-6 | rate-limit thresholds per route class (general vs. sensitive). No values are set in this document; recommend starting conservative and adjusting from... |
| PL-002 OD-7 | whether the real service-token signing key is a single shared keypair per environment or one keypair per service. Recommend one keypair per service (... |
| PL-002 OD-8 | whether gateway-side audit events (R28) are held in a short-lived local buffer and republished on AuditEventRecorded only, or whether the gateway als... |
| PL-002 OD-9 | the shape of the Organization Service snapshot for two cases the integration contract does not yet cover: how a PLATFORM_ADMIN appears in /api/v1/me... |
| PL-002 OD-10 | whether to add a permissions array to /api/v1/me. Recommend not in Phase 1: no permission catalog exists, route policies use roles only, and inventin... |
| PL-002 OD-11 | Suspended-organization behavior (C-02). Keep BLOCK_ALL for every route (current R17) or allow BLOCK_UNSAFE_METHODS on listed entries so suspended mem... |
| PL-002 OD-12 | Rate-class model (C-03). Keep two classes, or add named classes (for example one for OTP and disclosure and one for high-volume writes). Thresholds s... |
| PL-002 OD-13 | Accept the new Gateway-originated stable code UPSTREAM_INVALID_RESPONSE (502) and the error-envelope check of R55 (C-12). |
| PL-002 OD-14 | Membership assurance for the AI Intelligence Service (C-09). Recommendation: live membership check through organization:read-membership with a Python... |
| PL-002 OD-15 | Membership snapshot cache bypass on sensitive routes (C-14), and the TTL value for all other routes (continues OD-5). |
| PL-002 OD-16 | Acceptance of the service audience and scope catalog in A1.5, including the names to keep for C-08 (matching:evaluate, donation:read-reservability). |

#### PL-014 mobile and desktop packaging

| ID | Decision (abridged) |
|---|---|
| PL-014 OD-11 | Whether and when to create a Google Play developer account and purchase (or generate) an Android keystore |
| PL-014 OD-12 | Whether and when to enroll in the Apple Developer Program and obtain a distribution certificate and provisioning profile |
| PL-014 OD-13 | Secret_Store product: GitHub Actions secrets (current CI) versus a dedicated secret vault |
| PL-014 OD-14 | Android App Bundle versus universal APK as the primary distribution artifact |
| PL-014 OD-15 | Final native Permission_Set once later specs add Platform_Ports beyond PL-001's set |
| PL-014 OD-16 | Push provider selection and its service-account/configuration file |
| PL-014 OD-17 | Update_Channel policy and whether/when to implement a non-disabled AutoUpdatePort |
| PL-014 OD-18 | Windows code-signing approach: purchased Authenticode certificate versus a cloud-HSM signing service (required by CA industry rules since mid-2023 fo... |
| PL-014 OD-19 | macOS Developer ID enrollment and Apple notarization credential provisioning |
| PL-014 OD-20 | Brand asset source (logo, icon artwork, splash imagery) — inherited from PL-001 OD-F15, still unresolved |

#### PL-003 organization-membership-verification

| ID | Decision (abridged) |
|---|---|
| PL-003 OD-01 | Verification evidence rules: document types per Organization_Type, minimum counts, accepted file types, maximum size, malware scanning, retention. As... |
| PL-003 OD-02 | Decision reason catalog and note rules, and what the organization sees. Assumption: a free-text reason of bounded length visible to Admin_Role member... |
| PL-003 OD-03 | Invitation lifetime, delivery channel, email binding and failed-attempt thresholds. Assumption: code-only, out-of-band, values from configuration wit... |
| PL-003 OD-04 | Whether a PENDING donor Organization may publish donations, and what a REJECTED Organization may do. Assumption: this spec only exposes status. |
| PL-003 OD-05 | Suspension policy: who may suspend, reason catalog, appeals, effect on members, reactivation target. Assumption: Platform_Admin only, reactivation re... |
| PL-003 OD-06 | Re-verification triggers (material profile change, periodic expiry). Assumption: none in Phase 1. |
| PL-003 OD-07 | Platform_Admin bootstrap and provisioning, two-person review, account-active flag ownership. Assumption: seed for local and demo only, production boo... |
| PL-003 OD-08 | Service-area representation limits, center coarsening and distance rules. Assumption: radius or polygon, limits from configuration. |
| PL-003 OD-09 | Food category catalog, handling and storage catalog, capacity units and collection-readiness model. Assumption: well-formed codes only until the cata... |
| PL-003 OD-10 | Public coordinate precision and approximation method. Assumption: deterministic grid snapping with precision from configuration. |
| PL-003 OD-11 | Consent policy versions and text for storefront designation and document review. Assumption: versions come from seeded reference data, absent means f... |
| PL-003 OD-12 | Signed-URL expiry for verification documents (STORAGE_SIGNED_URL_TTL_SECONDS). Assumption: from configuration, no default. |
| PL-003 OD-13 | Limits on Memberships per user and members per Organization, and cross-type membership. Assumption: unlimited. |
| PL-003 OD-14 | Retention and deletion for organizations, documents, history and audit, including user erasure requests. Assumption: nothing is deleted except DRAFT... |
| PL-003 OD-15 | Acceptance of ADR-0002, and what a delivery operator sees of an NGO address. Blocks the private-location endpoint. |
| PL-003 OD-16 | Audit read-model host (D9) and whether org-visible audit actions are limited as proposed. Assumption: local audit only plus AuditEventRecorded. |
| PL-003 OD-17 | Acceptance of the new events, scopes and stable error codes of this spec as contract additions. |
| PL-003 OD-18 | Route nesting under /api/v1/organizations, Gateway body-size override for document upload, and sensitive rate-limit class entries for invitation acce... |
| PL-003 OD-19 | Application-level encryption of Private_Contact and Private_Location fields. |
| PL-003 OD-20 | Approval of new dependencies: Prisma client and adapter, multipart parser, image sanitizer, and the Storage access method. |
| PL-003 OD-21 | Organization naming rules, duplicate handling and transliteration of public names. |
| PL-003 OD-22 | Duplicate Organization detection policy. |
| PL-003 OD-23 | Which verification and membership events trigger notifications and with what content (notification scope is undecided). |
| PL-003 OD-24 | Review turnaround targets (SLOs). None is set. |

#### PL-004 donation-management

| ID | Decision (abridged) |
|---|---|
| PL-004 OD-01 | Food category Catalog and per-category rules (for example which categories require a preparation date or a use-by date). Assumption: Catalog is empty... |
| PL-004 OD-02 | Unit Catalog, decimal scale and maximum quantity. Assumption: well-formed unit codes only, quantity bounded by a technical column limit, publication... |
| PL-004 OD-03 | Food condition, allergen, storage and handling Catalogs (shared with the NGO capability catalogs of PL-003 OD-09), and which declarations are mandato... |
| PL-004 OD-04 | Public coordinate precision and approximation method (shared with PL-003 OD-10), the locality representation (free text, Catalog or geocoder) and dis... |
| PL-004 OD-05 | Declaration policy version and text for the donor's food-condition declaration and confirmation, including the disclaimer that PantryLoop is not a fo... |
| PL-004 OD-06 | Image policy: allowed types, maximum size, maximum count per Donation, whether at least one image is required, malware scanning, image retention. Ass... |
| PL-004 OD-07 | Signed-URL expiry (STORAGE_SIGNED_URL_TTL_SECONDS) and the bucket name. Assumption: expiry from configuration with no default, image access fails clo... |
| PL-004 OD-08 | Donor organization status rules (may a PENDING donor publish, what may a REJECTED donor do) and whether publication, cancellation or hold release are... |
| PL-004 OD-09 | The controlled approval path for material edits after reservation, the definition of "material", and who approves (recipient NGO, Reservation service... |
| PL-004 OD-10 | Cancellation windows, reason catalog, effects on a reserved Donation, and cancellation after fulfillment has started. Assumption: cancellation is all... |
| PL-004 OD-11 | Expiry of reserved Donations past the deadline, minimum lead time between publication and deadline, maximum Collection_Window length, auto-expiry of... |
| PL-004 OD-12 | Effect of organization suspension on published, paused and reserved Donations, release on reactivation, release rules for food-safety holds, administ... |
| PL-004 OD-13 | Retention and deletion for Donations, images, history, declarations and audit, including erasure requests. Assumption: nothing is deleted except imag... |
| PL-004 OD-14 | Acceptance of ADR-0002, which unblocks the private-location internal read. |
| PL-004 OD-15 | Acceptance of the contract additions of this spec: the payloads of DonationPublished, DonationUpdated, DonationPaused, DonationCancelled, DonationExp... |
| PL-004 OD-16 | Gateway change requests: multipart body-size override for image upload, sensitive rate-limit entries for image upload, private-location read and publ... |
| PL-004 OD-17 | Approval of new dependencies for this service: Prisma runtime client and adapter, multipart parser, image re-encoder, and the Storage access method. |
| PL-004 OD-18 | Pickup contact person data, pickup instructions handling, and reuse of saved Organization locations. Assumption: no contact data is stored, instructi... |
| PL-004 OD-19 | Audit read-model host (PL-000 D9) and which audit actions donors may read. Assumption: local audit plus AuditEventRecorded only, DONOR_ADMIN reads th... |
| PL-004 OD-20 | Application-level encryption of Private_Location fields. Assumption: database encryption at rest and TLS in transit only. |
| PL-004 OD-21 | How and when the AI Intelligence service is called and how provenance is shown. Assumption: A-15, provenance is recorded only. |
| PL-004 OD-22 | Multi-item, recurring and bulk-upload donations. Assumption: not in Phase 1. |
| PL-004 OD-23 | Which Donation events trigger notifications and with what content (notification scope is undecided). |
| PL-004 OD-24 | Service-level objectives, including reservability call latency and sweeper cadence targets. None is set. |

#### PL-005 ai-intelligence

| ID | Decision (abridged) |
|---|---|
| PL-005 OD-01 | Which real AI Provider(s) to integrate (vendor, model family) for image analysis and text generation, and in what Provider_Chain order per Analysis_O... |
| PL-005 OD-02 | Approval of the Provider SDK package(s) and any new Python dependency this spec needs (HTTP client beyond what FastAPI already pulls in, image-metada... |
| PL-005 OD-03 | Quota numeric values: calls per Donor_Organization per window, and whether a cost-based Quota (Usage_Metadata-derived) is also enforced. Assumption m... |
| PL-005 OD-04 | Per-Provider timeout, retry count and backoff values, and the overall per-request wall-clock budget of NFR-010. Assumption meanwhile: the skeleton's... |
| PL-005 OD-05 | Per-operation policy for whether an exhausted Provider_Chain surfaces as a stub-shaped no_suggestion suggestion or as an AI_PROVIDER_UNAVAILABLE erro... |
| PL-005 OD-06 | Whether DONOR_STAFF should have narrower AI_Service permissions than DONOR_ADMIN (for example, staff may request suggestions but not confirm them). A... |
| PL-005 OD-07 | The idempotency window duration for Analysis_Operation requests. Assumption meanwhile: no replay without an explicit value (A-03). |
| PL-005 OD-08 | The exact Python JWKS-verification library/approach for SEC-001 (for example, python-jose, pyjwt with a JWKS client, or a hand-rolled verifier matchi... |
| PL-005 OD-09 | Retention and deletion policy for AiAnalysisRecord rows with no Donor_Confirmation, and whether a donor can request deletion of their own unused sugg... |
| PL-005 OD-10 | The exact shape and signing mechanism of the Donation service's future Image_Reference (signed URL vs. opaque storage key plus a separate authorizati... |
| PL-005 OD-11 | Whether estimated AI usage cost (Usage_Metadata) feeds any donor-visible or admin-visible cost dashboard, or stays as raw figures in the AiAnalysisRe... |
| PL-005 OD-12 | Maximum donor-supplied text length and maximum referenced image size/dimensions for FR-063. Assumption meanwhile: conservative engineering defaults m... |

#### PL-006 marketplace-matching

| ID | Decision (abridged) |
|---|---|
| PL-006 OD-01 | Food category catalog (codes, hierarchy, synonyms) and which donor/NGO declarations populate category acceptance. Assumption: well-formed codes only... |
| PL-006 OD-02 | Service-area and distance rules: how a radius or polygon Service_Area is tested against a donation's approximate location, maximum search radius, pre... |
| PL-006 OD-03 | Quantity and capacity compatibility rule: units, conversion, NGO capacity declaration source and comparison rule (exact, minimum, range). Assumption:... |
| PL-006 OD-04 | Handling and storage compatibility rule: which NGO capability codes satisfy which donation handling/storage tags. Assumption: exact tag-set superset... |
| PL-006 OD-05 | Collection readiness model: what signal (standing capability flag, real-time availability, staffing) determines this check. Assumption: the NGO's Cap... |
| PL-006 OD-06 | Collection deadline suitability rule: how much lead time an NGO needs relative to the donation's collection deadline. Assumption: no lead-time buffer... |
| PL-006 OD-07 | Tie-breaker field sequence and its tiebreak directions (ascending/descending) per field. Assumption: organizationId ascending only, until a richer se... |
| PL-006 OD-08 | Scoring weight model per factor (distance, capacity match quality, historical reliability if any, responsiveness) and their relative weights. Assumpt... |
| PL-006 OD-09 | Whether a "historical reliability" or "no-show history" factor is part of scoring at all, given business-rules.md's rule that repeated no-show patter... |
| PL-006 OD-10 | Whether free-text search is offered, and if so, its matching/ranking algorithm (exact substring, fuzzy, weighted). Assumption: not offered in the fir... |
| PL-006 OD-11 | The exact DonationSnapshot, OrganizationEligibilitySnapshot and eligibility/evaluate request/response field names and types, to be fixed jointly with... |
| PL-006 OD-12 | Whether a scheduled (cron-style) full projection rebuild is needed in addition to admin-triggered rebuild, and its cadence. Assumption: admin-trigger... |
| PL-006 OD-13 | Whether non-admin users (donors, NGOs) may read Policy_Version metadata (weights visibility) or only the resulting Match_Explanation. Assumption: Pol... |
| PL-006 OD-14 | Rate-limit thresholds for marketplace search and eligibility/evaluate (values, not the mechanism). Assumption: Gateway's existing general/sensitive c... |
| PL-006 OD-15 | Retention of superseded Policy_Versions and of stale projection rows for donations long completed/expired. Assumption: nothing is deleted in Phase 1. |

#### PL-007 reservation-management

| ID | Decision (abridged) |
|---|---|
| PL-007 OD-01 | Collection deadline interpretation and any grace period before expiry. Assumption: the Reservability_Snapshot's deadline is used as-is with no grace... |
| PL-007 OD-02 | Expiry scheduler polling interval (RESERVATION_EXPIRY_POLL_INTERVAL_MS, name proposed). Assumption: the scheduler does not run until this is set; /re... |
| PL-007 OD-03 | No-show pickup window and appeal window lengths (RESERVATION_PICKUP_WINDOW_MINUTES, RESERVATION_NO_SHOW_APPEAL_WINDOW_HOURS, names proposed). Assumpt... |
| PL-007 OD-04 | Cancellation window or fee/consequence policy, if any, for a late cancellation. Assumption: cancellation is always allowed up to the lifecycle bounda... |
| PL-007 OD-05 | Whether Fulfillment_Mode may ever change after reservation (for example NGO switches from self-pickup to requesting delivery). Assumption: immutable... |
| PL-007 OD-06 | Exact role permission matrix for who may report a no-show once Fulfillment's task/assignment model exists. Assumption: any ACTIVE member of either or... |
| PL-007 OD-07 | Rate-limit thresholds for the sensitive class applied to reserve, accept, cancel and no-show-appeal routes. Assumption: Gateway's existing sensitive... |
| PL-007 OD-08 | Whether repeated no-show patterns should ever trigger an automated flag to Platform_Admin (versus Platform_Admin discovering them by querying), and a... |
| PL-007 OD-09 | Scopes and audience naming for the internal Service_Tokens this service issues when calling Donation, Organization and Matching, and the scope this s... |
| PL-007 OD-10 | Acceptance of the events, scopes and stable error codes of this spec as contract additions (consistent with PL-003 OD-17's pattern). |

#### PL-008 fulfillment-delivery

| ID | Decision (abridged) |
|---|---|
| PL-008 OD-01 | OTP: whether OTP is mandatory per step, its format, lifetime (OTP_TTL_SECONDS), attempt limit (OTP_MAX_ATTEMPTS), who issues and who verifies. Fail c... |
| PL-008 OD-02 | Grant lifetime (locationGrantTtlSeconds) and operator access window. Fail closed: no grant, no Disclosure. |
| PL-008 OD-03 | Consent model for delivery (A-03), including whether donor consent per task is acceptable, and consent policy version naming. Fail closed: no consent... |
| PL-008 OD-04 | Timing of grant creation (A-04) and whether the NGO address needs selection when an NGO has several locations. |
| PL-008 OD-05 | Delivery self-assignment (deliverySelfAssignmentEnabled). Fail closed: unset returns POLICY_NOT_CONFIGURED, so only Platform_Admin assignment works. |
| PL-008 OD-06 | Evidence rules: which steps need evidence, count, content types, maximum size, signed-URL lifetime (STORAGE_SIGNED_URL_TTL_SECONDS), retention. Fail... |
| PL-008 OD-07 | Incident severity workflow, types, resolution roles and outcomes. Fail closed: any incident holds the Fulfillment, only Platform_Admin resolves. |
| PL-008 OD-08 | Delivery partner service-area and distance suitability. Assumption: human judgement, no automatic check. |
| PL-008 OD-09 | Material discrepancy threshold and reason categories. Fail closed: every difference needs a reason, no automatic incident. |
| PL-008 OD-10 | Effect of FAILED_PICKUP, FAILED_DELIVERY and post-custody cancellation on Reservation and Donation (re-listing, no-show). Assumption: none, IncidentO... |
| PL-008 OD-11 | Timeouts and reminders (operator acceptance, pickup window, receipt window), cancellation windows, retention of OTP, evidence and incident data. Assu... |
| PL-008 OD-12 | Rate limits, lockout and anomaly alert thresholds for OTP and Disclosure routes. Assumption: Gateway sensitive class only. |
| PL-008 OD-13 | Mid-route operator hand-off after PICKUP_CONFIRMED, and reopening a FAILED_DELIVERY. Assumption: not allowed. |
| PL-008 OD-14 | Acceptance of the proposed events DeliveryTaskCreated and VerifiedQuantityCorrected, of an additive consentRecordId field on PickupDetailsAuthorized,... |
| PL-008 OD-15 | Whether the recipient may confirm Receipt when the operator never confirmed Drop_Off. Assumption: no (INVALID_STATE_TRANSITION). |
| PL-008 OD-16 | Service-token scope and audience names. Assumption: fulfillment:read-snapshot, donation:read-snapshot, location:read-private, organization:read-membe... |

#### PL-009 notification-activity

| ID | Decision (abridged) |
|---|---|
| PL-009 OD-01 | Which Channel(s) beyond IN_APP are built, which provider for each (email, WhatsApp, push, SMS), and the associated cost, consent and opt-out rules. A... |
| PL-009 OD-02 | Final Notification_Category taxonomy and whether it needs to grow beyond the four assumed here. Assumption: RESERVATIONS, VERIFICATION, FULFILLMENT,... |
| PL-009 OD-03 | Default Channel enablement per Notification_Category. Assumption: IN_APP enabled by default, enforced by configuration with no code-level default; un... |
| PL-009 OD-04 | Locale resolution source and fallback Locale value. Assumption: a single configured fallback Locale, en as the working value pending confirmation. |
| PL-009 OD-05 | Full Role_Target table per Notification_Type, and whether DonationPublished should notify matched NGOs (requires a Matching query this spec does not... |
| PL-009 OD-06 | Fulfillment and Impact event payload shapes, needed before this service can implement their consumers. Assumption: those consumers are designed at a... |
| PL-009 OD-07 | Retention and deletion policy for Notifications and Activity_Feed, including any user-erasure interaction. Assumption: no deletion job in PL-009. |
| PL-009 OD-08 | Whether Platform_Admin needs a dedicated administrative notification-content read beyond the audit-history read already specified. Assumption: audit... |
| PL-009 OD-09 | Whether unread-count and Activity_Feed need to be exposed through a real-time channel (WebSocket/SSE/push) rather than polling. Assumption: request/r... |
| PL-009 OD-10 | Gateway route-policy entries for /api/v1/notifications, /api/v1/activity and /api/v1/preferences (a change request to PL-002 artifacts). |
| PL-009 OD-11 | Review turnaround and other SLOs for notification creation latency after a Source_Event is published. None is set. |

#### PL-010 impact-dashboards

| ID | Decision (abridged) |
|---|---|
| PL-010 OD-01 | Whether Impact_Service hosts the Consolidated_Audit_Read_Model (D9 of pl-000-foundation) in addition to its own audit history, widening this service'... |
| PL-010 OD-02 | Confirmation of the Fulfillment Service's event payload field names once PL-008 is written. Assumption: the minimal field set of A-02. Gates every ta... |
| PL-010 OD-03 | Geographic_Bucket granularity and whether a coarser bucket than Donation's own Public_Location precision is ever needed for small-sample privacy prot... |
| PL-010 OD-04 | Timezone handling: fixed Asia/Kolkata vs. per-organization timezone for Time_Bucket alignment. Assumption: fixed Asia/Kolkata. |
| PL-010 OD-05 | Estimation_Assumption values and their evidence sources (meals-per-kg, CO2-per-kg, any other conversion factor), including which estimate types are o... |
| PL-010 OD-06 | Maximum and default report time ranges, and dashboard refresh/freshness expectations (SLOs). Assumption: fails closed with POLICY_NOT_CONFIGURED unti... |
| PL-010 OD-07 | Whether an unreconciled completion (FR-007) should open a Fulfillment incident automatically, or remain an Impact_Service-only exception list. Assump... |
| PL-010 OD-08 | Whether any user-facing action in Impact_Service (beyond consuming QuantityDiscrepancyReported) should trigger or request a discrepancy adjustment. A... |
| PL-010 OD-09 | Retention and deletion for Dashboard_Projection rows, Quantity_Discrepancy_Adjustment history and audit events. Assumption: nothing is deleted in PL-... |
| PL-010 OD-10 | Acceptance of the new stable error codes, routes and event-consumption contract of this spec as additions to the platform contract set. |
| PL-010 OD-11 | Small-aggregate privacy: whether a dashboard or report cell representing very few donations/organizations (e.g., one donor in a locality) must be sup... |

#### PL-011 admin-audit-incidents

| ID | Decision (abridged) |
|---|---|
| PL-011 OD-01 | D9: accept the Impact_Service as host of the consolidated audit and admin read models, which widens its blueprint responsibility and needs change con... |
| PL-011 OD-02 | Incident severity workflow, categories, escalation and response targets. Assumption: none is defined here. severity is mirrored only when the owner s... |
| PL-011 OD-03 | Retention and deletion of the Audit_Read_Model, Case_View and per-service audit, including user erasure requests. Assumption: nothing is deleted. |
| PL-011 OD-04 | Administrator sub-roles (for example read-only auditor), two-person approval for suspension and force removal, and Platform_Admin bootstrap (PL-003 O... |
| PL-011 OD-05 | Moderation reason-code catalog and who may lift Holds. Assumption: owner-defined, PL-004 FR-087 (Platform_Admin only). |
| PL-011 OD-06 | Whether users may report a listing, organization or incident to the administrators, and the intake channel. Assumption: no. |
| PL-011 OD-07 | Whether administrators may assign, claim or annotate cases, and which service owns that data. Assumption: no assignment and no notes in Phase 1. |
| PL-011 OD-08 | Dashboard metric definitions, age-bucket boundaries and staleness threshold. Assumption: from configuration, unset means no buckets and no stale noti... |
| PL-011 OD-09 | Whether administrators can look up a user by email or phone through Supabase Auth, and under what audit design. Assumption: no. |
| PL-011 OD-10 | Acceptance of the change requests CR-ORG-1 to CR-ORG-3, CR-DON-1, CR-RES-1, CR-FUL-1, CR-MAT-1, CR-ALL-1, CR-GW-1, CR-IMP-1, CR-CON-1 and CR-FE-1, an... |
| PL-011 OD-11 | Gateway prefixes /api/v1/admin and /api/v1/audit, and rate-limit values for audit search and Backfill. |
| PL-011 OD-12 | Whether organization admins may search an audit view limited to their own organization across services. Assumption: no, per-service views only (PL-00... |
| PL-011 OD-13 | Audit export (CSV or other). Assumption: none. |
| PL-011 OD-14 | Bulk administrative actions. Assumption: none. |
| PL-011 OD-15 | Whether a Platform_Admin may remove the last Admin_Role member of an Organization. Assumption: no, LAST_ADMIN_PROTECTED applies to every actor. |
| PL-011 OD-16 | Runtime editing of non-versioned policy values and any policy store. Assumption: none. |
| PL-011 OD-17 | Administrator-initiated messages to organizations. Assumption: none. |
| PL-011 OD-18 | Admin Console on Capacitor mobile. Assumption: web and Electron only. |
| PL-011 OD-19 | Approval of any new frontend dependency for tables or charts. Assumption: use existing PL-001 components only. |
| PL-011 OD-20 | Audit completeness guarantee: tolerated gap, reconciliation interval and who is alerted. Assumption: at-least-once delivery plus manual Backfill, no... |
| PL-011 OD-21 | Which service sets the lifecycle state Disputed on a donation and under what rule. Assumption: Fulfillment, through its incident and discrepancy flow... |
| PL-011 OD-22 | SLOs for the admin read model. None is set. |
| PL-011 OD-23 | Live updates (push) for admin views. Assumption: manual refresh and polling. |
| PL-011 OD-24 | Admin Console locales beyond the PL-001 baseline. |
| PL-011 OD-25 | Whether the Platform_Admin can see an organization's public storefront address designation. Assumption: only what the public profile shows. |

#### PL-012 cross-service-integration-reliability

| ID | Decision (abridged) |
|---|---|
| PL-012 OD-01 | Acceptance of each Finding resolution and of the canonical event catalog as the contract. Assumption: the recommended resolution (A-08). Blocks: ever... |
| PL-012 OD-02 | Acceptance of the proposed engineering values: OUTBOX_POLL_INTERVAL_MS 1000, relay batch 50, CONSUMER_MAX_RETRIES 4 (five attempts), CONSUMER_BACKOFF... |
| PL-012 OD-03 | Length of the schema deprecation window. None is set. Assumption: not needed before the first breaking change. |
| PL-012 OD-04 | Retention of published Outbox rows, Inbox rows, DLQ messages and unroutable messages. Assumption: no deletion (OUTBOX_PUBLISHED_RETENTION_DAYS and IN... |
| PL-012 OD-05 | Availability handling in Matching: option A (Donation emits DonationUpdated on availability change, Matching ignores Reservation events, recommended)... |
| PL-012 OD-06 | Whether and when the system may release or cancel a Reservation without a user action: on DonationCancelled, on OrganizationSuspended, on Fulfillment... |
| PL-012 OD-07 | Notification recipient resolution (F-15): membership projection from MembershipChanged plus a snapshot route, or organization-addressed notifications... |
| PL-012 OD-08 | Audit read-model host (D9), also PL-003 OD-16 and PL-010 OD-01. Assumption: Impact Service. |
| PL-012 OD-09 | Shape of the republish and DLQ replay operations (internal route with scope events:republish versus a CLI inside the service container) and who may i... |
| PL-012 OD-10 | Donation events carry a public projection block (event-carried state, recommended) versus consumers fetching the Donation snapshot after each event (... |
| PL-012 OD-11 | Reconciliation schedule, thresholds and alert routing. No alerting infrastructure exists (infrastructure/monitoring is empty). Assumption: metrics an... |
| PL-012 OD-12 | Prefetch 1 for order-sensitive queues in addition to Terminal_Markers. Assumption: both until Terminal_Markers are proven. |
| PL-012 OD-13 | Any new package (for example a container test helper). Assumption: none, existing Docker Compose pattern is used. |
| PL-012 OD-14 | Whether API-level end-to-end tests are enough for Phase 1 CI cost, with UI end-to-end deferred to PL-001 feature work. Assumption: yes (A-10). |
| PL-012 OD-15 | OpenTelemetry tracing and W3C traceparent propagation. Assumption: not built in PL-012. |
| PL-012 OD-16 | Owner and contract of Image_Reference issuance between Donation and the AI service (F-18). |
| PL-012 OD-17 | Gateway route prefixes /api/v1/admin and /api/v1/audit and the overlap with /api/v1/impact/audit-events (F-19). |
| PL-012 OD-18 | Acceptance of the scope naming convention <provider>:<verb>-<noun> and the scope register (F-22). |
| PL-012 OD-19 | Change control for PL-000 library behavior: PL-012 changes the semantics of Inbox, AmqpConsumer.emit and OutboxStore that PL-000 accepted (F-07, F-26... |

#### PL-013 security-release-deployment

| ID | Decision (abridged) |
|---|---|
| PL-013 OD-01 | Container_Scan tool choice and its failure-severity threshold. Assumption: report-only mode until decided (FR-033, SEC-001). |
| PL-013 OD-02 | Dependency_Scan (pnpm audit, pip-audit) exception process owner and expiry policy for accepted-risk entries. Assumption: a file this spec creates rec... |
| PL-013 OD-03 | Backup frequency and retention period for the Production_Topology. Assumption: the Backup_Restore_Test proves the mechanism works; no schedule is set. |
| PL-013 OD-04 | RPO and RTO targets for disaster recovery. Assumption: none set; the runbook documents procedure, not a time bound. |
| PL-013 OD-05 | Approval of the Container_Scan tool as a new dependency (tool name proposed in design.md, pending approval). |
| PL-013 OD-06 | Alert_Rule notification channel and paging mechanism. Assumption: conditions are catalogued; delivery mechanism is undecided. |
| PL-013 OD-07 | Whether the Production_Topology includes a staging environment (ADR-0001 D11). Assumption: documented as a cost trade-off, not resolved here. |
| PL-013 OD-08 | Numeric severity gate for the Container_Scan and for treating a pnpm audit/pip-audit finding as release-blocking versus exception-eligible. |
| PL-013 OD-09 | Whether and when the Production_Topology proposal is promoted to a superseding ADR for ADR-0001. |
| PL-013 OD-10 | Rollback decision authority: who may trigger a production rollback and whether it needs two-person approval, consistent with security.md's "Administr... |
| PL-013 OD-11 | Retention and deletion policy for Container_Scan and Dependency_Scan reports, and for Backup_Restore_Test logs that might incidentally contain fixtur... |
| PL-013 OD-12 | Whether a Web Application Firewall or equivalent edge protection is added to the Production_Topology, and its cost. |

