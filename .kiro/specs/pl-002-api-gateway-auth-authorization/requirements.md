# Requirements Document

## Introduction

PL-002 builds the API Gateway's production request-handling foundation and the Supabase Auth / Authorization foundation for PantryLoop. It extends the existing `apps/api-gateway` skeleton and `libs/backend/common` (both delivered in PL-000) rather than rebuilding them. PL-002 adds: routing, versioning and request validation; central error handling on the existing error envelope; correlation IDs and redacted structured logging (already partly present, extended here); Redis-backed rate limiting; CORS and security headers; Supabase JWT verification via JWKS; the canonical request context (`GET /api/v1/me`) combining identity and organization membership/role data; RBAC and permission-based authorization middleware for the seven platform roles; the real service-to-service signed-token mechanism (the interface already exists in `libs/backend/common/src/service-identity.ts`; PL-002 delivers the implementation); and full routing to all eight downstream services (seven Node services plus the Python AI service), replacing the single hardcoded `organization-service` proxy route that exists today.

PL-002 owns no domain data and makes no business decisions (eligibility, matching, reservation, fulfillment). It is purely cross-cutting request infrastructure, identity verification and coarse-grained authorization.

Status: DRAFT. Depends on `.kiro/specs/pl-000-foundation` (status: documents PASS, Product Owner approval not evidenced in-repo — see baseline inspection) and on `docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md` for the frontend-facing contract. Organization Service (PL-003) does not exist yet; PL-002 defines a consumer interface and contract stub against it rather than its real implementation.

## Glossary

- **Gateway**: The `api-gateway` Node/Express application (`apps/api-gateway`). Routes, authenticates, authorizes and rate-limits, and holds no domain data.
- **Downstream service**: Any of the eight services the gateway forwards to: `organization-service`, `donation-service`, `matching-service`, `reservation-service`, `fulfillment-service`, `notification-service`, `impact-service` (Node), `ai-intelligence-service` (Python/FastAPI).
- **Access token**: A short-lived JWT issued by Supabase Auth, presented by a client as `Authorization: Bearer <token>`.
- **Service token**: A short-lived, signed, internal-only token asserting caller identity, audience and scopes, used for service-to-service calls on `/internal/v1` routes. Defined today only as an interface (`ServiceIdentityVerifier` in `libs/backend/common`).
- **Request context**: The server-derived set of facts about a request: `userId`, `provider`, `memberships`, `activeOrganizationId`, `roles`, `permissions`, `requestId`, `authStatus`. Computed fresh by the Gateway on every request and independently re-derived by each downstream service.
- **Active organization**: The single organization a given request is deemed to act for, selected from the caller's own memberships and validated on every request, never trusted from an unvalidated client value alone.
- **AuthN middleware**: Gateway middleware that establishes identity by verifying the access token.
- **AuthZ middleware**: Gateway middleware that decides, from the request context and a declared route policy, whether the request may proceed.
- **Route policy**: A declaration, attached to a gateway route, of which roles and/or permissions may call it. Does not encode business rules; business rules stay in the owning domain service.
- **JWKS**: JSON Web Key Set. The public keys Supabase Auth publishes so a relying party can verify JWT signatures without calling Supabase on every request.
- **Platform role**: One of the seven roles defined in `business-rules.md`: `PLATFORM_ADMIN`, `DONOR_ADMIN`, `DONOR_STAFF`, `NGO_ADMIN`, `NGO_STAFF`, `DELIVERY_ADMIN`, `DELIVERY_OPERATOR`.
- **Default-deny**: A route with no declared policy is unreachable, never implicitly open.
- **AuthProvider port**: An interface PL-002 defines so JWT verification can be tested against a local test JWKS/issuer instead of production Supabase credentials.
- **Client platform**: The kind of client calling the Gateway: `web`, `capacitor` or `electron`. Declared by the client in the `X-Client-Platform` header on the auth endpoints only. The declaration selects a response shape and is never an authorization input.
- **Credential delivery mode**: How the Gateway hands a refresh credential to a client. `cookie` mode sets an httpOnly cookie and never returns the refresh credential in a body. `body` mode returns it in the response body.
- **Organization Service consumer interface**: The internal HTTP client contract PL-002 defines for reading membership/role/eligibility-snapshot data from PL-003, plus a contract-test stub standing in for PL-003 until it exists.

## Requirements

### Objective

Deliver a production-shaped API Gateway that authenticates every request against Supabase Auth, authorizes it against role/permission/organization-context rules, routes it to the correct downstream service over a consistent set of cross-cutting concerns (correlation, logging, rate limiting, CORS, timeouts, error envelope), and provides the internal service-to-service token mechanism other services will rely on, without taking on any domain business logic.

### Scope

In PL-002:
- Full routing table for all eight downstream services, replacing the single hardcoded route in `apps/api-gateway/src/app.ts`.
- Request validation (Zod) at the gateway boundary for its own endpoints (`/api/v1/me`, `/api/v1/me/active-organization`, `/api/v1/auth/session`, `/api/v1/auth/refresh`, `/api/v1/auth/logout`). The auth endpoints are built on the default proposed in ADR-0008 (Proposed): the Gateway proxies Supabase sign-in, refresh and logout.
- Central error handling reusing the existing error envelope and `errorHandler` from `libs/backend/common`, extended with the new stable codes this spec introduces.
- Correlation IDs: reuse `correlationIdMiddleware()`; confirm propagation into every new downstream route.
- Structured logging with redaction: reuse `createLogger`/`redact`; add fields needed for auth/authz decisions (role, permission checked, outcome), never raw tokens or private data.
- Redis-backed rate limiting, stricter on authentication and other sensitive endpoints.
- CORS allowlist and security headers (per `docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md` section 14).
- Request size limits, per-route timeouts (building on the existing `UPSTREAM_TIMEOUT_MS`), health/readiness extended to cover new dependencies (JWKS reachability, Redis).
- Supabase Auth integration: JWT verification via JWKS (signature, issuer, audience, expiry, algorithm allowlist, `sub` and `role` claim checks, key rotation/caching/kid-miss refresh, clock skew tolerance), the session/refresh endpoints and credential delivery modes defined by ADR-0008 (Proposed) and the integration contract, 401 vs 403 semantics, `AuthProvider` port with a local test JWKS double. The `AuthProvider` and a user-token middleware live in `libs/backend/common` so every service can re-validate the user token itself (`security.md`).
- Canonical request context: `GET /api/v1/me`, `POST /api/v1/me/active-organization`, backed by a defined Organization Service consumer interface and contract stub (PL-003 does not exist yet).
- Authorization: authN middleware, authZ middleware, RBAC for the seven platform roles, permission-based checks, organization-context validation, default-deny, declared route policy, a hook for resource-level authorization left to domain services, no hardcoded business permissions, no admin impersonation, admin actions audited.
- Service-to-service auth: the real signed service-token mechanism (claims: caller, audience, scopes, expiry; key management; verifier delivered in `libs/backend/common`, replacing today's non-cryptographic test double for production use while keeping the double available for tests).
- Service routing: route ownership table, config-based service discovery, header propagation allowlist (strip client-supplied identity headers, set trusted context headers), timeouts, stable failure responses (502/503/504), health aggregation.
- Security/privacy: never log tokens/addresses/phones/emails (reuse existing redaction, extend sensitive-key list if new fields are introduced), sanitized errors, no private address or contact data forwarded through any gateway-level transformation, never bypass Fulfillment's own disclosure/`no-store` handling for route-details/pickup-details responses, gateway-side audit event emission for auth failures and admin actions (pending D9 host resolution).
- Observability: metrics (reuse `metrics.ts`), readiness aggregation (Redis, JWKS reachability, downstream health where meaningful), graceful shutdown (reuse `shutdown.ts`), startup config validation (reuse `loadConfigOrExit`), OpenTelemetry-readiness without new tracing infrastructure.
- Testing per `testing.md`: valid/invalid/expired JWT, wrong issuer/audience, key rotation, missing credentials, role and permission checks, organization-context validation, default-deny, route protection, rate limiting, CORS, redaction, correlation propagation, downstream unavailable/timeout, service-to-service auth — all against a mocked IdP (local JWKS), never production credentials.
- OpenAPI deltas for the gateway: `/api/v1/me`, `/api/v1/me/active-organization`, auth endpoints (per OD-3), new error codes.

Delta from PL-000 (explicitly not redone): the Nx workspace, `libs/backend/common`'s existing exports (correlation, logger, redaction, errors, health, metrics, shutdown, config, outbox/inbox, messaging), the `ServiceIdentityVerifier` *interface* and its in-memory test double, the error envelope and event envelope schemas, the gateway's existing `/health`, `/ready`, `/metrics`, Dockerfile, and the existing correlation/proxy-failure tests all stay as-is unless this spec's tasks explicitly extend them.

### Out of scope

- Organization onboarding, verification workflows, membership invite/remove/change-role workflows (PL-003).
- Any domain business logic: eligibility, matching, scoring, reservation rules, fulfillment rules, impact calculation.
- Direct cross-service database access of any kind.
- Donor/NGO/delivery-partner-facing feature UI (PL-001 consumes this spec's contract; it does not implement gateway code).
- Address/location disclosure business rules beyond "the gateway must not break or bypass Fulfillment's existing `no-store` and grant-validation behavior" (ADR-0002; owned by PL-007/PL-008).
- Final hosting/provisioning of Supabase or any cloud resource (no cloud resources are provisioned by this spec; `tech.md`).
- Resolving ADR-0001's Supabase-as-Postgres-host open items; PL-002 depends only on Supabase Auth, which is a separate product surface from the Postgres hosting validation.
- OTP format, retry limits and expiry values (PL-008 decides these; PL-002 does not implement OTP).

### Stakeholders and actors

- **Donor, NGO, Delivery Partner and Platform Admin users** (via PL-001 Angular/Capacitor/Electron clients): callers of the gateway's public `/api/v1` surface.
- **Downstream domain services** (organization, donation, matching, reservation, fulfillment, notification, impact, ai-intelligence): callers of each other's `/internal/v1` surface using service tokens whose verification this spec delivers; recipients of gateway-forwarded requests.
- **Platform Admin (human role)**: a privileged platform role whose actions through the gateway are audited and never impersonated.
- **Product Owner**: approves open decisions (section "Open decisions") before implementation of the affected tasks proceeds.
- **PL-001 (Angular frontend)**: consumes this spec's contract as defined in `docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md`.
- **PL-003 (Organization Service, not yet built)**: the authoritative source of membership/role data; PL-002 defines and tests against a consumer interface and stub only.

### Functional requirements

- R1. THE Gateway SHALL route every request under `/api/v1/organizations`, `/api/v1/donations`, `/api/v1/marketplace`, `/api/v1/matches`, `/api/v1/match-policies`, `/api/v1/reservations`, `/api/v1/fulfillments`, `/api/v1/delivery-tasks`, `/api/v1/notifications`, `/api/v1/activity`, `/api/v1/preferences`, `/api/v1/impact`, `/api/v1/dashboards`, `/api/v1/ai` to the service that owns that path prefix, per the REST ownership table in `.kiro/specs/pl-000-foundation/design.md`, including the ADR-0002 exception that `/api/v1/reservations/{id}/pickup-details` and `/api/v1/delivery-tasks/{id}/route-details` route to `fulfillment-service`.
- R2. THE Gateway SHALL reject any request whose path contains `/internal` (including percent-encoded variants) with a 404, regardless of method or downstream route configuration.
- R3. THE Gateway SHALL validate its own request bodies and query parameters (`/api/v1/me/active-organization` and any auth endpoint it owns) against a Zod schema before processing, and SHALL return `VALIDATION_FAILED` with field-level `details.issues` entries of the form `{ path, message }` on failure, never echoing a submitted value.
- R4. THE Gateway SHALL verify the signature, issuer, audience, expiry and signing algorithm of every Supabase-issued access token presented on a protected route, using keys retrieved from the configured JWKS endpoint.
- R5. THE Gateway SHALL allow only a configured allowlist of JWT signing algorithms and SHALL reject a token signed with any other algorithm, including `none`. THE Gateway SHALL ignore any key reference carried in the token header (`jku`, `x5u`, `jwk`) and SHALL obtain keys only from the configured JWKS endpoint.
- R6. WHEN the JWKS key referenced by a token's `kid` is not present in the Gateway's cached key set, THE Gateway SHALL refresh the JWKS cache once and retry verification before rejecting the token.
- R7. THE Gateway SHALL cache JWKS keys for a configurable duration and SHALL serve verification from cache without a network call when a cached, matching key exists and has not expired.
- R8. WHEN a presented access token is expired, THE Gateway SHALL reject the request with the stable code `TOKEN_EXPIRED` and HTTP status 401.
- R9. WHEN a presented access token is malformed, has an invalid signature, a disallowed algorithm, or a wrong issuer or audience, THE Gateway SHALL reject the request with the stable code `UNAUTHENTICATED` and HTTP status 401, without indicating which specific check failed.
- R10. WHEN no `Authorization` header is present on a route whose policy requires authentication, THE Gateway SHALL reject the request with the stable code `UNAUTHENTICATED` and HTTP status 401.
- R11. THE Gateway SHALL expose `GET /api/v1/me`, which SHALL return the caller's `userId`, `provider`, `memberships`, and `activeOrganizationId` (null when no active organization is resolved), derived from the verified token plus a call to the Organization Service consumer interface.
- R12. THE Gateway SHALL expose `POST /api/v1/me/active-organization`, which SHALL accept a body `{ organizationId }`, SHALL validate the value against the caller's own current memberships, SHALL return the `GET /api/v1/me` shape with that organization as `activeOrganizationId` without storing any server-side state, and SHALL reject any other value with the stable code `FORBIDDEN` and HTTP status 403. The client carries the selection to later requests in the active-organization header.
- R13. WHILE a request includes an active-organization context header, THE Gateway SHALL validate that the referenced organization is one of the caller's current memberships before forwarding the request, and SHALL NOT forward a request with an unvalidated or mismatched organization context.
- R14. THE Gateway SHALL enforce default-deny: a route with no declared route policy SHALL be unreachable (404 or 403, per route-table configuration) rather than implicitly authorized.
- R15. THE Gateway SHALL enforce role-based access control for the seven platform roles (`PLATFORM_ADMIN`, `DONOR_ADMIN`, `DONOR_STAFF`, `NGO_ADMIN`, `NGO_STAFF`, `DELIVERY_ADMIN`, `DELIVERY_OPERATOR`) against each route's declared policy, and SHALL NOT encode business-specific authorization rules (for example, matching eligibility) in gateway policy.
- R16. WHEN a request passes authentication but fails the declared role/permission policy for the route, THE Gateway SHALL reject the request with the stable code `FORBIDDEN` and HTTP status 403.
- R17. WHEN a request references an organization that is suspended, THE Gateway SHALL reject the request with the stable code `ORGANIZATION_SUSPENDED` and HTTP status 403.
- R18. THE Gateway SHALL strip any client-supplied header that matches a trusted-context header name (including the active-organization header and any identity header) before forwarding a request to a downstream service, and SHALL set its own, server-derived value of each trusted-context header on the forwarded request.
- R19. THE Gateway SHALL sign and SHALL verify service-to-service tokens using the `ServiceIdentityVerifier` interface defined in `libs/backend/common`, implementing the claims `caller`, `audience`, `scopes` and `expiresAt` with cryptographic signing and verification, replacing the non-cryptographic in-memory double for all non-test use.
- R20. THE Gateway SHALL NOT route any `/internal/v1` request originating from outside the private network, and the service-token verifier SHALL reject a token whose audience does not match the receiving service or whose required scopes are not all present.
- R21. THE Gateway SHALL apply Redis-backed rate limits to every route, with a stricter `sensitive` limit configured for the auth endpoints, `/api/v1/me/active-organization`, `/api/v1/ai` and the Fulfillment disclosure routes (`/api/v1/reservations/{id}/pickup-details`, `/api/v1/delivery-tasks/{id}/route-details`) than the `general` limit for all other traffic (`security.md`: rate-limit auth, AI and sensitive endpoints).
- R22. WHEN the configured rate limit for a route and caller is exceeded, THE Gateway SHALL reject the request with the stable code `RATE_LIMITED` and HTTP status 429, including a `Retry-After` header.
- R23. THE Gateway SHALL allow cross-origin requests only from an explicitly configured origin allowlist, and SHALL NOT reflect an unrecognized `Origin` header. The allowlist SHALL support the web, Capacitor and Electron origins listed in integration contract section 14.
- R24. THE Gateway SHALL apply a maximum request body size and SHALL reject a request exceeding it with the stable code `PAYLOAD_TOO_LARGE` and HTTP status 413.
- R25. THE Gateway SHALL apply a configurable per-route timeout to every downstream call, extending the existing `UPSTREAM_TIMEOUT_MS` mechanism, and SHALL return the stable code `UPSTREAM_TIMEOUT` and HTTP status 504 when a downstream service does not respond within the timeout.
- R26. WHEN a downstream service is unreachable or refuses the connection, THE Gateway SHALL return the stable code `UPSTREAM_UNAVAILABLE` and HTTP status 503.
- R27. THE Gateway SHALL extend its readiness endpoint to report JWKS reachability and Redis reachability as named dependencies, consistent with the existing `DependencyCheck` interface, with Redis classified non-critical (degraded) and JWKS classified critical. THE JWKS check SHALL report `fail` only when the JWKS endpoint is unreachable and no unexpired cached key exists, because verification with cached keys still works.
- R28. THE Gateway SHALL emit an `AuditEventRecorded` event, carrying no private address or contact data, for every authentication failure that results in a 401 on a sensitive route and for every administrative action performed by a `PLATFORM_ADMIN`.
- R29. THE Gateway SHALL NOT provide any administrator-impersonation capability; every administrative action SHALL be attributed to the acting administrator's own verified identity.
- R30. THE Gateway SHALL NOT log, cache, or place in a URL any value from a response the Gateway forwards that carries an upstream `Cache-Control: no-store` header.
- R31. IF the Organization Service snapshot reports the caller's account as not active, THEN THE Gateway SHALL reject the request with the stable code `FORBIDDEN` and HTTP status 403 and SHALL NOT forward it (`security.md`: check active account).
- R32. THE Gateway SHALL accept an access token only when it carries a non-empty `sub` claim and a `role` claim equal to `authenticated`, and SHALL reject any other token, including a Supabase anon-role or service-role token, with the stable code `UNAUTHENTICATED` and HTTP status 401.
- R33. THE `libs/backend/common` library SHALL export the JWKS-backed `AuthProvider` and an Express user-token middleware, so that each downstream service re-validates the user token and enforces its own authorization without relying on the Gateway (`security.md`).
- R34. THE Gateway SHALL forward the `Idempotency-Key`, `Accept-Language` and `x-correlation-id` request headers to the downstream service unchanged, and SHALL NOT interpret, validate the content of, or localize them.
- R35. WHEN a request to an auth endpoint carries the `X-Client-Platform` header with the value `web`, `capacitor` or `electron`, THE Gateway SHALL select the credential delivery mode of that platform, and SHALL treat a missing or unrecognized value as `web`.
- R36. THE Gateway SHALL return a refresh credential in a response body only in `body` mode and only when the request is a sign-in or presented that credential in its own request body, and SHALL NOT return a refresh credential in any response body when the request presented the credential through the cookie.
- R37. WHEN the Gateway serves `/api/v1/auth/refresh` or `/api/v1/auth/logout` in `cookie` mode, THE Gateway SHALL require an `Origin` header that exactly matches the CORS allowlist, SHALL reject any other request with `FORBIDDEN` and HTTP status 403 before contacting Supabase Auth, and SHALL set the cookie `HttpOnly`, `Secure` (outside local development), `SameSite` and scoped to the path `/api/v1/auth`.
- R38. THE Gateway CORS middleware SHALL allow the request headers `Authorization`, `Content-Type`, `x-correlation-id`, `X-Active-Organization-Id`, `Idempotency-Key`, `Accept-Language` and `X-Client-Platform`, SHALL expose the response headers `x-correlation-id` and `Retry-After`, SHALL set `Access-Control-Allow-Credentials: true` only for an allowlisted origin, and SHALL set `Vary: Origin`.
- R39. THE Gateway SHALL expose `POST /api/v1/auth/session`, `POST /api/v1/auth/refresh` and `POST /api/v1/auth/logout`, which SHALL call Supabase Auth with server-held configuration, return only the session fields named in the integration contract, and SHALL NOT log or echo a request or response body that contains a credential.
- R40. IF Redis is unavailable, THEN THE Gateway SHALL enforce the `sensitive` limits through a per-instance in-memory fallback limiter and SHALL continue to serve `general` traffic.
- R41. THE Gateway SHALL set `Cache-Control: no-store` on every response from `/api/v1/auth/*`, `/api/v1/me` and `/api/v1/me/active-organization`.

### Non-functional requirements

- N1. THE Gateway SHALL validate every inbound Supabase JWT independently, without trusting the TLS transport alone as proof of identity.
- N2. THE Gateway SHALL perform JWT verification using cached JWKS keys for the common case, limiting network calls to JWKS refresh events (cache expiry or `kid` miss).
- N3. ALL log lines produced by Gateway authentication and authorization code SHALL be structured JSON, SHALL carry the request's correlation ID, and SHALL NOT contain a raw token, password, private address, phone number or email, reusing the existing redaction behavior in `libs/backend/common`.
- N4. THE Gateway's TypeScript code SHALL compile under the workspace's existing strict `tsconfig.base.json` with no new `any` usage lacking a justified comment.
- N5. THE Gateway SHALL NOT provision any cloud resource as part of its implementation or its automated tests.
- N6. THE Gateway's authorization checks SHALL re-derive role and membership data from the Organization Service consumer interface on each request (subject to the short-TTL organization-context cache of open decision OD-5 in the integration contract), rather than trusting a long-lived claim embedded in the access token.

### Security and privacy requirements

- S1. THE Gateway SHALL NOT expose the Supabase service-role key to any client, and SHALL NOT include it in any response, log, or error detail.
- S2. THE Gateway SHALL NOT forward an `Authorization` header or any identity-bearing header to a downstream service without first validating it itself; each downstream service independently re-validates per `security.md` and is not required to trust gateway forwarding alone.
- S3. THE Gateway SHALL apply the existing redaction rules (`libs/backend/common/src/redaction.ts`) to every log line it produces, and SHALL extend the sensitive-key list if this spec introduces a new field whose name does not already match the existing pattern.
- S4. THE Gateway SHALL NOT bypass, shorten, or remove the `Cache-Control: no-store` header on any response that originates from a location-disclosure endpoint (ADR-0002).
- S5. THE Gateway SHALL rate-limit authentication endpoints more strictly than general API traffic to reduce brute-force risk.
- S6. THE Gateway's service-to-service signing keys SHALL be held outside source control and SHALL NOT appear in any committed file, consistent with `.env.example` holding placeholders only.

### Acceptance criteria

- A1. WHEN a request carries a valid, unexpired Supabase JWT signed with an allowed algorithm and a matching issuer and audience, THE Gateway SHALL authenticate the request and proceed to authorization.
- A2. WHEN a request carries an expired Supabase JWT, THE Gateway SHALL respond 401 with code `TOKEN_EXPIRED`.
- A3. WHEN a request carries a JWT with a wrong issuer, wrong audience, invalid signature, or disallowed algorithm, THE Gateway SHALL respond 401 with code `UNAUTHENTICATED`, without a response field distinguishing which check failed.
- A4. WHEN a request to a route with a declared policy carries no `Authorization` header, THE Gateway SHALL respond 401 with code `UNAUTHENTICATED`.
- A5. WHEN the JWKS signing keys are rotated and the Gateway's cache still holds only the old key, THE Gateway SHALL fetch the new key set on a `kid` miss and SHALL successfully verify a token signed with the new key without a restart.
- A6. WHEN an authenticated request's caller role does not satisfy a route's declared policy, THE Gateway SHALL respond 403 with code `FORBIDDEN`.
- A7. WHEN an authenticated request references an organization whose status is suspended, THE Gateway SHALL respond 403 with code `ORGANIZATION_SUSPENDED`.
- A8. WHEN a request carries an active-organization header whose value is not among the caller's own memberships, THE Gateway SHALL respond 403 with code `FORBIDDEN` and SHALL NOT forward the request downstream.
- A9. WHEN a route has no declared policy, THE Gateway SHALL NOT serve it as if it were authorized; it SHALL respond 404 or 403 per its configuration.
- A10. WHEN the same caller and route exceed the configured rate limit within the configured window, THE Gateway SHALL respond 429 with code `RATE_LIMITED` and a `Retry-After` header.
- A11. WHEN a request's `Origin` header is not in the configured CORS allowlist, THE Gateway SHALL NOT include that origin in its `Access-Control-Allow-Origin` response header.
- A12. WHEN every log line produced during a request that carries a token, password, address, phone number or email in any field is inspected, none of those values SHALL appear unredacted.
- A13. WHEN a request's `x-correlation-id` header is present and valid, THE Gateway SHALL echo the same value in its response header and SHALL forward the same value to the downstream service's request header.
- A14. WHEN a configured downstream service does not respond within its configured timeout, THE Gateway SHALL respond 504 with code `UPSTREAM_TIMEOUT`.
- A15. WHEN a configured downstream service refuses the connection or is unreachable, THE Gateway SHALL respond 503 with code `UPSTREAM_UNAVAILABLE`.
- A16. WHEN a service-to-service call presents a service token whose audience does not match the receiving service, THE Gateway's verifier SHALL reject it, and the receiving middleware SHALL respond 403.
- A17. WHEN a service-to-service call presents a service token missing a required scope, THE Gateway's verifier SHALL reject it, and the receiving middleware SHALL respond 403.
- A18. WHEN a service-to-service call presents an expired service token, THE Gateway's verifier SHALL reject it, and the receiving middleware SHALL respond 401.
- A19. WHEN any request path contains `/internal` in any case or percent-encoded form, THE Gateway SHALL respond 404 regardless of downstream route configuration.
- A20. WHEN a response the Gateway forwards carries `Cache-Control: no-store`, THE Gateway SHALL preserve that header unchanged on the response it returns to the client.
- A21. WHEN the Organization Service snapshot reports an inactive account for an otherwise valid token, THE Gateway SHALL respond 403 with code `FORBIDDEN` and SHALL NOT forward the request.
- A22. WHEN a request carries a validly signed token whose `role` claim is not `authenticated` or whose `sub` claim is missing, THE Gateway SHALL respond 401 with code `UNAUTHENTICATED`.
- A23. WHEN a request carries an `Idempotency-Key` and an `Accept-Language` value, THE Gateway SHALL forward both to the downstream service byte-for-byte unchanged.
- A24. WHEN `POST /api/v1/auth/refresh` is called with `X-Client-Platform: electron` and the refresh credential arrives only in the cookie, THE Gateway SHALL NOT return a refresh credential in the response body.
- A25. WHEN `POST /api/v1/auth/refresh` is called in `cookie` mode with a missing or non-allowlisted `Origin`, THE Gateway SHALL respond 403 with code `FORBIDDEN` and SHALL NOT call Supabase Auth.
- A26. WHEN a preflight request comes from an allowlisted origin, THE Gateway SHALL answer with the allowed and exposed headers listed in R38, and a cross-origin client SHALL be able to read `x-correlation-id` and `Retry-After` from the response.
- A27. WHEN Supabase Auth rejects a sign-in or refresh, THE Gateway SHALL respond 401 with code `UNAUTHENTICATED` and a body that does not echo the submitted credential.
- A28. WHEN Redis is unavailable and the sensitive-class limit is exceeded, THE Gateway SHALL respond 429 with code `RATE_LIMITED` using the in-memory fallback limiter.
- A29. WHEN a response from `/api/v1/auth/*` or `/api/v1/me` is returned, THE Gateway SHALL include `Cache-Control: no-store`.
- A30. WHEN a downstream service mounts the `libs/backend/common` user-token middleware and receives a request directly (not through the Gateway) with an invalid token, THE service SHALL respond 401 with code `UNAUTHENTICATED`.

### Error and failure scenarios

| Scenario | Stable code | HTTP status |
|---|---|---|
| Missing `Authorization` header on a protected route | `UNAUTHENTICATED` | 401 |
| Malformed, badly signed, wrong-issuer, wrong-audience or disallowed-algorithm token | `UNAUTHENTICATED` | 401 |
| Expired access token | `TOKEN_EXPIRED` | 401 |
| JWKS endpoint unreachable and no usable cached key | `AUTH_PROVIDER_UNAVAILABLE` | 503 |
| Role/permission check fails | `FORBIDDEN` | 403 |
| Organization referenced by the request is suspended | `ORGANIZATION_SUSPENDED` | 403 |
| Active-organization header does not match caller's memberships | `FORBIDDEN` | 403 |
| Route has no declared policy | `NOT_FOUND` or `FORBIDDEN` (per configuration) | 404 or 403 |
| Rate limit exceeded | `RATE_LIMITED` | 429 |
| Request body exceeds size limit | `PAYLOAD_TOO_LARGE` | 413 |
| Downstream service unreachable | `UPSTREAM_UNAVAILABLE` | 503 |
| Downstream service timeout | `UPSTREAM_TIMEOUT` | 504 |
| Downstream service returns its own error envelope | Forwarded as-is (status and code preserved) | per downstream |
| Service token wrong audience or missing scope | `FORBIDDEN` | 403 |
| Service token expired or malformed | `UNAUTHENTICATED` | 401 |
| Organization Service consumer call fails (membership lookup) | `UPSTREAM_UNAVAILABLE` (fail closed, no request proceeds on stale or absent membership data) | 503 |
| Request path targets `/internal/v1` from outside the private network | `NOT_FOUND` | 404 |
| Invalid request body on a gateway-owned endpoint | `VALIDATION_FAILED` | 400 |
| Account reported inactive by the Organization Service | `FORBIDDEN` | 403 |
| Token has a missing `sub` or a `role` other than `authenticated` | `UNAUTHENTICATED` | 401 |
| Cookie-mode auth call with a missing or non-allowlisted `Origin` | `FORBIDDEN` | 403 |
| Supabase Auth rejects sign-in or refresh credentials | `UNAUTHENTICATED` | 401 |
| Supabase Auth unreachable during sign-in, refresh or logout | `AUTH_PROVIDER_UNAVAILABLE` | 503 |

### Dependencies

- `.kiro/specs/pl-000-foundation` artifacts: `libs/backend/common` (config, logger, correlation, errors, health, metrics, shutdown, `ServiceIdentityVerifier` interface), `libs/contracts` (error/event envelope schemas), the existing `apps/api-gateway` skeleton, Docker Compose Redis service.
- `docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md`: the frontend-facing contract this spec implements the backend side of, including its open decisions (OD-1 through OD-5), which must be resolved before the corresponding tasks (session model, header naming) are finalized in code.
- Supabase Auth project (existence, JWKS endpoint availability). Does not depend on the Postgres-hosting validation in ADR-0001 task 18.
- Organization Service (PL-003): not yet built. PL-002 depends on a consumer interface and contract stub it defines itself, not on PL-003's real implementation.
- Redis (already provisioned in `docker-compose.yml`) for rate limiting.
- ADR-0002 (address disclosure) and ADR-0003 (cross-service interaction, internal auth): both Proposed, not Accepted; PL-002 implements the current proposed direction and flags that this spec cannot make either ADR Accepted.
- ADR-0008 (frontend session model, Proposed): PL-002 builds the auth endpoints and the two credential delivery modes against it. ADR-0010 (Proposed) supplies the Electron and Capacitor origins for the CORS allowlist.
- Web topology: the cookie mode needs the web app and the Gateway on the same registrable domain (PL-001 OD-F10). Dev uses `localhost` ports, which are same-site.

### Assumptions

- Supabase Auth uses JWKS-based asymmetric signing (the current default for new projects per Supabase's documentation) and exposes a reachable `/auth/v1/.well-known/jwks.json` endpoint; if the actual project instead uses the legacy shared-secret (HS256) signing system, the `AuthProvider` port's implementation swaps verification strategy without changing the port's interface or any caller code.
- The seven platform roles and their names are fixed as defined in `business-rules.md` and do not change during PL-002.
- PL-003 does not exist during PL-002 implementation; its internal API shape is PL-002's own best-effort contract stub, subject to revision when PL-003 is actually specified.
- The gateway's rate-limit, CORS allowlist and JWKS cache-duration *values* (not mechanisms) are task-level configuration decisions, not fixed by this requirements document, consistent with `business-rules.md`'s "do not invent values" guidance for items reserved to later specs.
- D9 (consolidated audit read-model host) remains unresolved; PL-002 emits `AuditEventRecorded` events as its audit mechanism and does not itself persist an audit table, since it owns no schema.

### Open decisions for Product Owner

- OD-1 (carried from the integration contract): session/storage model — gateway-mediated BFF session vs. Supabase-in-frontend-adapter with platform-appropriate refresh storage vs. a hybrid (recommended: hybrid, web uses a narrow cookie, mobile/desktop use native secure storage). Affects whether PL-002 must build session-cookie issuance and a server-side session store.
- OD-2 (carried): exact header name for active-organization context (recommended: `X-Active-Organization-Id`).
- OD-3 (carried): whether `/api/v1/auth/session` and `/api/v1/auth/refresh` are real gateway-proxied endpoints (recommended: yes, proxy them, to keep "gateway is the only backend entry point" with no exception).
- OD-4 (carried): JWT clock-skew tolerance value (recommended: a small configurable default, exact seconds decided at task level).
- OD-5 (carried): membership/role cache TTL and fail-closed behavior at the gateway (recommended: short TTL, fail closed on cache-miss-and-dependency-down).
- OD-6 (new): rate-limit thresholds per route class (general vs. sensitive). No values are set in this document; recommend starting conservative and adjusting from real traffic, decided at task level, not architecture level.
- OD-7 (new): whether the real service-token signing key is a single shared keypair per environment or one keypair per service. Recommend one keypair per service (smaller blast radius if one service's key leaks), verified against each service's own public key list (`SERVICE_IDENTITY_PUBLIC_KEYS`, already an env placeholder from PL-000).
- OD-8 (new): whether gateway-side audit events (R28) are held in a short-lived local buffer and republished on `AuditEventRecorded` only, or whether the gateway also needs a minimal durable outbox of its own despite owning no schema otherwise. Recommend: no local persistence, best-effort emit with at-least-once delivery semantics reused from the existing outbox/messaging pattern in `libs/backend/common`, accepting that D9 must still resolve where these events end up.

- OD-9 (new): the shape of the Organization Service snapshot for two cases the integration contract does not yet cover: how a `PLATFORM_ADMIN` appears in `/api/v1/me` (a membership has an organization type, a platform admin has none), and which service owns the account-active flag behind R31. Recommend: PL-003 decides; until then the stub returns an `accountStatus` field and treats `PLATFORM_ADMIN` as a membership-less platform role carried in a separate `platformRoles` array.
- OD-10 (new): whether to add a `permissions` array to `/api/v1/me`. Recommend not in Phase 1: no permission catalog exists, route policies use roles only, and inventing permission names would break the rule against invented values. Revisit when a spec needs a permission narrower than a role.

Reserved for later specs (no values set here): exact rate-limit numbers, JWKS cache TTL, clock-skew seconds, organization-context cache TTL, OTP values (PL-008), signed-URL expiry (owning spec).


---

# Amendment A1

Status: Proposed, waiting for Product Owner approval. Amendment A1 is additive. Nothing above this heading is deleted or reworded, and every approved requirement (R1 to R41, N1 to N6, S1 to S6, acceptance criteria A1 to A30 and open decisions OD-1 to OD-10) keeps its meaning. "Amendment A1" names this document revision. It is not the acceptance criterion A1 above.

Where an addition touches an approved requirement, the addition says so and the approved text stays authoritative until the Product Owner decides. New identifiers continue the existing series: R42 onward, acceptance criteria A31 onward, open decisions OD-11 onward, conflicts C-01 onward, registry rows RT-nn, scope catalog rows SC-nn and gateway change requests GCR-nn.

Inputs reviewed: the Product Owner brief for PL-002 (scope list and role list as supplied with the review request), and `.kiro/specs/pl-003-organization-membership-verification` through `.kiro/specs/pl-011-admin-audit-incidents` (requirements, design and tasks of each). PL-013 and PL-014 also exist in `.kiro/specs` and are outside this review.

## A1.1 Glossary additions

- **Route registry**: The single data table inside the Gateway that lists every routed public path pattern with its owning service, access mode, active-organization mode, rate class, body-limit class and timeout class. Section A1.4 is its normative content.
- **Access mode**: One of `PUBLIC` (no authentication required), `ANY_AUTHENTICATED` (valid identity and active account, zero memberships allowed), `ROLES` (a listed set of platform roles) or `PLATFORM_ADMIN` (the caller holds the platform role).
- **Rate class**: A named rate-limit configuration. `general` and `sensitive` exist today. Further classes need OD-12.
- **Body-limit class**: A named maximum request body size. `default` is the limit of R24. Override classes exist only for the upload routes listed in A1.4.
- **Timeout class**: A named downstream timeout. `default` is `UPSTREAM_TIMEOUT_MS`.
- **Gateway change request (GCR)**: A request raised by PL-003 to PL-011 for a Gateway route entry, rate class, body limit, scope or error code. A1.4 consolidates all of them.
- **Platform roles (claim set)**: The `platformRoles` array of the Membership snapshot. It carries `PLATFORM_ADMIN` for a user who holds no membership.
- **Coarse policy**: A Gateway policy that names roles at path-prefix level only. The Gateway never narrows a prefix by resource, ownership, status or business rule.

## A1.2 Coverage of the Product Owner brief

Status values: **Covered** means existing IDs fully address the item. **Partial** means existing IDs address it and A1 adds missing detail. **Added** means the item had no requirement.

| # | Brief item | Existing IDs | Status | A1 additions |
|---|---|---|---|---|
| 1 | Express gateway | Introduction, Scope, R1, N4, Dependencies (existing `apps/api-gateway`) | Covered | none |
| 2 | Versioning | R1 (all routes under `/api/v1`), integration contract section 9 | Partial | R42 (only `/api/v1` is routed, other versions are unrouted) |
| 3 | Routing | R1, R2, R14, R18, R25, R26, A19 | Partial | R43 (path normalization), R44 (single registry), R45 (precedence and method), R51 (streamed bodies), R52 (timeout classes), R53 (no retry), R65 (registry consistency check). Prefixes `/api/v1/audit` and `/api/v1/admin` are added in A1.4 |
| 4 | Supabase Auth integration | R35 to R39, R41, S1, S5, OD-1, OD-3 | Covered | none |
| 5 | JWT cryptographic verification | R4, R5, R9, R32, N1, A1, A3, A22 | Partial | R61 (`nbf`, HTTPS-only JWKS URL outside local development) |
| 6 | JWKS and key rotation | R5, R6, R7, R27, A5, failure table (`AUTH_PROVIDER_UNAVAILABLE`) | Partial | R61 (refresh cooldown, single-flight refresh, fetch timeout). R6 alone lets a token stream with random `kid` values force one JWKS fetch per token |
| 7 | Token expiry | R8, A2, OD-4, Risks (no revocation before expiry) | Covered | none |
| 8 | Authentication middleware | R4 to R10, R32, R33, design AuthN middleware | Covered | none |
| 9 | Authorization middleware | R14 to R17, R31, design AuthZ steps | Partial | R46 (access modes), R47 (`platformRoles`), R48 (suspended-organization mode, optional), R67 (cache bypass, optional) |
| 10 | Role and permission access | R15, R16, OD-10 | Partial | R46. Permissions stay empty in Phase 1 per OD-10: `RequestContext.permissions` is always `[]` and `/api/v1/me` does not expose it |
| 11 | Organization context | R11, R12, R13, R17, R31, N6, OD-2, OD-5, OD-9 | Partial | R47 (closes OD-9 on the PL-003 A-04 default, pending PL-003 OD-07), R68 (forwarded header rule) |
| 12 | Service-to-service authentication | R19, R20, S6, OD-7, A16 to A18 | Partial | R56 (wire format and `kid` rotation), R57 (Gateway's single outbound scope), R58 (scope and audience catalog) |
| 13 | CORS | R23, R38, A11, A26 | Covered | none |
| 14 | Rate limiting | R21, R22, R40, S5, OD-6, A10, A28 | Partial | R49 (class per registry entry), R50 (client address derivation), A1.4 sensitive assignments |
| 15 | Request validation | R3, R24, A24 (own endpoints and size limit) | Partial | R43 (path validity), R51 (per-route body classes). The Gateway does not validate downstream bodies by design |
| 16 | Error normalization | Scope (central error handling), failure table, R9, R22, R25, R26, R41 | Partial | R54 (response header handling), R55 (invalid upstream responses, proposal). The scope text names 502 but the failure table has no 502 row |
| 17 | Structured logging | N3, S3, A12, Scope (log fields for authN/authZ) | Partial | R63 (authorization decision fields, route template instead of raw URL) |
| 18 | Correlation IDs | R34, A13, N3 | Covered | R59 requires the same ID on audit events the Gateway publishes |
| 19 | Health and readiness | R27, Scope (observability) | Partial | R64 (Organization Service and RabbitMQ dependencies, no domain-service probes) |
| 20 | Internal routing | R2, R20, A19 | Partial | R57 (one allowed outbound internal call). R20 cannot be tested at the Gateway as worded, see C-20 |
| 21 | Secret management | S1, S6, N5, Assumptions (`.env.example` placeholders) | Partial | R62 (startup validation, no value logging, rotation overlap) |
| 22 | Security testing | Testing Strategy, Properties 1 to 21, `testing.md` reference | Partial | R66 (mandatory negative tests), R65 (registry contract test) |
| 23 | Roles: seven platform roles | Glossary, R15 | Covered | none |
| 24 | Gateway owns no membership records or domain resource authorization | Introduction, Scope, R15, R31, N6, design Data Models | Partial | R60 (explicit prohibition), A1.7 (boundary confirmation) |

## A1.3 Additional requirements

Each requirement uses one EARS pattern. Requirements marked (proposal) wait for the named open decision and do not change approved behavior until it is decided.

### Versioning, path handling and routing

- R42. THE Gateway SHALL route application requests only under the base path `/api/v1` and SHALL respond with 404 and the stable code `NOT_FOUND` to any other `/api/` version prefix.
- R43. WHEN a request path contains a dot segment, a duplicate slash, a NUL byte, an encoded slash or backslash, or an invalid percent-encoding, THE Gateway SHALL reject the request with 400 and the stable code `BAD_REQUEST` before route lookup, and SHALL use one normalized path string for route lookup, policy evaluation and the downstream request.
- R44. THE Gateway SHALL derive routing, access mode, active-organization mode, rate class, body-limit class and timeout class for every proxied route from one route registry whose content equals section A1.4.
- R45. WHEN more than one registry entry matches a request, THE Gateway SHALL apply the entry that matches with the most literal path segments first (a literal segment ranks above a `{parameter}` segment), so that `GET /api/v1/reservations/{id}/pickup-details` is evaluated before the `/api/v1/reservations` prefix entry, and SHALL treat an HTTP method not declared on the matching entry as unrouted with 404 and the stable code `NOT_FOUND`.
- R46. THE Gateway SHALL evaluate each registry entry under exactly one access mode of `PUBLIC`, `ANY_AUTHENTICATED`, `ROLES` or `PLATFORM_ADMIN`, and SHALL treat an entry with no declared access mode as unreachable (R14 default-deny).
- R47. WHEN the Organization Service snapshot contains `platformRoles`, THE Gateway SHALL evaluate `PLATFORM_ADMIN` access from that array and SHALL return `platformRoles` in the `GET /api/v1/me` response; this closes OD-9 on the PL-003 A-04 default once the Product Owner confirms PL-003 OD-07.
- R48. WHERE a registry entry declares the suspended-organization mode `BLOCK_UNSAFE_METHODS`, THE Gateway SHALL reject only requests with a method other than GET, HEAD and OPTIONS with `ORGANIZATION_SUSPENDED` and status 403 for a suspended active organization, and SHALL forward the safe-method requests to the owning service. An entry without the declaration keeps the R17 behavior (`BLOCK_ALL`). Changing any entry to `BLOCK_UNSAFE_METHODS` needs OD-11.
- R68. THE Gateway SHALL set `X-Active-Organization-Id` on a forwarded request to the validated active organization or SHALL omit it when no active organization resolved, and SHALL NOT derive an active organization for a caller who holds only `PLATFORM_ADMIN` through `platformRoles`.

### Traffic classes

- R49. THE Gateway SHALL assign every registry entry exactly one rate class and SHALL apply the thresholds configured for that class (values stay under OD-6).
- R50. THE Gateway SHALL derive the client address used as the rate-limit key of an unauthenticated request from the connection address and a configured trusted-proxy hop count (`TRUSTED_PROXY_HOPS`), and SHALL ignore every `X-Forwarded-For` entry that lies beyond the configured hop count.
- R51. THE Gateway SHALL enforce the body-limit class of the matching registry entry by counting streamed bytes, SHALL forward a request body to the downstream service as an unmodified stream without parsing or re-serializing it on registry routes, and SHALL read the limit of each override class from configuration, using the R24 limit while an override value is unset.
- R52. THE Gateway SHALL apply the timeout class of the matching registry entry to the downstream call and SHALL read each override class value from configuration, using `UPSTREAM_TIMEOUT_MS` while an override value is unset.
- R53. THE Gateway SHALL NOT retry a forwarded request automatically, because idempotency belongs to the owning service.
- R54. WHEN the Gateway returns a downstream response, THE Gateway SHALL pass through the status code, `Content-Type`, `Cache-Control`, `Retry-After` and `x-correlation-id` response headers unchanged, SHALL drop `Set-Cookie`, `Server`, `X-Powered-By` and hop-by-hop headers from the downstream response, and SHALL NOT alter the body of a downstream error that matches the error envelope.
- R55. (proposal, OD-13) IF a downstream response has a status of 400 or above and its body does not validate against the error envelope schema, THEN THE Gateway SHALL return 502 with the stable code `UPSTREAM_INVALID_RESPONSE` and a safe error envelope, and SHALL NOT log or forward the downstream body.
- R67. (proposal, OD-15) WHERE a registry entry belongs to a rate class marked `sensitive`, THE Gateway SHALL read the Membership snapshot from the Organization Service on that request instead of from the short-TTL cache.

### Service identity

- R56. THE Gateway and `libs/backend/common` SHALL define the service token in a language-neutral format published in `libs/contracts` (asymmetric signature algorithm from an allowlist, header `kid`, claims `caller`, `audience`, `scopes`, `expiresAt`), SHALL select the verification key by `kid` from `SERVICE_IDENTITY_PUBLIC_KEYS`, and SHALL accept two public keys for one service at the same time so that a key can rotate without downtime.
- R57. THE Gateway SHALL send service tokens only for `GET /internal/v1/users/{userId}/membership-snapshot` of `organization-service`, with audience `organization-service` and the single scope `organization:read-membership`.
- R58. THE `libs/contracts` library SHALL hold a catalog of service audiences and scopes equal to section A1.5, and THE Gateway test suite SHALL fail when a scope or audience used in code is absent from the catalog.

### Boundaries and observability

- R59. THE Gateway SHALL publish `AuditEventRecorded` to RabbitMQ on a best-effort basis through the `RABBITMQ_URL` connection, SHALL carry the request correlation ID in the `correlationId` message header and envelope field, SHALL validate the payload against `libs/contracts/events/AuditEventRecorded.v1.schema.json`, and SHALL NOT fail or delay the client response when publication fails.
- R60. THE Gateway SHALL NOT store membership, organization, donation, reservation, fulfillment, notification, impact or audit records, SHALL NOT decide resource ownership, eligibility or any business rule, and SHALL NOT expose a route that combines the responses of more than one downstream service.
- R61. THE Gateway SHALL refresh the JWKS cache at most once per configured minimum interval (`JWKS_REFRESH_MIN_INTERVAL_SECONDS`) regardless of how many tokens present an unknown `kid`, SHALL run concurrent refreshes as one fetch, SHALL apply a fetch timeout (`JWKS_FETCH_TIMEOUT_MS`), SHALL require an `https` JWKS URL outside local development, and SHALL reject a token whose `nbf` lies in the future beyond the clock-skew tolerance with `UNAUTHENTICATED`.
- R62. IF a required secret or signing key is missing or unparsable at startup, THEN THE Gateway SHALL refuse to start with a message that names the variable and contains no value, and THE Gateway SHALL NOT write any secret value to a log, response or metric.
- R63. THE Gateway SHALL record for each authorization decision the registry entry identifier, access mode, outcome and reason code, and SHALL record the route template and never the query string or expanded path parameters.
- R64. THE Gateway readiness check SHALL include `organization-service` reachability as critical (authentication context fails closed without it) and RabbitMQ reachability as non-critical, and SHALL NOT probe any other downstream domain service.
- R65. THE Gateway test suite SHALL fail when a registry entry has no matching path in the owning service's `openapi.yaml`, or when a public path in that file has no registry entry, for every owning service whose `openapi.yaml` exists.
- R66. THE Gateway test suite SHALL include the negative tests listed in the A1 acceptance criteria A40 to A43.

## A1.4 Downstream route and scope registry

This section is the single reference for every Gateway route policy, rate class, body limit, timeout, scope and service-identity addition raised by PL-003 to PL-011. A downstream spec that changes one of these items raises a change request against this section. No numeric value is set here (`business-rules.md`: do not invent values).

Policy granularity rule. The Gateway policy is coarse. It names the union of roles that any route under the prefix needs. It narrows below the prefix in only these cases: the route is `PLATFORM_ADMIN` only, the route needs `ANY_AUTHENTICATED`, the route belongs to another owning service (ADR-0002), or the route needs a different rate, body or timeout class. The owning service enforces everything else (membership, ownership, status, purpose).

Active-organization mode is `OPTIONAL` for every entry: the Gateway validates `X-Active-Organization-Id` when present (R13) and the owning service rejects a missing one where it needs it. No downstream spec asks the Gateway to require it.

### Public route registry

Role shorthand: `D*` = `DONOR_ADMIN`, `DONOR_STAFF`. `N*` = `NGO_ADMIN`, `NGO_STAFF`. `L*` = `DELIVERY_ADMIN`, `DELIVERY_OPERATOR`. `PA` = `PLATFORM_ADMIN`.

| ID | Method and path pattern | Owner | Access mode and roles | Rate class | Body class | Timeout class | Source |
|---|---|---|---|---|---|---|---|
| RT-01 | `POST /api/v1/auth/session`, `/refresh`, `/logout` | gateway | `PUBLIC` | `sensitive` | `default` | `default` | PL-002 R21, R39 |
| RT-02 | `GET /api/v1/me` | gateway | `ANY_AUTHENTICATED` | `general` | `default` | `default` | PL-002 R11 |
| RT-03 | `POST /api/v1/me/active-organization` | gateway | `ANY_AUTHENTICATED` | `sensitive` | `default` | `default` | PL-002 R12, R21 |
| RT-04 | `/api/v1/organizations/**` (all other paths) | organization-service | `ANY_AUTHENTICATED` | `general` | `default` | `default` | PL-003 API-001 inventory |
| RT-05 | `POST /api/v1/organizations/invitations/accept` | organization-service | `ANY_AUTHENTICATED` | `sensitive` | `default` | `default` | PL-003 OD-18, SEC-011 (GCR-03) |
| RT-06 | `POST /api/v1/organizations/{id}/invitations` | organization-service | `ANY_AUTHENTICATED` | `sensitive` (candidate) | `default` | `default` | PL-003 SEC-011, not in OD-18 (C-16) |
| RT-07 | `POST .../verification-cases/{caseId}/documents` (path as written in PL-003 inventory) | organization-service | `ANY_AUTHENTICATED` | `sensitive` (candidate) | `upload-document` | `upload` | PL-003 OD-18, SEC-011 (GCR-02, GCR-03) |
| RT-08 | `GET .../documents/{documentId}/access` (path as written in PL-003 inventory) | organization-service | `ANY_AUTHENTICATED` | `sensitive` | `default` | `default` | PL-003 OD-18 (GCR-03) |
| RT-09 | `GET /api/v1/organizations/{id}/contacts`, `GET .../verification-cases/{caseId}/private-contacts` | organization-service | `ANY_AUTHENTICATED` | `sensitive` (candidate) | `default` | `default` | PL-003 SEC-011 (C-16) |
| RT-10 | `/api/v1/donations/**` (all other paths) | donation-service | `ROLES` D*, N*, PA | `general` | `default` | `default` | PL-004 inventory |
| RT-11 | `GET /api/v1/donations/reference-data` | donation-service | `ANY_AUTHENTICATED` | `general` | `default` | `default` | PL-004 inventory |
| RT-12 | `POST /api/v1/donations/{id}/images` | donation-service | `ROLES` D*, N*, PA | `sensitive` | `upload-image` | `upload` | PL-004 SEC-010, OD-16 (GCR-05) |
| RT-13 | `POST /api/v1/donations/{id}/publish` | donation-service | `ROLES` D*, N*, PA | `sensitive` | `default` | `default` | PL-004 SEC-010 (GCR-05) |
| RT-14 | `GET`, `PUT /api/v1/donations/{id}/pickup-location` | donation-service | `ROLES` D*, N*, PA | `sensitive` | `default` | `default` | PL-004 SEC-010 (GCR-05). Response is `no-store` |
| RT-15 | `GET /api/v1/donations/{id}/images/{imageId}/access` | donation-service | `ROLES` D*, N*, PA | `sensitive` (candidate) | `default` | `default` | PL-004 inventory, signed URL, not in SEC-010 (C-16) |
| RT-16 | `GET /api/v1/marketplace/**`, `GET /api/v1/matches/for-ngo` | matching-service | `ROLES` N* | `general` (pending PL-006 OD-14) | `default` | `default` | PL-006 inventory |
| RT-17 | `GET /api/v1/matches/for-donation/{donationId}` | matching-service | `ROLES` D*, PA | `general` | `default` | `default` | PL-006 inventory |
| RT-18 | `/api/v1/match-policies/**` | matching-service | `PLATFORM_ADMIN` until PL-006 OD-13 allows other roles to read | `general` | `default` | `default` | PL-006 inventory (GCR-08) |
| RT-19 | `/api/v1/reservations/**` (all other paths) | reservation-service | `ROLES` D*, N*, PA | `general` | `default` | `default` | PL-007 inventory |
| RT-20 | `POST /api/v1/reservations`, `POST /api/v1/reservations/{id}/accept`, `POST /api/v1/reservations/{id}/cancel`, `POST /api/v1/reservations/{id}/no-show/appeal` | reservation-service | `ROLES` D*, N*, PA | `sensitive` | `default` | `default` | PL-007 SEC-009, OD-07 (GCR-09) |
| RT-21 | `GET /api/v1/reservations/{id}/pickup-details` (evaluated before RT-19) | **fulfillment-service** | `ROLES` D*, N*, L*, PA (coarse union; the Collector check is the service's) | `sensitive` | `default` | `default` | PL-002 R1, R21; PL-008 API-001, A-13 (GCR-10). Response is `no-store` |
| RT-22 | `/api/v1/fulfillments/**` (all other paths) | fulfillment-service | `ROLES` D*, N*, L*, PA | `general` | `default` | `default` | PL-008 inventory |
| RT-23 | `POST /api/v1/fulfillments/{id}/otp` | fulfillment-service | `ROLES` D*, N*, L*, PA | `sensitive` | `default` | `default` | PL-008 FR-102, SEC-008 (GCR-10) |
| RT-24 | `POST /api/v1/fulfillments/{id}/evidence` | fulfillment-service | `ROLES` D*, N*, L*, PA | `sensitive` | `upload-evidence` | `upload` | PL-008 SEC-008 and evidence design. PL-008 raises no body-limit request (C-04, GCR-10) |
| RT-25 | `/api/v1/delivery-tasks/**` (all other paths) | fulfillment-service | `ROLES` L*, PA | `general` | `default` | `default` | PL-008 inventory |
| RT-26 | `GET /api/v1/delivery-tasks/{id}/route-details` | fulfillment-service | `ROLES` L*, PA | `sensitive` | `default` | `default` | PL-002 R21; PL-008 FR-102. Response is `no-store` |
| RT-27 | `/api/v1/notifications/**`, `/api/v1/activity/**`, `/api/v1/preferences/**` (all other paths) | notification-service | `ANY_AUTHENTICATED` | `general` | `default` | `default` | PL-009 inventory (GCR-11) |
| RT-28 | `PUT /api/v1/preferences/**`, `POST /api/v1/notifications/read-all` | notification-service | `ANY_AUTHENTICATED` | `sensitive` | `default` | `default` | PL-009 SEC-008 "where applicable" (GCR-11, C-16) |
| RT-29 | `/api/v1/impact/**`, `/api/v1/dashboards/**` (all other paths) | impact-service | `ROLES` D*, N*, L*, PA | `general` | `default` | `default` | PL-010 inventory (derived, PL-010 raises no request) |
| RT-30 | `GET /api/v1/impact/exceptions`, `GET /api/v1/impact/audit-events`, `GET /api/v1/dashboards/platform` | impact-service | `PLATFORM_ADMIN` | `general` | `default` | `default` | PL-010 inventory. See C-05 for `impact/audit-events` |
| RT-31 | `/api/v1/audit/**` | impact-service | `PLATFORM_ADMIN` | `sensitive` | `default` | `default` | PL-011 CR-GW-1 (GCR-13) |
| RT-32 | `/api/v1/admin/**` | impact-service | `PLATFORM_ADMIN` | `general` | `default` | `default` | PL-011 CR-GW-1 (GCR-13) |
| RT-33 | `POST /api/v1/admin/read-models/backfill` | impact-service | `PLATFORM_ADMIN` | `sensitive` (candidate) | `default` | `default` | PL-011 SEC-005 (C-16) |
| RT-34 | `/api/v1/ai/**` | ai-intelligence-service | `ROLES` D*, PA | `sensitive` | `default` | `ai` | PL-002 R21; PL-005 API-001, tasks 14.3 (GCR-07) |

Rows marked "(candidate)" come from a downstream security requirement that does not appear in that spec's own change request. The Gateway keeps them as `general` until the owning spec confirms them.

### Class registry

| Kind | Class | Source | Value status |
|---|---|---|---|
| Rate | `general`, `sensitive` | PL-002 R21 | Thresholds under OD-6. Further classes need OD-12 |
| Body | `default` | PL-002 R24 | Under task 6.1 |
| Body | `upload-document` | PL-003 OD-18 | Value comes from PL-003 OD-01, unset |
| Body | `upload-image` | PL-004 OD-16 | Value comes from PL-004 OD-06, unset |
| Body | `upload-evidence` | PL-008 evidence policy | Value comes from the PL-008 evidence policy, unset |
| Timeout | `default` | PL-002 R25 | `UPSTREAM_TIMEOUT_MS` |
| Timeout | `ai` | PL-005 provider chain (timeout, retries, fallback providers) | Must be at least the PL-005 worst-case duration, unset (C-13) |
| Timeout | `upload` | PL-003, PL-004, PL-008 uploads | Unset |

### Gateway change requests collected from downstream specs

| ID | Raised by | Request | Disposition in A1 |
|---|---|---|---|
| GCR-01 | PL-003 OD-18, A-07 | Route nesting under `/api/v1/organizations` | Already satisfied by R1. No change |
| GCR-02 | PL-003 OD-18, task 14.4 | Body-size override for document upload | RT-07, class `upload-document`, R51 |
| GCR-03 | PL-003 OD-18, SEC-011 | `sensitive` entries for invitation acceptance and document access (OD-18) and for upload, invitation creation, contact and location reads (SEC-011) | RT-05, RT-07, RT-08 firm. RT-06, RT-09 candidates (C-16) |
| GCR-04 | PL-003 AC-037, task 14.4 | Role entries for the Organization routes | RT-04 to RT-09 |
| GCR-05 | PL-004 OD-16, task 16.4 | Image body override, `sensitive` for upload, private-location read and publication, forwarding of `X-Active-Organization-Id` | RT-12 to RT-15. Forwarding is already provided by R18 and R68. No change |
| GCR-06 | PL-004 task 16.4 | Role entries for the Donation routes | RT-10, RT-11 |
| GCR-07 | PL-005 task 14.3 | Six `/api/v1/ai/**` paths in the `sensitive` class | RT-34 covers the prefix. R21 already lists `/api/v1/ai` |
| GCR-08 | PL-006 OD-14, task 11.4 | Entries for `/marketplace`, `/matches`, `/match-policies`, class for marketplace search and for internal `eligibility/evaluate` | RT-16 to RT-18. The internal route cannot be rate-limited at the Gateway (C-07) |
| GCR-09 | PL-007 SEC-009, OD-07 | `sensitive` for reserve, accept, cancel, no-show appeal | RT-20. PL-007 has no change-request task (C-03) |
| GCR-10 | PL-008 FR-102, A-13, SEC-008, OD-12 | Exact-path disclosure routes before the prefix route, `sensitive` for OTP, disclosure and evidence upload | RT-21, RT-23, RT-24, RT-26, R45. PL-008 has no change-request task |
| GCR-11 | PL-009 OD-10, task 10.3 | Entries for `/notifications`, `/activity`, `/preferences`, `sensitive` for preference writes and mark-all-read | RT-27, RT-28 |
| GCR-12 | PL-010 | None raised. PL-010 has no change-request task | RT-29, RT-30 derived from its inventory |
| GCR-13 | PL-011 CR-GW-1, OD-11, task 11.3 | Entries for `/api/v1/audit` and `/api/v1/admin` (PLATFORM_ADMIN only), route to impact-service, `/api/v1/audit` in `sensitive` | RT-31 to RT-33. Both prefixes stay denied until the Product Owner approves D9 and OD-11 |

## A1.5 Service identity catalog

Audiences use the service directory names: `organization-service`, `donation-service`, `matching-service`, `reservation-service`, `fulfillment-service`, `notification-service`, `impact-service`, `ai-intelligence-service`. The Gateway's caller name is `api-gateway`. The Gateway never receives a service token (R20).

| ID | Scope | Audience (provider) | Callers (consumers) | Raised by | Status |
|---|---|---|---|---|---|
| SC-01 | `organization:read-membership` | organization-service | api-gateway, reservation-service, fulfillment-service, donation-service | PL-003, PL-004 SEC-006, PL-008 OD-16 | Consistent. PL-003's consumer column omits donation-service |
| SC-02 | `organization:read-snapshot` | organization-service | reservation-service, matching-service | PL-003, PL-007 OD-09 | Consistent |
| SC-03 | `location:read-private` | organization-service, donation-service | fulfillment-service | PL-003, PL-004 FR-093, PL-008 FR-094 | Blocked until ADR-0002 is Accepted |
| SC-04 | `donation:read-reservability` | donation-service | reservation-service | PL-004 FR-090 | PL-007 OD-09 names `donation:read-snapshot` for this call (C-08) |
| SC-05 | `donation:read-snapshot` | donation-service | reservation-service, matching-service, fulfillment-service, impact-service | PL-004 FR-091 | Consistent |
| SC-06 | `matching:evaluate` | matching-service | reservation-service | PL-006 inventory | PL-007 OD-09 names `matching:evaluate-eligibility` (C-08) |
| SC-07 | `matching:read-policy` | matching-service | reservation-service | PL-006 inventory | PL-007 OD-09 omits it (C-08) |
| SC-08 | `reservation:read-snapshot` | reservation-service | donation-service, matching-service, fulfillment-service | PL-007 inventory | Consistent |
| SC-09 | `fulfillment:read-snapshot` | fulfillment-service | reservation-service, impact-service | PL-008 inventory | Consistent |
| SC-10 | `audit:read-bulk` | every Node domain service that owns an audit table | impact-service | PL-011 CR-ALL-1 | PL-009 API-002 and PL-010 define no internal route (C-10) |

Every scope above is a proposal of its owning spec and needs the Product Owner acceptance that each owning spec already lists (PL-003 OD-17, PL-007 OD-10, PL-008 OD-14 and OD-16).

## A1.6 Header and error-code registry

Trusted-context headers the Gateway strips from the client and sets itself (R18, R68): `X-User-Id`, `X-Active-Organization-Id`, `X-User-Roles`. The Gateway forwards `Authorization` after validation, and every service re-validates it. A service never treats `X-User-Id` or `X-User-Roles` as proof (R60, `security.md`). Header names in PL-005 for a membership claim are not in this list (C-09).

Pass-through headers: `Idempotency-Key`, `Accept-Language`, `x-correlation-id` (R34). Response pass-through: A1 R54.

Stable codes the Gateway itself produces: `UNAUTHENTICATED`, `TOKEN_EXPIRED`, `FORBIDDEN`, `ORGANIZATION_SUSPENDED`, `NOT_FOUND`, `BAD_REQUEST`, `VALIDATION_FAILED`, `PAYLOAD_TOO_LARGE`, `RATE_LIMITED`, `UPSTREAM_UNAVAILABLE`, `UPSTREAM_TIMEOUT`, `AUTH_PROVIDER_UNAVAILABLE`, `INTERNAL_ERROR`, and (proposal, OD-13) `UPSTREAM_INVALID_RESPONSE`.

Stable codes the Gateway only passes through (owner in brackets): PL-003: `IDEMPOTENCY_KEY_REQUIRED`, `IDEMPOTENCY_KEY_REUSED`, `VERSION_CONFLICT`, `INVALID_STATE_TRANSITION`, `ROLE_INCOMPATIBLE_WITH_ORGANIZATION_TYPE`, `ORGANIZATION_TYPE_NOT_ALLOWED`, `LAST_ADMIN_PROTECTED`, `INVITATION_INVALID`, `MEMBERSHIP_ALREADY_EXISTS`, `DOCUMENT_REJECTED`, `VERIFICATION_REQUIREMENTS_NOT_MET`, `CONSENT_REQUIRED`, `POLICY_NOT_CONFIGURED`, `STORAGE_UNAVAILABLE`. PL-004: `ORGANIZATION_NOT_VERIFIED`, `EDIT_LOCKED_BY_RESERVATION`, `DONATION_NOT_EDITABLE`, `DONATION_INCOMPLETE`, `PUBLIC_LABEL_CONTAINS_PRIVATE_DATA`, `IMAGE_REJECTED`. PL-005: `IMAGE_REFERENCE_INVALID`, `AI_QUOTA_EXCEEDED` (429), `AI_PROVIDER_TIMEOUT` (503), `AI_PROVIDER_UNAVAILABLE` (503), `CONFIRMATION_ALREADY_RECORDED`. PL-006: `NGO_NOT_VERIFIED`, `POLICY_VERSION_NOT_FOUND`, `POLICY_VERSION_INCOMPLETE`, `PROJECTION_NOT_FOUND`. PL-007: `DONATION_ALREADY_RESERVED`, `DONATION_NOT_RESERVABLE`, `NOT_ELIGIBLE`. PL-008: `ASSIGNMENT_CONFLICT`, `DISCREPANCY_REASON_REQUIRED`, `OTP_INVALID`, `OTP_EXPIRED`, `OTP_ATTEMPTS_EXCEEDED` (429), `ACCESS_GRANT_INVALID`, `FULFILLMENT_ON_HOLD`, `PICKUP_NOT_AUTHORIZED`, `EVIDENCE_REJECTED`. PL-011: `SOURCE_NOT_AVAILABLE`. PL-009 and PL-010 define none. Services also produce `RATE_LIMITED`, `ORGANIZATION_SUSPENDED` and `UPSTREAM_UNAVAILABLE` with the same meaning as the Gateway. A client cannot tell which layer produced them, and the error envelope does not carry a source field. The Gateway forwards each of these with status and `Retry-After` unchanged (R54).

## A1.7 Confirmation that the Gateway stays free of domain logic

Verdict: confirmed, on these conditions, each of which is a requirement or a registry rule above.

| Gateway function | Domain logic? | Basis |
|---|---|---|
| JWT verification, JWKS cache | No | Identity only (R4 to R9, R61) |
| Membership snapshot read and short-TTL cache | No. The Gateway consumes the owner's data, it holds no record | Cache is transient and never authorizes a domain action (N6, R60, design Data Models) |
| Active-organization validation | No. Membership check against the caller's own memberships | R13. Resource ownership stays with the owning service |
| Role check at prefix level | No, under the coarse-policy rule | A1.4. The Gateway names roles per prefix. Matching eligibility, ownership, donor approval and status stay in services |
| Account and organization status gates (R31, R17) | Borderline, accepted | Reads a status fact the Organization Service owns and applies a fixed gate. C-02 shows the gate must stay minimal. R48 limits it by HTTP method only |
| `PLATFORM_ADMIN` only entries (RT-18, RT-30 to RT-33) | No | Role gate, not a business rule |
| Rate classes, body classes, timeout classes | No | Traffic control by route |
| Header propagation | No, provided services re-validate | `X-User-Roles` and `X-User-Id` are hints. R60, S2 |
| Audit event publication | No | Publishes a fact about the Gateway's own decision, no record kept (R59) |
| Fan-out or aggregation endpoints | Prohibited | R60. PL-011 A-02 rejects Gateway fan-out for the same reason |
| Disclosure routes | No | Routing, `sensitive` class and `no-store` preservation only (R21, R30, S4) |

Conditions the downstream specs must keep. G-1: no registry entry carries a rule that names a resource, status or business value. G-2: PL-005 stops treating a Gateway-forwarded claim as proof (C-09). G-3: PL-011 keeps D9 aggregation inside the Impact Service. G-4: any future request for "Gateway checks X" is a change request against this section and the Product Owner approves it first (`architecture.md` change control: widening a service's responsibility is a change).

## A1.8 Conflicts and open points found

Severity: High means a downstream flow breaks or a security rule is weakened if unresolved. Medium means a contract mismatch. Low means a documentation inconsistency.

| ID | Severity | Finding | Where | Proposed resolution |
|---|---|---|---|---|
| C-01 | High | The design's sample policy for `/api/v1/organizations` allows four admin roles only. PL-003 needs registration and invitation acceptance by a user with no membership, staff reads, and a public-profile read by any authenticated user. PL-002 had no access mode for "authenticated, any or no role". | PL-002 design (AuthZ sample), PL-003 inventory | R46 access modes, RT-04 as `ANY_AUTHENTICATED` |
| C-02 | High | R17, A7 and authz step 3 reject every request of a suspended organization. PL-003 FS-006 and PL-004 FS-005 reject only writes by members and leave reads (status, history, own notifications) to the service. A blanket block hides the suspension from the members it affects. | PL-002 R17, A7; PL-003 FS-006; PL-004 FS-005 | R48 optional `BLOCK_UNSAFE_METHODS`. Default unchanged. Product Owner decides OD-11 |
| C-03 | High | `sensitive` is one class with one undecided threshold (OD-6). R21 lists five items. PL-003, PL-004, PL-007, PL-008, PL-009 and PL-011 ask for about 20 more route entries. PL-006 and PL-007 assume the default applies with no override. A single threshold cannot fit OTP and disclosure routes and the reserve route at once. PL-007, PL-008 and PL-010 raise no change-request task. | PL-002 R21, OD-6; PL-003 to PL-011 | R49, registry A1.4, OD-12 |
| C-04 | High | R24 sets one body limit and task 6.1 uses Express's JSON size option. PL-003 documents, PL-004 images and PL-008 evidence are multipart streams. A JSON parser in the proxy path would reject or corrupt them. PL-008 raises no body-limit request. | PL-002 R24, task 6.1; PL-003 OD-18; PL-004 OD-16; PL-008 evidence design | R51, body classes, tasks 23.x |
| C-05 | Medium | R1 lists no `/api/v1/audit` or `/api/v1/admin` (PL-011 CR-GW-1). PL-010 serves `/api/v1/impact/audit-events` from the same service that PL-011 CR-IMP-1 says must not gain an audit route. | PL-002 R1; PL-010 API-002; PL-011 CR-GW-1, CR-IMP-1 | RT-30 to RT-33. PL-010 and PL-011 reconcile the audit surface. The Gateway treats both as `PLATFORM_ADMIN` only |
| C-06 | Medium | R1 names the ADR-0002 exception but defines no precedence rule. PL-008 A-13 needs the exact path to win over the `/reservations` prefix. | PL-002 R1, task 12.5; PL-008 A-13 | R45 |
| C-07 | Medium | PL-006 SEC-005 and OD-14 expect Gateway rate classes on `POST /internal/v1/eligibility/evaluate`. Internal calls never pass the Gateway (R2, R20). | PL-006 SEC-005, OD-14 | PL-006 limits the internal route itself. Gateway adds nothing |
| C-08 | Medium | Scope names differ. PL-007 OD-09 uses `matching:evaluate-eligibility` where PL-006 defines `matching:evaluate`. PL-007 names `donation:read-snapshot` for the reservability call where PL-004 requires `donation:read-reservability`. PL-007 omits `organization:read-membership` and `matching:read-policy`. PL-003's consumer list omits Donation. | PL-003, PL-004, PL-006, PL-007 | A1.5 catalog (R58). Owning specs adopt it |
| C-09 | High | PL-005 expects a "Gateway-forwarded trusted membership claim" in an unspecified header and accepts it after a format check. PL-005 also takes the organization from the request ("named Donor_Organization"). This conflicts with `security.md`, S2 and R18, and with PL-004 and PL-008, which re-check membership live. The Python service has no shared library and no service-token signer. | PL-005 design (AuthZ step 3), OD-06, OD-08 | PL-005 uses `X-Active-Organization-Id` and checks membership live through `organization:read-membership`. This needs a Python-side token signer, so R56 publishes a language-neutral token format. Product Owner decides OD-14 |
| C-10 | Medium | PL-011 CR-ALL-1 asks every Node service for `GET /internal/v1/audit-events`. PL-009 API-002 and PL-010 define no internal route. The Gateway owns no audit table and is excluded. | PL-009, PL-010, PL-011 | PL-009 and PL-010 add the route or PL-011 drops them from the scope. Report only |
| C-11 | Medium | PL-011 FR-053 lists the Gateway as an `AuditEventRecorded` producer. PL-002 has no RabbitMQ configuration or publisher (verified: gateway config holds `REDIS_URL` and no RabbitMQ variable), and `libs/contracts` has no `AuditEventRecorded` schema yet (PL-011 CR-CON-1). | PL-002 R28, task 16.1; PL-011 FR-053, CR-CON-1 | R59, tasks 25.x. Publisher task is blocked on CR-CON-1 |
| C-12 | Low | Scope text names "502/503/504" but the failure table has no 502 row and no code. A downstream that answers with a non-envelope body has no defined result. | PL-002 Scope, failure table | R55, OD-13 |
| C-13 | Medium | One `UPSTREAM_TIMEOUT_MS` applies to AI calls. PL-005 retries providers in a chain, so its worst-case duration can exceed it and the client then sees `UPSTREAM_TIMEOUT` instead of the stable `AI_PROVIDER_*` code and the manual fallback. | PL-002 R25; PL-005 FR-021 to FR-025 | R52, timeout class `ai`, value from PL-005 |
| C-14 | Medium | The Gateway caches the Membership snapshot for a short TTL (N6, OD-5). `testing.md` requires that a removed member and a reassigned operator lose access immediately, and PL-003 disables accounts. A coarse Gateway decision can be stale for up to the TTL. Services re-check live, so no domain action is unprotected. | PL-002 N6, OD-5; `testing.md` privacy tests | R67 (proposal), OD-15. TTL value stays a PO decision |
| C-15 | Low | PL-010 repeats "PL-008 not yet specced". PL-006, PL-007 and PL-010 refer to Donation as PL-005 and to Matching as PL-006. PL-004 is Donation and PL-008 exists. | PL-006, PL-007, PL-010, PL-011 | Documentation fix by each owning spec. No Gateway effect |
| C-16 | Medium | Each downstream spec lists a different set of sensitive routes inside itself. PL-003 OD-18 lists two and SEC-011 lists five areas. PL-004 SEC-010 lists three and its design adds image access. PL-011 CR-GW-1 lists `/audit` and SEC-005 adds backfill. PL-009 says "where applicable". | PL-003, PL-004, PL-009, PL-011 | Registry marks the unconfirmed ones "(candidate)". Owning specs confirm |
| C-17 | Low | PL-003's route inventory abbreviates some paths with an ellipsis (`.../documents/{documentId}/access`), so the exact template is unknown until its `openapi.yaml` exists. Fixed words directly after `/organizations/` (`invitations`, `verification-cases`, `accounts`) share a position with the `{id}` segment, so Gateway pattern matching must rank the fixed word above the parameter. | PL-003 inventory | R45 precedence. R65 checks the templates against PL-003's `openapi.yaml` once it exists |
| C-18 | Medium | PL-002's own design: `MembershipSnapshot` has no `platformRoles` and `/api/v1/me` has no field for it, although OD-9 recommended it and PL-003 A-04 and AC-024 return it. | PL-002 design, R11, OD-9; PL-003 A-04 | R47 |
| C-19 | Low | The design sets the active organization implicitly when the caller has exactly one membership. A user who registers a second organization through `POST /api/v1/organizations` then sends the first one in `X-Active-Organization-Id`. | PL-002 design (active-organization resolution); PL-003 `POST /api/v1/organizations` | PL-003 ignores the header on registration. Noted in RT-04 owner scope, no Gateway change |
| C-20 | Low | R20 says the Gateway SHALL NOT route `/internal/v1` requests that originate outside the private network. The Gateway cannot observe network origin. The testable control is R2 (never route `/internal`) plus network isolation owned by deployment. | PL-002 R20 | Test R2 and A19 only. Network isolation is a deployment check |

## A1.9 Additional acceptance criteria

- A31. WHEN a request path begins with `/api/v2/`, THE Gateway SHALL respond 404 with code `NOT_FOUND`.
- A32. WHEN a request path contains `/../`, `//`, `%2e%2e`, `%2f`, `%5c` or a NUL byte, THE Gateway SHALL respond 400 with code `BAD_REQUEST`, except that a path containing `/internal` in any form responds 404 per R2.
- A33. WHEN a request for `GET /api/v1/reservations/{id}/pickup-details` is routed, THE Gateway SHALL send it to `fulfillment-service`, and WHEN a request for `GET /api/v1/reservations/{id}` is routed, THE Gateway SHALL send it to `reservation-service`.
- A34. WHEN a caller who holds no membership and a valid account calls `POST /api/v1/organizations`, THE Gateway SHALL forward the request.
- A35. WHEN a caller holding only `platformRoles` containing `PLATFORM_ADMIN` calls `GET /api/v1/audit/events`, THE Gateway SHALL forward the request, and WHEN a caller holding `NGO_ADMIN` calls it, THE Gateway SHALL respond 403 with code `FORBIDDEN`.
- A36. WHERE an entry declares `BLOCK_UNSAFE_METHODS` and the active organization is suspended, WHEN the caller sends `GET`, THE Gateway SHALL forward it, and WHEN the caller sends `POST`, THE Gateway SHALL respond 403 with code `ORGANIZATION_SUSPENDED`.
- A37. WHEN a request to a body class with an override carries a multipart body of one byte more than the configured limit, THE Gateway SHALL respond 413 with code `PAYLOAD_TOO_LARGE` and WHEN the same body is sent to a route of class `default`, THE Gateway SHALL apply the R24 limit.
- A38. WHEN a downstream service responds 429 with `Retry-After`, THE Gateway SHALL return the same status, code and `Retry-After` value.
- A39. WHEN a downstream service fails on the first attempt, THE Gateway SHALL make no second downstream attempt.
- A40. WHEN a token signed with an HMAC algorithm using the public key text as secret, a token with `alg: none`, or a token carrying `jku`, `x5u` or `jwk` headers is presented, THE Gateway SHALL respond 401 with code `UNAUTHENTICATED` and SHALL make no key fetch from the header-supplied location.
- A41. WHEN more tokens with unknown `kid` values than the refresh limit allows arrive within the minimum refresh interval, THE Gateway SHALL perform at most one JWKS fetch in that interval.
- A42. WHEN a request supplies every trusted-context header name with arbitrary values on every registry route, THE forwarded request SHALL carry only the Gateway's server-derived values.
- A43. WHEN a request carries a forged `X-Forwarded-For` list longer than the configured hop count, THE Gateway SHALL key the rate limit on the address at the configured hop position.
- A44. WHEN the `RABBITMQ_URL` broker is unreachable, THE Gateway SHALL still answer the client request, SHALL report RabbitMQ as degraded in `/ready`, and SHALL log the failed publication without the event payload.
- A45. WHEN a downstream service returns a 500 response with a non-JSON body, THE Gateway SHALL respond 502 with code `UPSTREAM_INVALID_RESPONSE` and SHALL not forward the body (proposal, OD-13).

Additional failure scenarios:

| Scenario | Stable code | HTTP status |
|---|---|---|
| Path contains a dot segment, duplicate slash, NUL, encoded slash or invalid encoding | `BAD_REQUEST` | 400 |
| Path under a version other than `/api/v1` | `NOT_FOUND` | 404 |
| Method not declared on the matching registry entry | `NOT_FOUND` | 404 |
| Downstream error response with a body that is not an error envelope (proposal, OD-13) | `UPSTREAM_INVALID_RESPONSE` | 502 |
| Required secret or key missing at startup | none, process exits | not applicable |
| RabbitMQ unavailable at the Gateway | request unaffected, `/ready` degraded | not applicable |

## A1.10 Additional open decisions for the Product Owner

- OD-11. Suspended-organization behavior (C-02). Keep `BLOCK_ALL` for every route (current R17) or allow `BLOCK_UNSAFE_METHODS` on listed entries so suspended members still read status, history and notifications. Recommendation: `BLOCK_UNSAFE_METHODS` on the Organization, Notification, Impact and Reservation entries, `BLOCK_ALL` elsewhere. No entry changes until decided.
- OD-12. Rate-class model (C-03). Keep two classes, or add named classes (for example one for OTP and disclosure and one for high-volume writes). Thresholds stay OD-6. Recommendation: keep two classes in Phase 1 and decide the numbers from real traffic, with RT-06, RT-09, RT-15 and RT-33 confirmed or dropped by their owning specs first.
- OD-13. Accept the new Gateway-originated stable code `UPSTREAM_INVALID_RESPONSE` (502) and the error-envelope check of R55 (C-12).
- OD-14. Membership assurance for the AI Intelligence Service (C-09). Recommendation: live membership check through `organization:read-membership` with a Python-side service-token signer, and `X-Active-Organization-Id` as the organization source.
- OD-15. Membership snapshot cache bypass on `sensitive` routes (C-14), and the TTL value for all other routes (continues OD-5).
- OD-16. Acceptance of the service audience and scope catalog in A1.5, including the names to keep for C-08 (`matching:evaluate`, `donation:read-reservability`).

## A1.11 Change log

| Revision | Date | Change | Approved content altered |
|---|---|---|---|
| A1 | 2026-11-30 | Added sections A1.1 to A1.11: glossary additions, brief coverage table, requirements R42 to R68, route and scope registry, service identity catalog, header and error-code registry, domain-logic confirmation, conflicts C-01 to C-20, acceptance criteria A31 to A45, open decisions OD-11 to OD-16 | None. R1 to R41, N1 to N6, S1 to S6, A1 to A30, OD-1 to OD-10 and the text above this heading are unchanged |

Reserved for later specs (no values set here): all thresholds, limits and timeouts named in A1.4, `TRUSTED_PROXY_HOPS`, `JWKS_REFRESH_MIN_INTERVAL_SECONDS`, `JWKS_FETCH_TIMEOUT_MS`, the cache-bypass TTL of R67, and the service-identity key lifetime.
