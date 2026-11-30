# PL-001 / PL-002 Integration Contract

Status: Proposed (cross-reviewed, see section 19 for the changes applied by the review). This document is the shared contract between the Angular frontend (PL-001) and the API Gateway / Supabase Auth and Authorization Foundation (PL-002). It does not implement anything; PL-001 and PL-002 each implement their side against it. Items marked **Open decision** are listed with options and a recommendation in section 15; none are treated as approved.

See also: `docs/architecture/PL-001-PL-002-BASELINE-INSPECTION.md` (what exists today), ADR-0002 (address disclosure), ADR-0003 (cross-service interaction, internal auth), `.kiro/specs/pl-002-api-gateway-auth-authorization/` (the gateway spec this contract feeds).

## 0. Principles

1. **The gateway is the only backend entry point.** Angular, Capacitor and Electron never call a domain service directly, never call `/internal/v1` routes, and never call PostgreSQL or the Supabase Data API.
2. **The frontend talks to an authentication adapter, not to Supabase directly.** PL-001 libraries and feature code depend on an interface (`AuthPort`/`AuthAdapter`, exact name is a PL-001 implementation detail) that this contract defines by behavior, not by the Supabase SDK's shape. This keeps the UI code free of Supabase-specific types and lets the storage/transport strategy (section 13) change without touching feature code.
3. **Identity and authorization are separate.** Identity (who the caller is, proven by a verified token) is distinct from authorization (what that caller may do, decided from role, membership, organization status and resource ownership). Both are re-checked by the gateway and, independently, by each domain service — UI hiding is not authorization (`security.md`).
4. **Active organization context travels explicitly, never implicitly.** A user who belongs to more than one organization must have the gateway and every service re-derive "which organization is this request acting for" from a value the request carries, validated against the user's actual memberships — never trust a client-supplied organization ID on its own (`security.md`, `IDOR` prevention).

## 1. Authentication API contract (gateway-facing, `/api/v1`)

All paths below are served by the gateway and implemented by PL-002. None are proxied verbatim from Supabase; the gateway is the contract boundary so the frontend never depends on Supabase response shapes.

| Method | Path                             | Purpose                                                                                                                                                                                                                                                                                                                       | Auth required                                      |
| ------ | -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| POST   | `/api/v1/auth/session`           | Exchange credentials (`{ email, password }`) for a session. The Gateway calls Supabase Auth server-side (ADR-0008 default). Response shape and credential delivery are in section 13.1.                                                                                                                                       | No                                                 |
| POST   | `/api/v1/auth/refresh`           | Exchange a refresh credential for a new access token. The credential arrives in the cookie (web) or in the request body (Capacitor, Electron). See section 13.1.                                                                                                                                                              | No (refresh credential is the proof)               |
| POST   | `/api/v1/auth/logout`            | Invalidate the session at Supabase Auth and, in cookie mode, clear the refresh cookie. The client discards local credentials.                                                                                                                                                                                                 | Bearer token, or the refresh cookie in cookie mode |
| GET    | `/api/v1/me`                     | Return the canonical request context: identity (`userId`, `provider`), the caller's memberships (organization id, type, role, verification/suspension status), and the currently active organization (see section 8).                                                                                                         | Yes                                                |
| POST   | `/api/v1/me/active-organization` | Validate `{ organizationId }` against the caller's own memberships and return the `/me` shape with that organization active. The Gateway stores nothing. The client sends the chosen value in `X-Active-Organization-Id` on later requests. Any organization the caller is not a member of gets 403, never a silent fallback. | Yes                                                |

Error responses on every path above use the shared error envelope (`libs/contracts/schemas/error-envelope.schema.json`): `{ "error": { "code", "message", "correlationId", "details?" } }`. Stable codes used by this contract are listed in sections 6 and 7.

**Open decision OD-3 (default applied):** the Gateway proxies sign-in, refresh and logout, as proposed in ADR-0008. PL-001 and PL-002 both build against that default. The frontend holds no Supabase URL or key. Rejecting the default changes only PL-002 tasks 9.4 to 9.7 and the PL-001 Session_Strategy files.

## 2. Login and logout flow

```mermaid
sequenceDiagram
    participant UI as Angular UI
    participant Adapter as Auth Adapter (libs/frontend/core/auth)
    participant GW as API Gateway (PL-002)
    participant SB as Supabase Auth
    participant ORG as Organization Service (PL-003)

    UI->>Adapter: login(email, password)
    Adapter->>SB: sign in (per session model, section 13)
    SB-->>Adapter: access token (JWT) + refresh credential
    Adapter->>Adapter: store access token in memory,<br/>refresh credential per platform (section 13)
    Adapter->>GW: GET /api/v1/me (Authorization: Bearer <access token>)
    GW->>GW: verify JWT via JWKS (issuer, audience, expiry, alg allowlist)
    GW->>ORG: internal snapshot: memberships for this userId
    ORG-->>GW: memberships, roles, org status
    GW-->>Adapter: 200 { userId, memberships[], activeOrganization }
    Adapter-->>UI: session ready, context cached
```

Logout:

```mermaid
sequenceDiagram
    participant UI as Angular UI
    participant Adapter as Auth Adapter
    participant GW as API Gateway
    participant SB as Supabase Auth

    UI->>Adapter: logout()
    Adapter->>GW: POST /api/v1/auth/logout (Bearer <access token>)
    GW->>SB: invalidate session/refresh token where the session model supports it
    GW-->>Adapter: 204
    Adapter->>Adapter: clear in-memory access token and<br/>platform refresh storage (section 13)
    Adapter-->>UI: logged out, redirect to login
```

## 3. Token acquisition and refresh

- Access tokens are short-lived Supabase JWTs. The adapter never persists the access token beyond memory (section 13); on app restart it is always reacquired via session restoration (section 4), never read from durable storage directly as a usable access token.
- Refresh happens proactively (before expiry, with a safety margin) and reactively (on a `401` with code `TOKEN_EXPIRED`, see section 6). The adapter serializes concurrent refreshes so parallel requests triggered by one expired token do not each start their own refresh ("single-flight" refresh).
- Supabase refresh tokens are rotating: each refresh both issues a new access token and replaces the refresh token. The adapter must persist the **new** refresh value after every refresh, atomically with respect to concurrent requests, or a crash between refresh and persist can orphan the session on some platforms. (Supabase: refresh tokens are single-use and are replaced on each refresh — [Supabase sessions guide](https://github.com/supabase/supabase/blob/master/apps/docs/content/guides/auth/sessions.mdx).)
- Clock skew: the gateway's JWT verification allows a small configurable skew tolerance (value is a PL-002 design/task decision, not fixed here) rather than rejecting tokens on marginal `exp`/`iat` differences between the Supabase Auth server and the gateway host.

## 4. Session restoration (app relaunch / page reload)

```mermaid
sequenceDiagram
    participant UI as Angular UI (shell init)
    participant Adapter as Auth Adapter
    participant Store as Platform refresh storage (section 13)
    participant SB as Supabase Auth
    participant GW as API Gateway

    UI->>Adapter: bootstrap()
    Adapter->>Store: read refresh credential
    alt credential present and not expired
        Adapter->>SB: refresh using stored credential
        SB-->>Adapter: new access token + new refresh credential
        Adapter->>Store: persist new refresh credential
        Adapter->>GW: GET /api/v1/me
        GW-->>Adapter: context
        Adapter-->>UI: authenticated, render app shell for the active role
    else credential missing, expired, or refresh rejected
        Adapter-->>UI: unauthenticated, render login
    end
```

The web PWA case additionally considers: a service worker must never intercept or cache `/api/v1/auth/*`, `/api/v1/me`, or any disclosure response (ADR-0002) — these are excluded from any cache strategy by URL pattern, consistent with `security.md`'s `no-store` requirement for disclosure endpoints. The Gateway also sends `Cache-Control: no-store` on every `/api/v1/auth/*` and `/api/v1/me*` response (PL-002 R41).

## 5. Authenticated request behavior

```mermaid
sequenceDiagram
    participant UI as Angular UI
    participant Client as API client (libs/frontend/core/api)
    participant GW as API Gateway
    participant SVC as Domain service

    UI->>Client: call (e.g. list donations)
    Client->>Client: attach Authorization: Bearer <access token>,<br/>X-Active-Organization-Id (if applicable, section 8),<br/>x-correlation-id (new UUID per request)
    Client->>GW: HTTP request
    GW->>GW: authN middleware (verify JWT)
    GW->>GW: authZ middleware (role/permission check for route policy)
    GW->>SVC: forward with trusted context headers<br/>(client-supplied identity headers stripped and replaced, section 10/12)
    SVC->>SVC: re-validate token and re-check authorization independently
    SVC-->>GW: response
    GW-->>Client: response (x-correlation-id echoed)
    Client-->>UI: result
```

The full header catalogue is in section 17. Every request the API client sends carries a client-generated `x-correlation-id` (format: the same pattern already enforced by `libs/backend/common/src/correlation.ts`, `^[A-Za-z0-9._-]{1,128}$`) so a single user action is traceable end to end, including into any downstream domain service and from there into RabbitMQ message headers (`coding-standards.md`).

## 6. Authentication error response (401)

| Scenario                                                                    | Stable code       | Client behavior                                                                                                                                         |
| --------------------------------------------------------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No `Authorization` header on a protected route                              | `UNAUTHENTICATED` | Redirect to login                                                                                                                                       |
| Malformed or unparseable token                                              | `UNAUTHENTICATED` | Redirect to login, clear local session                                                                                                                  |
| Token signature invalid, wrong issuer, wrong audience, disallowed algorithm | `UNAUTHENTICATED` | Redirect to login, clear local session (this is not a refresh case — a wrong-issuer/audience/alg token is never valid, no retry)                        |
| Token expired (`exp` in the past, beyond skew tolerance)                    | `TOKEN_EXPIRED`   | Adapter attempts exactly one single-flight refresh, replays the original request once, and only then falls back to login redirect if refresh also fails |
| Refresh credential invalid, expired, or already used (rotation reuse)       | `UNAUTHENTICATED` | Redirect to login, clear local session                                                                                                                  |

The distinction between `UNAUTHENTICATED` (generic) and `TOKEN_EXPIRED` (specifically retryable by refresh) is the one place this contract asks for a code more specific than the minimum, because the frontend's retry behavior genuinely differs between the two. All other 401 cases collapse to `UNAUTHENTICATED` so the response body never hints at _why_ a token was rejected (no distinguishing "wrong audience" from "bad signature" to the client), consistent with `security.md`'s stable, safe error envelope.

## 7. Authorization error response (403)

| Scenario                                                                                                                                                 | Stable code                                                                                  | Client behavior                                                                                                                                         |
| -------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Valid identity, but role/permission does not allow the route                                                                                             | `FORBIDDEN`                                                                                  | Show an in-app "not allowed" state; do not redirect to login (the user _is_ authenticated)                                                              |
| Valid identity, but organization is suspended                                                                                                            | `ORGANIZATION_SUSPENDED`                                                                     | Show a specific suspended-organization message; block the action                                                                                        |
| Valid identity, but the caller is not a member of the organization referenced by the request (active-organization mismatch, resource ownership mismatch) | `FORBIDDEN`                                                                                  | Same as generic forbidden; never reveal whether the resource exists for a different organization (avoid confirming existence to an unauthorized caller) |
| Resource-level authorization delegated to a domain service rejects the request                                                                           | `FORBIDDEN` (service's own stable sub-code may be included in `details`, never private data) | Same as generic forbidden                                                                                                                               |

`FORBIDDEN` responses never distinguish "the resource does not exist" from "you may not see it," to avoid confirming existence to an unauthorized caller. The one exception already decided in the codebase: `ORGANIZATION_SUSPENDED` is specific because the suspended state is already a disclosed, non-secret fact about the caller's own organization (`business-rules.md`: suspended organizations cannot create donations, reserve or fulfil new work).

## 8. User and organization context

- `GET /api/v1/me` is the single source of truth for "who am I and what can I act as." Response shape (illustrative, finalized in the PL-002 OpenAPI delta):
  ```json
  {
    "userId": "uuid",
    "provider": "supabase",
    "memberships": [
      {
        "organizationId": "uuid",
        "organizationType": "DONOR",
        "role": "DONOR_STAFF",
        "organizationStatus": "VERIFIED"
      }
    ],
    "activeOrganizationId": "uuid"
  }
  ```
  `activeOrganizationId` is `null` when no organization is resolved: the caller has no memberships, or has several and sent no valid `X-Active-Organization-Id`. With exactly one membership and no header, that membership is the active organization. The shape of `/me` for a `PLATFORM_ADMIN` (who has no organization type) and for a disabled account is open decision OD-9 (PL-002 requirements). `/me` carries no `permissions` array in Phase 1 (PL-002 OD-10).
- Identity (`userId`, token validity) is established once per request by the authN middleware. Authorization (role, permissions, active-organization validity) is derived afresh from the caller's current memberships on every request — never cached in a long-lived client-trusted token claim, because a membership or role change (admin edits a role, organization gets suspended) must take effect on the next request, not after the access token's natural expiry.
- **Active-organization selection**: for a user with more than one membership, the frontend sends which organization the current request acts for via a request header, `X-Active-Organization-Id` (exact header name is an open decision item, see section 15). The gateway (and independently every domain service) validates that this ID is one of the caller's own memberships from the authoritative membership data, not merely present in a locally cached list; an ID the caller is not a member of is rejected with `FORBIDDEN`, never silently substituted with a different organization.
- A client-supplied organization ID is **never** trusted alone for ownership checks (`security.md`). Resource ownership (e.g., "is this donation this donor's donation") is always re-derived from the authenticated context plus the domain service's own data, never from a client-supplied field on the request body.

## 9. API base URL and versioning

- All domain and auth traffic uses `/api/v1/...`. Internal traffic (`/internal/v1/...`) is never routed by the gateway and is unreachable from any client, confirmed by the existing `downstream-proxy.ts` path-blocking behavior (blocks `/internal` and its percent-encoded form).
- The frontend's API client is configured with a single base URL per environment (dev/staging/prod), set through Angular environment configuration (PL-001) and never hardcoded in feature libraries.
- Operational routes `/health`, `/ready`, `/metrics` are not versioned and are not part of the authenticated surface; the frontend does not call them.
- Version bumps to `/api/v2` (if ever needed) are out of scope for PL-001/PL-002; this contract assumes `v1` for the life of both specs.

## 10. Correlation IDs

- The frontend's API client generates one `x-correlation-id` per outbound request (not per user session, not per page) and sends it in the HTTP header, matching the gateway's own validation pattern.
- The gateway echoes the same ID back in its response header (already implemented in `correlationIdMiddleware()`) and propagates it to the downstream service's request header and, from there, into that service's logs and into any RabbitMQ message it emits (`coding-standards.md`).
- The frontend surfaces the correlation ID in error UI only in a developer/support context (e.g., "copy error reference"), never logs it to third-party analytics tied to personal data, and never includes it in a URL query string for disclosure-sensitive routes.

## 11. Frontend API client responsibilities (PL-001)

The Angular API client (in `libs/frontend/core/api`, created in PL-001):

1. Attaches `Authorization: Bearer <access token>` from the auth adapter's current in-memory token, never reading it from a template or component directly.
2. Attaches `X-Active-Organization-Id` when a membership context is active (section 8).
3. Generates and attaches `x-correlation-id` per request.
4. Implements single-flight refresh-and-retry on `TOKEN_EXPIRED` (section 6), with a bounded retry count of exactly one replay per request to avoid infinite loops if refresh itself is rejected.
5. Maps `UNAUTHENTICATED` to a global "session ended" event the app shell subscribes to (redirect to login), and maps `FORBIDDEN`/`ORGANIZATION_SUSPENDED` to in-place UI states, never a global redirect.
6. Never retries non-idempotent requests (POST/PATCH/DELETE) automatically except for the single auth-refresh-and-replay case in point 4, and even then only if the request carries an idempotency key where the domain requires one (`coding-standards.md`: retry-prone writes are idempotent through idempotency keys — the client's job is to send the key, not invent retry policy beyond the 401 case).
7. Never contains Supabase-specific types, URLs, or SDK calls outside the auth adapter itself. Feature libraries depend on the API client and the auth adapter's interfaces only.
8. On `/internal/v1`-shaped data (route details, exact address) returned by the gateway with `Cache-Control: no-store`, the client must not cache the response in any layer it controls (HTTP cache, service worker, in-memory cache beyond the current view) and must not place the data in a URL.

## 12. Gateway authentication responsibilities (PL-002)

1. Validate every inbound Supabase JWT independently (signature via JWKS, issuer, audience, expiry, algorithm allowlist, clock skew tolerance) — the gateway does not trust a token merely because a TLS connection was established.
2. Resolve the canonical request context (section 8) by combining the verified token's claims with an internal call to the Organization Service's membership/role snapshot (PL-003 contract; PL-002 defines the consumer interface and a stub, per the PL-002 spec).
3. Enforce default-deny authorization: a route with no explicit policy is not reachable, not implicitly open.
4. Strip any client-supplied identity/authorization-shaped headers before forwarding to a domain service (a client cannot forge `X-Active-Organization-Id` into believing it was gateway-validated; the gateway re-emits trusted headers itself after validation) and set the trusted context headers the domain service relies on.
5. Rate-limit authentication and other sensitive endpoints more strictly than general traffic, backed by Redis.
6. Apply CORS allowlisting and security headers consistent with section 14.
7. Never expose the Supabase service-role key, and never forward it to a client under any circumstance.
8. Audit every authentication failure that matters for security review and every admin action, without carrying private data in the audit record source (pending D9, see baseline inspection section 7).
9. Accept an access token only if it has a non-empty `sub` and a `role` claim of `authenticated`. A Supabase anon-key or service-role-key JWT is validly signed by the same project and must not authenticate a user (PL-002 R32).
10. Reject requests from an account the Organization Service reports as not active, with `FORBIDDEN` (PL-002 R31, `security.md`: check active account).
11. Forward `Idempotency-Key`, `Accept-Language` and `x-correlation-id` unchanged (PL-002 R34). Rate-limit the `sensitive` class (auth, AI, disclosure routes) even when Redis is down (PL-002 R40).

## 13. Secure session handling

This is the central open decision of the integration contract. Two viable architectures exist; PL-002/PL-001 must converge on one.

### Option A — Supabase client in a frontend auth adapter, in-memory access token, platform-appropriate refresh-token storage

The Angular auth adapter (`libs/frontend/core/auth`) wraps the Supabase JS client (or an equivalent minimal client) directly for sign-in, sign-up, and refresh. The gateway never sees credentials, only access tokens on API calls. Storage per platform:

- **Web (PWA):** access token in memory only (a service/signal, not `localStorage`/`sessionStorage`/IndexedDB). Refresh token: the hard case, because web has no OS keychain. Two sub-choices: (a) accept `localStorage`/IndexedDB for the refresh token, which is what Supabase's default browser storage already does, accepting the residual XSS-exfiltration risk documented by Supabase's own SSR guidance, which is why Supabase recommends httpOnly cookies for that exact reason ("these tokens must be stored in a storage medium securely shared between client and server, which is traditionally cookies" — [Supabase SSR guide](https://www.supabase.com/docs/guides/auth/server-side-rendering)); or (b) move the refresh step behind the gateway (see option B) so the browser never holds a usable refresh credential at all. Given `security.md`'s explicit caution against assuming `localStorage` is fine for long-lived credentials, (a) is not recommended as-is.
- **Capacitor (mobile):** refresh token in OS-backed secure storage (iOS Keychain / Android Keystore) via a secure-storage plugin, not `@capacitor/preferences` (which is unencrypted local storage, [capawesome-team Capacitor security reference](https://github.com/capawesome-team/skills/blob/main/skills/capacitor-app-development/references/security.md)). Access token in memory only, re-minted at launch from the stored refresh token (the "don't persist the access token at all" pattern — [Capgo token storage guidance](https://capgo.app/blog/secure-token-storage-best-practices-for-mobile-developers/)).
- **Electron (desktop):** refresh token encrypted at rest via Electron's `safeStorage` API, which delegates to OS-level key management (Keychain on macOS, DPAPI on Windows, libsecret on Linux) and is only readable by the same local user account, held and decrypted in the main process, delivered to the renderer only over the existing `contextIsolation`/preload-bridge IPC allowlist already mandated by `security.md` and ADR-0004 ([Electron `safeStorage` docs](https://www.electronjs.org/docs/api/safe-storage); pattern described in [OpenReplay's Electron auth guide](https://blog.openreplay.com/add-authentication-electron-app/)). Access token stays in the renderer's memory only.

Trade-offs: no new backend session-storage code; keeps the Supabase refresh-rotation semantics (single-use, auto-replaced) working exactly as Supabase designed them; but the web sub-case still needs a decision (cookie vs. accepted residual risk), and it puts a Supabase SDK dependency inside the frontend auth adapter (acceptable, since the rest of the app depends on the adapter's interface, not the SDK, satisfying principle 0.2).

### Option B — Gateway-mediated session (BFF pattern), httpOnly cookie carries the session

The gateway performs sign-in/refresh against Supabase itself on the frontend's behalf and issues its own httpOnly, `Secure`, `SameSite=Lax` (or `Strict`) session cookie to the browser. The browser never holds the Supabase access or refresh token directly; every API call rides the cookie, and the gateway resolves the cookie to the current Supabase session server-side (re-validating/refreshing as needed) before forwarding to domain services with a short-lived internal bearer token it mints itself.

Trade-offs: solves the web refresh-token-storage problem cleanly (httpOnly cookies are not readable by renderer JS, closing the XSS-exfiltration gap that option A's web sub-case has); but Capacitor and Electron are not browsers with first-party cookie jars in the same way — Capacitor's webview can support cookies with the right configuration, and Electron's `net`/`session` APIs can hold cookies, but both need extra plumbing that does not come for free, and CORS/cookie handling across `capacitor://`/`file://`-origin webviews and custom Electron origins is non-trivial (relevant to section 14). This option adds real work to PL-002 (session store, cookie issuance, CSRF defense for the cookie-based flow) that does not exist in the baseline today.

### 13.1 Credential delivery (ADR-0008 default, applied by the cross-review)

Because the Gateway proxies Supabase Auth, the frontend never calls Supabase. The Gateway supports two delivery modes, selected by the `X-Client-Platform` request header (`web`, `capacitor`, `electron`; missing or unknown means `web`):

|                               | Cookie mode (`web`)                                                                                  | Body mode (`capacitor`, `electron`) |
| ----------------------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------- |
| `POST /auth/session` request  | `{ "email", "password" }`                                                                            | same                                |
| Session response body         | `{ "accessToken", "tokenType": "Bearer", "expiresAt" }`. `Set-Cookie` carries the refresh credential | same fields plus `"refreshToken"`   |
| `POST /auth/refresh` request  | empty body. Refresh cookie. `Origin` must match the allowlist                                        | `{ "refreshToken" }`                |
| `POST /auth/refresh` response | `accessToken`, `tokenType`, `expiresAt`. New cookie                                                  | same plus rotated `refreshToken`    |
| `POST /auth/logout`           | `Origin` must match the allowlist. 204 and cookie cleared                                            | 204                                 |

`expiresAt` is an ISO 8601 UTC timestamp. The client schedules refresh from it and never decodes the token.

Rule: a refresh credential leaves the Gateway in a response body only for a sign-in or for a request that already carried that credential in its own body. `X-Client-Platform` is client-declared, so it is never trusted to unlock more: a script that can only use the cookie cannot obtain the refresh credential by claiming to be Electron.

Cookie: `HttpOnly`, `Secure` outside local development, `SameSite` (Lax or Strict, decided in PL-002 task 1), path `/api/v1/auth`. The web app and the Gateway must be same-site (PL-001 OD-F10); `localhost` ports are same-site in development. CSRF defense is the exact-match `Origin` check plus the custom `X-Client-Platform` header, which forces a preflight.

Electron: the main process makes these calls (ADR-0010 decision 6), so they carry no `Origin` header and CORS does not apply to them. Body mode never needs an `Origin`.

Known limit: an access token cannot be revoked before it expires. Logout and account disablement take effect at the next refresh or the next snapshot lookup.

### Recommendation

Use **Option A** for Capacitor and Electron (their platforms have strong native secure storage, and the token-in-memory + keychain/safeStorage pattern is the documented best practice for each), and resolve the web sub-case by _not_ accepting plain `localStorage`/IndexedDB for the refresh token. Concretely for web: either (i) adopt Option B (gateway-mediated httpOnly cookie) for the web PWA specifically while mobile/desktop use Option A, accepting that the gateway then supports two session models; or (ii) accept Option A everywhere but store the web refresh token in an httpOnly cookie that only the auth adapter's fetch calls carry (same practical effect as a narrow B, without a full BFF). Both sub-options converge on "the web browser never holds a JS-readable refresh token." This is an **open decision** (section 15) because it changes how much session logic lives in the gateway versus the frontend adapter, which is exactly the kind of cross-spec trade-off this contract exists to surface rather than silently pick.

Regardless of which option is chosen: the access token is always memory-only on every platform, token refresh is always single-flight, and the auth adapter's public interface to the rest of the Angular app (`login`, `logout`, `getAccessToken`, `onSessionChange`, `getContext`) does not change shape between options — only the adapter's internal implementation does. This preserves principle 0.2 (UI code never depends on Supabase details) regardless of which option the Product Owner picks.

## 14. CORS and browser/webview configuration

| Client                  | Origin the gateway must allow                                                                                                                                                                                                                                         | Notes                                                                                                                                                                                                                                                        |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Web PWA (dev)           | `http://localhost:<dev-port>`                                                                                                                                                                                                                                         | Exact dev port is a PL-001 build-tooling detail, added to the allowlist via environment config, not hardcoded in PL-002                                                                                                                                      |
| Web PWA (prod)          | the production web origin                                                                                                                                                                                                                                             | Single canonical origin, no wildcard                                                                                                                                                                                                                         |
| Capacitor (Android/iOS) | iOS: `capacitor://<hostname>`. Android: `https://<hostname>`. The hostname defaults to `localhost`. PL-001 sets an explicit non-generic `server.hostname` so the allowlist does not need the generic `https://localhost`. Exact values are confirmed in PL-001 task 1 | Capacitor requests typically do not carry a browser `Origin` header the same way a web page does; if Option B (cookies) is chosen, Capacitor's webview cookie behavior needs explicit verification against the chosen Capacitor version before relying on it |
| Electron renderer       | `app://pantryloop` (proposed, PL-001 OD-F9, ADR-0010 decision 1)                                                                                                                                                                                                      | A privileged custom protocol with `fetch` and CORS enabled. Renderer calls to the Gateway are cross-origin and need this entry. Main-process calls carry no `Origin` header                                                                                  |

CORS allowlist is environment-config driven (`CORS_ALLOWED_ORIGINS`, already present as a placeholder in `.env.example`), never `*`, and the gateway rejects any origin not on the list rather than reflecting the request's `Origin` header unconditionally. Preflight (`OPTIONS`) handling and allowed methods are part of the PL-002 design. Fixed here: allowed request headers `Authorization`, `Content-Type`, `x-correlation-id`, `X-Active-Organization-Id`, `Idempotency-Key`, `Accept-Language`, `X-Client-Platform`; exposed response headers `x-correlation-id` and `Retry-After` (neither is CORS-safelisted, and the client needs both); `Access-Control-Allow-Credentials: true` and `Vary: Origin` for allowlisted origins (PL-002 R38).

## 15. Open decisions

| #    | Decision                                                                                                                                                                               | Options                                                                                                                                                                                                                      | Recommendation                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| OD-1 | Session/storage model (section 13)                                                                                                                                                     | A: Supabase-in-adapter everywhere, web refresh token in a narrowly-scoped httpOnly cookie. B: Full gateway-mediated BFF session for all platforms. C: Option A for mobile/desktop, Option B (or A-with-cookie) for web only. | C (or plain A-with-cookie for web) — avoids building a full BFF session store for platforms (Capacitor, Electron) that already have strong native secure storage, while closing the web XSS-refresh-token gap. Needs Product Owner sign-off before PL-002 task breakdown locks in.                                                                                                                                 |
| OD-2 | Exact header name for active-organization context                                                                                                                                      | `X-Active-Organization-Id` vs. folding it into a custom claim re-derived server-side with no client header at all (gateway always uses "the user's first/only membership" unless a path parameter disambiguates)             | Keep an explicit header (`X-Active-Organization-Id`) — it is simpler to validate, test and audit than inferring intent from route shape, and matches the "explicit, never implicit" principle in section 0.4.                                                                                                                                                                                                      |
| OD-3 | Whether `/api/v1/auth/session` and `/api/v1/auth/refresh` are real gateway-proxied endpoints or the frontend talks to Supabase directly and only ever sends the gateway a bearer token | Gateway-proxied (consistent with "gateway is the only backend entry point") vs. direct-to-Supabase for auth only (smaller gateway surface, but creates an explicit, documented exception to principle 0.1)                   | If OD-1 resolves to full BFF (Option B) for any platform, the proxy endpoints are mandatory for that platform. If OD-1 resolves to Option A/C, recommend still proxying sign-in/refresh through the gateway so the "gateway only" principle has no silent exception, at the cost of the gateway forwarding credentials it does not otherwise need to see — mitigated by TLS and by never logging the request body. |
| OD-4 | Clock-skew tolerance value for JWT `exp`/`iat` validation                                                                                                                              | A fixed small value (e.g. low tens of seconds) vs. configurable via environment                                                                                                                                              | Configurable via environment, defaulted conservatively; exact default is a PL-002 task-level decision, not fixed here.                                                                                                                                                                                                                                                                                             |
| OD-5 | Membership/role cache TTL at the gateway (section 12.2)                                                                                                                                | No cache (always call Organization Service) vs. short-TTL cache with fail-closed behavior on cache-miss-and-dependency-down                                                                                                  | Short-TTL cache (low single-digit seconds) with fail-closed on dependency failure — balances the "role change must take effect quickly" requirement against calling Organization Service on every single request. Exact TTL is a PL-002 task-level decision.                                                                                                                                                       |

Added by the cross-review (PL-002 requirements has the full text):

| #     | Decision                                                                 | Recommendation                                                                        |
| ----- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| OD-6  | Rate-limit thresholds per route class                                    | Task level, start conservative. Sensitive class covers auth, AI and disclosure routes |
| OD-7  | One service-token keypair per service or one shared                      | One per service                                                                       |
| OD-8  | Whether Gateway audit events need a local outbox                         | No, best-effort emit, pending D9                                                      |
| OD-9  | `/me` and snapshot shape for `PLATFORM_ADMIN` and for a disabled account | PL-003 decides. Tolerated by both specs meanwhile                                     |
| OD-10 | `permissions` array on `/me`                                             | Not in Phase 1                                                                        |

## 16. Responsibility ownership table (PL-001 vs PL-002 vs PL-003)

| Capability                                                                            | PL-001 (Angular frontend)                                                           | PL-002 (Gateway + Auth/AuthZ foundation)                                                    | PL-003 (Organization Service, not yet built)                                                                     |
| ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Sign-in/sign-up UI, form validation                                                   | Owns                                                                                | —                                                                                           | —                                                                                                                |
| Auth adapter interface + implementation (session model per OD-1)                      | Owns                                                                                | Depends on (session model choice affects whether gateway hosts a BFF session)               | —                                                                                                                |
| Access/refresh token storage per platform                                             | Owns (implementation), this contract defines the behavior                           | —                                                                                           | —                                                                                                                |
| JWT verification (signature, issuer, audience, expiry, algorithm, skew)               | —                                                                                   | Owns                                                                                        | —                                                                                                                |
| `/api/v1/me` endpoint and canonical request context                                   | Consumes                                                                            | Owns                                                                                        | Supplies membership/role data via internal API                                                                   |
| Active-organization selection and validation                                          | Sends the header (UI for switching)                                                 | Owns validation                                                                             | Is the source of truth for "is this a real membership"                                                           |
| RBAC / permission policy declaration per route                                        | —                                                                                   | Owns (route policy), does not hardcode business permissions beyond the seven platform roles | Owns organization-specific business rules (verification, capabilities) that a resource-level check may call into |
| Resource-level authorization (e.g., "is this my donation")                            | —                                                                                   | Provides the hook/pattern                                                                   | Owned by each domain service, including PL-003, not by the gateway                                               |
| Service-to-service auth (internal tokens)                                             | —                                                                                   | Owns                                                                                        | Consumes (validates tokens on its own `/internal/v1`)                                                            |
| CORS, rate limiting, security headers                                                 | —                                                                                   | Owns                                                                                        | —                                                                                                                |
| Audit of auth failures and admin actions                                              | —                                                                                   | Emits events; owns the gateway-side source of record pending D9                             | May host the consolidated read model if D9 resolves that way                                                     |
| Membership management workflows (invite, remove, change role)                         | UI only, once PL-003 exists                                                         | —                                                                                           | Owns (out of scope for both PL-001 and PL-002 per the pl-002 spec's exclusions)                                  |
| Auth endpoints (`/auth/session`, `/refresh`, `/logout`) and credential delivery modes | Calls them through the Session_Strategy, stores the refresh credential per platform | Owns (proxies Supabase Auth, cookie and body modes)                                         | —                                                                                                                |
| User-token re-validation inside each service                                          | —                                                                                   | Provides the shared `AuthProvider` and middleware in `libs/backend/common`                  | Mounts it (and every later service)                                                                              |
| Header catalogue (section 17)                                                         | Sends the request headers                                                           | Allows, forwards, exposes them                                                              | Reads `Idempotency-Key`, `Accept-Language`                                                                       |
| Pagination convention (section 18)                                                    | `PageAdapter`                                                                       | Passes through, documents in OpenAPI                                                        | First list endpoint applies it and confirms or amends it                                                         |

No capability above is assigned to more than one owner; where PL-001 "sends" or "consumes" something PL-002 or PL-003 "owns," that is intentional layering, not duplication.

## 17. Header catalogue and error code catalogue

Request headers:

| Header                                 | Sent by                                                                                                | Gateway behavior                                                                                                                     |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `Authorization: Bearer <access token>` | API client on authenticated calls                                                                      | Verified. Forwarded after validation. Each service re-validates                                                                      |
| `x-correlation-id`                     | API client, per request. Pattern `^[A-Za-z0-9._-]{1,128}$`                                             | Echoed in the response and forwarded unchanged                                                                                       |
| `X-Active-Organization-Id`             | API client when an active organization exists and the route is organization-scoped                     | Validated against the caller's memberships. Client value removed, then replaced by the server-derived value on the forwarded request |
| `Idempotency-Key`                      | API client on every mutating call, one value per user submission, reused on a retry of that submission | Allowed in CORS and forwarded byte-for-byte. The owning service validates and enforces it. The Gateway does not interpret it         |
| `Accept-Language`                      | API client, the active locale (`en`, `gu`, `hi`, optionally with region)                               | Allowed in CORS and forwarded unchanged. The Gateway does not localize its `message` text. Clients choose text by `code`             |
| `X-Client-Platform`                    | API client on the auth endpoints only. `web`, `capacitor`, `electron`                                  | Selects the credential delivery mode. Missing or unknown means `web`. Never an authorization input                                   |

Response headers: `x-correlation-id` (exposed), `Retry-After` (exposed, on 429), `Cache-Control: no-store` (auth, `/me`, disclosure), `Set-Cookie` (auth endpoints, cookie mode only).

Error envelope: `{ "error": { "code", "message", "correlationId", "details?" } }` (`libs/contracts/schemas/error-envelope.schema.json`). Codes the frontend must handle:

| Code                        | HTTP | Source                                                                                                                                                                    |
| --------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `UNAUTHENTICATED`           | 401  | Gateway, services                                                                                                                                                         |
| `TOKEN_EXPIRED`             | 401  | Gateway (new, PL-002)                                                                                                                                                     |
| `FORBIDDEN`                 | 403  | Gateway, services                                                                                                                                                         |
| `ORGANIZATION_SUSPENDED`    | 403  | Gateway, services                                                                                                                                                         |
| `NOT_FOUND`                 | 404  | Gateway, services                                                                                                                                                         |
| `VALIDATION_FAILED`         | 400  | Gateway, services. `details.issues` is an array of `{ "path", "message" }` and never echoes submitted values (already implemented in `libs/backend/common/src/errors.ts`) |
| `BAD_REQUEST`               | 400  | Existing generic 4xx mapping                                                                                                                                              |
| `PAYLOAD_TOO_LARGE`         | 413  | Existing                                                                                                                                                                  |
| `RATE_LIMITED`              | 429  | Gateway (new). `Retry-After` header                                                                                                                                       |
| `UPSTREAM_UNAVAILABLE`      | 503  | Gateway                                                                                                                                                                   |
| `UPSTREAM_TIMEOUT`          | 504  | Gateway                                                                                                                                                                   |
| `AUTH_PROVIDER_UNAVAILABLE` | 503  | Gateway (new). The session is intact. The client retries                                                                                                                  |
| `INTERNAL_ERROR`            | 500  | Existing                                                                                                                                                                  |

A downstream service's own codes pass through unchanged. A client maps a code it does not know to a generic failure and keeps the code.

## 18. Pagination convention (proposal)

Applies to list endpoints in every domain service. The Gateway passes it through and documents it in OpenAPI. The first list endpoint (PL-003 or later) confirms or amends it.

- Request: query parameters `limit` (positive integer) and `cursor` (opaque string returned by the previous page). The default and maximum `limit` are set by the owning spec, not here.
- Response: `{ "items": [ ... ], "nextCursor": "<opaque>" | null }`. A non-null `nextCursor` means more data exists. Total counts are not part of the convention.
- Cursors are opaque, short-lived hints, never parsed by clients and never placed in a URL that is logged for a disclosure route.
- Ordering must be stable and defined by the owning service.

PL-001's `PageAdapter` maps this to `Page<T>` (`items`, `nextCursor`, `hasNext`).

## 19. Changes applied by the PL-001 / PL-002 cross-review

| #   | Change                                                                                                                                                                 | Where                                                |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| 1   | `Idempotency-Key` allowed in CORS, forwarded unchanged                                                                                                                 | Section 17, PL-002 R34, R38, tasks 5.1, 12.1         |
| 2   | `Accept-Language` allowed in CORS, forwarded unchanged, no server-side message localization                                                                            | Section 17, PL-002 R34, R38                          |
| 3   | `X-Client-Platform` fixed as the platform header on auth endpoints, with the rule that a refresh credential is never returned in a body for a cookie-presented request | Sections 13.1, 17, PL-002 R35 to R37, tasks 9.5, 9.6 |
| 4   | Pagination convention proposed                                                                                                                                         | Section 18, PL-002 task 18                           |
| 5   | Electron (`app://pantryloop`) and Capacitor origins recorded; main-process calls need no CORS                                                                          | Section 14, ADR-0010                                 |
| 6   | CORS exposed headers (`x-correlation-id`, `Retry-After`) and credentials added                                                                                         | Section 14, PL-002 R38                               |
| 7   | `/me` shape fixed: `provider` added, `activeOrganizationId` null when unresolved; `/me/active-organization` made stateless                                             | Sections 1, 8, PL-002 R11, R12                       |
| 8   | `permissions` in `/me` reviewed and not applied                                                                                                                        | Section 8, PL-002 OD-10                              |
| 9   | Error code catalogue completed (`BAD_REQUEST`, `INTERNAL_ERROR`), `VALIDATION_FAILED` details shape recorded                                                           | Section 17, PL-001 Requirement 19                    |
| 10  | JWT `sub` and `role=authenticated` checks, active-account check, sensitive-class limiter fallback, `no-store` on auth and `/me`                                        | Section 12, PL-002 R31, R32, R40, R41                |
| 11  | Shared `AuthProvider` and user-token middleware in `libs/backend/common` so services re-validate the token                                                             | Section 16, PL-002 R33, tasks 2.1, 2.2, 3.2          |
