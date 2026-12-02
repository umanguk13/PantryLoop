# Developer setup (local)

Goal (N1): fresh clone to running local infrastructure in 15 minutes on a machine that already has Docker and Node. Measured times are in the last section.

All values below are local-development placeholders from `.env.example`. Never commit `.env` or put real secrets in docs.

## Prerequisites

| Tool                   | Version                | Source of truth                       |
| ---------------------- | ---------------------- | ------------------------------------- |
| Node.js                | 24                     | `.nvmrc`, `engines` in `package.json` |
| pnpm                   | 12.5.1                 | `packageManager` in `package.json`    |
| Docker with Compose v2 | recent                 | `docker-compose.yml`                  |
| Python                 | 3.13 (AI service only) | `.python-version`                     |

Use a Node version manager (nvm, fnm or Volta) to get Node 24: `nvm use` reads `.nvmrc`. Install pnpm with `corepack enable` or `npm install -g pnpm@12.5.1`.

## Steps

```powershell
git clone <repository-url> pantryloop
cd pantryloop
pnpm install --frozen-lockfile        # 1. dependencies (also downloads the Prisma engines)
cp .env.example .env                  # 2. local config (PowerShell: Copy-Item .env.example .env)
docker compose up -d --wait           # 3. PostgreSQL/PostGIS, Redis, RabbitMQ; returns when all are healthy
pnpm rabbitmq:bootstrap                # 3b. RabbitMQ exchange, queues, dead-letter queues (idempotent)
pnpm db:bootstrap                     # 4. schemas, per-service runtime and migration roles, grants
pnpm db:migrate                       # 5. Prisma baseline migrations for each Node service
```

Infrastructure endpoints (bound to 127.0.0.1): PostgreSQL `localhost:5432`, Redis `localhost:6379`, RabbitMQ `localhost:5672`, RabbitMQ management UI `http://localhost:15672`. Ports and passwords come from `.env`.

`pnpm db:bootstrap` is re-runnable. Rerunning it resets role passwords to the values in `.env`.

### AI service (optional, Python 3.13)

The Nx targets of `ai-intelligence-service` run `tools/scripts/python/run.mjs`, which uses `$PANTRYLOOP_PYTHON`, then `services/ai-intelligence-service/.venv`, then `python3`/`python` on PATH.

```powershell
python -m venv services/ai-intelligence-service/.venv
services/ai-intelligence-service/.venv/Scripts/python -m pip install -e "services/ai-intelligence-service[dev]"
```

Use `.venv/bin/python` on macOS and Linux.

## Verify

```powershell
pnpm format                # prettier --check
pnpm lint
pnpm typecheck
pnpm test
pnpm validate:openapi
pnpm db:validate-migrations
pnpm build
```

Other scripts: `pnpm test:boundaries`, `pnpm test:openapi`, `pnpm test:db` (needs Docker), `pnpm generate:services:check`, `pnpm generate:prisma:check`, `pnpm format:write`. Run any Nx target directly with `pnpm nx <target> <project>`.

## Frontend (Angular web, Capacitor mobile, Electron desktop)

The frontend is one Angular application in the Nx workspace. `apps/frontend/web` is the Angular app. `apps/frontend/mobile` (Capacitor) and `apps/frontend/desktop` (Electron) wrap the same web build. `apps/frontend/e2e` holds the Playwright suite. Libraries are under `libs/frontend/**`. The architecture and the Library Catalogue are in `docs/architecture/frontend.md`.
Frontend setup needs nothing beyond the steps above: `pnpm install --frozen-lockfile` installs Angular, Capacitor, Electron and Playwright. Android, iOS and Electron packaging need the extra tools listed below.
Every command runs from the repository root. The Nx project names are `web`, `mobile`, `desktop`, `e2e` and one per library (`core-api`, `core-auth`, `core-i18n`, `core-layout`, `core-permissions`, `core-platform`, `shared-forms`, `shared-models`, `shared-testing`, `shared-ui`, `shared-utilities`, `shared-validation`).

### Serve the web app

```powershell
pnpm nx serve web                      # development configuration, with the dev-server proxy
pnpm nx run web:prepare:config         # copies config.example.json to config.development.json (serve runs it first)
```

The web app reads `config.json` at start. For local development `prepare:config` creates `apps/frontend/web/config.development.json` from the committed example and never overwrites an existing file. Details are in `apps/frontend/web/README.md`. The gateway and backend services must be running for sign-in to work.

### Test and check

```powershell
pnpm nx test web                       # one project, for example web, shared-ui or core-layout
pnpm test:frontend-catalogue           # Library Catalogue matches the workspace
pnpm test:frontend-graph               # no dependency cycles
pnpm test:frontend-no-ngmodule         # no NgModule in frontend sources
pnpm test:frontend-tsconfig            # strict TypeScript settings
pnpm test:frontend-testing             # property-test helpers in tools/testing
pnpm test:frontend-ui-foundation-guard # no CUBA references, shared/ui still uses Angular Material
pnpm test:design-system-doc            # every shared/ui component is named in the design-system document
pnpm test:boundaries                   # Nx module-boundary and restricted-import fixtures
pnpm lint:i18n-literals                # no string literals in component templates
pnpm lint:i18n-keys                    # translation keys exist in the catalogs
pnpm lint:session-scope                # user-data services are registered with SessionScope
pnpm scan:frontend-secrets             # secret scan of the build output (build first)
```

`pnpm lint`, `pnpm typecheck` and `pnpm test` (see Verify) cover the frontend projects too. `core-layout` also has `pnpm nx run core-layout:test:layout`, a real-browser layout check at 320 px and 200 percent zoom. It needs Google Chrome installed. Set `PL_PLAYWRIGHT_CHANNEL=msedge` to use Edge, or leave it empty to use the Chromium that `pnpm exec playwright install chromium` downloads.

### Build the web app

```powershell
pnpm nx build web                      # production (default), output dist/apps/frontend/web/browser
pnpm nx build web -c development
pnpm nx build web -c production-native # the profile that Capacitor and Electron package
pnpm test:web-build-profiles           # builds all three profiles, checks dev-only code and config files are absent (about a minute)
pnpm test:web-ngsw-config              # service worker configuration test
```

### End-to-end tests

```powershell
pnpm nx run e2e:e2e                    # builds web, then runs the Playwright suite against it
pnpm nx run e2e:e2e-electron           # builds desktop, then runs the Electron smoke test
pnpm nx run e2e:guard-secrets          # checks the e2e project holds no real secrets
```

The browser suite uses system Chrome by default (`PL_PLAYWRIGHT_CHANNEL`, as above) and the port in `PL_E2E_PORT` (default 4300). The `firefox` and `webkit` Playwright projects run only tests tagged `@smoke`. Pick one with `--project=<name>` (see `apps/frontend/e2e/playwright.config.ts`).

### Mobile (Capacitor, Android and iOS)

The native projects `apps/frontend/mobile/android` and `apps/frontend/mobile/ios` are committed. The wrapper loads the bundled web build from `dist/apps/frontend/web/browser` and has no `server.url`.

```powershell
pnpm nx run mobile:smoke               # builds web:production-native, runs `cap sync`, checks the native config and assets
pnpm nx test mobile                    # config and native-project unit tests
```

The repository defines no target for opening or running the app on a device. After `mobile:smoke` has synced the web assets, use the Capacitor CLI (installed as `@capacitor/cli`) from `apps/frontend/mobile`, for example `pnpm exec cap open android` or `pnpm exec cap open ios`, and build and run from Android Studio or Xcode. Do not commit what `cap sync` copies into the ignored asset folders. Release builds and signing are not set up yet (planned for PL-014). Never commit keystores, certificates, provisioning profiles or push configuration files.
Android prerequisites (values come from the committed project files):

- Android Studio with the Android SDK, platform 36 (`compileSdk` and `targetSdk` are 36, `minSdk` is 24).
- A JDK 21. The Android module compiles with Java 21. Set `JAVA_HOME` to it.
- Gradle comes from the wrapper (`gradlew`, Gradle 8.14.3, Android Gradle Plugin 8.13.0). The first build downloads it.
- An emulator, or a device with USB debugging.
  iOS prerequisites:
- macOS with Xcode. The project uses Swift Package Manager (`ios/App/CapApp-SPM`), so CocoaPods is not used, and the deployment target is iOS 15.0. Use the Xcode version that the Capacitor documentation lists for the pinned `@capacitor/ios` release (version in `package.json`).
- An Apple developer account is needed for device builds and distribution, not for the simulator.
- iOS builds need a Mac. They cannot be made on Windows or Linux.

### Desktop (Electron)

```powershell
pnpm nx run desktop:build              # builds web:production-native, then bundles main and preload with esbuild
pnpm nx run desktop:package-dir        # unsigned unpacked package with electron-builder (downloads the Electron binary)
pnpm nx test desktop                   # unit tests
pnpm nx run desktop:test-bundle        # bundle and builder-config tests
pnpm nx run desktop:test-package       # fuse tests on the packaged binary (run package-dir first)
```

Output goes to `dist/apps/frontend/desktop/` (`app` for the bundle, `package` for the packaged app). The repository has no target that starts a development Electron window. `pnpm nx run e2e:e2e-electron` launches the built app for the smoke test.
Electron prerequisites:

- Node and pnpm are enough for the bundle and the unpacked package. The Electron binary is downloaded on first use, so the first run needs network access.
- `package-dir` packages the host platform with `electron-builder --dir`. The CI job `frontend-platform` runs it on Linux and gets the Linux unpacked directory. The Windows (NSIS), macOS (dmg, zip) and Linux (AppImage, deb) targets are configured in `apps/frontend/desktop/electron-builder.config.cjs` for a full build. This repository does not run a full build yet.
- Signing and notarization are off locally. electron-builder reads certificate variables (`CSC_LINK`, `CSC_KEY_PASSWORD`, `CSC_NAME`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`) only when a release pipeline supplies them. Never put real values in `.env`, docs or git. Auto-update and publishing are not configured.

### Other frontend scripts

`pnpm generate:frontend-feature` (feature library generator), `pnpm generate:api-types` and `pnpm generate:api-types:check` (OpenAPI types for `core-api`), `pnpm test:fixtures` and `pnpm validate:fixtures` (Contract_Fixtures), `pnpm check:bundle-no-testkit` and `pnpm test:bundle-no-testkit` (the test kit is absent from production output), `pnpm lighthouse:installability` and `pnpm lighthouse:performance` (need a production web build in `dist`).

## Stop and reset

```powershell
docker compose down        # stop, keep data
docker compose down -v     # stop and delete local database, Redis and RabbitMQ volumes
```

## Troubleshooting

- Port already in use: change `POSTGRES_PORT`, `REDIS_PORT`, `RABBITMQ_PORT` or `RABBITMQ_MANAGEMENT_PORT` in `.env`. Update the matching connection URLs too: every `*_DATABASE_URL` for PostgreSQL, `REDIS_URL` for Redis, and `RABBITMQ_URL` for the broker. Leave unrelated containers running.
- PowerShell reports `No tasks were run` for a comma-separated Nx project list: quote the whole argument, for example `pnpm nx run-many -t serve '--projects=api-gateway,organization-service' --parallel=2`. Alternatively run `pnpm nx serve api-gateway` and `pnpm nx serve organization-service` in separate terminals.
- Browser sign-in reports a CORS error: set `CORS_ALLOWED_ORIGINS` to the exact frontend origin (for example `http://localhost:4200`), then restart the Gateway. Do not use a wildcard with credentialed requests. Successful authentication also needs the project's `SUPABASE_JWKS_URL`, `SUPABASE_JWT_ISSUER`, `SUPABASE_JWT_AUDIENCE`, `JWT_ALGORITHMS_ALLOWED` and `JWKS_CACHE_TTL_SECONDS`. Loading actual role assignments requires `ORGANIZATION_SERVICE_URL`, `INTERNAL_TOKEN_TTL_SECONDS`, a Gateway `SERVICE_IDENTITY_PRIVATE_KEY` and its matching `api-gateway` entry in `SERVICE_IDENTITY_PUBLIC_KEYS` on the organization service. Restart both backend services after changing these settings; keep private keys in the ignored local environment only.
- `pnpm db:bootstrap` says `service "postgres" is not running`: it calls `docker compose exec`, so run it from the repository root with the same Compose project that started the containers. Do not use a different `-p` project name for the later steps.
- `P1000 Authentication failed` in `pnpm db:migrate`: run `pnpm db:bootstrap` first, and check the passwords in the `*_DATABASE_URL` values match the `*_PASSWORD` values.
- Windows paths and line endings: `.editorconfig` and Prettier govern formatting. Do not reformat unrelated files.
- Supabase and AI provider variables stay as placeholders until you have your own project. The local infrastructure does not need them.

## Measured setup time against N1

Measured on 2026-11-26, Windows, Docker 29.8.1, Node v26.13.1 (not the pinned 24), pnpm 12.5.1. The run used a copy of the working tree without `node_modules`, `.git`, `.nx`, `.venv` and `.env`, with `.env.example` copied to `.env`, and a separate Compose project name so existing local volumes were untouched.

| Step                                                                      | Time                                    |
| ------------------------------------------------------------------------- | --------------------------------------- |
| `pnpm install --frozen-lockfile`                                          | 2 min 1 s (121 s)                       |
| `docker compose up -d --wait` (all three services healthy, fresh volumes) | 14 s (19 s on an earlier first attempt) |
| `pnpm db:bootstrap`                                                       | 5 s                                     |
| `pnpm db:migrate` (7 services)                                            | 41 s                                    |
| Total of timed steps                                                      | about 3 min 1 s                         |

Limits of this measurement:

- Docker images (`postgis/postgis:17-3.5`, `redis:7-alpine`, `rabbitmq:4-management`) were already on the machine. Image download time was not measured and depends on bandwidth.
- The pnpm package store was already warm from earlier installs, so a first install on a clean machine will take longer.
- `git clone`, installing Node/Docker, and the optional Python 3.13 venv were not timed. Python is not installed on the measuring machine.
- The run used Node 26, not the pinned Node 24. pnpm did not block it.

The timed steps are well inside the 15-minute target. Whether the target holds on a cold machine with image pulls and an empty pnpm store is not confirmed.
