# Implementation Plan: PL-002 API Gateway, Supabase Auth & Authorization Foundation

## Overview

Status: The Product Owner approved the current documented OD-1 through OD-10 assumptions and proposals on 2026-12-02. Amendment A1 and the named cross-spec dependency remain separate gates; task acceptance still requires final verification. Implementation language is TypeScript (Node 24, Express), matching the existing `apps/api-gateway` skeleton and `libs/backend/common`; the design document uses TypeScript throughout, so no language selection is needed.

Convert the feature design into a series of prompts for a code-generation LLM that will implement each step with incremental progress. Each task below builds on the previous ones and ends with wiring the new middleware/routes into `apps/api-gateway/src/app.ts`. No task leaves orphaned code that isn't integrated into the running application.

Tasks marked independent-of-PL-003 can be implemented and tested now against the stub Organization Service client. Tasks that depend on OD-1/OD-2/OD-3 (session model, header name, auth proxy) proceed with the defaults proposed in ADR-0008 and the integration contract and can be adjusted later without restructuring. No task installs a package or touches `package.json` until the Product Owner has approved the spec. Task 2.2 names the one new dependency it needs (a JOSE/JWT library) and reports it.

## Tasks

- [x] 1. Add gateway configuration for JWKS, CORS, rate limiting and service routing
  - Extend `apps/api-gateway/src/config/config.ts`'s `serviceConfigSchema` with: `SUPABASE_JWKS_URL`, `SUPABASE_JWT_ISSUER`, `SUPABASE_JWT_AUDIENCE` (both required for the issuer and audience checks of R4; every service that mounts the user-token middleware reads the same three values), `JWT_ALGORITHMS_ALLOWED`, `JWT_CLOCK_SKEW_SECONDS`, `JWKS_CACHE_TTL_SECONDS`, `CORS_ALLOWED_ORIGINS`, rate-limit window/threshold variables for `general` and `sensitive` route classes, `ORGANIZATION_CONTEXT_CACHE_TTL_SECONDS`, and a base URL variable per downstream service (`DONATION_SERVICE_URL`, `MATCHING_SERVICE_URL`, `RESERVATION_SERVICE_URL`, `FULFILLMENT_SERVICE_URL`, `NOTIFICATION_SERVICE_URL`, `IMPACT_SERVICE_URL`, `AI_INTELLIGENCE_SERVICE_URL`), reusing the existing `optionalUrl` pattern
  - Add `SERVICE_IDENTITY_PRIVATE_KEY`, `SERVICE_IDENTITY_PUBLIC_KEYS` and `INTERNAL_TOKEN_TTL_SECONDS` parsing (already placeholders in the PL-000 design and `.env.example`) to the gateway's config schema
  - Add `SUPABASE_URL` and `SUPABASE_ANON_KEY` (server-side only; the service-role key is not read by the Gateway) and the auth cookie settings (`AUTH_REFRESH_COOKIE_NAME`, `AUTH_COOKIE_SAME_SITE`); extend `.env.example` placeholders only
  - Add per-route-class timeout overrides on top of `UPSTREAM_TIMEOUT_MS`
  - _Requirements: R1, R4, R21, R23, R25, R35, R37, R38, R39, N4_

- [x] 2. Implement the `AuthProvider` port and JWKS-backed verifier
  - [x] 2.1 Create `libs/backend/common/src/auth/jwks-cache.ts` (shared so every service can verify user tokens): a `kid`-keyed cache with configurable TTL, a refresh-on-miss function, and a hook point for counting fetch calls (used by tests)
    - _Requirements: R6, R7_
  - [x] 2.2 Create `libs/backend/common/src/auth/auth-provider.ts`: the `AuthProvider` interface, `JwksAuthProvider` (verifies signature, issuer, audience, expiry, algorithm allowlist, clock skew using `jwks-cache.ts`, then requires a non-empty `sub` and `role` equal to `authenticated`, and ignores `jku`/`x5u`/`jwk` header values), and `TestAuthProvider` (generates an in-process test keypair and issues tokens for tests, no network calls, no production credentials). Export both from `libs/backend/common/src/index.ts`
    - Choose a maintained JOSE/JWT library. Adding it changes `package.json` and the lockfile, so state the package and version in the task report for Product Owner review before merging
    - _Requirements: R4, R5, R8, R9, R32_
  - [x] 2.3 Write property test for token classification and invalid-token uniformity
    - **Property 1: Token classification is sound**
    - **Property 2: Invalid-token rejection is uniform**
    - **Property 3: Expiry gets its own code**
    - **Validates: Requirements 4, 5, 8, 9, 32**
  - [x] 2.4 Write property test for JWKS key rotation and cache-hit behavior
    - **Property 4: Key rotation is self-healing**
    - **Property 5: Cache hits avoid network calls**
    - **Validates: Requirements 6, 7**
  - [x] 2.5 Write unit test for the missing-`Authorization`-header scenario
    - _Requirements: R10_

- [x] 3. Implement AuthN middleware (gateway) and the user-token middleware (shared)
  - [x] 3.1 Create `apps/api-gateway/src/middleware/authn.ts` using the `AuthProvider` from task 2, attaching `VerifiedIdentity` to `res.locals.identity`, returning `unauthorized()`/`tokenExpired()` (new `AppError` helper for `TOKEN_EXPIRED`, added to `libs/backend/common/src/errors.ts`) per the design's AuthN sequence
    - Add the `TOKEN_EXPIRED`, `AUTH_PROVIDER_UNAVAILABLE` and `RATE_LIMITED` stable-code helpers alongside the existing `errors.ts` helpers (`PAYLOAD_TOO_LARGE` and `BAD_REQUEST` already exist)
    - Export `authn` only. Mounting in `app.ts` happens in task 10.1, after CORS, security headers and rate limiting (tasks 5.1 and 6.1) exist, so the middleware order is defined in one place
    - _Requirements: R4, R8, R9, R10, R32_
  - [x] 3.2 Create `libs/backend/common/src/auth/user-token-middleware.ts`: an Express middleware factory that takes an `AuthProvider`, extracts the bearer token, and attaches the verified identity or fails with `UNAUTHENTICATED` or `TOKEN_EXPIRED`, so each service can re-validate the user token itself (`security.md`). Export from `index.ts`. Task 3.1's `authn` reuses the same token-extraction function
    - _Requirements: R33_
  - [x] 3.3 Write unit tests mounting the middleware in a throwaway Express app: valid token, missing header, expired token, wrong-role token, direct call without the Gateway
    - _Requirements: R33_

- [x] 4. Checkpoint — ensure authentication tests pass
  - Run the gateway test suite and the new auth-provider/authn tests; ensure all pass before continuing. Ask the user if questions arise.

- [x] 5. Implement CORS and security headers
  - [x] 5.1 Create `apps/api-gateway/src/middleware/cors.ts` and `apps/api-gateway/src/middleware/security-headers.ts`
    - `cors.ts` parses `CORS_ALLOWED_ORIGINS` (web origin, Capacitor origins, `app://pantryloop`; exact values per environment), sets `Access-Control-Allow-Origin` and `Access-Control-Allow-Credentials: true` only to an exact allowlist match, always sets `Vary: Origin`, handles `OPTIONS` preflight, allows the request headers `Authorization`, `Content-Type`, `x-correlation-id`, `X-Active-Organization-Id`, `Idempotency-Key`, `Accept-Language`, `X-Client-Platform`, and exposes the response headers `x-correlation-id` and `Retry-After`
    - `security-headers.ts` sets `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, and `Strict-Transport-Security` only when `NODE_ENV=production`
    - Export both. Task 10.1 mounts them immediately after `correlationIdMiddleware()`, so the middleware order is defined in one place
    - Proceeds with `X-Active-Organization-Id` per the integration contract's recommended default for OD-2; adjust the single constant if the Product Owner later picks a different name
    - _Requirements: R23, R38_
  - [x] 5.2 Write property test for CORS allowlist exactness
    - **Property 15: CORS allowlist is exact, never reflective**
    - **Validates: Requirements 23, 37, 38**

- [x] 6. Implement Redis-backed rate limiting and request size limits
  - [x] 6.1 Create `apps/api-gateway/src/middleware/rate-limit.ts` and add a request body size limit
    - `rate-limit.ts`: fixed-window counters in Redis keyed by `(routeClass, callerKey, window)`, `general` vs. `sensitive` route classes (`sensitive`: auth endpoints, `/api/v1/me/active-organization`, `/api/v1/ai`, the two Fulfillment disclosure routes), `429 RATE_LIMITED` with `Retry-After` on limit exceeded. When Redis is unavailable, `general` traffic proceeds with a logged warning and `sensitive` traffic is enforced by a per-instance in-memory fixed-window fallback limiter (per the design's Error Handling section)
    - Add a request body size limit using Express's built-in JSON body-size option, mapped to `413 PAYLOAD_TOO_LARGE` through the existing `errorHandler`
    - Export the limiter and the body-size middleware. Task 10.1 mounts them after CORS/security headers and before AuthN
    - _Requirements: R21, R22, R24, R40_
  - [x] 6.2 Write property test for rate-limit threshold enforcement
    - **Property 14: Rate limiting enforces the configured threshold**
    - **Validates: Requirements 21, 22, 40**
  - [x] 6.3 Write property test for the request body size boundary
    - **Property 16: Request body size limit is a hard boundary**
    - **Validates: Requirements 24**

- [x] 7. Checkpoint — ensure CORS, security header and rate-limit tests pass
  - Run the full gateway test suite including tasks 5 and 6. Ask the user if questions arise.

- [x] 8. Implement the Organization Service consumer interface and the organization-context resolver
  - [x] 8.1 Create `apps/api-gateway/src/clients/organization-service-client.ts`
    - The `OrganizationServiceClient` interface returning a `MembershipSnapshot` (`accountStatus` plus `memberships`), `HttpOrganizationServiceClient` (calls an internal snapshot endpoint over `/internal/v1` with a service token once PL-003 exists; fails closed: any error, timeout or malformed response raises `UPSTREAM_UNAVAILABLE`), and `StubOrganizationServiceClient` (in-memory contract double for tests, configurable per-test snapshot data including a disabled account and zero memberships)
    - This task does not wait on PL-003. It is built and tested against `StubOrganizationServiceClient`
    - _Requirements: R11, R31, N6_
  - [x] 8.3 Create `apps/api-gateway/src/authorization/organization-context.ts`
    - Short-TTL in-memory cache of snapshots keyed by `userId` (TTL from task 1's config), and active-organization resolution (header present or absent, single or multiple memberships) per the design
    - _Requirements: R11, R12, R13, R31, N6_
  - [x] 8.2 Write property test for active-organization membership binding
    - **Property 7: Active-organization selection is membership-bound**
    - **Validates: Requirements 12, 13**

- [x] 9. Implement the request context builder, the `/api/v1/me` routes and the auth endpoints
  - [x] 9.1 Create `apps/api-gateway/src/middleware/request-context.ts` and `apps/api-gateway/src/routes/me.ts`
    - `request-context.ts`: builds the canonical `RequestContext` from `res.locals.identity` (task 3) and `organization-context.ts` (task 8)
    - `routes/me.ts`: `GET /api/v1/me` (returns `userId`, `provider`, `memberships`, `activeOrganizationId` or null) and `POST /api/v1/me/active-organization` (Zod-validated `{ organizationId }`, stateless: validates against the caller's memberships and returns the `/me` shape, otherwise `403 FORBIDDEN`). Both responses carry `Cache-Control: no-store`
    - Export the route factories only. Task 10.1 mounts them with the route-policy table and the middleware order
    - _Requirements: R3, R11, R12, R41_
  - [x] 9.2 Write property test for `/api/v1/me` response correctness
    - **Property 6: `/api/v1/me` reflects the verified identity and membership snapshot exactly**
    - **Validates: Requirements 11**
  - [x] 9.3 Write unit tests for the documented `/api/v1/me` and `/api/v1/me/active-organization` response shapes, including the zero-membership case
    - _Requirements: R11, R12_
  - [x] 9.4 Create `apps/api-gateway/src/auth/supabase-auth-client.ts`: a port with `signIn`, `refresh` and `signOut`, an HTTP implementation that calls Supabase Auth with `SUPABASE_URL` and `SUPABASE_ANON_KEY` (never the service-role key), and a test double. Supabase 4xx maps to `UNAUTHENTICATED`, network failure or 5xx maps to `AUTH_PROVIDER_UNAVAILABLE`. No request or response body reaches a log line
    - _Requirements: R39, S1_
  - [x] 9.5 Create `apps/api-gateway/src/routes/auth.ts` and `apps/api-gateway/src/auth/session-cookie.ts`: `POST /api/v1/auth/session`, `/refresh`, `/logout` with Zod-validated bodies, the `X-Client-Platform` mode selection (missing or unknown means `web`), cookie issuance (`HttpOnly`, `Secure` outside local dev, `SameSite`, path `/api/v1/auth`), the exact-match `Origin` check for cookie-mode refresh and logout, the rule that a cookie-presented refresh credential is never returned in a body, and `Cache-Control: no-store` on every response. Export the route factory. Task 10.1 mounts it and assigns the `sensitive` rate-limit class
    - _Requirements: R3, R35, R36, R37, R39, R41, S5_
  - [x] 9.6 Write property test for credential delivery
    - **Property 21: Refresh credential delivery is mode- and presentation-bound**
    - **Validates: Requirements 35, 36, 37**
  - [x] 9.7 Write unit tests for the auth endpoints: sign-in, refresh and logout in both modes, Supabase rejection, Supabase outage, `no-store` header, and a log-capture assertion that no password or token value appears
    - _Requirements: R39, R41_

- [x] 10. Implement the route policy table and AuthZ middleware
  - [x] 10.1 Create `apps/api-gateway/src/authorization/route-policy.ts` and `apps/api-gateway/src/middleware/authz.ts`
    - `route-policy.ts`: the `RoutePolicy` type and the `ROUTE_POLICIES` map, populated for every path prefix in the REST ownership table from `pl-000-foundation/design.md`, including the ADR-0002 exception routing `/api/v1/reservations/{id}/pickup-details` and `/api/v1/delivery-tasks/{id}/route-details` to `fulfillment-service`
    - `authz.ts`: evaluates role/permission policy, active-organization requirement, and suspended-organization status, in the order defined in the design
    - Add the disabled-account check as step 0 of `authz.ts` (R31)
    - Ensure `app.ts` only mounts a downstream route for prefixes present in `ROUTE_POLICIES`, so an unlisted prefix is structurally unreachable (default-deny)
    - Mount, in this order, in `app.ts`: CORS and security headers, rate limiter, the auth routes (task 9.5, no `authn`), `authn`, request context, the `/me` routes (task 9.1), `authz`, the proxy. This is the single place where the middleware order is defined
    - _Requirements: R14, R15, R16, R17, R31_
  - [x] 10.2 Write property test for default-deny on unconfigured routes
    - **Property 8: Default-deny holds for unconfigured routes**
    - **Validates: Requirements 14**
  - [x] 10.3 Write property test for RBAC decisions against declared policy
    - **Property 9: RBAC decisions match the declared policy**
    - **Validates: Requirements 15, 16, 31**
  - [x] 10.4 Write property test for suspended-organization blocking
    - **Property 10: Suspended organizations are always blocked**
    - **Validates: Requirements 17**

- [x] 11. Checkpoint — ensure authorization tests pass
  - Run the full gateway test suite including tasks 8, 9 and 10. Ask the user if questions arise.

- [x] 12. Implement the header propagation allowlist and extend the downstream proxy to the full route table
  - [x] 12.1 Extend `apps/api-gateway/src/middleware/downstream-proxy.ts` with the header allowlist
    - Add a header-stripping step that discards any inbound value for the trusted-context header names, then sets `X-User-Id`, `X-Active-Organization-Id`, `X-User-Roles` from the `RequestContext` built in task 9, before forwarding
    - Pass `Idempotency-Key`, `Accept-Language` and `x-correlation-id` through unchanged
    - _Requirements: R2, R18, R34_
  - [x] 12.5 Extend the proxy to the full route table in `app.ts`
    - Extend the `routes` list passed into `createDownstreamProxy` to cover all eight downstream services and the full prefix table from task 10, allowing the methods each domain route needs (not just GET/HEAD), reusing the existing timeout/unavailable error mapping
    - _Requirements: R1, R26_
  - [x] 12.6 Make the downstream timeout per-route
    - Extend the single `UPSTREAM_TIMEOUT_MS` to per-route-class overrides from task 1, and keep `UPSTREAM_TIMEOUT` (504) as the failure code
    - _Requirements: R25_
  - [x] 12.2 Write property test for trusted-header server-derivation
    - **Property 11: Forwarded trusted headers are server-derived, never client-supplied**
    - **Validates: Requirements 18, 34**
  - [x] 12.3 Write property test for the per-route timeout boundary
    - **Property 17: Per-route timeout is a hard boundary**
    - **Validates: Requirements 25**
  - [x] 12.4 Write unit tests extending the existing downstream-unavailable/timeout coverage to the new routes, and a test confirming any `/internal`-containing path (including percent-encoded) is rejected with 404 regardless of route configuration, and extend `tests/correlation.test.ts` so the correlation ID is echoed and forwarded on the new routes
    - _Requirements: R2, R26, A13_

- [x] 13. Implement the real `ServiceIdentityVerifier` (signer + verifier) in `libs/backend/common`
  - [x] 13.1 Create `libs/backend/common/src/service-identity-signer.ts`
    - `ServiceIdentitySigner.sign(identity, ttlSeconds)` and `JwtServiceIdentityVerifier` (implements the existing `ServiceIdentityVerifier` interface from `service-identity.ts` using asymmetric signing/verification), reusing the existing `assertIdentityMatches` for claim checks so the test double and the real verifier share identical claim logic
    - Export both from `libs/backend/common/src/index.ts`
    - Read signing/verification keys from `SERVICE_IDENTITY_PRIVATE_KEY`/`SERVICE_IDENTITY_PUBLIC_KEYS` and the token lifetime from `INTERNAL_TOKEN_TTL_SECONDS` (task 1's config additions)
    - _Requirements: R19, R20_
  - [x] 13.2 Write property test for service-identity sign/verify round-trip and tamper detection
    - **Property 12: Service-identity tokens round-trip and detect tampering**
    - **Validates: Requirements 19**
  - [x] 13.3 Write property test for audience and scope matching exactness
    - **Property 13: Service-identity audience and scope checks are exact**
    - **Validates: Requirements 20**
    - Also assert the existing `requireServiceIdentity` middleware mapping: wrong audience or missing scope gives 403, expired or malformed gives 401 (A16, A17, A18)

- [x] 14. Checkpoint — ensure routing and service-identity tests pass
  - Run the full gateway test suite and the `libs/backend/common` test suite including tasks 12 and 13. Ask the user if questions arise.

- [x] 15. Extend readiness checks for JWKS and Redis
  - [x] 15.1 Extend `apps/api-gateway/src/observability/dependency-checks.ts`
    - Add a JWKS reachability `DependencyCheck` (`critical: true`) using the `AuthProvider` from task 2. It passes while the endpoint is reachable or an unexpired cached key exists, and fails only when both are false. Keep/extend the existing Redis check (`critical: false`)
    - _Requirements: R27_
  - [x] 15.2 Write property test for readiness aggregation by dependency criticality
    - **Property 18: Readiness aggregation follows dependency criticality**
    - **Validates: Requirements 27**

- [x] 16. Implement the audit emitter and `Cache-Control: no-store` preservation
  - [x] 16.1 Create `apps/api-gateway/src/audit/audit-emitter.ts` and wire it into AuthN/AuthZ failures and admin actions
    - Builds an `AuditEventRecorded` payload (per the existing event envelope schema) for sensitive-route auth failures and for any `PLATFORM_ADMIN` action, passing every payload through the existing `redact`/`isSensitiveKey` logic from `libs/backend/common` before publishing, and setting the audited actor strictly from the verified token's `userId`
    - Wire emission calls into `authn.ts` (task 3, on sensitive-route 401s) and `authz.ts` (task 10, on admin actions) without adding any new persistent storage (the gateway owns no schema; this is a best-effort emit, per requirements.md OD-8)
    - _Requirements: R28, R29_
  - [x] 16.2 Extend `downstream-proxy.ts` (task 12) to preserve `Cache-Control: no-store` and exclude such responses from logging
    - Forward any upstream `Cache-Control: no-store` response header unchanged, and ensure such response bodies are never written to the structured request log
    - _Requirements: R30_
  - [x] 16.3 Write property test for sensitive-value redaction across log, audit and no-store output channels
    - **Property 19: Sensitive values never appear unredacted in any Gateway output channel**
    - **Validates: Requirements 28, 30**
  - [x] 16.4 Write property test for admin-action actor attribution
    - **Property 20: Admin action attribution is identity-bound**
    - **Validates: Requirements 29**

- [x] 17. Final checkpoint — ensure all gateway and common-library tests pass
  - Run `pnpm exec nx run api-gateway:test`, `pnpm exec nx run backend-common:test`, `pnpm lint`, `pnpm typecheck` for both projects. Ask the user if questions arise.

- [x] 18. Update `apps/api-gateway/openapi.yaml` with the new paths and error codes
  - Add `/api/v1/me`, `/api/v1/me/active-organization`, and (ADR-0008 default, OD-3) `/api/v1/auth/session`, `/api/v1/auth/refresh`, `/api/v1/auth/logout`
  - Add the new stable error codes (`TOKEN_EXPIRED`, `AUTH_PROVIDER_UNAVAILABLE`, `RATE_LIMITED`, `ORGANIZATION_SUSPENDED`) to the shared error envelope documentation already present in the file
  - Document the `X-Active-Organization-Id`, `Idempotency-Key`, `Accept-Language` and `X-Client-Platform` header parameters, the refresh cookie (`Set-Cookie`), the `Retry-After` header on 429, and the pagination convention of integration contract section 18 as a reusable components entry
  - Run `pnpm validate:openapi` and fix any reported issue
  - _Requirements: R3, R8, R17, R22, R35, R39, R41_

## Notes

- Tasks marked with `*` are optional property/unit test sub-tasks and can be skipped for a faster MVP pass, but skipping them means the corresponding Correctness Property in `design.md` is unverified.
- Checkpoints (tasks 4, 7, 11, 14, 17) gate forward progress on a clean test run; do not start the next unchecked task block before the preceding checkpoint passes.
- Tasks 8–9 (Organization Service client, context resolver) are explicitly independent of PL-003's existence; they are built and tested against `StubOrganizationServiceClient` now and only need a config/wiring change (swap in `HttpOrganizationServiceClient`) once PL-003 ships its internal snapshot endpoint. The snapshot shape is open decision OD-9.
- Tasks 9.4 to 9.7 (auth endpoints) follow the ADR-0008 default (Gateway proxies Supabase sign-in, refresh and logout; cookie mode for web, body mode for Capacitor and Electron). If the Product Owner rejects that default, only these tasks change.
- Middleware order is defined once, in task 10.1. Tasks 3.1, 5.1, 6.1, 9.1 and 9.5 export components without mounting them, so no two tasks edit the order at once.
- Tasks 5 and 6 depend on the Product Owner resolving (or accepting the design's recommended default for) OD-2 (header name) and OD-6 (rate-limit thresholds); both are implemented as single named constants/config values so a later change is a configuration edit, not a redesign.
- Task 13 changes the production trust mechanism for service-to-service calls; every other service's own `/internal/v1` middleware (built in its own spec) will need to switch from `InMemoryServiceIdentityVerifier` to `JwtServiceIdentityVerifier` for production use — that wiring change belongs to each service's own spec, not to PL-002's tasks.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1"] },
    { "id": 1, "tasks": ["2.1"] },
    { "id": 2, "tasks": ["2.2"] },
    { "id": 3, "tasks": ["2.3", "2.4", "2.5"] },
    { "id": 4, "tasks": ["3.1", "3.2"] },
    { "id": 5, "tasks": ["3.3"] },
    { "id": 6, "tasks": ["4"] },
    { "id": 7, "tasks": ["5.1", "8.1", "13.1"] },
    { "id": 8, "tasks": ["6.1", "8.3"] },
    { "id": 9, "tasks": ["5.2", "6.2", "6.3", "8.2", "13.2", "13.3"] },
    { "id": 10, "tasks": ["7"] },
    { "id": 11, "tasks": ["9.1", "9.4"] },
    { "id": 12, "tasks": ["9.2", "9.3", "9.5"] },
    { "id": 13, "tasks": ["10.1"] },
    { "id": 14, "tasks": ["10.2", "10.3", "10.4", "9.6", "9.7"] },
    { "id": 15, "tasks": ["11"] },
    { "id": 16, "tasks": ["12.1", "15.1"] },
    { "id": 17, "tasks": ["12.5"] },
    { "id": 18, "tasks": ["12.6"] },
    { "id": 19, "tasks": ["12.2", "12.3", "12.4", "15.2"] },
    { "id": 20, "tasks": ["14"] },
    { "id": 21, "tasks": ["16.1"] },
    { "id": 22, "tasks": ["16.2"] },
    { "id": 23, "tasks": ["16.3", "16.4"] },
    { "id": 24, "tasks": ["17"] },
    { "id": 25, "tasks": ["18"] }
  ]
}
```

### Traceability

Requirements to tasks (R, N, S):

| Requirement | Tasks |
|---|---|
| R1 | 12.5 |
| R2 | 12.1, 12.4 |
| R3 | 9.1, 9.5, 18 |
| R4 | 1, 2.2, 2.3, 3.1 |
| R5 | 2.2, 2.3 |
| R6 | 2.1, 2.4 |
| R7 | 2.1, 2.4 |
| R8 | 2.2, 2.3, 3.1, 18 |
| R9 | 2.2, 2.3, 3.1 |
| R10 | 2.5, 3.1 |
| R11 | 8.1, 8.3, 9.1, 9.2, 9.3 |
| R12 | 8.2, 8.3, 9.1, 9.3 |
| R13 | 8.2, 8.3 |
| R14 | 10.1, 10.2 |
| R15 | 10.1, 10.3 |
| R16 | 10.1, 10.3 |
| R17 | 10.1, 10.4, 18 |
| R18 | 12.1, 12.2 |
| R19 | 13.1, 13.2, 12.4 |
| R20 | 13.1, 13.3 |
| R21 | 6.1, 6.2 |
| R22 | 6.1, 6.2, 18 |
| R23 | 1, 5.1, 5.2 |
| R24 | 6.1, 6.3 |
| R25 | 1, 12.3, 12.6 |
| R26 | 12.4, 12.5 |
| R27 | 15.1, 15.2 |
| R28 | 16.1, 16.3 |
| R29 | 16.1, 16.4 |
| R30 | 16.2, 16.3 |
| R31 | 8.1, 8.3, 10.1, 10.3 |
| R32 | 2.2, 2.3, 3.1 |
| R33 | 3.2, 3.3 |
| R34 | 12.1, 12.2 |
| R35 | 1, 9.5, 9.6, 18 |
| R36 | 9.5, 9.6 |
| R37 | 5.1, 5.2, 9.5, 9.6 |
| R38 | 5.1, 5.2 |
| R39 | 9.4, 9.5, 9.7, 18 |
| R40 | 6.1, 6.2 |
| R41 | 9.1, 9.5, 9.7, 18 |
| N1 | 3.1 |
| N2 | 2.1, 2.4 |
| N3 | 16.1, 16.3 |
| N4 | 1 and every task (strict TypeScript, enforced by lint and typecheck in checkpoints 4, 7, 11, 14, 17) |
| N5 | every task (no cloud resource is created by any task; checked at checkpoint 17) |
| N6 | 8.1, 8.3 |
| S1 | 9.4, 9.5 |
| S2 | 3.1, 12.1 |
| S3 | 16.1, 16.3 |
| S4 | 16.2, 16.3 |
| S5 | 6.1, 9.5 |
| S6 | 13.1 |

Acceptance criteria to verifying tasks (A):

| Criterion | Verified by |
|---|---|
| A1 | 2.3, 3.1 |
| A2 | 2.3 |
| A3 | 2.3 |
| A4 | 2.5 |
| A5 | 2.4 |
| A6 | 10.3 |
| A7 | 10.4 |
| A8 | 8.2 |
| A9 | 10.2 |
| A10 | 6.2 |
| A11 | 5.2 |
| A12 | 16.3 |
| A13 | 12.4 |
| A14 | 12.3 |
| A15 | 12.4 |
| A16 | 13.3 |
| A17 | 13.3 |
| A18 | 13.3 |
| A19 | 12.4 |
| A20 | 16.3 |
| A21 | 10.3 |
| A22 | 2.3 |
| A23 | 12.2 |
| A24 | 9.6 |
| A25 | 9.6, 9.7 |
| A26 | 5.2 |
| A27 | 9.7 |
| A28 | 6.2 |
| A29 | 9.7 |
| A30 | 3.3 |


---

# Amendment A1

Status: Proposed, waiting for Product Owner approval. This amendment is additive. Tasks 1 to 18, their checkbox states (`[x]` and `[~]` as recorded above), the Task Dependency Graph above and both traceability tables are unchanged. New tasks use new IDs 19 to 31 and all start unchecked. It implements Amendment A1 of `requirements.md` (R42 to R68, A31 to A45) and of `design.md` (A1.D1 to A1.D16).

No task here installs a package, edits `package.json`, provisions a cloud resource or edits another spec. Tasks that change a file created by an earlier unchecked task say so under "Depends on" and run after it. If the Product Owner rejects an open decision (OD-11 to OD-16), only the task named for it changes.

## Amendment A1 Tasks

- [x] 19. Extend gateway configuration for Amendment A1
  - Depends on: 1 (done). Extend `apps/api-gateway/src/config/config.ts` and `.env.example` (placeholders only) with: `TRUSTED_PROXY_HOPS`, `JWKS_REFRESH_MIN_INTERVAL_SECONDS`, `JWKS_FETCH_TIMEOUT_MS`, `BODY_LIMIT_UPLOAD_DOCUMENT_BYTES`, `BODY_LIMIT_UPLOAD_IMAGE_BYTES`, `BODY_LIMIT_UPLOAD_EVIDENCE_BYTES`, `UPSTREAM_TIMEOUT_AI_MS`, `UPSTREAM_TIMEOUT_UPLOAD_MS`, `RABBITMQ_URL` (optional URL, same pattern as `REDIS_URL`). Override and class values stay optional and unset by default. No numeric default is invented. Add the startup warning of A1.D5 when `UPSTREAM_TIMEOUT_AI_MS` is set below `UPSTREAM_TIMEOUT_MS`
  - _Requirements: R50, R51, R52, R59, R61, R62_

- [x] 20. Implement the route registry, version check and path normalization
  - [x] 20.1 Create `apps/api-gateway/src/authorization/route-registry.ts`
    - Depends on: 19. Define `AccessMode`, `RouteEntry` and `resolveRoute` per A1.D2, and populate the registry from requirements section A1.4, rows RT-01 to RT-34 (candidate rows stay `general` until the owning spec confirms them). Entries carry no field that names a resource, status or business value. Keep the existing `RoutePolicy`/`ROUTE_POLICIES` of task 10.1 as a view derived from the registry so task 10.1's tests keep passing
    - _Requirements: R44, R45, R46, R14, R1_
  - [x] 20.2 Create `apps/api-gateway/src/middleware/path-normalization.ts`
    - Depends on: 19. Implement `normalizePath` and the `/api/v1`-only check of A1.D3. The `/internal` check of R2 runs first and returns 404. Export the middleware only. Task 28 mounts it
    - _Requirements: R42, R43, R2_
  - [x] 20.3 Write property test for route resolution
    - **Property 22: Route resolution is deterministic and precedence-correct**
    - **Validates: R44, R45, R14**
  - [x] 20.4 Write property test for path-spelling bypass
    - **Property 23: Path spelling cannot change the route decision**
    - **Validates: R43, R2, R42**
  - [x] 20.5 Write the registry consistency test and fixtures
    - Depends on: 20.1. Create `apps/api-gateway/tests/registry-consistency.test.ts` and `apps/api-gateway/tests/fixtures/<service>-routes.json` (one fixture per owning service, copied from each spec's route inventory, replaced by `openapi.yaml` parsing automatically when that file exists). The test fails when a registry entry has no matching path or a fixture or OpenAPI path has no entry. It also asserts that the exact entries RT-21 and RT-26 resolve to `fulfillment-service`
    - _Requirements: R65, R45, A33_

- [x] 21. Implement access modes, platform roles and the suspended-organization mode
  - [x] 21.1 Add `platformRoles` to the Membership snapshot and `/api/v1/me`
    - Depends on: 8.1, 9.1 (unchecked above). Extend `MembershipSnapshot` and `StubOrganizationServiceClient` in `apps/api-gateway/src/clients/organization-service-client.ts`, the Zod response parser of `HttpOrganizationServiceClient`, and the `GET /api/v1/me` response in `routes/me.ts`. An absent `platformRoles` parses as an empty array. For a caller with only platform roles the context has no active organization (R68)
    - _Requirements: R47, R68, R11_
  - [x] 21.2 Extend `apps/api-gateway/src/middleware/authz.ts` to evaluate access modes
    - Depends on: 21.1, 20.1, 10.1. Implement the decision order of A1.D4: `PUBLIC`, `ANY_AUTHENTICATED`, `ROLES`, `PLATFORM_ADMIN`, the suspended modes `BLOCK_ALL` (default, R17) and `BLOCK_UNSAFE_METHODS` (R48), and a `fresh` option on the organization-context read for `sensitive` entries (R67, gated by OD-15: the code path exists, the flag defaults to the cached read). No registry entry uses `BLOCK_UNSAFE_METHODS` until OD-11 is decided
    - _Requirements: R46, R47, R48, R67, R16, R17, R31_
  - [x] 21.3 Write property test for access decisions
    - **Property 24: Access decisions follow the access mode**
    - **Validates: R46, R47, R48, R16, R17, R31**
  - [x] 21.4 Write unit tests for A34, A35 and A36
    - Registration by a caller with no membership, `PLATFORM_ADMIN`-only audit route for a platform-only caller and an `NGO_ADMIN`, suspended organization with GET and POST under `BLOCK_UNSAFE_METHODS`
    - _Requirements: R46, R47, R48_

- [x] 22. Implement per-entry rate classes and client address derivation
  - [x] 22.1 Extend `apps/api-gateway/src/middleware/rate-limit.ts`
    - Depends on: 20.1, 6.1. Read the rate class from the resolved registry entry, limit unmatched requests as `general` by client address, and derive the client address from the connection address and `TRUSTED_PROXY_HOPS` (R50). Authenticated requests are keyed by `userId`
    - _Requirements: R49, R50, R21, R22_
  - [x] 22.2 Write property test for client address derivation
    - **Property 27: Client address derivation ignores spoofed entries**
    - **Validates: R50**

- [x] 23. Implement the streaming proxy, body and timeout classes, and response handling
  - [x] 23.1 Add the streaming body-limit middleware
    - Depends on: 20.1, 19, 6.1. Create `apps/api-gateway/src/middleware/body-limit.ts`. It checks `Content-Length` early, counts streamed bytes, destroys the stream and returns `PAYLOAD_TOO_LARGE` over the class limit, and leaves the body unparsed on registry routes. Restrict JSON parsing to the Gateway's own routes. Extend `downstream-proxy.ts` to pipe the request stream
    - _Requirements: R51, R24_
  - [x] 23.2 Apply timeout classes in `downstream-proxy.ts`
    - Depends on: 23.1, 12.6. Read the timeout class from the resolved entry. Keep `UPSTREAM_TIMEOUT` (504) as the failure code
    - _Requirements: R52, R25_
  - [x] 23.3 [PO-APPROVAL OD-13 for the 502 part] Implement no-retry, the response header allowlist and invalid-upstream normalization
    - Depends on: 23.2, 16.2. Make exactly one downstream attempt (R53), copy only the allowlisted response headers and drop `Set-Cookie`, `Server`, `X-Powered-By` and hop-by-hop headers (R54). The `UPSTREAM_INVALID_RESPONSE` (502) behavior of R55 is built behind a config flag and stays off until OD-13 is decided. Preserve the `no-store` handling of task 16.2
    - _Requirements: R53, R54, R55, R30_
  - [x] 23.4 Write property test for the body boundary per class
    - **Property 25: Body size boundary holds per class**
    - **Validates: R51, R24**
  - [x] 23.5 Write property test for one attempt and response fidelity
    - **Property 29: One downstream attempt and faithful or normalized response**
    - **Validates: R53, R54, R55**
  - [x] 23.6 Write unit tests for A37, A38, A39 and A45
    - Upload above the default limit and below the override reaches a stub downstream byte for byte, 429 with `Retry-After` is returned unchanged, a failing downstream is called once, and a 500 with a non-JSON body returns 502 when the flag is on
    - _Requirements: R51, R53, R54, R55_

- [x] 24. Implement the service token wire format, scope catalog and key rotation
  - [x] 24.1 Add the contract files and the catalog test in `libs/contracts`
    - Create `libs/contracts/schemas/service-token.schema.json` and `libs/contracts/schemas/service-scopes.json` from requirements A1.5 and A1.D6, and a test in `libs/contracts/src` that validates the catalog and fails when a scope or audience used by the Gateway code is absent. Records the C-08 name choices as the Product Owner decides OD-16 (until then the catalog holds the names in A1.5 as proposals)
    - _Requirements: R56, R58_
  - [x] 24.2 Extend `JwtServiceIdentityVerifier` for `kid` and rotation
    - Depends on: 24.1, 13.1. Select the public key by `kid` and `caller` from `SERVICE_IDENTITY_PUBLIC_KEYS` (one or two entries per caller), fail closed on an unknown `kid` or caller, and require `typ: "service+jwt"`. Keep `assertIdentityMatches` unchanged
    - _Requirements: R56, R19, R20_
  - [x] 24.3 Restrict the Gateway's outbound token to one call
    - Depends on: 24.2, 21.1. In `HttpOrganizationServiceClient`, sign only for `GET /internal/v1/users/{userId}/membership-snapshot` with audience `organization-service` and scope `organization:read-membership`, and fail with a startup error if code requests another scope
    - _Requirements: R57_
  - [x] 24.4 Write property test for service token verification and rotation
    - **Property 26: Service token verification follows the key set**
    - **Validates: R56, R19, R20**

- [x] 25. Implement the audit publisher and readiness additions
  - [x] 25.1 [BLOCKED on PL-011 CR-CON-1 for the schema] Create the `AuditPublisher` port with RabbitMQ and in-memory implementations
    - Depends on: 19, 16.1. Create `apps/api-gateway/src/audit/audit-publisher.ts`. Best-effort publish with bounded background retry, the `correlationId` header and envelope field, redaction, and no effect on the client response. Until `libs/contracts/events/AuditEventRecorded.v1.schema.json` exists, validate against the event envelope schema plus a local payload type and mark the schema check as pending. Wire `audit-emitter.ts` (task 16.1) to the port
    - _Requirements: R59, R28, A44_
  - [x] 25.2 Extend `apps/api-gateway/src/observability/dependency-checks.ts`
    - Depends on: 15.1, 19. Add `organization-service` (critical) and RabbitMQ (non-critical). Add no other downstream service
    - _Requirements: R64, R27_
  - [x] 25.3 Write unit tests for A44 and the readiness combinations
    - Broker down leaves the response unchanged and `/ready` degraded. Organization Service down makes `/ready` fail
    - _Requirements: R59, R64_

- [x] 26. Harden JWKS refresh
  - [x] 26.1 Extend `libs/backend/common/src/auth/jwks-cache.ts` and `auth-provider.ts`
    - Depends on: 2.1, 2.2, 19. Add the minimum refresh interval, the single in-flight refresh, the fetch timeout, the `https` rule outside development and test, and the `nbf` check. The first miss after the interval keeps the approved R6 behavior
    - _Requirements: R61, R6, R7_
  - [x] 26.2 Write property test for bounded refresh
    - **Property 28: JWKS refresh is bounded**
    - **Validates: R61, R6, R7**
  - [x] 26.3 Write unit tests for A40 and A41
    - Algorithm confusion, `alg: none`, header key references, and a flood of unknown `kid` values
    - _Requirements: R61, R5_

- [x] 27. Implement secret validation and logging rules
  - [x] 27.1 Validate secrets at startup
    - Depends on: 19, 13.1. Parse `SERVICE_IDENTITY_PRIVATE_KEY` and `SERVICE_IDENTITY_PUBLIC_KEYS` in `loadConfigOrExit`, and exit with a message that names the variable and holds no value. Add a test that the message and the config logger never contain the value
    - _Requirements: R62, S6_
  - [x] 27.2 Add the access log and authorization decision fields
    - Depends on: 20.1, 10.1. Log the entry `id`, path template, method, status, latency and correlation ID, and for each authorization decision the `accessMode`, `outcome`, `reasonCode` and opaque `userId`. Never log the raw URL or query string
    - _Requirements: R63, N3_
  - [x] 27.3 Write tests for log content
    - Extend the redaction tests to assert that a request with a cursor query value and a path parameter leaves neither in any log line
    - _Requirements: R63, A12_

- [x] 28. Wire the Amendment A1 middleware order in `app.ts`
  - Depends on: 20.2, 21.2, 22.1, 23.3, 27.2 and tasks 3.1, 5.1, 9.1, 9.5, 10.1, 12.1. Mount in this order, as one change: correlation ID, path normalization, CORS and security headers, `resolveRoute`, rate limiter, authN (skipped for `PUBLIC`), request context, `/me` and auth routes, authZ, body limit, streaming proxy with timeout class. Replace the hardcoded route list with the registry. An unmatched request returns the existing `notFoundHandler()` after the `general` limiter
  - _Requirements: R44, R45, R42, R43, R14_

- [x] 29. Security negative tests and CI gate
  - [x] 29.1 Write the negative security suite
    - Depends on: 28. Cover A40 to A43 and the list in A1.D13 for every registry route where it applies
    - _Requirements: R66, A40, A41, A42, A43_
  - [x] 29.2 Write the trusted-header spoof test over the whole registry
    - Depends on: 28. For each registry entry send every trusted-context header with a forged value and assert the stub downstream receives only the Gateway's values (A42), including the omitted `X-Active-Organization-Id` for a platform-only caller (R68)
    - _Requirements: R18, R68, R66_
  - [x] 29.3 Verify the dependency and security CI gate
    - Check `.github/workflows/ci.yml` runs the dependency/security check of `testing.md` for `api-gateway` and `backend-common`, and add the missing step only if absent. Report the finding. Do not change other jobs
    - _Requirements: R66_

- [x] 30. Extend `apps/api-gateway/openapi.yaml` for Amendment A1
  - Depends on: 18, 28. Add `platformRoles` to the `/api/v1/me` response, the `BAD_REQUEST` 400 path-validation response, the 413 response with the class note, the `UPSTREAM_INVALID_RESPONSE` 502 response (marked proposal until OD-13), and a description of the pass-through of downstream 429 and `Retry-After`. Run `pnpm validate:openapi`
  - _Requirements: R42, R43, R47, R51, R54, R55_

- [x] 31. Checkpoint - ensure all Amendment A1 tests pass
  - Run `pnpm exec nx run api-gateway:test`, `pnpm exec nx run backend-common:test`, `pnpm exec nx run contracts:test`, lint and typecheck for the three projects. Ask the user if questions arise.

## Amendment A1 Notes

- Test sub-tasks marked `*` are optional. Tasks 20.5, 24.1, 29.1, 29.2 and 29.3 are not optional, because the registry consistency check, the scope catalog test and the negative security suite are CI gates under `testing.md`.
- Tasks 20.1 and 21.2 change files that tasks 10.1 and 12.5 create. They run after those tasks. If task 10.1 lands first with the original `ROUTE_POLICIES` map, task 20.1 replaces its data source and leaves its tests passing.
- The registry rows marked "(candidate)" in requirements A1.4 stay in the `general` class until the owning spec confirms them (C-16).
- `tasks.meta.json` is keyed by the title text of tasks 1 to 18 and is not edited by this amendment.

## Amendment A1 Task Dependency Graph

This graph continues the Task Dependency Graph above. Waves 0 to 25 of that graph are unchanged and complete before wave 26 starts.

```json
{
  "waves": [
    { "id": 26, "tasks": ["19"] },
    { "id": 27, "tasks": ["20.1", "20.2", "24.1", "26.1", "27.1"] },
    { "id": 28, "tasks": ["20.3", "20.4", "21.1", "22.1", "23.1", "24.2", "25.2", "26.2", "26.3"] },
    { "id": 29, "tasks": ["20.5", "21.2", "22.2", "23.2", "24.3", "24.4", "25.1", "27.2"] },
    { "id": 30, "tasks": ["21.3", "21.4", "23.3", "25.3"] },
    { "id": 31, "tasks": ["23.4", "23.5", "23.6", "27.3"] },
    { "id": 32, "tasks": ["28"] },
    { "id": 33, "tasks": ["29.1", "29.2", "29.3"] },
    { "id": 34, "tasks": ["30"] },
    { "id": 35, "tasks": ["31"] }
  ]
}
```

### Amendment A1 Traceability

| Requirement | Tasks |
|---|---|
| R42 | 20.2, 20.4, 28, 30 |
| R43 | 20.2, 20.4, 28, 30 |
| R44 | 20.1, 20.3, 28 |
| R45 | 20.1, 20.3, 20.5, 28 |
| R46 | 20.1, 21.2, 21.3, 21.4 |
| R47 | 21.1, 21.2, 21.3, 21.4, 30 |
| R48 | 21.2, 21.3, 21.4 |
| R49 | 22.1 |
| R50 | 19, 22.1, 22.2 |
| R51 | 19, 23.1, 23.4, 23.6, 30 |
| R52 | 19, 23.2 |
| R53 | 23.3, 23.5, 23.6 |
| R54 | 23.3, 23.5, 23.6, 30 |
| R55 | 23.3, 23.5, 23.6, 30 |
| R56 | 24.1, 24.2, 24.4 |
| R57 | 24.3 |
| R58 | 24.1 |
| R59 | 19, 25.1, 25.3 |
| R60 | 20.1 (no resource-naming field), 29.1 |
| R61 | 19, 26.1, 26.2, 26.3 |
| R62 | 19, 27.1 |
| R63 | 27.2, 27.3 |
| R64 | 25.2, 25.3 |
| R65 | 20.5 |
| R66 | 29.1, 29.2, 29.3 |
| R67 | 21.2 |
| R68 | 21.1, 29.2 |

| Criterion | Verified by |
|---|---|
| A31 | 20.3, 20.4 |
| A32 | 20.4 |
| A33 | 20.5 |
| A34 | 21.4 |
| A35 | 21.4 |
| A36 | 21.4 |
| A37 | 23.6 |
| A38 | 23.6 |
| A39 | 23.6 |
| A40 | 26.3, 29.1 |
| A41 | 26.3, 29.1 |
| A42 | 29.2 |
| A43 | 22.2, 29.1 |
| A44 | 25.3 |
| A45 | 23.6 |

### Amendment A1 Change Log

| Revision | Date | Change | Existing task states altered |
|---|---|---|---|
| A1 | 2026-11-30 | Added tasks 19 to 31 (configuration, registry and path normalization, access modes, rate classes, streaming proxy and classes, service token catalog and rotation, audit publisher and readiness, JWKS hardening, secrets and logging, wiring, security suite and CI gate, OpenAPI, checkpoint), the A1 dependency graph (waves 26 to 35) and the A1 traceability tables | None. Tasks 1 to 18 keep their `[x]`, `[~]` and `[ ]` states and titles |
