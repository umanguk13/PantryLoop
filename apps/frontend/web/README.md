# web

Angular application (PL-001 task 28.1): standalone bootstrap, zoneless change detection, no NgModule.

- `src/main.ts` calls `startApplication`: load `config.json`, then bootstrap `AppComponent` with `createAppConfig(runtimeConfig)`. On any config failure it renders the fixed error page and does not bootstrap.
- `src/bootstrap/config-loader.ts` fetches `config.json` (no-store, 10 s timeout) and validates it with `parseRuntimeConfig`. Failures return a reason code only, never values.
- `src/bootstrap/config-error-page.ts` is plain DOM with static English text. It renders before i18n exists (the locales come from the config), so it uses no translation keys. The i18n-literals check scans only `@Component` classes, so the file needs no allowlist; a test pins that it holds no `@Component`.
- `src/bootstrap/runtime-config.token.ts` defines `RUNTIME_CONFIG`.
- `src/app/app.config.ts` provides `RUNTIME_CONFIG`, `API_RUNTIME_CONFIG`, `FormatService` (time zone), i18n (default locale), the router and the platform adapters. Auth and the rest of the API client wiring come in tasks 28.3, 28.4 and 30.
- OnPush is enforced on every frontend component by `@angular-eslint/prefer-on-push-component-change-detection` (`tools/eslint/frontend.mjs`). `tools/scripts/frontend-no-ngmodule.test.mjs` fails on any `NgModule` in frontend sources.

## Runtime config and build profiles (task 28.3, Requirements 4.3 to 4.5, 4.8, 4.9)

Runtime_Config (`config.json`) is supplied per deployment and is never bundled.

- `config.example.json` is the committed template with placeholder values only (local Gateway `http://localhost:3000`). `src/config.example.test.ts` validates it with `parseRuntimeConfig`.
- Real per-environment files are git-ignored: `config.json` and `config.*.json` (except `config.example.json`) here, in `public/` and in `src/assets/`.
- Local development: `nx run web:prepare:config` copies the example to `config.development.json` and never overwrites an existing file. `nx serve web` runs it first. The dev-server proxy (`proxy.conf.mjs`, development serve only) answers `/config.json` from that file on every request with `Cache-Control: no-store`, so edits need no restart.
- Production: no build configuration copies a config file. The deployment places `config.json` next to `index.html`. If it is missing, the configuration-error page is shown.

Build-time environments (`src/environments/environment*.ts`) carry only `production`, `serviceWorkerEnabled`, `devToolsEnabled` and `platformTarget` (`web` | `capacitor` | `electron`). `src/environments/environments.test.ts` fails on any other key or on API/URL-like content.

| Configuration          | `fileReplacements`                                                  | Service_Worker flag | Dev tools / mock providers |
| ---------------------- | ------------------------------------------------------------------- | ------------------- | -------------------------- |
| `development`          | none (`environment.ts`)                                             | off                 | on                         |
| `production` (default) | `environment.production.ts`, `load-dev-extras.production.ts`        | on (web only)       | excluded                   |
| `production-native`    | `environment.production-native.ts`, `load-dev-extras.production.ts` | off                 | excluded                   |

`production-native` is the native-shell profile until `production-capacitor` and `production-electron` arrive (tasks 34 to 36). `@angular/service-worker` is added in task 31.2. Until then the flag only exists, and nothing registers a worker.

Dev-only code lives in `src/dev/`. `main.ts` calls `loadDevExtras()` only when `devToolsEnabled` is true, and production replaces `load-dev-extras.ts` with a no-op so `dev-only.ts` never enters the module graph. The flag guard alone is not enough: esbuild emits the dynamic-import chunk before it removes the dead branch. The `PANTRYLOOP_DEV_ONLY_a7c1e9` marker in `dev-only.ts` is checked by `pnpm test:web-build-profiles` (`tools/scripts/web-build-profiles.test.mjs`). That test builds all three configurations into a temp directory and asserts that neither production output contains the marker or any `config*.json`, and that the development output does contain the marker. It takes about a minute, so it is a separate script and not part of `nx test web`.

The imports of the two replaced files in `main.ts` have no `.ts` extension, because `rewriteRelativeImportExtensions` (TS2876) rejects an extension that resolves to a different file.

Targets: `nx build web` (production, default), `nx build web -c development`, `nx build web -c production-native`, `nx serve web`, `nx run web:prepare:config`, `nx lint web`, `nx typecheck web`, `nx test web`. Output: `dist/apps/frontend/web/browser`, including `assets/i18n` and the self-hosted fonts under `media/`.

`tsconfig.app.json` sets `rewriteRelativeImportExtensions` instead of `noEmit`: with source maps on, the Angular builder emits through TypeScript, and `noEmit` would leave the program empty.

## Bundle budgets (task 28.7, Requirements 33.1 to 33.3)

`production` and `production-native` define Angular budgets in `project.json`: `initial` 1050 kb warning and 1150 kb error, `anyScript` 750/800 kb, a `bundle` budget per lazy route (6/10 kb) and `anyComponentStyle` 7/10 kb. An error fails `nx build web`, so it fails CI. The starting numbers (initial 984 kB raw, 212 kB transfer) and the thresholds are PROPOSALS that need Product Owner acceptance, recorded in `.kiro/specs/pl-001-frontend-foundation/design.md` (Performance budgets). A new lazy route adds its own `bundle` budget entry. `pnpm test:web-build-profiles` checks the budgets, the lazy route chunks, catalogs and fonts in the build output, and that a tiny budget fails the build. `apps/frontend/e2e/src/lazy-loading.spec.ts` checks the requests of the first view in a browser.
