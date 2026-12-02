# mobile

Capacitor wrapper (Android and iOS) around the shared Angular web app. The project has no Angular code and no business logic. It packages the production-native build of `apps/frontend/web` into native projects.

## What this project contains

- `capacitor.config.ts`: app id `in.pantryloop.app`, app name `PantryLoop`, `webDir` pointing at `dist/apps/frontend/web/browser` (the output of `web:build:production-native`). The WebView loads only the bundled build. There is deliberately no `server.url`, `cleartext` is off and `allowNavigation` is empty. The renderer host name is `app.pantryloop.invalid` (Android scheme `https`, iOS scheme `capacitor`), so the Gateway CORS allowlist can name it (OD-F9). The file must not import Angular or anything from `libs/frontend`.
- `android/` and `ios/`: the committed native projects. The iOS project uses Swift Package Manager (`ios/App/CapApp-SPM`).
- `scripts/smoke-check.mjs`: the Capacitor smoke check behind `nx run mobile:smoke`.
- `src/*.test.ts`: unit tests for the Capacitor config and for the native projects (permission allowlists in the Android manifest and the iOS `Info.plist`).

Platform behavior (camera, geolocation, network status, secure storage, push readiness) is not implemented here. It lives in the adapters of `libs/frontend/core/platform` and is chosen at run time.

## Nx targets

| Target                | What it does                                                                                                                                                                                                              |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `nx run mobile:smoke` | Builds `web:production-native`, runs `cap sync`, fails if `cap sync` changes committed native files, checks the synced native config against the rules, and checks that the copied web assets register no service worker. |
| `nx test mobile`      | Vitest unit tests of the Capacitor config and the native projects.                                                                                                                                                        |
| `nx lint mobile`      | ESLint on `src` and `capacitor.config.ts`.                                                                                                                                                                                |
| `nx typecheck mobile` | `tsc --noEmit`.                                                                                                                                                                                                           |
| `nx build mobile`     | A no-op (`nx:noop`). The web build is made by the `web` project. Native builds are made in Android Studio or Xcode.                                                                                                       |

There is no target that opens or runs the app on a device. After `nx run mobile:smoke`, use the Capacitor CLI from this folder (`pnpm exec cap open android` or `pnpm exec cap open ios`). Toolchain prerequisites are in `docs/deployment/developer-setup.md`.

## Committed and ignored native files

The `android/` and `ios/` projects are committed. Build outputs (`build/`, `.gradle/`, `Pods/`, `DerivedData/`, `*.apk`, `*.aab`, `*.ipa`), copied web assets (`.../assets/public`, `App/App/public`), generated Capacitor config copies and local files (`local.properties`, `xcuserdata`) are git-ignored. See the Capacitor section in the root `.gitignore`.

## Signing material (supplied at release time, PL-014)

No signing material is ever committed or placed in a bundle. This covers Android keystores (`*.jks`, `*.keystore`), `keystore.properties`, iOS certificates and profiles (`*.p12`, `*.p8`, `*.mobileprovision`), and push configuration (`google-services.json`, `GoogleService-Info.plist`).

PL-014 (release pipeline) injects these from the CI secret store at build time, writes them to the ignored paths above on the runner, and removes them after the job. Local debug builds use the default debug signing. Until PL-014 exists, release builds are not produced.
