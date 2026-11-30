# ADR-0008: Frontend session model and token storage

Status: Proposed. Awaiting Product Owner acceptance. Implemented jointly by PL-001 (storage per platform) and PL-002 (whether the gateway proxies Supabase sign-in/refresh).
Date: 2026-11-25

## Context

PL-001 (Angular/Capacitor/Electron) and PL-002 (API Gateway, Supabase Auth) need a single, named decision for how a user's session is established, stored and refreshed across three platforms with different storage capabilities. `security.md` already prohibits assuming `localStorage` is safe for long-lived credentials and requires that no secrets ship in a client bundle. Neither constraint is new; what is new is which concrete mechanism satisfies them for each platform, and whether the Gateway becomes a session intermediary (a backend-for-frontend) or stays a pure request router with respect to authentication. This question is written up in full, with trade-offs, in `docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md` section 13; this ADR records the decision that document's open decision OD-1 asks for.

## Options

| Option          | Description                                                                                                                                                                                                                                         | Problem                                                                                                                                                                                                                                                                                   |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A               | Supabase client inside a frontend auth adapter on every platform; access token in memory; refresh token in platform-native secure storage (Keychain/Keystore via a Capacitor plugin, Electron `safeStorage`, and for web, `localStorage`/IndexedDB) | The web sub-case keeps a JS-readable refresh token in browser storage, which is exactly what `security.md` warns against; an XSS bug anywhere in the Angular app could exfiltrate it                                                                                                      |
| B               | Full gateway-mediated session (BFF): the Gateway performs sign-in/refresh against Supabase and issues an httpOnly cookie session to all platforms                                                                                                   | Closes the web XSS gap cleanly, but Capacitor and Electron are not first-party browsers, and giving them reliable cookie-jar behavior needs extra plumbing (and testing) that does not exist today; it also makes the Gateway hold a server-side session store it does not otherwise need |
| C (recommended) | Option A for Capacitor and Electron (native secure storage is strong on both); for the web PWA specifically, the refresh token is held in an httpOnly cookie set by the Gateway (a narrow version of B, scoped to one platform)                     | The Gateway supports two session mechanisms instead of one, which is more code, but each mechanism is used by the platform it suits best                                                                                                                                                  |

## Decision (proposal)

1. **Access tokens are always memory-only**, on every platform, regardless of which option is chosen for refresh-token storage. No platform persists a usable access token to disk.
2. **Capacitor**: refresh token stored via a secure-storage plugin backed by iOS Keychain / Android Keystore, never `@capacitor/preferences` (unencrypted).
3. **Electron**: refresh token encrypted at rest via `safeStorage` (OS-level key management: Keychain, DPAPI, libsecret), held and decrypted only in the main process, delivered to the renderer solely over the existing `contextIsolation`/preload-bridge IPC allowlist already required by `security.md` and ADR-0004.
4. **Web**: the refresh token is never placed in `localStorage`, `sessionStorage`, or IndexedDB. It is held in an httpOnly, `Secure`, `SameSite=Lax` cookie that the Gateway sets after a successful sign-in/refresh call. The browser's own JavaScript never reads it.
5. **The frontend's auth adapter interface** (`login`, `logout`, `getAccessToken`, `onSessionChange`, `getContext`) does not change shape between platforms. Only its internal implementation differs, keeping `libs/frontend/core/platform`-style adapter boundaries consistent with ADR-0004's existing pattern.
6. **The Gateway proxies sign-in, refresh and logout** (`/api/v1/auth/session`, `/api/v1/auth/refresh`, `/api/v1/auth/logout`) for all platforms, so "the Gateway is the only backend entry point" has no silent exception (resolves integration-contract OD-3 as "yes, proxy"). For Capacitor and Electron, these endpoints return the Supabase tokens directly in the response body (the client stores them per points 2–3); for web, the endpoints set the httpOnly cookie and the client never sees the refresh token value at all.
7. **The client declares its platform in the `X-Client-Platform` header** (`web`, `capacitor`, `electron`) on the auth endpoints only. A missing or unknown value means `web`. The header selects a response shape and is never trusted to unlock more. **A refresh credential is returned in a response body only for a sign-in or for a request that already presented that credential in its own body.** A cookie-presented refresh never returns the credential in a body, whatever platform the request claims. Without this rule, a script running in the web app could call refresh with `X-Client-Platform: electron` and read the refresh credential that the httpOnly cookie is meant to hide.
8. **CSRF defense for cookie mode** is an exact-match `Origin` check against the CORS allowlist on `/auth/refresh` and `/auth/logout` (a missing or other `Origin` gets 403 before Supabase Auth is called), plus the custom `X-Client-Platform` header, which forces a CORS preflight, plus `SameSite`. The cookie is path-scoped to `/api/v1/auth`. This needs the web app and the Gateway to be same-site (PL-001 OD-F10).

## Alternatives considered

Covered above as options A and B. Rejected: accepting `localStorage` for the web refresh token outright (violates the explicit `security.md` caution); a full BFF for every platform (unnecessary complexity for Capacitor/Electron, which already have strong native secure storage).

## Consequences

- PL-002 implements two refresh code paths behind the same `/api/v1/auth/refresh` endpoint: one that returns tokens in the body (mobile/desktop) and one that also sets a cookie (web). The endpoint learns the platform from `X-Client-Platform` (decision 7) and applies the body-delivery rule.
- CSRF defense is required for the web cookie-based refresh flow (a `SameSite=Lax` cookie alone is not sufficient against all CSRF vectors for state-changing requests). Decision 8 fixes the mechanism and PL-002 tasks 9.5 to 9.7 implement and test it.
- Access tokens cannot be revoked before expiry. Logout invalidates the refresh credential, and the short access-token lifetime (a Supabase project setting the Product Owner should confirm) bounds the exposure.
- The Gateway sees sign-in passwords in transit. TLS, no body logging and the sensitive rate-limit class mitigate this.
- Two browser tabs can race on the single-use refresh cookie. The web Session_Strategy takes a cross-tab lock around refresh (PL-001 task 18.3).
- Supabase's refresh-token rotation (single-use, replaced on every refresh) must be respected by whichever storage mechanism is used; a crash between refresh and persist can orphan a session on any platform, and retry/recovery behavior (forcing re-login) is acceptable as a bounded failure mode.
- This ADR does not fix the exact cookie attributes, CSRF token mechanism, or Capacitor plugin name; those are PL-001/PL-002 task-level decisions once this ADR is Accepted.

## Open points for PL-001 and PL-002 tasks

Exact Capacitor secure-storage plugin choice and the cookie `SameSite` value (Lax or Strict) are left to implementation tasks. The header name, the body-delivery rule and the CSRF mechanism are fixed above.
