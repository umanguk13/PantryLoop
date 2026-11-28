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
