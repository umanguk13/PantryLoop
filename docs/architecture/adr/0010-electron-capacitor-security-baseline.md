# ADR-0010: Electron and Capacitor security baseline

Status: Proposed. Awaiting Product Owner acceptance. Implemented in PL-001.
Date: 2026-11-26

## Context

`security.md` already states the headline Electron rules (`contextIsolation=true`, `nodeIntegration=false`, preload bridge with an IPC allowlist, validated IPC, controlled navigation and external links) and ADR-0004 repeats them. Neither document fixes the concrete mechanism: which Electron fuses are set, what the Content-Security-Policy looks like, how an IPC sender is verified as legitimate, which Capacitor secure-storage mechanism holds the refresh token, or what a Capacitor app's native manifest settings must be. `.kiro/specs/pl-001-frontend-foundation/design.md` needs a named decision to implement against; this ADR is that decision.

## Decision (proposal)

### 1. Electron window and process baseline

Every `BrowserWindow` the main process creates sets `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`, `allowRunningInsecureContent: false`, `webviewTag: false`, `nodeIntegrationInWorker: false`. The renderer loads the packaged Angular build from a custom protocol (`app://pantryloop`) registered as privileged, not from `file://` (whose origin and CSP semantics are weaker) and not from a `localhost` HTTP server (which would need its own port-conflict and loopback-exposure handling). The protocol handler resolves requests only inside the packaged application directory and explicitly rejects path traversal (`../` segments or resolved paths escaping the app root).

### 2. Navigation, window-open and external links

The main process denies every `window.open` and new-window request unconditionally; there is no allowlist for opening new application windows in PL-001. A request to open an external link is evaluated against the external-link policy (`https:` only) and, if allowed, handed to `shell.openExternal` so it opens in the user's default browser, never inside an Electron window. Every frame navigation is intercepted; navigation is permitted only to the application's own origin (`app://pantryloop`) or the configured Gateway API origin used for `fetch` calls, and cancelled otherwise. `<webview>` tags are denied entirely (consistent with `webviewTag: false` above) and every `setPermissionRequestHandler` request is denied by default with an empty allowlist in PL-001; no permission is allowlisted until a specific feature spec states why.

### 3. Content-Security-Policy

Applied through response headers on the custom protocol and mirrored in the document: `default-src 'self'`, `object-src 'none'`, `base-uri 'self'`, `frame-ancestors 'none'`, `connect-src` limited to the application origin and the Runtime_Config-supplied API origin. No `unsafe-inline` or `unsafe-eval` script-src exception ships in PL-001; if a later dependency requires one, that is a recorded exception with a reason, not a silent widening.

### 4. Electron Fuses

Packaging disables `RunAsNode`, `EnableNodeOptionsEnvironmentVariable` and `EnableNodeCliInspectArguments` (closing the common "re-launch the packaged binary as a plain Node process" escape), and enables `OnlyLoadAppFromAsar` and `EnableEmbeddedAsarIntegrityValidation` (so the renderer cannot be swapped by replacing loose files next to the asar). A CI task inspects the packaged binary and fails if a required fuse is not set, so this is enforced mechanically rather than by packaging-config review alone.

### 5. IPC bridge and validation

The preload script exposes exactly one object (`Bridge`) via `contextBridge.exposeInMainWorld`, whose methods map one-to-one onto a closed channel allowlist defined once, in `libs/frontend/core/platform`'s `desktop-contract` secondary entry point (shared, Angular- and Electron-free, so the same channel/schema definitions are usable from the preload script, the main process and tests). The renderer never receives `ipcRenderer`, `require`, `process`, `fs` or `shell`. On receipt, the main process checks, in order: (a) the sending frame is the main frame of a window this process created, (b) the frame's origin equals the application origin exactly, (c) the payload validates against the channel's registered Zod schema. A non-allowlisted channel is ignored, with only the channel name logged. A schema failure returns a stable validation error code, never an unhandled exception. A handler's response is itself checked against the channel's response schema before being sent back, so a handler bug cannot leak a filesystem path, environment variable or process detail to the renderer by accident.

### 6. Electron session/token handling (narrower than ADR-0008's general rule)

Login, refresh and logout calls to the Gateway are made from the main process, not the renderer. They use body delivery mode (`X-Client-Platform: electron`, ADR-0008 decision 7) and carry no `Origin` header, so they need no CORS entry. Renderer calls to the Gateway come from `app://pantryloop` and need that origin in the Gateway CORS allowlist. The refresh token is encrypted with `safeStorage` and decrypted only in the main process; it is never sent to the renderer under any channel. The access token is delivered to the renderer only through the authentication IPC channel's response and lives in renderer memory only, matching ADR-0008's "access token is always memory-only" rule but going one step further for the refresh token specifically, because Electron's main process is a stronger trust boundary than the renderer even under `contextIsolation`. If the operating system's `safeStorage` backend is unavailable or reports a plaintext fallback, the main process refuses to persist the refresh token at all, and the session is memory-only for that run rather than silently falling back to a weaker storage mechanism.

### 7. Capacitor native configuration baseline

`capacitor.config.ts` sets no `server.url` in any committed profile (which would point the webview at a remote origin instead of the bundled build), sets an explicit non-generic `server.hostname` so the Gateway CORS allowlist can name a specific Capacitor origin (`capacitor://<hostname>` on iOS, `https://<hostname>` on Android) instead of the generic `localhost`, disallows cleartext (plain HTTP) traffic, and leaves `allowNavigation` empty or limited to the Gateway's own origin. The committed Android project sets `android:allowBackup="false"` (an unencrypted Android backup could otherwise include app-private storage) and `android:usesCleartextTraffic="false"`, and declares only the permissions the delivered platform adapters actually require — no blanket permission request. The committed iOS project keeps App Transport Security enabled (no arbitrary-loads exception) and declares only the usage-description strings the delivered adapters require. The refresh token is stored only through a secure-storage plugin backed by iOS Keychain or Android Keystore, never `@capacitor/preferences` (which is unencrypted) and never a web-storage API. No signing key, keystore, provisioning profile, push-provider configuration file or store credential is committed to the repository; where each is supplied is documented as a PL-014 release-time responsibility, not invented here.

### 8. Enforcement, not just configuration

Every rule above that can be mechanically checked is checked in CI, not left to a release checklist alone: Electron unit tests for the sender validator, the payload validators, the navigation policy and the external-link policy; an Electron Playwright smoke test asserting `require`/`process`/`ipcRenderer` are undefined in the built renderer, a non-allowlisted channel is rejected, external navigation is blocked, `window.open` is denied, and the CSP header is present; a packaged-binary inspection test for the required fuses; and a Capacitor smoke check that `cap sync` produces no drift and the committed native configuration still satisfies points 7 above.

## Alternatives considered

- **Loading the Electron renderer from `file://`**: simpler to set up, but `file://`'s origin model is weaker (no clean way to scope a CSP `connect-src` or distinguish the app's own origin from an attacker-controlled local file) and several Electron security advisories specifically relate to `file://`-origin quirks. Rejected in favor of a registered privileged custom protocol.
- **A `localhost` HTTP server serving the bundled build**: avoids some `file://` quirks but opens a local port, which needs its own loopback-exposure and port-collision handling and still is not materially safer than a custom protocol for this use case. Rejected.
- **Allowing the renderer to call the Gateway directly for session management** (instead of routing it through the main process): simpler wiring, but keeps the refresh token reachable by renderer-executing script even under `contextIsolation`, which is exactly the risk ADR-0008 raises for the web case; Electron's main process is available as a stronger boundary and using it is close to free. Rejected the simpler wiring in favor of point 6 above.
- **`@capacitor/preferences` for the refresh token**: available out of the box with no extra plugin, but it is unencrypted storage (confirmed against Capacitor's own security guidance), which is exactly the storage class `security.md` and ADR-0008 warn against for long-lived credentials. Rejected.
- **A broad Electron permission allowlist "for forward compatibility"**: speculative, and every unused allowlisted permission is attack surface with no present feature needing it. Rejected; permissions are added one at a time, by a feature spec that states why.

## Consequences

- Routing Electron's session management through the main process (point 6) means `libs/frontend/core/auth`'s Electron `SessionStrategy` implementation is shaped differently from its web and Capacitor counterparts (it talks to the main process over IPC rather than calling the Gateway directly from application code) — contained entirely behind the `SessionStrategy` port per `design.md`, so feature code sees no difference.
- A custom protocol (`app://pantryloop`) must be registered as privileged before `app.whenReady()`, which is an Electron-specific startup-order constraint the main process must respect; getting this wrong fails closed (the app window shows nothing) rather than open.
- The CSP's lack of `unsafe-inline`/`unsafe-eval` may require adjusting how any future third-party widget or embedded script is integrated; this is treated as a feature that must justify a CSP exception, not a default to relax.
- Capacitor's `allowNavigation` being empty by default means any adapter that legitimately needs to navigate the webview to a non-bundled origin (none exist in PL-001) must add that origin explicitly and the CI check will catch an unreviewed broadening.
- The packaged-binary fuse inspection test and the Electron Playwright smoke test add real CI time on every frontend change; this is accepted because the alternative is a security regression caught only at release, or not at all.

## Open points for PL-001 tasks

The exact Capacitor secure-storage plugin package (OD-F8 in `.kiro/specs/pl-001-frontend-foundation/requirements.md`), the precise list of allowlisted IPC channels beyond the authentication and secure-storage set named in `design.md`, and the exact CSP `connect-src` value per environment (development vs. production API origin) are implementation-level decisions made in `.kiro/specs/pl-001-frontend-foundation/tasks.md`, not fixed here.
