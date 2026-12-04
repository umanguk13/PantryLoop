# desktop

Electron wrapper (Windows, macOS, Linux) around the shared Angular web app. The Angular renderer is the production-native build of `apps/frontend/web`. This project holds only the Electron main process, the preload bridge and the packaging scripts.

## What this project contains

- `src/main/`: the Desktop_Main process.
  - `main.ts` starts the app, registers the `app://pantryloop` protocol (`register-protocol.ts`, `protocol-path.ts`) and creates the window (`create-main-window.ts`, `window-options.ts`).
  - Window options: `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webviewTag: false`.
  - `navigation-policy.ts` allows only the application and API origins. `security-policy.ts` builds the Content-Security-Policy, denies every permission request and denies `<webview>`.
  - `ipc-validation.ts` validates the sender and the payload of every IPC message against the allowlisted channels.
  - `desktop-session.ts`, `secure-storage-handlers.ts` and `session-storage-location.ts` keep the session in the main process. The refresh token is encrypted with `safeStorage` and never enters the renderer.
  - `auto-update.ts` is a disabled auto-update port. No update channel or server is configured.
- `src/preload/`: `bridge.ts` builds the object exposed to the renderer as `window.pantryloopDesktop`, one method per allowlisted channel. `preload.ts` exposes it through the context bridge.
- `scripts/bundle.mjs`: bundles main and preload into single files with esbuild and assembles the app directory with the web build.
- `electron-builder.config.cjs`: electron-builder configuration (app id `in.pantryloop.desktop`, asar on, Electron fuses set, NSIS, dmg and zip, AppImage and deb targets, nothing published, nothing signed unless a release pipeline supplies certificate variables).
- `*.test.ts` and `scripts/*.test.mjs`: unit, property and packaging tests.

The IPC channel and schema definitions are in the `desktop-contract` entry point of `libs/frontend/core/platform`, which is the only `libs/frontend` entry point this project imports. This project must not import `@angular/*` (lint enforces it). Security decisions are in ADR-0010.

## Nx targets

| Target                        | What it does                                                                                      |
| ----------------------------- | ------------------------------------------------------------------------------------------------- |
| `nx run desktop:build-web`    | Builds `web:production-native` into `dist/apps/frontend/desktop/web-build`.                       |
| `nx run desktop:build`        | Runs `build-web`, then `scripts/bundle.mjs`. Output: `dist/apps/frontend/desktop/app`.            |
| `nx run desktop:package-dir`  | Runs `build`, then `electron-builder --dir` with no publishing and no signing identity discovery. |
| `nx test desktop`             | Vitest unit and property tests.                                                                   |
| `nx run desktop:test-bundle`  | Node tests of the bundle script and the electron-builder configuration.                           |
| `nx run desktop:test-package` | Node tests of the Electron fuses on the packaged binary. Run `package-dir` first.                 |
| `nx lint desktop`             | ESLint on `src`.                                                                                  |
| `nx typecheck desktop`        | `tsc --noEmit`.                                                                                   |

There is no target that starts a development Electron window. `nx run e2e:e2e-electron` launches the built app for the Electron smoke test. Toolchain prerequisites are in `docs/deployment/developer-setup.md`.

## Signing and release

Nothing is signed, notarized or published locally. Certificate variables are read only when a release pipeline supplies them. Never commit certificates, keys or real values.
