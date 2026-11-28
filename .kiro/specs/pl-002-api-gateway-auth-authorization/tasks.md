# Implementation Plan: PL-002 API Gateway, Supabase Auth & Authorization Foundation

## Overview

Status: Proposed, waiting for Product Owner approval of requirements.md, design.md and this file, and specifically of the open decisions listed in requirements.md (OD-1 through OD-10). Implementation language is TypeScript (Node 24, Express), matching the existing `apps/api-gateway` skeleton and `libs/backend/common`; the design document uses TypeScript throughout, so no language selection is needed.

Convert the feature design into a series of prompts for a code-generation LLM that will implement each step with incremental progress. Each task below builds on the previous ones and ends with wiring the new middleware/routes into `apps/api-gateway/src/app.ts`. No task leaves orphaned code that isn't integrated into the running application.

Tasks marked independent-of-PL-003 can be implemented and tested now against the stub Organization Service client. Tasks that depend on OD-1/OD-2/OD-3 (session model, header name, auth proxy) proceed with the defaults proposed in ADR-0008 and the integration contract and can be adjusted later without restructuring. No task installs a package or touches `package.json` until the Product Owner has approved the spec. Task 2.2 names the one new dependency it needs (a JOSE/JWT library) and reports it.

## Tasks

- [ ] 1. Add gateway configuration for JWKS, CORS, rate limiting and service routing
  - Extend `apps/api-gateway/src/config/config.ts`'s `serviceConfigSchema` with: `SUPABASE_JWKS_URL`, `SUPABASE_JWT_ISSUER`, `SUPABASE_JWT_AUDIENCE` (both required for the issuer and audience checks of R4; every service that mounts the user-token middleware reads the same three values), `JWT_ALGORITHMS_ALLOWED`, `JWT_CLOCK_SKEW_SECONDS`, `JWKS_CACHE_TTL_SECONDS`, `CORS_ALLOWED_ORIGINS`, rate-limit window/threshold variables for `general` and `sensitive` route classes, `ORGANIZATION_CONTEXT_CACHE_TTL_SECONDS`, and a base URL variable per downstream service (`DONATION_SERVICE_URL`, `MATCHING_SERVICE_URL`, `RESERVATION_SERVICE_URL`, `FULFILLMENT_SERVICE_URL`, `NOTIFICATION_SERVICE_URL`, `IMPACT_SERVICE_URL`, `AI_INTELLIGENCE_SERVICE_URL`), reusing the existing `optionalUrl` pattern
  - Add `SERVICE_IDENTITY_PRIVATE_KEY`, `SERVICE_IDENTITY_PUBLIC_KEYS` and `INTERNAL_TOKEN_TTL_SECONDS` parsing (already placeholders in the PL-000 design and `.env.example`) to the gateway's config schema
  - Add `SUPABASE_URL` and `SUPABASE_ANON_KEY` (server-side only; the service-role key is not read by the Gateway) and the auth cookie settings (`AUTH_REFRESH_COOKIE_NAME`, `AUTH_COOKIE_SAME_SITE`); extend `.env.example` placeholders only
  - Add per-route-class timeout overrides on top of `UPSTREAM_TIMEOUT_MS`
  - _Requirements: R1, R4, R21, R23, R25, R35, R37, R38, R39, N4_

- [ ] 2. Implement the `AuthProvider` port and JWKS-backed verifier
  - [ ] 2.1 Create `libs/backend/common/src/auth/jwks-cache.ts` (shared so every service can verify user tokens): a `kid`-keyed cache with configurable TTL, a refresh-on-miss function, and a hook point for counting fetch calls (used by tests)
    - _Requirements: R6, R7_
  - [ ] 2.2 Create `libs/backend/common/src/auth/auth-provider.ts`: the `AuthProvider` interface, `JwksAuthProvider` (verifies signature, issuer, audience, expiry, algorithm allowlist, clock skew using `jwks-cache.ts`, then requires a non-empty `sub` and `role` equal to `authenticated`, and ignores `jku`/`x5u`/`jwk` header values), and `TestAuthProvider` (generates an in-process test keypair and issues tokens for tests, no network calls, no production credentials). Export both from `libs/backend/common/src/index.ts`
    - Choose a maintained JOSE/JWT library. Adding it changes `package.json` and the lockfile, so state the package and version in the task report for Product Owner review before merging
    - _Requirements: R4, R5, R8, R9, R32_
  - [ ]* 2.3 Write property test for token classification and invalid-token uniformity
    - **Property 1: Token classification is sound**
    - **Property 2: Invalid-token rejection is uniform**
    - **Property 3: Expiry gets its own code**
    - **Validates: Requirements 4, 5, 8, 9, 32**
  - [ ]* 2.4 Write property test for JWKS key rotation and cache-hit behavior
    - **Property 4: Key rotation is self-healing**
    - **Property 5: Cache hits avoid network calls**
    - **Validates: Requirements 6, 7**
  - [ ]* 2.5 Write unit test for the missing-`Authorization`-header scenario
    - _Requirements: R10_

- [ ] 3. Implement AuthN middleware (gateway) and the user-token middleware (shared)
  - [ ] 3.1 Create `apps/api-gateway/src/middleware/authn.ts` using the `AuthProvider` from task 2, attaching `VerifiedIdentity` to `res.locals.identity`, returning `unauthorized()`/`tokenExpired()` (new `AppError` helper for `TOKEN_EXPIRED`, added to `libs/backend/common/src/errors.ts`) per the design's AuthN sequence
    - Add the `TOKEN_EXPIRED`, `AUTH_PROVIDER_UNAVAILABLE` and `RATE_LIMITED` stable-code helpers alongside the existing `errors.ts` helpers (`PAYLOAD_TOO_LARGE` and `BAD_REQUEST` already exist)
    - Export `authn` only. Mounting in `app.ts` happens in task 10.1, after CORS, security headers and rate limiting (tasks 5.1 and 6.1) exist, so the middleware order is defined in one place
    - _Requirements: R4, R8, R9, R10, R32_
  - [ ] 3.2 Create `libs/backend/common/src/auth/user-token-middleware.ts`: an Express middleware factory that takes an `AuthProvider`, extracts the bearer token, and attaches the verified identity or fails with `UNAUTHENTICATED` or `TOKEN_EXPIRED`, so each service can re-validate the user token itself (`security.md`). Export from `index.ts`. Task 3.1's `authn` reuses the same token-extraction function
    - _Requirements: R33_
  - [ ]* 3.3 Write unit tests mounting the middleware in a throwaway Express app: valid token, missing header, expired token, wrong-role token, direct call without the Gateway
    - _Requirements: R33_

- [ ] 4. Checkpoint — ensure authentication tests pass
  - Run the gateway test suite and the new auth-provider/authn tests; ensure all pass before continuing. Ask the user if questions arise.

- [ ] 5. Implement CORS and security headers
  - [ ] 5.1 Create `apps/api-gateway/src/middleware/cors.ts` and `apps/api-gateway/src/middleware/security-headers.ts`
    - `cors.ts` parses `CORS_ALLOWED_ORIGINS` (web origin, Capacitor origins, `app://pantryloop`; exact values per environment), sets `Access-Control-Allow-Origin` and `Access-Control-Allow-Credentials: true` only to an exact allowlist match, always sets `Vary: Origin`, handles `OPTIONS` preflight, allows the request headers `Authorization`, `Content-Type`, `x-correlation-id`, `X-Active-Organization-Id`, `Idempotency-Key`, `Accept-Language`, `X-Client-Platform`, and exposes the response headers `x-correlation-id` and `Retry-After`
    - `security-headers.ts` sets `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, and `Strict-Transport-Security` only when `NODE_ENV=production`
    - Export both. Task 10.1 mounts them immediately after `correlationIdMiddleware()`, so the middleware order is defined in one place
    - Proceeds with `X-Active-Organization-Id` per the integration contract's recommended default for OD-2; adjust the single constant if the Product Owner later picks a different name
    - _Requirements: R23, R38_
  - [ ]* 5.2 Write property test for CORS allowlist exactness
    - **Property 15: CORS allowlist is exact, never reflective**
    - **Validates: Requirements 23, 37, 38**

- [ ] 6. Implement Redis-backed rate limiting and request size limits
  - [ ] 6.1 Create `apps/api-gateway/src/middleware/rate-limit.ts` and add a request body size limit
    - `rate-limit.ts`: fixed-window counters in Redis keyed by `(routeClass, callerKey, window)`, `general` vs. `sensitive` route classes (`sensitive`: auth endpoints, `/api/v1/me/active-organization`, `/api/v1/ai`, the two Fulfillment disclosure routes), `429 RATE_LIMITED` with `Retry-After` on limit exceeded. When Redis is unavailable, `general` traffic proceeds with a logged warning and `sensitive` traffic is enforced by a per-instance in-memory fixed-window fallback limiter (per the design's Error Handling section)
    - Add a request body size limit using Express's built-in JSON body-size option, mapped to `413 PAYLOAD_TOO_LARGE` through the existing `errorHandler`
    - Export the limiter and the body-size middleware. Task 10.1 mounts them after CORS/security headers and before AuthN
    - _Requirements: R21, R22, R24, R40_
  - [ ]* 6.2 Write property test for rate-limit threshold enforcement
    - **Property 14: Rate limiting enforces the configured threshold**
    - **Validates: Requirements 21, 22, 40**
  - [ ]* 6.3 Write property test for the request body size boundary
    - **Property 16: Request body size limit is a hard boundary**
    - **Validates: Requirements 24**

- [ ] 7. Checkpoint — ensure CORS, security header and rate-limit tests pass
  - Run the full gateway test suite including tasks 5 and 6. Ask the user if questions arise.

- [ ] 8. Implement the Organization Service consumer interface and the organization-context resolver
  - [ ] 8.1 Create `apps/api-gateway/src/clients/organization-service-client.ts`
    - The `OrganizationServiceClient` interface returning a `MembershipSnapshot` (`accountStatus` plus `memberships`), `HttpOrganizationServiceClient` (calls an internal snapshot endpoint over `/internal/v1` with a service token once PL-003 exists; fails closed: any error, timeout or malformed response raises `UPSTREAM_UNAVAILABLE`), and `StubOrganizationServiceClient` (in-memory contract double for tests, configurable per-test snapshot data including a disabled account and zero memberships)
    - This task does not wait on PL-003. It is built and tested against `StubOrganizationServiceClient`
    - _Requirements: R11, R31, N6_
  - [ ] 8.3 Create `apps/api-gateway/src/authorization/organization-context.ts`
    - Short-TTL in-memory cache of snapshots keyed by `userId` (TTL from task 1's config), and active-organization resolution (header present or absent, single or multiple memberships) per the design
    - _Requirements: R11, R12, R13, R31, N6_
  - [ ]* 8.2 Write property test for active-organization membership binding
    - **Property 7: Active-organization selection is membership-bound**
    - **Validates: Requirements 12, 13**

- [ ] 9. Implement the request context builder, the `/api/v1/me` routes and the auth endpoints
  - [ ] 9.1 Create `apps/api-gateway/src/middleware/request-context.ts` and `apps/api-gateway/src/routes/me.ts`
    - `request-context.ts`: builds the canonical `RequestContext` from `res.locals.identity` (task 3) and `organization-context.ts` (task 8)
    - `routes/me.ts`: `GET /api/v1/me` (returns `userId`, `provider`, `memberships`, `activeOrganizationId` or null) and `POST /api/v1/me/active-organization` (Zod-validated `{ organizationId }`, stateless: validates against the caller's memberships and returns the `/me` shape, otherwise `403 FORBIDDEN`). Both responses carry `Cache-Control: no-store`
    - Export the route factories only. Task 10.1 mounts them with the route-policy table and the middleware order
    - _Requirements: R3, R11, R12, R41_
  - [ ]* 9.2 Write property test for `/api/v1/me` response correctness
    - **Property 6: `/api/v1/me` reflects the verified identity and membership snapshot exactly**
    - **Validates: Requirements 11**
  - [ ]* 9.3 Write unit tests for the documented `/api/v1/me` and `/api/v1/me/active-organization` response shapes, including the zero-membership case
    - _Requirements: R11, R12_
  - [ ] 9.4 Create `apps/api-gateway/src/auth/supabase-auth-client.ts`: a port with `signIn`, `refresh` and `signOut`, an HTTP implementation that calls Supabase Auth with `SUPABASE_URL` and `SUPABASE_ANON_KEY` (never the service-role key), and a test double. Supabase 4xx maps to `UNAUTHENTICATED`, network failure or 5xx maps to `AUTH_PROVIDER_UNAVAILABLE`. No request or response body reaches a log line
    - _Requirements: R39, S1_
  - [ ] 9.5 Create `apps/api-gateway/src/routes/auth.ts` and `apps/api-gateway/src/auth/session-cookie.ts`: `POST /api/v1/auth/session`, `/refresh`, `/logout` with Zod-validated bodies, the `X-Client-Platform` mode selection (missing or unknown means `web`), cookie issuance (`HttpOnly`, `Secure` outside local dev, `SameSite`, path `/api/v1/auth`), the exact-match `Origin` check for cookie-mode refresh and logout, the rule that a cookie-presented refresh credential is never returned in a body, and `Cache-Control: no-store` on every response. Export the route factory. Task 10.1 mounts it and assigns the `sensitive` rate-limit class
    - _Requirements: R3, R35, R36, R37, R39, R41, S5_
  - [ ]* 9.6 Write property test for credential delivery
    - **Property 21: Refresh credential delivery is mode- and presentation-bound**
    - **Validates: Requirements 35, 36, 37**
  - [ ]* 9.7 Write unit tests for the auth endpoints: sign-in, refresh and logout in both modes, Supabase rejection, Supabase outage, `no-store` header, and a log-capture assertion that no password or token value appears
    - _Requirements: R39, R41_

- [ ] 10. Implement the route policy table and AuthZ middleware
  - [ ] 10.1 Create `apps/api-gateway/src/authorization/route-policy.ts` and `apps/api-gateway/src/middleware/authz.ts`
    - `route-policy.ts`: the `RoutePolicy` type and the `ROUTE_POLICIES` map, populated for every path prefix in the REST ownership table from `pl-000-foundation/design.md`, including the ADR-0002 exception routing `/api/v1/reservations/{id}/pickup-details` and `/api/v1/delivery-tasks/{id}/route-details` to `fulfillment-service`
    - `authz.ts`: evaluates role/permission policy, active-organization requirement, and suspended-organization status, in the order defined in the design
    - Add the disabled-account check as step 0 of `authz.ts` (R31)
    - Ensure `app.ts` only mounts a downstream route for prefixes present in `ROUTE_POLICIES`, so an unlisted prefix is structurally unreachable (default-deny)
    - Mount, in this order, in `app.ts`: CORS and security headers, rate limiter, the auth routes (task 9.5, no `authn`), `authn`, request context, the `/me` routes (task 9.1), `authz`, the proxy. This is the single place where the middleware order is defined
    - _Requirements: R14, R15, R16, R17, R31_
  - [ ]* 10.2 Write property test for default-deny on unconfigured routes
    - **Property 8: Default-deny holds for unconfigured routes**
    - **Validates: Requirements 14**
  - [ ]* 10.3 Write property test for RBAC decisions against declared policy
    - **Property 9: RBAC decisions match the declared policy**
    - **Validates: Requirements 15, 16, 31**
  - [ ]* 10.4 Write property test for suspended-organization blocking
    - **Property 10: Suspended organizations are always blocked**
    - **Validates: Requirements 17**

- [ ] 11. Checkpoint — ensure authorization tests pass
  - Run the full gateway test suite including tasks 8, 9 and 10. Ask the user if questions arise.

- [ ] 12. Implement the header propagation allowlist and extend the downstream proxy to the full route table
  - [ ] 12.1 Extend `apps/api-gateway/src/middleware/downstream-proxy.ts` with the header allowlist
    - Add a header-stripping step that discards any inbound value for the trusted-context header names, then sets `X-User-Id`, `X-Active-Organization-Id`, `X-User-Roles` from the `RequestContext` built in task 9, before forwarding
    - Pass `Idempotency-Key`, `Accept-Language` and `x-correlation-id` through unchanged
    - _Requirements: R2, R18, R34_
  - [ ] 12.5 Extend the proxy to the full route table in `app.ts`
    - Extend the `routes` list passed into `createDownstreamProxy` to cover all eight downstream services and the full prefix table from task 10, allowing the methods each domain route needs (not just GET/HEAD), reusing the existing timeout/unavailable error mapping
    - _Requirements: R1, R26_
  - [ ] 12.6 Make the downstream timeout per-route
    - Extend the single `UPSTREAM_TIMEOUT_MS` to per-route-class overrides from task 1, and keep `UPSTREAM_TIMEOUT` (504) as the failure code
    - _Requirements: R25_
  - [ ]* 12.2 Write property test for trusted-header server-derivation
    - **Property 11: Forwarded trusted headers are server-derived, never client-supplied**
    - **Validates: Requirements 18, 34**
  - [ ]* 12.3 Write property test for the per-route timeout boundary
    - **Property 17: Per-route timeout is a hard boundary**
    - **Validates: Requirements 25**
  - [ ]* 12.4 Write unit tests extending the existing downstream-unavailable/timeout coverage to the new routes, and a test confirming any `/internal`-containing path (including percent-encoded) is rejected with 404 regardless of route configuration, and extend `tests/correlation.test.ts` so the correlation ID is echoed and forwarded on the new routes
    - _Requirements: R2, R26, A13_

- [ ] 13. Implement the real `ServiceIdentityVerifier` (signer + verifier) in `libs/backend/common`
  - [ ] 13.1 Create `libs/backend/common/src/service-identity-signer.ts`
    - `ServiceIdentitySigner.sign(identity, ttlSeconds)` and `JwtServiceIdentityVerifier` (implements the existing `ServiceIdentityVerifier` interface from `service-identity.ts` using asymmetric signing/verification), reusing the existing `assertIdentityMatches` for claim checks so the test double and the real verifier share identical claim logic
    - Export both from `libs/backend/common/src/index.ts`
    - Read signing/verification keys from `SERVICE_IDENTITY_PRIVATE_KEY`/`SERVICE_IDENTITY_PUBLIC_KEYS` and the token lifetime from `INTERNAL_TOKEN_TTL_SECONDS` (task 1's config additions)
    - _Requirements: R19, R20_
  - [ ]* 13.2 Write property test for service-identity sign/verify round-trip and tamper detection
    - **Property 12: Service-identity tokens round-trip and detect tampering**
    - **Validates: Requirements 19**
  - [ ]* 13.3 Write property test for audience and scope matching exactness
    - **Property 13: Service-identity audience and scope checks are exact**
    - **Validates: Requirements 20**
    - Also assert the existing `requireServiceIdentity` middleware mapping: wrong audience or missing scope gives 403, expired or malformed gives 401 (A16, A17, A18)

- [ ] 14. Checkpoint — ensure routing and service-identity tests pass
  - Run the full gateway test suite and the `libs/backend/common` test suite including tasks 12 and 13. Ask the user if questions arise.

- [ ] 15. Extend readiness checks for JWKS and Redis
  - [ ] 15.1 Extend `apps/api-gateway/src/observability/dependency-checks.ts`
    - Add a JWKS reachability `DependencyCheck` (`critical: true`) using the `AuthProvider` from task 2. It passes while the endpoint is reachable or an unexpired cached key exists, and fails only when both are false. Keep/extend the existing Redis check (`critical: false`)
    - _Requirements: R27_
  - [ ]* 15.2 Write property test for readiness aggregation by dependency criticality
    - **Property 18: Readiness aggregation follows dependency criticality**
    - **Validates: Requirements 27**

- [ ] 16. Implement the audit emitter and `Cache-Control: no-store` preservation
  - [ ] 16.1 Create `apps/api-gateway/src/audit/audit-emitter.ts` and wire it into AuthN/AuthZ failures and admin actions
    - Builds an `AuditEventRecorded` payload (per the existing event envelope schema) for sensitive-route auth failures and for any `PLATFORM_ADMIN` action, passing every payload through the existing `redact`/`isSensitiveKey` logic from `libs/backend/common` before publishing, and setting the audited actor strictly from the verified token's `userId`
    - Wire emission calls into `authn.ts` (task 3, on sensitive-route 401s) and `authz.ts` (task 10, on admin actions) without adding any new persistent storage (the gateway owns no schema; this is a best-effort emit, per requirements.md OD-8)
    - _Requirements: R28, R29_
  - [ ] 16.2 Extend `downstream-proxy.ts` (task 12) to preserve `Cache-Control: no-store` and exclude such responses from logging
    - Forward any upstream `Cache-Control: no-store` response header unchanged, and ensure such response bodies are never written to the structured request log
    - _Requirements: R30_
  - [ ]* 16.3 Write property test for sensitive-value redaction across log, audit and no-store output channels
    - **Property 19: Sensitive values never appear unredacted in any Gateway output channel**
    - **Validates: Requirements 28, 30**
  - [ ]* 16.4 Write property test for admin-action actor attribution
    - **Property 20: Admin action attribution is identity-bound**
    - **Validates: Requirements 29**

- [ ] 17. Final checkpoint — ensure all gateway and common-library tests pass
  - Run `pnpm exec nx run api-gateway:test`, `pnpm exec nx run backend-common:test`, `pnpm lint`, `pnpm typecheck` for both projects. Ask the user if questions arise.

- [ ] 18. Update `apps/api-gateway/openapi.yaml` with the new paths and error codes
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
