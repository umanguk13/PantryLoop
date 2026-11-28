# PL-001 / PL-002 Baseline Inspection

Date: 2026-11-25
Scope: read-only inspection of the repository as it exists today, performed before writing the PL-002 spec and the PL-001/PL-002 integration contract. This is a verification document, not a design document. Where a PL-000 task is checked `[x]` in `tasks.md`, this report records what was actually found in the repository, not the checkbox state.

## 1. Method

Read: all files in `.kiro/steering/`, `.kiro/specs/pl-000-foundation/{requirements,design,tasks}.md`, `docs/architecture/adr/0001` to `0007` and their index, `docs/architecture/PL-000-REVIEW-REPORT.md`, `docs/deployment/developer-setup.md`, root `package.json`, `pnpm-workspace.yaml`, `nx.json`, `tsconfig.base.json`, `eslint.config.mjs`, `docker-compose.yml`, `.env.example`, `.github/workflows/ci.yml`, `.kiro/hooks/*.json`, every file under `apps/api-gateway`, `libs/backend/common`, `libs/contracts`, and the project files for `apps/frontend/{web,mobile,desktop}`. Ran the gateway test suite (`node --test "tests/**/*.test.ts"` in `apps/api-gateway`) to confirm current behavior rather than assume it. Checked `git log`, `git status`, `git ls-files .env` and `git check-ignore .env`.

## 2. Repository state

- Two commits on `main`: `3dd5c69` ("Initial commit"), `4168f84` ("feat(pl-000): foundation workspace, services, contracts, CI, ADRs and setup docs"). Working tree is clean (`git status --short` empty).
- `.env` exists on disk, is **not** tracked (`git ls-files .env` empty) and **is** git-ignored (`git check-ignore .env` returns `.env`). Consistent with `security.md` ("no real secrets in git").
- Local tool versions: Node `v26.13.1`, pnpm `12.5.1`. Pins: `.nvmrc`/`engines` require Node `>=24 <25`; `packageManager` pins pnpm `12.5.1`. **A version manager is required on this machine** because the installed Node (26) does not satisfy the `24.x` pin — confirms the `tech.md` note verbatim, this is not hypothetical.
- `apps/api-gateway` test suite passes today: 19/19 tests, 2 suites (`tests/app.test.ts`, `tests/correlation.test.ts`), run with `node --test "tests/**/*.test.ts"`.

## 3. PL-000 task status — verified against the repository, not against the checkbox

All 24 tasks in `tasks.md` are checked `[x]`. Spot-checks against the actual tree confirm the backend/workspace tasks (1–17, 19–23) produced real, working artifacts: Nx workspace, `libs/backend/common`, `libs/contracts`, gateway + 7 service skeletons, Docker Compose, bootstrap SQL, Prisma baseline migrations, CI workflow, hooks, ADRs 0001–0007, developer setup docs. Two tasks need a qualifier:

| Task | Checkbox | Actual status | Detail |
|---|---|---|---|
| 18 (Supabase validation) | `[x]` | **Partially run, not accepted.** | `ADR-0001` records a real validation run (project ref `mvowfcwinqdkgjbbyzjw`, 2026-11-25) against a throwaway schema. Results: PostGIS pass (with a minor-version mismatch against local Compose: Supabase has 3.3.7, Compose image is PostGIS 3.5), per-service roles pass, Prisma-over-pooler **partial** (direct-connection migration path hit Supabase's automatic network ban and was not completed), Data API restriction **partial** (`public`/`storage`/`graphql*` schemas still grant `anon`/`authenticated` default privileges; the exposed-schema list cannot be read with SQL), backups **not verified**, Mumbai region **not verified, at risk** (the ap-south-1 shared pooler does not recognize the project, suggesting a different region). ADR-0001 itself states: "Outcome: option A is not yet accepted... The status stays Proposed until the manual checks are done." **Treat Supabase as UNVALIDATED for Phase 1 purposes** until the six dashboard checks in ADR-0001 are completed and the ADR status changes from Proposed. PL-002 must not assume Supabase Postgres (vs. RDS fallback) is the final datastore, but it can and should assume **Supabase Auth** (JWKS-based JWT verification) since that is a separate product from the Postgres hosting decision and is not blocked by these findings.
| 24 (full verification run) | `[x]` | **Report exists, says "Stop for review before PL-001 and PL-002."** | `PL-000-REVIEW-REPORT.md` revision 2 states readiness status "PASS (documents), waiting for Product Owner approval" and "No PL-000 task has been executed" in one place while `tasks.md` shows all tasks checked and the repository contains real, passing code. This is an internal inconsistency in the PL-000 documents (see section 8). The actual code artifacts are real and tested (gateway suite passes), so PL-001/PL-002 can build on them; the Product Owner approval gate mentioned in the review report has not been evidenced in this repository (no record of sign-off was found).

## 4. ADR status — all seven are Proposed, none Accepted

| ADR | Title | Status in `docs/architecture/adr/README.md` |
|---|---|---|
| 0001 | Hosting and environment baseline | Proposed (baseline approved, Supabase subject to validation) |
| 0002 | Cross-service address disclosure | Proposed (must be Accepted before PL-007/PL-008 implementation) |
| 0003 | Cross-service interaction (lifecycle, projections, internal auth, audit) | Proposed |
| 0004 | Angular cross-platform packaging | Proposed |
| 0005 | Microservice boundaries and data ownership | Proposed |
| 0006 | Reservation integrity | Proposed |
| 0007 | Event reliability | Proposed |

None of the seven ADRs has reached Accepted. ADR-0003 section 5 ("Internal service authentication... Implementation in PL-002") and ADR-0002 ("Fulfillment owns `LocationAccessGrant`... scoped service token") are the two ADRs PL-002 implements against; both are still Proposed, so PL-002's design must track them as the current, not yet locked, direction, and flag that PL-002 cannot make them Accepted unilaterally — that is a Product Owner action.

## 5. Open decisions carried forward from PL-000 (unresolved)

| ID | Decision | Relevance to PL-001/PL-002 |
|---|---|---|
| D7 | Is the 15-minute fresh-setup target (N1) acceptable? | Low relevance to PL-002 directly. |
| D9 | Host of the consolidated audit read model (proposal: Impact Service, widens its blueprint scope) | PL-002 needs an audit answer now because the gateway has no domain schema of its own. See section 7. |
| D10 | License choice (placeholder in use) | Not relevant to PL-001/PL-002 scope. |
| D11 | Staging vs. production under the budget | Relevant to CORS allowlist and environment config in PL-002, not architecture. |
| D12 | Move to Node 26 LTS later? | Not decided; PL-002 continues on Node 24 per the locked pin. |

Steering (`architecture.md`) states explicitly: "PL-002 provides the interface in the common library" for internal service-to-service auth already exists (`libs/backend/common/src/service-identity.ts`), and that **PL-002 finalizes the mechanism**. Steering also states **PL-008 decides OTP values** (`OTP_MAX_ATTEMPTS`, `OTP_TTL_SECONDS` are placeholders in `.env.example`, left for the Fulfillment spec) — PL-002 must not invent OTP policy.

## 6. What the gateway skeleton and `libs/backend/common` provide today (verified by reading the code, not the docs)

### `libs/backend/common/src` (exports listed in `src/index.ts`)

| Module | What it provides | File |
|---|---|---|
| `config.ts` | `baseConfigSchema` (Zod: `NODE_ENV`, `LOG_LEVEL`, `SERVICE_NAME`, `PORT`, `METRICS_ENABLED`), `loadConfig`, `loadConfigOrExit` (invalid config blocks startup, writes one JSON line to stderr, exits 1) | `config.ts` |
| `correlation.ts` | HTTP header `x-correlation-id` and AMQP header `correlationId` constants; `correlationIdMiddleware()` (accepts valid inbound id or generates one, always sets response header, keeps it in `AsyncLocalStorage`); `extractAmqpCorrelationId`, `amqpCorrelationHeaders`; `correlationIdOf(res)` | `correlation.ts` |
| `errors.ts` | `AppError` (status, stable `code`, safe `message`, optional `details`); helpers `badRequest`, `unauthorized` (401 `UNAUTHENTICATED`), `forbidden` (403 `FORBIDDEN`), `notFound`; `buildErrorEnvelope`; `errorHandler(logger)` terminal Express middleware that always returns the contracts error envelope, logs 5xx at error / 4xx at warn, never leaks stack traces; `notFoundHandler()` | `errors.ts` |
| `health.ts` | `DependencyCheck` interface (`critical` flag distinguishes "fails readiness" vs. "degrades readiness"), `evaluateReadiness`, `createHealthRouter` → `/health` (liveness, no dependency calls) and `/ready` (200 ok/degraded, 503 fail; fails automatically when `isShuttingDown()` is true) | `health.ts` |
| `logger.ts` | `createLogger` — structured JSON logger, redacts via `redact`/`redactString` on every field and the message, injects `correlationId` from async context, `child()` for bound fields, reserved keys (`level`,`time`,`service`,`msg`) cannot be overwritten by caller fields | `logger.ts` |
| `redaction.ts` | `isSensitiveKey` (regex over normalized key names: authorization, cookie, token, secret, password, apikey, otp, credential, signature, address, street, phone, mobile, email, contact, private/exact lat-lng-location-coord), `redactString` (masks URL credentials, `key=value` secrets, Bearer tokens, JWTs, emails, phone numbers), `redact` (deep, cycle-safe, depth-bounded redacting copy; `Error` objects keep name+message only, never the stack) | `redaction.ts` |
| `metrics.ts` | `Counter`, `Histogram`, `MetricsRegistry` (`createMetricsRegistry`), `metricsMiddleware` (records `http_requests_total` etc.), `createMetricsRouter` (Prometheus text format, can be disabled) | `metrics.ts` |
| `shutdown.ts` | `registerGracefulShutdown` — drains the HTTP server, flips `isShuttingDown()` so `/ready` fails first | `shutdown.ts` |
| `dependency-checks.ts` | `tcpDependencyCheck` — generic TCP reachability probe used to build `DependencyCheck`s | `dependency-checks.ts` |
| `outbox.ts` / `inbox.ts` | Outbox/inbox interfaces with in-memory doubles (publish-once-after-commit, duplicate-eventId rejection) — used by services, not directly by the gateway | `outbox.ts`, `inbox.ts` |
| `messaging.ts` / `messaging-amqp.ts` / `messaging-memory.ts` | RabbitMQ topology/publish/consume abstractions and an in-memory double | — |
| `service-identity.ts` | **Interface and test double only.** `ServiceIdentity` (caller, audience, scopes, expiresAt), `ServiceIdentityVerifier.verify(token, requirement)`, `ServiceIdentityError` (reasons: `malformed`, `expired`, `wrong-audience`, `missing-scope`, `unknown`), `assertIdentityMatches`, `InMemoryServiceIdentityVerifier` (fixed lookup table, no cryptography — explicitly a test double), `requireServiceIdentity(verifier, requirement)` Express middleware for `/internal/v1` routes (401 on missing/malformed/unknown token, 403 on wrong audience or missing scope). **The real signing/verification implementation does not exist yet — this is exactly what PL-002 must deliver**, per the doc comment in the file itself: "PL-000 only defines the interface and a test double. PL-002 delivers the real verifier." | `service-identity.ts` |

No JWT / Supabase JWKS verification code exists anywhere in the repository yet. No rate limiting, no CORS middleware, no RBAC/permission check, no `/api/v1/me` endpoint, no request-context object, and no audit-table or audit-event code exists in `apps/api-gateway` or `libs/backend/common`. All of that is in scope for PL-002 to add, not to rediscover.

### `apps/api-gateway` (today)

- `src/app.ts`: mounts, in order, `correlationIdMiddleware()` → `metricsMiddleware()` → health/ready router → metrics router → a single hardcoded downstream proxy route (`/api/v1/organizations` → `organization-service`) → `notFoundHandler()` → `errorHandler()`. Comment: "Authentication and rate limiting mount before the proxy (PL-002)." There is exactly one proxy route today; PL-002 must generalize this into the full seven/eight-service routing table.
- `src/middleware/downstream-proxy.ts`: a minimal forwarding proxy. Forwards only `GET`/`HEAD` (other methods get 405). Forwards only the request headers `accept`, `accept-language`, `authorization` — **no identity/claims headers are set or stripped yet, because there is no auth layer yet.** Blocks any path containing `/internal` (including the `%2f` encoded form) so `/internal/v1` can never be reached through this proxy, consistent with the architecture rule. Maps network failures to `503 UPSTREAM_UNAVAILABLE` and timeouts to `504 UPSTREAM_TIMEOUT`, both through the shared `AppError`/error-envelope path. Forwards response headers `content-type`, `cache-control`, `etag`, `retry-after`, `content-language` only.
- `src/config/config.ts`: `serviceConfigSchema` extends the base schema with `REDIS_URL` (optional), `ORGANIZATION_SERVICE_URL` (optional), `UPSTREAM_TIMEOUT_MS` (default 5000 ms). No CORS, rate-limit, JWKS or Supabase variables are read yet.
- `src/observability/dependency-checks.ts`: only Redis is checked today (`critical: false`, so Redis down → degraded, not fail). No Postgres/JWKS checks exist (gateway owns no domain data, consistent with architecture.md, but JWKS reachability will need its own readiness entry in PL-002).
- `openapi.yaml`: documents only `/health`, `/ready`, `/metrics`, and one non-domain probe route `/api/v1/organizations/ping`. No `/api/v1/auth/*` or `/api/v1/me` paths exist yet — PL-002 adds these.
- Tests: `tests/app.test.ts`, `tests/correlation.test.ts` — 19 passing tests covering correlation propagation and the proxy's failure-mode mapping. No auth tests exist yet.

### Nx / lint boundaries (`tools/eslint/boundaries.mjs`)

`SERVICE_SCOPES` includes `api-gateway` and the seven domain scopes plus `ai-intelligence`; each scope may only depend on itself or `scope:shared`. `scope:frontend` is already reserved for the three placeholder apps. This means PL-001's real Angular libraries must adopt `libs/frontend/*` scopes (not yet defined, since `libs/frontend` does not exist on disk) and PL-002 stays inside `scope:api-gateway` plus `libs/backend/common`/`libs/contracts` (`type:lib`, no scope conflict since common libs are not scoped to one service).

### Frontend placeholders (`apps/frontend/{web,mobile,desktop}`)

Each is only a `project.json` (tag `type:app, scope:frontend`, a no-op `build` target via `nx:noop`) and a `README.md` pointing to PL-001. No Angular code, no `libs/frontend/*` directories exist yet. This confirms PL-001 starts from zero Angular code, not from a partially built shell.

## 7. Gaps PL-002 must resolve that PL-000 explicitly deferred

1. **Service-to-service token mechanism.** `service-identity.ts` ships the verifier interface and a non-cryptographic test double only. PL-002 must choose and implement the real signing/verification approach (steering: "short-lived signed service tokens with caller, audience and scope claims... Keys are per service and held outside source control").
2. **Supabase JWT verification.** Nothing exists. Must be built against Supabase's JWKS endpoint. Current Supabase guidance (fetched 2026-11-25) describes two signing-key systems: a legacy HS256 shared-secret system and a newer asymmetric (ES256/RS256) signing-keys system with a public `/auth/v1/.well-known/jwks.json` endpoint that supports local verification without calling Supabase servers on every request ([Supabase JWT Signing Keys docs](https://supabase.com/docs/guides/auth/signing-keys), [Supabase JWTs guide](https://supabase.com/docs/guides/auth/jwts)). Projects created after 2025-05-01 default to the asymmetric system ([GitHub discussion #29289](https://github.com/orgs/supabase/discussions/29289)). The design in this package specifies JWKS-based asymmetric verification as the default, with the legacy HS256 secret path noted only as a fallback if the project predates the asymmetric default — this needs confirmation against the actual Supabase project once it is provisioned, since PL-000 task 18 did not test Auth/JWT at all (it tested Postgres/PostGIS/roles only).
3. **Audit trail ownership for the gateway.** The gateway owns no domain schema (architecture.md: "API Gateway: ... No domain logic, no domain data"), yet security.md requires auditing every sensitive disclosure, failed unauthorized attempt, and admin action. D9 (audit read-model host) is unresolved. PL-002 cannot write to a database it does not own; the design proposes the gateway emit `AuditEventRecorded` (already defined in the event envelope / ADR-0003 pattern) for auth failures and admin actions, consumed by whichever service eventually hosts D9's read model, and marks this as dependent on D9 being resolved.
4. **Organization/membership data for authorization.** `GET /api/v1/me`-style context requires membership, role and active-organization data that only the Organization Service (PL-003) will own. PL-002 is being written before PL-003 exists. The design must define the internal consumer interface and a contract/stub PL-002 can build and test against, without inventing PL-003's internal API.
5. **Rate limiting storage.** Redis is already a dependency check target (optional) but no rate-limiter code exists. `architecture.md`/`security.md` require Redis-backed rate limiting, stricter on auth/sensitive endpoints — net new in PL-002.
6. **CORS, security headers, request size limits, timeouts beyond the proxy's own `UPSTREAM_TIMEOUT_MS`.** None exist yet.

## 8. Inconsistencies found in PL-000 documents (not fixed, per instructions — PL-000 files are not modified by this package)

1. `PL-000-REVIEW-REPORT.md` states in the same revision both "No PL-000 task has been executed. No code was written..." and, a few lines later, a real Supabase validation run with concrete evidence (project ref, SQL results) plus a reference to a passing test suite that exists on disk today. The report's "nothing was executed" framing is stale relative to the actual repository contents inspected for this report (gateway tests pass, Prisma migrations exist, ADRs have real validation text). This package does not alter `PL-000-REVIEW-REPORT.md`; it is flagged here for the Product Owner.
2. `tasks.md` task 18 is marked `[x]` "GATED, needs Product Owner approval... Skip if not approved," yet ADR-0001 shows the validation was run and did **not** pass in full (see section 3 above), so the checkbox state does not distinguish "ran and passed," "ran and partially passed," and "skipped." PL-002 treats Supabase-the-Postgres-host as unvalidated as a result; Supabase Auth is treated as usable since it is a separate product surface not covered by the task 18 checklist either way.
3. `requirements.md` and `design.md` both still list `N1` (15-minute setup) and `D7` as open, while `developer-setup.md` already states a goal and steps without recording a measured time in "the last section" that the file promises — the measured-time section is not present in the file as read. Not a blocker for PL-001/PL-002, noted for completeness.

## 9. Conclusion

PL-002 can build directly on: the Express app skeleton, the full `libs/backend/common` observability/error/correlation/redaction stack, the error envelope contract, the Nx boundary rules, and the `ServiceIdentity` verifier *interface* (not its implementation). PL-002 must treat as not-yet-built: Supabase JWT verification, the real service-token mechanism, CORS/rate-limiting/security headers, the `/api/v1/me` context endpoint, and any audit sink (blocked on D9). PL-002 must treat Supabase-as-database-host as unvalidated and must not assume the Mumbai region, backups, or Data API lockdown are confirmed; it may treat Supabase Auth (sign-in, JWKS) as the working assumption since that was not part of the failed/partial checklist items, while flagging in its own open-decisions list that this should be re-confirmed once ADR-0001 reaches Accepted.
