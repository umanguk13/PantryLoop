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


---

# Amendment A1

Status: Proposed, waiting for Product Owner approval. This amendment is additive and pairs with Amendment A1 of `requirements.md` (sections A1.1 to A1.11). Nothing above this heading is deleted or reworded. Where this amendment extends an approved design element, the approved default behavior stays the default. Items marked (proposal) wait for the open decision named next to them.

## A1.D1 Overview of the changes

The approved design routes by path prefix and evaluates a `RoutePolicy` with `requiresAuth`, `allowedRoles` and `requiresActiveOrganization`. Review against PL-003 to PL-011 shows that model is too narrow in four places: it cannot express "authenticated, any role or none" (C-01), it has no precedence rule or method awareness (C-06), it has one body limit, one timeout and two rate classes for all routes (C-03, C-04, C-13), and it has no definition for the cross-language service token (C-09). Amendment A1 replaces the policy table with a route registry that carries the extra attributes. It does not move any decision into the Gateway that the Gateway did not already take.

## A1.D2 Route registry (extends "AuthZ middleware and route policy")

The registry is one typed constant, `apps/api-gateway/src/authorization/route-registry.ts`, whose rows equal requirements section A1.4. The existing `ROUTE_POLICIES` map and its `RoutePolicy` interface stay valid as a subset: a `RoutePolicy` entry is a registry entry with access mode `ROLES` (or `PUBLIC` when `requiresAuth` is false) and all classes at their defaults.

```ts
type AccessMode =
  | { readonly kind: "PUBLIC" }
  | { readonly kind: "ANY_AUTHENTICATED" }
  | { readonly kind: "ROLES"; readonly roles: readonly PlatformRole[] }
  | { readonly kind: "PLATFORM_ADMIN" };

interface RouteEntry {
  readonly id: string;                         // "RT-21", used in logs and audit events (R63)
  readonly methods: readonly HttpMethod[] | "ALL";
  readonly pattern: string;                    // "/api/v1/reservations/{id}/pickup-details"
  readonly owner: ServiceName | "gateway";
  readonly access: AccessMode;
  readonly activeOrganization: "OPTIONAL";     // the only mode in Phase 1; the Gateway never requires it
  readonly suspendedMode: "BLOCK_ALL" | "BLOCK_UNSAFE_METHODS"; // default BLOCK_ALL (R17, R48)
  readonly rateClass: "general" | "sensitive"; // further classes need OD-12
  readonly bodyClass: "default" | "upload-document" | "upload-image" | "upload-evidence";
  readonly timeoutClass: "default" | "ai" | "upload";
}
```

`activeOrganization` stays a single-valued field so the approved `requiresActiveOrganization` capability is not lost. No downstream spec asks for `REQUIRED`, so adding it later is a registry edit.

Resolution is a pure function `resolveRoute(method, normalizedPath): RouteEntry | undefined`. It splits the path into segments, compares each registry pattern segment by segment (a `{parameter}` segment matches any single non-empty segment, a `**` tail matches the rest), ranks matches by the count of literal segments (more is better, and a literal beats a parameter at the same position), and returns the best match whose method list contains the request method. No match returns `undefined`, which the router turns into the existing `notFoundHandler()`. A prefix entry such as `/api/v1/reservations/**` therefore never shadows `/api/v1/reservations/{id}/pickup-details`, and `/api/v1/organizations/invitations/accept` outranks `/api/v1/organizations/{id}/...`.

Middleware order for A1 (supersedes only the ordering lines of tasks 6.1 and 10.1, including the position of the body-size limit, which moves from before AuthN to after AuthZ; all middleware named there keep their behavior):

```mermaid
flowchart LR
    CORR[Correlation ID] --> NORM[Version and path normalization]
    NORM --> CORS[CORS and security headers]
    CORS --> RES[resolveRoute]
    RES -->|no entry| NF[404 NOT_FOUND]
    RES --> RL[Rate limiter by entry class]
    RL --> AUTHN[AuthN unless PUBLIC]
    AUTHN --> CTX[Request context]
    CTX --> AUTHZ[AuthZ by access mode]
    AUTHZ --> BODY[Streaming body limit by entry class]
    BODY --> PROXY[Streaming proxy with timeout class]
```

`NORM` runs second so that every later step sees one path string. `RES` runs before the rate limiter so the limiter uses the entry's class, and an unmatched request is limited as `general` by client address before it returns 404. `BODY` sits after `AUTHZ` so an unauthorized caller cannot make the Gateway read a large upload, and it counts bytes while streaming and aborts the stream with `PAYLOAD_TOO_LARGE` when the class limit is exceeded. The `Content-Length` header is checked first as an early rejection but is never trusted alone.

## A1.D3 Version and path normalization (R42, R43)

`normalizePath` rejects before route lookup any path with a NUL byte, an invalid percent-encoding, an encoded `/` or `\` (`%2f`, `%5c`, any case), a dot segment (decoded or encoded), or a duplicate slash, with `BAD_REQUEST`. It then percent-decodes unreserved characters once, lowercases nothing (path matching is case-sensitive), and returns a single string used by `resolveRoute`, by the policy check and by the downstream request builder. The `/internal` check of R2 runs on both the raw and decoded forms first and returns 404, so the specific R2 result wins over the generic 400. Only `/api/v1` has a route table, so `/api/v2/...` resolves to nothing (R42).

The single normalized string removes the class of bypass where the policy matches one spelling and the downstream service receives another.

## A1.D4 Authorization decision order v2 (extends "AuthZ steps")

The approved order (0 disabled account, 1 authentication, 2 role, 3 suspended organization, 4 active organization) stays. A1 changes how step 2 and step 3 read the entry:

| Step | Rule |
|---|---|
| 0 | Account `DISABLED` gives `FORBIDDEN` (R31). Skipped for `PUBLIC`. |
| 1 | `PUBLIC` skips authentication. Every other mode requires a verified identity. |
| 2 | `ANY_AUTHENTICATED` passes. `ROLES` passes when the caller's role in the active organization, or any role in `platformRoles`, is in the entry's list. `PLATFORM_ADMIN` passes when `platformRoles` contains `PLATFORM_ADMIN`. Otherwise `FORBIDDEN`. For `ANY_AUTHENTICATED` and a caller with no active organization, steps 3 and 4 do not apply. |
| 3 | When the active organization is `SUSPENDED`: `BLOCK_ALL` gives `ORGANIZATION_SUSPENDED` for every method (R17). `BLOCK_UNSAFE_METHODS` (R48, OD-11) gives it only for a method other than GET, HEAD and OPTIONS. |
| 4 | When the entry's `activeOrganization` is `REQUIRED` (unused in Phase 1) and none resolved, `FORBIDDEN`. |

Membership snapshot additions (R47):

```ts
interface MembershipSnapshot {
  readonly accountStatus: "ACTIVE" | "DISABLED";
  readonly memberships: readonly Membership[];
  readonly platformRoles: readonly "PLATFORM_ADMIN"[]; // added by A1, empty array when none
}
```

`GET /api/v1/me` gains `platformRoles` (the response field is additive, so existing clients are unaffected). A caller whose only role is `PLATFORM_ADMIN` has `memberships: []`. For such a caller the context has `activeOrganizationId: undefined`, the Gateway derives no organization (R68), and `RequestContext.roles` holds `["PLATFORM_ADMIN"]`. `RequestContext.permissions` is always `[]` in Phase 1 (OD-10).

Cache bypass (proposal, OD-15, R67): `OrganizationContext.get(userId, { fresh })` skips the TTL cache when the matched entry's rate class is `sensitive`. The default stays the cached read.

Header forwarding (R68): the proxy sets `X-Active-Organization-Id` from the validated value or omits it. The implicit single-membership selection of the approved design stays. PL-003's registration route ignores the header, which is consistent with its own authorization (C-19).

## A1.D5 Traffic classes, streaming proxy and response handling (R49 to R55)

- **Rate classes.** The limiter reads `entry.rateClass`. Keys: `userId` for authenticated requests, client address for `PUBLIC` and unmatched requests. Client address comes from `req.socket.remoteAddress` and `TRUSTED_PROXY_HOPS`: with N trusted hops the key is the Nth entry from the right of `X-Forwarded-For`, and any entry further left is ignored (R50). With zero hops the header is ignored. Thresholds stay under OD-6.
- **Body classes.** Config variables `BODY_LIMIT_DEFAULT_BYTES` (the existing R24 value), and one variable per override class (`BODY_LIMIT_UPLOAD_DOCUMENT_BYTES`, `BODY_LIMIT_UPLOAD_IMAGE_BYTES`, `BODY_LIMIT_UPLOAD_EVIDENCE_BYTES`). An unset override falls back to the default. The owning services return `POLICY_NOT_CONFIGURED` when their own value is unset, so a fallback limit never makes an upload succeed that the service would refuse.
- **Streaming proxy.** On registry routes the proxy pipes the incoming request stream to the downstream request. The Gateway parses a body only on its own routes (`/me/active-organization`, `/auth/*`), using the existing Zod path. This removes the risk of an Express JSON parser rewriting a multipart body.
- **Timeout classes.** `UPSTREAM_TIMEOUT_MS` (default), `UPSTREAM_TIMEOUT_AI_MS`, `UPSTREAM_TIMEOUT_UPLOAD_MS`. The AI value must be at least the worst-case duration of the PL-005 provider chain (maximum attempts times per-provider timeout, summed over the chain). PL-005 publishes that figure, the Gateway config reads it, and a startup warning fires when the AI timeout is below `UPSTREAM_TIMEOUT_MS`.
- **No retry (R53).** The proxy makes one downstream attempt. Idempotency stays with the owning service through `Idempotency-Key`.
- **Response headers (R54).** An allowlist copies `Content-Type`, `Cache-Control`, `Retry-After`, `ETag`, `Content-Disposition` and `x-correlation-id`. The proxy drops `Set-Cookie`, `Server`, `X-Powered-By` and hop-by-hop headers. A 429 from a service keeps its status, code and `Retry-After`.
- **Invalid upstream response (R55, proposal OD-13).** For a downstream status of 400 or above, the proxy buffers up to a small fixed size (an engineering limit, not a Product Owner value), validates against the error envelope schema, and either forwards unchanged or returns `UPSTREAM_INVALID_RESPONSE` (502). Responses below 400 are streamed and never buffered. A response with `Cache-Control: no-store` is never buffered into a log (R30).

## A1.D6 Service identity: wire format, rotation and catalog (R56 to R58)

The signer and verifier of the approved design (`ServiceIdentitySigner`, `JwtServiceIdentityVerifier`) keep their interface. A1 fixes the wire format so the Python service can implement the same contract:

| Element | Definition |
|---|---|
| Container | Compact JWS with a JSON payload |
| Header | `alg` from a configured asymmetric allowlist (same discipline as R5), `kid`, `typ: "service+jwt"` |
| Claims | `caller`, `audience`, `scopes` (array), `expiresAt` (epoch seconds), mapped one to one to `ServiceIdentity` |
| Key lookup | `SERVICE_IDENTITY_PUBLIC_KEYS` maps `caller` to a list of `{ kid, publicKey }` (one or two entries). Verification uses the entry whose `kid` matches and fails closed on an unknown `kid` or `caller`. |
| Rotation | Publish the new public key beside the old one, switch the signer's `SERVICE_IDENTITY_PRIVATE_KEY` and `kid`, then remove the old public key after the maximum token lifetime has passed. No restart ordering is required between services. |
| Specification | `libs/contracts/schemas/service-token.schema.json` (claims) and `libs/contracts/schemas/service-scopes.json` (audiences and scopes of requirements A1.5). A contract test in `libs/contracts` validates the scope catalog and fails when a service's declared scopes are absent from it. |

The Gateway signs tokens for exactly one call (R57): audience `organization-service`, scope `organization:read-membership`. The Gateway verifies no service tokens because it routes no `/internal` request. The Gateway holds no other scope, so a compromised Gateway cannot read donation, reservation or fulfillment snapshots.

## A1.D7 JWKS hardening (R61)

`jwks-cache.ts` (task 2.1) and `JwksAuthProvider` (task 2.2) gain: a `lastRefreshAt` timestamp and a minimum refresh interval (a `kid` miss inside the interval rejects as `UNAUTHENTICATED` without a fetch), a single in-flight refresh promise shared by concurrent misses, a fetch timeout, a rule that the URL scheme is `https` unless `NODE_ENV` is `development` or `test`, and an `nbf` check using the existing clock-skew value. When a refresh fails and no unexpired key exists, the existing `AUTH_PROVIDER_UNAVAILABLE` path applies. The approved behavior of R6 (one refresh then retry) is the first miss after the interval elapses.

## A1.D8 Audit transport, readiness and secrets (R59, R62, R64)

- **Audit.** `apps/api-gateway/src/audit/audit-emitter.ts` (task 16.1) publishes through a small `AuditPublisher` port with a RabbitMQ implementation (exchange and routing key follow the PL-000 topology) and an in-memory test double. The publisher is best-effort: it never blocks or fails the request, retries with bounded backoff in the background, drops the event with a counted metric after the bound, and logs only the event type and correlation ID. The payload is validated against `AuditEventRecorded.v1.schema.json` (blocked until PL-011 CR-CON-1 delivers it) and passes through `redact`. The Gateway owns no outbox (OD-8), so an event can be lost on a crash. That residual risk is recorded below.
- **Readiness.** Checks: JWKS (critical, existing), `organization-service` (critical, TCP or `/health` reachability, new), Redis (non-critical, existing), RabbitMQ (non-critical, new). No other downstream domain service appears in `/ready`, so one service's outage does not make the Gateway unready for unrelated routes.
- **Secrets.** `loadConfigOrExit` validates `SERVICE_IDENTITY_PRIVATE_KEY` by parsing it as a key at startup and `SERVICE_IDENTITY_PUBLIC_KEYS` as a map of the format in A1.D6, and names the variable in the exit message with no value. Config objects are never logged. The metrics registry carries no label derived from a secret or identity value.

## A1.D9 Logging (R63)

The request logger records the registry entry `id`, the path template (`/api/v1/reservations/{id}/pickup-details`), method, status, latency and correlation ID. It does not record the raw URL, the query string or expanded parameters. The authorization decision log adds `accessMode`, `outcome` (`ALLOW` or `DENY`), `reasonCode` and the caller's opaque `userId`. This keeps opaque cursors and any future identifier-bearing query value out of logs without per-route exceptions.

## A1.D10 Domain boundary check (R60)

Requirements section A1.7 holds the table. Design consequences: the registry contains no field that names a resource, status or business value (the type above has none); `Membership` and `MembershipSnapshot` are read models rebuilt from the Organization Service response each time the TTL expires; the Gateway adds no route that calls two services; and `X-User-Id`, `X-User-Roles` stay hints. The `/api/v1/me` route is the only Gateway-owned read of domain data, and it returns the Organization Service's answer unchanged.

## A1.D11 Correctness Properties (additions)

Numbering continues from Property 21. Properties 22 to 29 extend the existing set and do not replace any property.

### Property 22: Route resolution is deterministic and precedence-correct

For any normalized path and HTTP method, `resolveRoute` SHALL return at most one registry entry; the returned entry SHALL have the most literal segments among all entries that match the path and list the method; a path with an ADR-0002 exact entry SHALL resolve to `fulfillment-service` and never to the `/api/v1/reservations` prefix entry; and a path or method with no matching entry SHALL resolve to nothing and the Gateway SHALL answer 404.
**Validates: R44, R45, R14**

### Property 23: Path spelling cannot change the route decision

For any request path built from a registry path by inserting dot segments, duplicate slashes, encoded slashes, mixed-case percent-encodings or NUL bytes, the Gateway SHALL either reject it with 400, or (for any variant that contains `/internal` in raw or decoded form) with 404, and SHALL never forward a request whose normalized path differs from the path used for the policy decision.
**Validates: R43, R2, R42**

### Property 24: Access decisions follow the access mode

For any account status, set of memberships, set of platform roles, active organization status, entry access mode, entry suspended mode and HTTP method, the Gateway SHALL forward the request if and only if the account is active, the access mode is satisfied under the A1.D4 rules, and the suspended-organization rule of the entry does not apply; every other combination SHALL be rejected with `FORBIDDEN` or `ORGANIZATION_SUSPENDED`. For an entry with the default suspended mode, the result SHALL equal the approved Property 9 and Property 10 results.
**Validates: R46, R47, R48, R16, R17, R31**

### Property 25: Body size boundary holds per class

For any registry entry and any streamed body size, the Gateway SHALL accept the request if and only if the size does not exceed the limit of the entry's body class, where an unset override equals the default limit, and SHALL reject the excess with `PAYLOAD_TOO_LARGE` without forwarding more than the limit plus one chunk.
**Validates: R51, R24**

### Property 26: Service token verification follows the key set

For any set of active public keys per caller (one or two), and any token signed by any private key and carrying any `kid`, the verifier SHALL accept the token if and only if the `kid` names an active key of the claimed caller, the signature verifies under that key, and the audience, scopes and expiry checks of the approved verifier pass; and signing then verifying SHALL round-trip the claims for every key in the set.
**Validates: R56, R19, R20**

### Property 27: Client address derivation ignores spoofed entries

For any `X-Forwarded-For` list and any configured trusted-hop count N, the rate-limit key SHALL equal the Nth entry from the right when the list holds at least N entries and the connection address otherwise, and SHALL NOT depend on any entry to the left of that position.
**Validates: R50**

### Property 28: JWKS refresh is bounded

For any sequence of tokens with arbitrary `kid` values arriving at arbitrary times within a window of length T, the number of JWKS fetches SHALL NOT exceed the floor of T divided by the minimum refresh interval, plus one, and concurrent misses SHALL share one fetch.
**Validates: R61, R6, R7**

### Property 29: One downstream attempt and faithful or normalized response

For any downstream response (any status, any header set, valid or invalid error body) the Gateway SHALL make exactly one downstream attempt; and for any status of 400 or above with a valid error envelope SHALL return the same status, code and `Retry-After`; and (proposal, OD-13) with an invalid body SHALL return 502 `UPSTREAM_INVALID_RESPONSE` with no downstream body content.
**Validates: R53, R54, R55**

Property reflection. Property 22 and Property 23 stay separate because one tests resolution among valid spellings and the other tests that invalid or disguised spellings never reach resolution. Property 24 extends Properties 9 and 10 with new inputs rather than replacing them, so the earlier two remain the regression anchor for the default suspended mode. Requirements R49 and R52 (class assignment) are checked by the registry consistency test (R65) as examples, because a class table has no input space to quantify over. R59, R62 and R64 are integration or smoke checks, not properties.

## A1.D12 Error handling additions

| Failure | Behavior |
|---|---|
| Path with dot segment, duplicate slash, NUL, encoded slash or invalid encoding | 400 `BAD_REQUEST`, no route lookup |
| `/internal` in any form | 404 `NOT_FOUND` (R2 wins over the generic 400) |
| Path outside `/api/v1`, or method not declared on the entry | 404 `NOT_FOUND` |
| Body over the class limit during streaming | 413 `PAYLOAD_TOO_LARGE`, request stream destroyed |
| Downstream body at status 400 or above that is not an error envelope (proposal, OD-13) | 502 `UPSTREAM_INVALID_RESPONSE` |
| RabbitMQ unavailable | Request unaffected, event retried in the background, `/ready` degraded |
| Organization Service unreachable | 503 `UPSTREAM_UNAVAILABLE` (approved), `/ready` fail |
| Service-identity key missing or unparsable | Process exits at startup with the variable name |

## A1.D13 Testing strategy additions

- **Registry consistency test** (R65): load each owning service's `openapi.yaml` where it exists, expand its public paths, and assert each has a registry entry owned by that service and each registry entry has an OpenAPI path. For services without an `openapi.yaml` yet, assert against the owning spec's route inventory fixture kept in `apps/api-gateway/tests/fixtures/` (the fixtures PL-003, PL-004, PL-005, PL-006, PL-011 already plan to produce are the input).
- **Negative security suite** (R66, A40 to A43): algorithm confusion (HS256 over the public key text), `alg: none`, `jku`/`x5u`/`jwk` injection, `kid` flood, forged trusted headers on every registry route, path-spelling bypass of policy and of `/internal`, CORS reflection and `null` origin, `X-Forwarded-For` spoofing against the sensitive limit, oversize upload on an override route and on a default route, `Retry-After` pass-through from a downstream 429, and a downstream 500 with HTML.
- **Streaming proxy test:** a multipart body of a size above the default limit and below the upload override reaches a stub downstream byte for byte.
- **Audit publisher test:** broker down leaves the response unchanged and the event is retried; the event carries the request's correlation ID in header and envelope.
- **Property tests** for Properties 22 to 29 follow the existing `fast-check` convention, at least 100 iterations, tagged `// Feature: pl-002-api-gateway-auth-authorization, Property <n>: <title>`.
- **CI gate:** the dependency and security check required by `testing.md` runs for `api-gateway` and `libs/backend/common` (task 28.3).

## A1.D14 Risks and trade-offs added

- A single registry is one more place that must stay equal to nine specs. The R65 test turns a drift into a failing build, and the registry is the one reference downstream specs raise change requests against.
- Counting bytes in a streamed proxy cannot reject a request before its first bytes are sent downstream when `Content-Length` is absent. The Gateway therefore aborts the stream at the limit. The downstream service sees a truncated request and must treat it as failed. Services validate content independently (PL-003, PL-004, PL-008), so a truncated upload stores nothing.
- Audit publication from the Gateway is best-effort without an outbox (OD-8). A crash can lose an authentication-failure audit event. Domain audit remains complete because each service writes its own append-only audit table.
- Coarse role lists at prefix level mean a role that can reach no valid route in a prefix (for example `NGO_STAFF` on `/api/v1/donations`, where only the public view is valid) still passes the Gateway for the other routes of that prefix. The owning service rejects it with its own `FORBIDDEN`. This is deliberate: narrowing it further in the Gateway would copy service rules into the Gateway.
- Raising the AI timeout class lengthens the time an AI request holds a Gateway connection. The `sensitive` limit and the PL-005 quota bound the exposure.
- The `PLATFORM_ADMIN`-only entries (RT-18, RT-30 to RT-33) depend on `platformRoles` from the Organization Service. Until PL-003 confirms OD-07, the stub returns it, and a real mismatch fails closed because an absent `platformRoles` means no platform role.

## A1.D15 Traceability additions (requirement, design section)

| Requirement(s) | Design section |
|---|---|
| R42, R43 | A1.D3; Properties 23 |
| R44, R45, R46 | A1.D2, A1.D4; Properties 22, 24 |
| R47, R68 | A1.D4; Property 24 |
| R48 | A1.D4; Property 24 |
| R49, R50 | A1.D5; Property 27 |
| R51, R52, R53 | A1.D5; Properties 25, 29 |
| R54, R55 | A1.D5; Property 29 |
| R56, R57, R58 | A1.D6; Property 26 |
| R59, R64 | A1.D8 |
| R60 | A1.D10 |
| R61 | A1.D7; Property 28 |
| R62 | A1.D8 |
| R63 | A1.D9 |
| R65, R66 | A1.D13 |
| R67 | A1.D4 (proposal, OD-15) |

## A1.D16 Change log

| Revision | Date | Change | Approved content altered |
|---|---|---|---|
| A1 | 2026-11-30 | Added route registry model and resolution, path normalization, authorization order v2, traffic classes and streaming proxy, service token wire format and rotation, JWKS hardening, audit transport, readiness and secret checks, logging rules, domain-boundary design consequences, Properties 22 to 29, error handling, testing and risk additions, traceability | None. The approved `RoutePolicy`, AuthZ steps 0 to 4, Properties 1 to 21 and every section above this heading are unchanged. The middleware ordering lines of tasks 6.1 and 10.1 are superseded for the position of the new steps and of the body-size limit, as stated in A1.D2 |
