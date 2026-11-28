# PL-002 Design

Status: Proposed, waiting for Product Owner approval. Depends on PL-000 (documents PASS; see `docs/architecture/PL-001-PL-002-BASELINE-INSPECTION.md` for what is actually built and tested) and on `docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md` for the frontend-facing contract. Items marked (proposal) are not yet Product Owner decisions.

## Overview

PL-002 extends the existing `apps/api-gateway` Express application and `libs/backend/common` library, both delivered and tested in PL-000, with the cross-cutting request infrastructure needed before any domain service spec (PL-003 onward) can be meaningfully exposed to a client: full routing, Supabase JWT verification, the canonical request context, RBAC/permission authorization, the real service-to-service token mechanism, Redis-backed rate limiting, CORS, and security headers. It owns no domain data and makes no business decisions.

Delta from PL-000 (reused as-is, not rebuilt): `correlationIdMiddleware`, `createLogger`/`redact`/`redactString`, `AppError`/`errorHandler`/`buildErrorEnvelope`, `createHealthRouter`/`evaluateReadiness`, `createMetricsRegistry`/`metricsMiddleware`/`createMetricsRouter`, `registerGracefulShutdown`, `loadConfig`/`loadConfigOrExit`, the error/event envelope schemas, the `ServiceIdentityVerifier` *interface* (not its cryptographic implementation), the Nx boundary rules, and the gateway's existing `/health`, `/ready`, `/metrics`, Dockerfile and `tests/app.test.ts`/`tests/correlation.test.ts` (which must keep passing).

New in PL-002: everything in the "Scope" section of `requirements.md` — AuthN/AuthZ middleware, JWKS-backed `AuthProvider`, the full route table (replacing the single `organization-service` proxy route), `/api/v1/me` and `/api/v1/me/active-organization`, a real `ServiceIdentityVerifier` implementation (asymmetric signing), Redis-backed rate limiting, CORS, security headers, request size limits, and audit-event emission.

## Architecture

### Position in the system

```mermaid
flowchart LR
    subgraph Clients
        Web[Angular PWA]
        Mobile[Capacitor]
        Desktop[Electron]
    end
    subgraph GW[API Gateway - PL-002]
        CORR[Correlation ID]
        CORS[CORS + security headers]
        RL[Rate limiter - Redis]
        AUTHN[AuthN - JWKS verify]
        AUTHZ[AuthZ - RBAC + org context]
        ROUTE[Route table]
        PROXY[Downstream proxy]
    end
    subgraph Services[Downstream services]
        ORG[organization-service]
        DON[donation-service]
        MATCH[matching-service]
        RES[reservation-service]
        FUL[fulfillment-service]
        NOTIF[notification-service]
        IMP[impact-service]
        AI[ai-intelligence-service]
    end
    SB[Supabase Auth - JWKS]
    REDIS[(Redis)]

    Web --> CORR
    Mobile --> CORR
    Desktop --> CORR
    CORR --> CORS --> RL --> AUTHN --> AUTHZ --> ROUTE --> PROXY
    AUTHN -. verify .-> SB
    RL -. counters .-> REDIS
    AUTHZ -. membership snapshot .-> ORG
    PROXY --> ORG
    PROXY --> DON
    PROXY --> MATCH
    PROXY --> RES
    PROXY --> FUL
    PROXY --> NOTIF
    PROXY --> IMP
    PROXY --> AI
```

### Component responsibilities

| Component | Responsibility | New or existing |
|---|---|---|
| `correlationIdMiddleware` | Assign/propagate `x-correlation-id` | Existing (PL-000) |
| CORS middleware | Allowlist-based origin check, preflight handling | New |
| Security headers middleware | `X-Content-Type-Options`, `X-Frame-Options`/frame-ancestors, `Referrer-Policy`, HSTS (prod only), no caching of auth responses | New |
| Rate limiter | Redis-backed fixed-window counters, stricter limits on auth, AI and disclosure routes, in-memory fallback for the sensitive class when Redis is down | New |
| `AuthProvider` / JWKS verifier (in `libs/backend/common`) | Fetch, cache and verify against Supabase JWKS; algorithm allowlist, clock skew, `sub` and `role=authenticated` claim checks. Reused by every service | New |
| User-token middleware (in `libs/backend/common`) | Express middleware that lets each service re-validate the user token itself (`security.md`, R33) | New |
| Auth endpoints (`routes/auth.ts`) | `/api/v1/auth/session`, `/refresh`, `/logout`: call Supabase Auth, pick the credential delivery mode, set the refresh cookie, enforce the Origin check | New |
| Supabase Auth client port | Server-side calls to Supabase Auth (anon key held by the Gateway only), with a test double | New |
| AuthN middleware | Extract bearer token, call `AuthProvider`, attach verified identity to `res.locals` | New |
| Organization context resolver | Call the Organization Service consumer interface (stubbed until PL-003 exists) for memberships; apply short-TTL cache with fail-closed behavior | New |
| AuthZ middleware | Evaluate route policy (roles/permissions) against resolved context; validate active-organization header against memberships; default-deny | New |
| Route table / service discovery | Map public path prefixes to downstream base URLs from config; apply the ADR-0002 path exception | New (extends existing single-route proxy) |
| Header propagation allowlist | Strip client-supplied trusted headers; set server-derived `X-User-Id`, `X-Active-Organization-Id`, `X-User-Roles`, etc. | New |
| Downstream proxy | Forward request, map network failure to `UPSTREAM_UNAVAILABLE`/`UPSTREAM_TIMEOUT` | Existing (PL-000), extended to more routes and methods |
| `ServiceIdentityVerifier` (real) | Sign/verify short-lived service tokens with real asymmetric cryptography | New implementation of an existing interface |
| Audit emitter | Build and publish `AuditEventRecorded` for sensitive auth failures and admin actions, through redaction | New |
| `errorHandler` | Render the stable error envelope | Existing (PL-000), extended with new codes |
| Readiness | Aggregate Redis (non-critical) and JWKS (critical) checks | Existing mechanism (PL-000 `evaluateReadiness`), new checks |

### Project structure (delta within `apps/api-gateway/src`)

```
apps/api-gateway/src/
  app.ts                          # extended: new middleware order, full route table
  config/config.ts                # extended: JWKS, CORS, rate-limit, service URLs, service-identity keys
  middleware/
    downstream-proxy.ts           # existing, extended: more routes, more methods, header allowlist
    cors.ts                       # new
    security-headers.ts           # new
    rate-limit.ts                 # new (Redis-backed)
    authn.ts                      # new
    authz.ts                      # new
    request-context.ts            # new: builds/attaches the canonical request context
  auth/
    supabase-auth-client.ts       # new: server-side Supabase Auth calls + test double
    session-cookie.ts             # new: refresh cookie attributes, Origin check, delivery mode
  authorization/
    route-policy.ts                # new: declarative policy table (roles/permissions per route)
    organization-context.ts        # new: active-org validation, short-TTL cache
  clients/
    organization-service-client.ts # new: Organization Service consumer interface + contract stub
  routes/
    me.ts                          # new: GET /api/v1/me, POST /api/v1/me/active-organization
    auth.ts                        # new: /api/v1/auth/session, /refresh, /logout (ADR-0008 default: proxy)
  audit/
    audit-emitter.ts               # new
  observability/
    dependency-checks.ts          # extended: Redis + JWKS checks
    observability.ts              # existing
  server.ts                       # existing, minor wiring changes
```

Added to `libs/backend/common/src` (shared by every service): `auth/jwks-cache.ts`, `auth/auth-provider.ts` (port, `JwksAuthProvider`, `TestAuthProvider`), `auth/user-token-middleware.ts`, `service-identity-signer.ts`.

### Dependency map (unchanged boundary rule)

The gateway stays tagged `scope:api-gateway`, depending only on `type:lib` libraries (`libs/backend/common`, `libs/contracts`) per the existing Nx boundary constraints (`tools/eslint/boundaries.mjs`). No new library package is introduced; all new code lives inside `apps/api-gateway` because it is gateway-specific wiring, except the JWKS `AuthProvider`, the user-token middleware and the real `ServiceIdentityVerifier` implementation, which belong in `libs/backend/common`. `security.md` requires each service to validate the user token itself and to verify service tokens on its own `/internal/v1` routes, so these are cross-service capabilities, not gateway-only. The only new third-party dependency this implies is a maintained JOSE/JWT library. Adding it is a task-time change that task 2.2 reports to the Product Owner. This spec does not install it.

## Components and Interfaces

### `AuthProvider` port

```ts
interface AuthProvider {
  verifyAccessToken(token: string): Promise<VerifiedIdentity | AuthFailure>;
}

interface VerifiedIdentity {
  readonly userId: string;
  readonly provider: "supabase";
  readonly claims: Readonly<Record<string, unknown>>; // raw claims, for forward compatibility only
  readonly expiresAt: number;
}

type AuthFailure =
  | { readonly reason: "expired" }
  | { readonly reason: "invalid" }; // signature, issuer, audience, algorithm, malformed — collapsed per R9
```

Two implementations: `JwksAuthProvider` (production — fetches and caches Supabase's JWKS, verifies signature/issuer/audience/expiry/algorithm with configurable clock skew) and `TestAuthProvider` (a local JWKS keypair generated in-process for tests, matching the existing pattern of `InMemoryServiceIdentityVerifier` as a test double alongside the real interface). No test or CI job uses production Supabase credentials, per `testing.md`.

Claim rules applied after signature verification (R32): `sub` must be a non-empty string and the `role` claim must equal `authenticated`. Supabase anon-key and service-role-key JWTs are signed by the same project and carry other `role` values, so a signature check alone would accept them. Header-supplied key references (`jku`, `x5u`, `jwk`) are ignored (R5).

JWKS caching: keys are cached by `kid` with a configurable TTL (`JWKS_CACHE_TTL_SECONDS`). On a `kid` miss, the cache refreshes once from the JWKS endpoint before the token is rejected (handles key rotation without a restart). Algorithm allowlist (`JWT_ALGORITHMS_ALLOWED`, e.g. `RS256,ES256`) is enforced before signature verification is attempted, so a token asserting `alg: none` or an HMAC algorithm when only asymmetric algorithms are configured is rejected outright.

### AuthN middleware

```ts
function authn(provider: AuthProvider, policy: RoutePolicy) {
  return async (req, res, next) => {
    if (!policy.requiresAuth) return next();
    const token = bearerToken(req); // undefined if header missing/malformed
    if (!token) return next(unauthenticated());
    const result = await provider.verifyAccessToken(token);
    if (result.reason === "expired") return next(tokenExpired());
    if (result.reason === "invalid") return next(unauthenticated());
    res.locals.identity = result; // VerifiedIdentity
    next();
  };
}
```

### Request context and organization-context resolution

```ts
interface RequestContext {
  readonly userId: string;
  readonly provider: string;
  readonly memberships: readonly Membership[];
  readonly activeOrganizationId: string | undefined;
  readonly roles: readonly PlatformRole[];       // roles within the active organization
  readonly permissions: readonly string[];        // derived, not hardcoded business rules
  readonly requestId: string;                      // correlation ID
  readonly authStatus: "authenticated" | "anonymous";
}

interface Membership {
  readonly organizationId: string;
  readonly organizationType: "DONOR" | "NGO" | "DELIVERY_PARTNER";
  readonly role: PlatformRole;
  readonly organizationStatus: "PENDING" | "VERIFIED" | "REJECTED" | "SUSPENDED";
}

interface MembershipSnapshot {
  readonly accountStatus: "ACTIVE" | "DISABLED"; // R31; source of the flag is open decision OD-9
  readonly memberships: readonly Membership[];
}

interface OrganizationServiceClient {
  /** Short-TTL cached, fail-closed on dependency failure (OD-5). */
  getMembershipSnapshot(userId: string): Promise<MembershipSnapshot>;
}
```

`OrganizationServiceClient` has two implementations in PL-002: `HttpOrganizationServiceClient` (calls PL-003's internal snapshot endpoint once it exists, over `/internal/v1` with a service token) and `StubOrganizationServiceClient` (an in-memory contract double used by gateway tests until PL-003 ships). The HTTP client fails closed: any error, timeout, or malformed response raises `UPSTREAM_UNAVAILABLE`, never silently treats the caller as having no memberships (which could be mistaken for "authenticated but no access" rather than "we don't actually know").

Active-organization resolution: the gateway reads the `X-Active-Organization-Id` request header (OD-2). If absent and the caller has exactly one membership, that membership becomes the active organization implicitly for convenience; if absent and the caller has more than one membership, the request proceeds with `activeOrganizationId: undefined` and any downstream route requiring an active organization rejects with `FORBIDDEN`. If present, it must equal one of the caller's `membership.organizationId` values or the request is rejected before forwarding (R13/A8). `POST /api/v1/me/active-organization` holds no state: it validates `{ organizationId }` against the memberships and returns the `/me` shape with that organization active. The client then sends the value in `X-Active-Organization-Id` on later requests (R12). When the account status is `DISABLED`, authZ rejects with `FORBIDDEN` before any role check (R31).

### AuthZ middleware and route policy

```ts
interface RoutePolicy {
  readonly requiresAuth: boolean;
  readonly allowedRoles?: readonly PlatformRole[];   // omitted = default-deny once requiresAuth is true
  readonly requiresActiveOrganization?: boolean;
}

const ROUTE_POLICIES: ReadonlyMap<string, RoutePolicy> = new Map([
  ["/api/v1/me", { requiresAuth: true }],
  ["/api/v1/me/active-organization", { requiresAuth: true }],
  ["/api/v1/organizations", { requiresAuth: true, allowedRoles: ["PLATFORM_ADMIN", "DONOR_ADMIN", "NGO_ADMIN", "DELIVERY_ADMIN"] }],
  // ... one entry per routed prefix, populated per the REST ownership table in pl-000 design.md
]);
```

Default-deny: `app.ts` only mounts the proxy for a prefix that has a matching `RoutePolicy` entry; an unlisted prefix never reaches the proxy and falls through to `notFoundHandler()`. This makes default-deny structural (an omission is literally unroutable) rather than a middleware check that could be bypassed by a coding mistake elsewhere.

AuthZ steps, in order: (0) if the snapshot reports a disabled account, `FORBIDDEN`; (1) if `policy.requiresAuth` and no verified identity, `UNAUTHENTICATED` (already handled by authN); (2) if `policy.allowedRoles` is set and the caller's role in the active organization is not in it, `FORBIDDEN`; (3) if the active organization's status is `SUSPENDED`, `ORGANIZATION_SUSPENDED`; (4) if `policy.requiresActiveOrganization` and no valid active organization resolved, `FORBIDDEN`. The gateway never encodes a business rule here (e.g., "an NGO may only reserve donations within its service area" stays in Matching/Reservation) — only role/permission/org-status gates.

### Header propagation allowlist

Before forwarding to a downstream service, the proxy strips every inbound header whose name matches a trusted-context header (`x-user-id`, `x-active-organization-id`, `x-user-roles`, `authorization` is kept but only after it has already been validated by this gateway — downstream services re-validate it themselves per `security.md`) and sets its own values derived from `RequestContext`. A client cannot forge a trusted header because any value it sends under that name is discarded before the gateway's own value is set. `Idempotency-Key`, `Accept-Language` and `x-correlation-id` are not trusted-context headers. They pass through unchanged (R34). The Gateway does not localize its own error `message`; clients choose text by `code`.

### Service-to-service token mechanism (real implementation)

Extends the existing interface in `libs/backend/common/src/service-identity.ts` (`ServiceIdentity`, `ServiceIdentityRequirement`, `ServiceIdentityVerifier`, `assertIdentityMatches`, `requireServiceIdentity`) with a real signer/verifier:

```ts
interface ServiceIdentitySigner {
  sign(identity: Omit<ServiceIdentity, "expiresAt">, ttlSeconds: number): string; // returns a compact token
}

class JwtServiceIdentityVerifier implements ServiceIdentityVerifier {
  // Verifies an asymmetrically-signed compact token (e.g. a signed JWT-shaped
  // structure) against the issuing service's configured public key,
  // then runs the existing assertIdentityMatches() checks unchanged.
}
```

Key management (proposal, OD-7): one signing keypair per service, private key read from `SERVICE_IDENTITY_PRIVATE_KEY` (already an env placeholder from PL-000), public keys of all services read from `SERVICE_IDENTITY_PUBLIC_KEYS` (already an env placeholder, JSON map of service name to public key). `JwtServiceIdentityVerifier` reuses `assertIdentityMatches` so the claim-checking logic (expiry, audience, scopes) is identical between the existing in-memory test double and the real verifier — only the trust mechanism (lookup table vs. cryptographic signature) differs. This keeps `InMemoryServiceIdentityVerifier` valid for tests without duplicating claim logic.

### Rate limiting

Redis-backed fixed-window counters keyed by `(route class, caller identity or IP, window)`. Route class is `sensitive` (auth endpoints, `/api/v1/me/active-organization`, `/api/v1/ai`, and the Fulfillment disclosure routes) or `general` (everything else), each with its own configured limit and window (values are a task-level decision, OD-6). On limit exceeded: `429 RATE_LIMITED` with `Retry-After` computed from the window's remaining time. A Redis outage must not take down every request, so `general` traffic is served without Redis counters and a warning is logged. The `sensitive` class does not fail open, because an attacker could trigger a Redis outage or wait for one to brute-force sign-in: each Gateway instance keeps an in-memory fixed-window fallback limiter for the `sensitive` class and enforces it while Redis is down (R40). `/ready` reports Redis as degraded (non-critical, consistent with the existing `DependencyCheck.critical` flag). This is a deliberate choice documented in Error Handling below.

### CORS and security headers

Origin allowlist from `CORS_ALLOWED_ORIGINS` (comma-separated, already an env placeholder). The middleware checks the inbound `Origin` against the parsed allowlist and only ever sets `Access-Control-Allow-Origin` to that exact matched value (never `*`, never an unconditional reflection). Allowed request headers: `Authorization`, `Content-Type`, `x-correlation-id`, `X-Active-Organization-Id`, `Idempotency-Key`, `Accept-Language`, `X-Client-Platform`. Exposed response headers: `x-correlation-id`, `Retry-After` (neither is CORS-safelisted, so a cross-origin client cannot read them otherwise). `Access-Control-Allow-Credentials: true` is sent only for an allowlisted origin, and `Vary: Origin` is always set (R38). The allowlist carries the web origin, the Capacitor origins and `app://pantryloop` for Electron as listed in integration contract section 14. Requests from Electron's main process carry no `Origin` header and are not subject to CORS. Security headers: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, and `Strict-Transport-Security` only when `NODE_ENV=production` (HSTS is meaningless and potentially harmful over plain HTTP in local dev).

### Auth endpoints and credential delivery (ADR-0008 default)

The Gateway calls Supabase Auth server-side with `SUPABASE_URL` and `SUPABASE_ANON_KEY`. The service-role key is never used by this code path (S1). Request and response bodies on these endpoints are never logged.

| Endpoint | Cookie mode (`X-Client-Platform: web`, default) | Body mode (`capacitor`, `electron`) |
|---|---|---|
| `POST /api/v1/auth/session` | Returns the access token and expiry. Sets the refresh cookie. No refresh credential in the body. | Returns access token, expiry and refresh credential in the body |
| `POST /api/v1/auth/refresh` | Reads the refresh credential from the cookie. Requires an allowlisted `Origin`. Returns a new access token and replaces the cookie. | Reads the refresh credential from the request body. Returns access token and the rotated refresh credential in the body |
| `POST /api/v1/auth/logout` | Requires an allowlisted `Origin`. Invalidates the session and clears the cookie | Invalidates the session. The client discards its stored credential |

Because `X-Client-Platform` is client-declared, it must not be able to unlock a weaker path. Rule R36: a refresh credential leaves the Gateway in a response body only for a sign-in or for a request that already presented that credential in its own body. A script injected into the web app can call refresh with `X-Client-Platform: electron`, but the credential it holds is only the cookie, which it cannot read, so the response still contains no refresh credential. Sign-in with a spoofed platform value needs the user's password, which the attacker would already have captured. CSRF defense for cookie mode (ADR-0008 consequence) is the exact-match `Origin` check (R37) plus the custom `X-Client-Platform` header, which forces a CORS preflight, plus `SameSite`. The cookie is path-scoped to `/api/v1/auth`. Cookie mode requires the web app and the Gateway to be same-site (PL-001 OD-F10).

Access tokens are not revocable before expiry. Logout invalidates the refresh credential at Supabase Auth, and the short access-token lifetime bounds the exposure. This is recorded as a risk below.

## Data Models

The gateway owns no persistent domain data (per architecture.md). The only "data model" it holds is in-memory/Redis-backed and transient:

- **JWKS cache entry**: `{ kid: string, key: CryptoKey, cachedAt: number, expiresAt: number }`, held in process memory only.
- **Rate-limit counter**: Redis key `ratelimit:{routeClass}:{callerKey}:{windowStart}`, integer counter with TTL equal to the window, no PantryLoop domain meaning beyond request counting.
- **Organization-context cache entry**: `{ userId: string, memberships: Membership[], cachedAt: number }`, short-TTL (OD-5), in-process memory only, never persisted.
- **Service-identity public key set**: loaded from config at startup, held in memory, never written anywhere.

No new database schema, no new Prisma model, no new `database/<service>/bootstrap.sql` entry. This is consistent with the service ownership matrix in `pl-000-foundation/design.md` ("API Gateway: ... none" for owned data/roles).

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Token classification is sound
For any token constructed from a valid, freshly-signed test claim set (correct signature, issuer, audience, algorithm in the allowlist, non-empty `sub`, `role` equal to `authenticated`, not expired), verification SHALL accept it and return a `VerifiedIdentity` whose `userId` matches the claim; for any token derived from a valid one by tampering exactly one of {signature, issuer, audience, algorithm, `sub` removed, `role` changed to any other value}, verification SHALL reject it.
**Validates: Requirements 4, 5, 32**

### Property 2: Invalid-token rejection is uniform
For any token rejected for a reason other than expiry (bad signature, wrong issuer, wrong audience, disallowed algorithm including `none`, malformed structure, missing `sub`, `role` other than `authenticated`), the resulting HTTP status and stable code SHALL always be 401/`UNAUTHENTICATED`, regardless of which specific check failed.
**Validates: Requirements 9, 32**

### Property 3: Expiry gets its own code
For any otherwise-valid token whose `exp` is in the past beyond the configured clock-skew tolerance, verification SHALL reject it with 401/`TOKEN_EXPIRED`, distinct from Property 2's `UNAUTHENTICATED` outcome.
**Validates: Requirements 8**

### Property 4: Key rotation is self-healing
For any token signed with a key present in the (mocked) JWKS endpoint but absent from the local cache, exactly one verification attempt SHALL trigger at most one JWKS refresh and SHALL then succeed, without requiring a process restart.
**Validates: Requirements 6**

### Property 5: Cache hits avoid network calls
For any sequence of tokens whose `kid` is already cached and unexpired, verification SHALL complete without any call to the JWKS fetch function.
**Validates: Requirements 7**

### Property 6: `/api/v1/me` reflects the verified identity and membership snapshot exactly
For any verified identity and any membership snapshot returned by the Organization Service client (including zero, one, or many memberships), the `/api/v1/me` response SHALL contain exactly that `userId` and exactly those memberships, with no fabricated or omitted membership.
**Validates: Requirements 11**

### Property 7: Active-organization selection is membership-bound
For any set of memberships and any requested or header-supplied organization id, the Gateway SHALL accept it as the active organization if and only if that id is present in the caller's current membership set; any other id SHALL be rejected with 403/`FORBIDDEN` and SHALL NOT be forwarded downstream.
**Validates: Requirements 12, 13**

### Property 8: Default-deny holds for unconfigured routes
For any request path with no matching entry in the route policy table, the Gateway SHALL NOT produce a successful (2xx) response; it SHALL respond 404 or 403.
**Validates: Requirements 14**

### Property 9: RBAC decisions match the declared policy
For any account status, role and route policy's allowed-role set, an authenticated request SHALL be permitted if and only if the account is active and the caller's role in the active organization is a member of that set; otherwise it SHALL be rejected with 403/`FORBIDDEN`.
**Validates: Requirements 15, 16, 31**

### Property 10: Suspended organizations are always blocked
For any request whose active organization has status `SUSPENDED`, the Gateway SHALL reject it with 403/`ORGANIZATION_SUSPENDED`, and for any other status this specific rejection SHALL NOT occur.
**Validates: Requirements 17**

### Property 11: Forwarded headers are server-derived or unchanged, as classified
For any inbound request carrying arbitrary values for the trusted-context header names, the corresponding headers on the forwarded downstream request SHALL equal the Gateway's own server-derived values and SHALL NOT equal the client-supplied values when they differ; and for any value of `Idempotency-Key`, `Accept-Language` and `x-correlation-id`, the forwarded value SHALL equal the inbound value.
**Validates: Requirements 18, 34**

### Property 12: Service-identity tokens round-trip and detect tampering
For any valid `ServiceIdentity` claim set, signing then verifying SHALL recover the identical claims; for any signed token with the signature or any claim byte altered, verification SHALL fail.
**Validates: Requirements 19**

### Property 13: Service-identity audience and scope checks are exact
For any `ServiceIdentity` and any `ServiceIdentityRequirement`, verification SHALL succeed if and only if the identity's audience equals the requirement's audience and every required scope is present in the identity's scopes; any mismatch SHALL be rejected.
**Validates: Requirements 20**

### Property 14: Rate limiting enforces the configured threshold
For any sequence of N requests from the same caller and route class within one window, and for Redis either available or unavailable, requests at or under the configured threshold SHALL be permitted and, for the `sensitive` class, requests beyond the threshold SHALL be rejected with 429/`RATE_LIMITED` and a `Retry-After` header, whether the counter lives in Redis or in the in-memory fallback.
**Validates: Requirements 21, 22, 40**

### Property 15: CORS allowlist is exact, never reflective
For any `Origin` header value, the Gateway's response SHALL set `Access-Control-Allow-Origin` and `Access-Control-Allow-Credentials` to that exact value if and only if it is present in the configured allowlist, and SHALL omit both otherwise; the same exactness SHALL gate the cookie-mode Origin check of the auth endpoints.
**Validates: Requirements 23, 37, 38**

### Property 16: Request body size limit is a hard boundary
For any request body size, the Gateway SHALL accept the request if and only if the size does not exceed the configured maximum, and SHALL reject it with 413/`PAYLOAD_TOO_LARGE` otherwise.
**Validates: Requirements 24**

### Property 17: Per-route timeout is a hard boundary
For any configured timeout T and any downstream response delay D, the Gateway SHALL succeed in forwarding the response if and only if D < T, and SHALL return 504/`UPSTREAM_TIMEOUT` otherwise.
**Validates: Requirements 25**

### Property 18: Readiness aggregation follows dependency criticality
For any combination of JWKS-reachable/unreachable, unexpired-cached-key present/absent and Redis-reachable/unreachable states, `/ready` SHALL report `fail` whenever JWKS is unreachable and no unexpired cached key exists (critical), SHALL report `degraded` when Redis is unreachable and the JWKS condition is not `fail`, and SHALL report `ok` otherwise (a valid cached key keeps verification working while the JWKS endpoint is briefly unreachable).
**Validates: Requirements 27**

### Property 19: Sensitive values never appear unredacted in any Gateway output channel
For any log line, audit event, or forwarded no-store response the Gateway produces, and for any input value matching a sensitive field (token, password, address, phone, email) or carrying an upstream `Cache-Control: no-store` header, that value SHALL NOT appear unredacted in the corresponding output channel (structured logs, emitted `AuditEventRecorded` payloads, or any Gateway-side cache/log/URL).
**Validates: Requirements 28, 30**

### Property 20: Admin action attribution is identity-bound
For any admin action request carrying arbitrary actor-shaped fields in its body, the actor recorded in the resulting audit event SHALL always equal the caller's own verified token `userId`, never a value taken from any other request field.
**Validates: Requirements 29**

### Property 21: Refresh credential delivery is mode- and presentation-bound
For any combination of `X-Client-Platform` value (including missing and arbitrary strings), credential presentation channel (cookie, request body, sign-in) and `Origin` value, the Gateway SHALL include a refresh credential in the response body if and only if the request is a sign-in or presented the credential in its own body, and the platform value is `capacitor` or `electron`; and in cookie mode SHALL call Supabase Auth only when `Origin` exactly matches the allowlist.
**Validates: Requirements 35, 36, 37**

### Reflection on property coverage

Requirements 13 (general active-org validation) and 12 (the dedicated endpoint) collapsed into Property 7, since both reduce to the same "id must be in the membership set" check. Requirements 16 collapsed into Property 9 (RBAC decision), since R16 is the rejection branch of the same decision R15 describes. Requirement 22 collapsed into Property 14 (rate limiting), since R22 is the over-threshold branch of R21's general behavior. A5 (JWKS rotation acceptance criterion) collapsed into Property 4, since it describes the same scenario as R6. A12 (no unredacted sensitive log values) was merged into Property 19 together with R28 (audit redaction) and R30 (no-store non-leakage), since all three are the same underlying "never leak sensitive output" guarantee applied to three channels (logs, audit events, cached/logged responses) — testing them as one parameterized property (varying the output channel) avoids three near-duplicate tests that would only differ in which function wraps the assertion.

R10 (missing `Authorization` header) and R26/A15 (downstream unreachable) are not independent properties: R10 is a single fixed scenario best covered by a unit test, and R26 is already covered by the existing PL-000 proxy tests, extended to more routes by configuration rather than new logic — both are listed as unit/integration tasks instead of new properties.

## Error Handling

### Failure modes

| Failure | Behavior |
|---|---|
| Missing/invalid/expired token | 401 `UNAUTHENTICATED` or `TOKEN_EXPIRED`, per Properties 1–3 |
| JWKS endpoint unreachable and no usable cached key | 503 `AUTH_PROVIDER_UNAVAILABLE` — authentication cannot proceed without any key material, so this fails closed rather than treating the caller as unauthenticated |
| Role/permission/org-status check fails | 403 `FORBIDDEN` or `ORGANIZATION_SUSPENDED` |
| Organization Service (membership lookup) unavailable or times out | 503 `UPSTREAM_UNAVAILABLE` — fails closed; a request is never authorized using stale-beyond-TTL or absent membership data |
| Redis unavailable | `general` traffic is served without Redis counters (a warning is logged). The `sensitive` class (auth, AI, disclosure routes) is enforced by the per-instance in-memory fallback limiter (R40). `/ready` reports Redis as `degraded`, not `fail`. Rationale: a Redis outage must not block all traffic, but it must not switch off brute-force protection on sign-in either. `security.md`'s core authorization checks do not depend on Redis |
| Supabase Auth unreachable during sign-in, refresh or logout | 503 `AUTH_PROVIDER_UNAVAILABLE`. The client keeps its session state and may retry |
| Account reported inactive | 403 `FORBIDDEN` before any role check |
| Cookie-mode auth call without an allowlisted `Origin` | 403 `FORBIDDEN`, Supabase Auth is not called |
| Downstream service unreachable | 503 `UPSTREAM_UNAVAILABLE` (existing PL-000 behavior, extended to all routes) |
| Downstream service timeout | 504 `UPSTREAM_TIMEOUT` (existing PL-000 behavior, extended to all routes and made per-route configurable) |
| Request body too large | 413 `PAYLOAD_TOO_LARGE` |
| Rate limit exceeded | 429 `RATE_LIMITED` with `Retry-After` |
| Unconfigured route | 404 `NOT_FOUND` (structural default-deny) |
| Service token wrong audience/scope | 403 `FORBIDDEN` (on the receiving service's `requireServiceIdentity` middleware) |
| Service token expired/malformed | 401 `UNAUTHENTICATED` (on the receiving service's middleware) |

### Risks

- Rate limiting during a Redis outage is a deliberate split: `general` traffic proceeds unmetered, `sensitive` traffic is metered per instance. With several Gateway instances the effective sensitive limit is the configured limit times the instance count while Redis is down. If the Product Owner prefers fail-closed for all traffic, that is a change to the rate-limit middleware's catch branch.
- Access tokens cannot be revoked before they expire. Logout and account disablement take effect on the next refresh, or on the next request for account status (R31, through the short-TTL snapshot cache). The access-token lifetime is a Supabase project setting outside this spec. The Product Owner should confirm it is short.
- Two browser tabs can race on the same refresh cookie. Supabase Auth tolerates a short reuse window, but a lost race can end a web session. The mitigation (a cross-tab lock in the web Session_Strategy) belongs to PL-001. The Gateway only has to return `UNAUTHENTICATED` on a rejected refresh.
- The Gateway sees sign-in passwords in transit because it proxies Supabase Auth (ADR-0008 decision 6). The mitigations are TLS, no body logging (R39, redaction) and the stricter `sensitive` rate limit.
- The Organization Service consumer interface is tested only against a stub until PL-003 exists; PL-002's tests cannot catch a mismatch between the stub's contract and PL-003's eventual real API. This is mitigated by writing the stub as a contract test fixture that PL-003's own implementation is expected to satisfy, not merely a convenience mock.
- JWKS caching introduces a window (up to `JWKS_CACHE_TTL_SECONDS`) during which a revoked/rotated key might still be accepted if a `kid` collision occurred; Supabase's own key rotation practice (new `kid` per key) makes this unlikely but not impossible, and is accepted as a standard trade-off of JWKS caching.
- The real `ServiceIdentityVerifier` implementation changes the production trust mechanism from a lookup table to cryptography; every service that currently could only use the in-memory double for its own tests must keep doing so (the double remains valid for tests), while production wiring switches to the new signer/verifier — this is a configuration change per service, not a breaking interface change.

## Testing Strategy

### Unit and integration tests

- `AuthProvider`/JWKS verification: valid, expired, wrong issuer/audience, wrong/`none` algorithm, key-rotation/`kid`-miss refresh, cache-hit-skips-network — against a local test JWKS (`TestAuthProvider`), never production Supabase credentials (`testing.md`).
- Route policy / default-deny: a fixture route with no policy entry is unreachable.
- RBAC and organization-context: role allowed/denied per policy, suspended organization blocked, active-organization header validated against a stub membership set.
- Service-to-service auth: sign/verify round trip, tampering detection, wrong audience, missing scope, expired token — reusing `assertIdentityMatches` so the claim-checking logic is shared between the test double and the real verifier.
- Rate limiting: threshold enforcement with a fake Redis/clock for determinism; Redis-unavailable behavior (general served, sensitive limited by the fallback).
- Auth endpoints: sign-in, refresh and logout in both delivery modes against the Supabase Auth test double; refresh credential never in a body for cookie-presented refresh; Origin check; `no-store` header; no credential in logs.
- CORS preflight: allowed and exposed header lists, credentials header, `Vary: Origin`, Capacitor and Electron origins from configuration.
- Shared verification: the `libs/backend/common` user-token middleware mounted in a throwaway Express app rejects a bad token (A30).
- CORS: allowlisted vs. non-allowlisted origins, preflight handling.
- Redaction in new output channels: audit events and no-store response handling, reusing the existing `redact`/`isSensitiveKey` test patterns from `libs/backend/common`.
- Correlation propagation: extended to the new routes (building on the existing `tests/correlation.test.ts` pattern).
- Downstream unavailable/timeout: extended to the new routes (building on the existing `tests/app.test.ts` pattern).
- Readiness aggregation: JWKS-critical/Redis-non-critical combinations.
- `/api/v1/me` and `/api/v1/me/active-organization`: example-based tests for the documented response shape, plus the property tests above for the membership-bound behavior.

### Property-based tests

Each Correctness Property above is implemented as a single property-based test using `fast-check` (the existing workspace already depends on Node's built-in `node:test`; `fast-check` is the natural pairing for property-based testing in a TypeScript/Node project and introduces no new test runner). Minimum 100 iterations per property test. Each test is tagged with a comment referencing its design property, in the format:

```
// Feature: pl-002-api-gateway-auth-authorization, Property 1: Token classification is sound
```

Property tests use generated claim sets, generated membership arrays, generated role/policy pairs, generated origin strings, generated body sizes and generated timing values — never real network calls to Supabase or a real Redis instance (a fake clock and an in-memory Redis-shaped double are used instead, keeping the properties fast and deterministic).

### Dual testing approach

Unit tests cover specific examples (missing header, one fixed unconfigured route, the documented `/api/v1/me` response shape) and integration points (extending the existing downstream-proxy tests to the full route table). Property tests cover the universal behaviors listed above across the input space (token mutations, membership sets, role/policy combinations, origin strings, timing). Both are necessary: unit tests catch concrete wiring mistakes quickly; property tests catch edge cases in the twenty-one behaviors above that a handful of hand-picked examples would likely miss (boundary timings, unusual membership-set shapes, header-spoofing attempts).

## Traceability (requirement → design section → task)

Populated fully in `tasks.md`'s own traceability table, since tasks are the level at which "task" in the three-column mapping becomes concrete; this design document's Correctness Properties section already maps every testable requirement to a property, and the Components/Interfaces sections map every requirement to the component that implements it (see the table below for the top-level cross-reference).

| Requirement(s) | Design section |
|---|---|
| R1, R2 | Route table / service discovery; Header propagation allowlist |
| R3 | `routes/me.ts`, `routes/auth.ts` (Zod validation) |
| R4, R5, R6, R7, R8, R9, R10 | `AuthProvider` port; AuthN middleware; Properties 1, 2, 3, 4, 5 |
| R11, R12, R13 | Request context and organization-context resolution; Properties 6, 7 |
| R14, R15, R16, R17 | AuthZ middleware and route policy; Properties 8, 9, 10 |
| R18 | Header propagation allowlist; Property 11 |
| R19, R20 | Service-to-service token mechanism; Properties 12, 13 |
| R21, R22, R40 | Rate limiting; Property 14 |
| R23, R38 | CORS and security headers; Property 15 |
| R24 | Rate limiting / request-size middleware; Property 16 |
| R25, R26 | Downstream proxy (existing, extended); Property 17 |
| R27 | Readiness aggregation; Property 18 |
| R28, R29, R30 | Audit emitter; redaction reuse; Properties 19, 20 |
| R31 | Request context (account status); AuthZ step 0; Property 9 |
| R32 | `AuthProvider` claim rules; Properties 1, 2 |
| R33 | `libs/backend/common` AuthProvider and user-token middleware (Project structure) |
| R34 | Header propagation allowlist; Property 11 |
| R35, R36, R37, R39 | Auth endpoints and credential delivery; Property 21 |
| R41 | Auth endpoints and credential delivery; security headers |
| N1, N2 | `AuthProvider` port (JWKS caching) |
| N3, S3 | Audit emitter; redaction reuse; Property 19 |
| N4, N5 | Project structure; Data Models (no cloud resource, strict TypeScript) |
| N6 | Request context and organization-context resolution (short-TTL cache) |
| S1, S2 | Auth endpoints and credential delivery; AuthN middleware; Header propagation allowlist |
| S4 | Header propagation allowlist; downstream proxy (no-store preservation); Property 19 |
| S5 | Rate limiting |
| S6 | Service-to-service token mechanism (keys from configuration) |
