# Frontend Architecture

This document records how the PantryLoop Angular application is built: the architecture, the Library Catalogue, and the conventions for routing, state, forms, translation and platform adapters. It also holds the manual accessibility release checklist and the Storybook decision. Requirements are in `.kiro/specs/pl-001-frontend-foundation/`. Related documents: `docs/architecture/frontend-design-system.md` (tokens and components), `docs/deployment/developer-setup.md` (commands and toolchains), ADR-0004, ADR-0008, ADR-0009, ADR-0010 and ADR-0011 in `docs/architecture/adr/`.

## Architecture summary

PantryLoop has one frontend codebase and no separate business implementation per platform (`structure.md`).

- **Web app.** `apps/frontend/web` is a standalone, zoneless Angular application with OnPush components and no NgModule. It builds a PWA. At start it loads a deployment-supplied `config.json` (Runtime_Config), validates it, and bootstraps. If the config is missing or invalid it shows a fixed error page and does not bootstrap.
- **Mobile.** `apps/frontend/mobile` wraps the `production-native` web build with Capacitor for Android and iOS. It loads only the bundled build.
- **Desktop.** `apps/frontend/desktop` wraps the same renderer with Electron. The main process owns the session. The renderer talks to it through a preload bridge with an allowlist of validated IPC channels.
- **E2E.** `apps/frontend/e2e` runs Playwright against the built web app with a mocked Gateway, and a smoke test against the built Electron app.
- **Libraries.** `libs/frontend/**` holds the code in three layers: `shared` (pure and UI building blocks), `core` (application infrastructure) and `features` (one business feature each, created by later specs). The web app composes them.
- **Backend access.** The frontend calls only the API Gateway (`/api/v1`) through the API client in `core/api`. It never calls a service, PostgreSQL, the Supabase Data API or any `@supabase/*` client. No secrets are in any bundle.
- **Platform differences.** They live behind ports in `core/platform` (see [Platform adapters](#platform-adapters)). Feature code does not branch on the platform.
- **Authorization.** Route guards and hidden UI are conveniences. The Gateway and every service check each request.

## Library Catalogue

Source of truth for the tags is each project's `project.json`. The design table in `.kiro/specs/pl-001-frontend-foundation/design.md` (Library Catalogue) lists the same projects, and `pnpm test:frontend-catalogue` checks the tags, README headings, entry points and public exports against it. Each library has a `README.md` with Responsibility, Public API, Allowed dependencies, Forbidden dependencies, App-specific or reusable, and Testing expectations. A library exposes one entry point, `src/index.ts`, plus only the secondary entry points named below. Import it through its `@pantryloop/frontend/...` alias, never by relative path across projects.

All frontend projects carry `scope:frontend` and one `type:` tag.

| Project                           | Tags (besides `scope:frontend`)               | Purpose                                                                                                                                              | Allowed dependencies                                                                                                                      |
| --------------------------------- | --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/frontend/web`               | `type:app`, `layer:app`                       | Angular app: bootstrap, runtime config, root routes, manifest, service worker config, dev-only gallery                                               | `layer:feature`, `layer:core`, `layer:shared`                                                                                             |
| `apps/frontend/mobile`            | `type:app`                                    | Capacitor packaging of the web build, native Android and iOS projects                                                                                | No `libs/frontend` import. Consumes the built web assets.                                                                                 |
| `apps/frontend/desktop`           | `type:app`                                    | Electron main process, preload bridge, packaging                                                                                                     | `electron`, and the `desktop-contract` entry point of `core/platform` only                                                                |
| `apps/frontend/e2e`               | `type:e2e`                                    | Playwright E2E suite and Electron smoke test                                                                                                         | `@playwright/test`, `shared/testing`. Depends on `web` (implicit) and uses its built output only.                                         |
| `libs/frontend/shared/models`     | `type:lib`, `layer:shared`                    | Pure types: `ApiError`, `Page<T>`, public and private location types, `RuntimeConfig`, request context                                               | None within `libs/frontend`                                                                                                               |
| `libs/frontend/shared/utilities`  | `type:lib`, `layer:shared`                    | Pure functions: correlation-ID generation, retry decision, redaction                                                                                 | `shared/models`                                                                                                                           |
| `libs/frontend/shared/validation` | `type:lib`, `layer:shared`                    | Zod schemas for forms and runtime config, error mapping. Framework-free.                                                                             | `shared/models`, `zod`                                                                                                                    |
| `libs/frontend/shared/ui`         | `type:lib`, `layer:core`                      | Design_Tokens, theme service, wrapper components, state components. The only importer of the component kit.                                          | `shared/models`, `shared/utilities`, `@angular/material`, `@angular/cdk`                                                                  |
| `libs/frontend/shared/forms`      | `type:lib`, `layer:core`                      | Form field component, Zod-to-form bridge, server error mapping, double-submit guard                                                                  | `shared/ui`, `shared/validation`, `shared/models`                                                                                         |
| `libs/frontend/shared/testing`    | `type:lib`, `layer:core`, `testOnly:true`     | Test kit: fakes, mock Gateway handlers, Contract_Fixtures, deterministic clock and IDs, axe helper                                                   | Any `libs/frontend` library (read-only test doubles). Imported only from test files.                                                      |
| `libs/frontend/core/platform`     | `type:lib`, `layer:core`                      | Platform ports, detection, web, Capacitor and Electron adapters. Secondary entry point `desktop-contract`.                                           | `shared/models`, `shared/utilities`, `@capacitor/*` (Capacitor implementation files only)                                                 |
| `libs/frontend/core/permissions`  | `type:lib`, `layer:core`                      | Pure predicates over the `/me` context: `hasRole`, `canAccessRoute`, `isOrganizationActive`                                                          | `shared/models`                                                                                                                           |
| `libs/frontend/core/i18n`         | `type:lib`, `layer:core`                      | Translation service, Format service, catalog loading, language selector model, pseudo-locale                                                         | `shared/models`, `shared/utilities`, Transloco                                                                                            |
| `libs/frontend/core/api`          | `type:lib`, `layer:core`                      | API client, error normalizer, generated OpenAPI types (secondary entry point `generated`), idempotency keys                                          | `shared/models`, `shared/utilities`, `core/platform` (network status port)                                                                |
| `libs/frontend/core/auth`         | `type:lib`, `layer:core`                      | `AuthAdapter` port, per-platform session strategy, route guards, return-route store, `SessionScope`. Secondary entry point `testing` (fake adapter). | `shared/models`, `shared/utilities`, `core/platform`, `core/permissions`, `core/api` (through injection). `shared/testing` in tests only. |
| `libs/frontend/core/layout`       | `type:lib`, `layer:core`                      | Shell, navigation model, `FeatureRouteConfig` registration, route title and focus service, offline banner                                            | `shared/ui`, `shared/models`, `core/permissions`, `core/i18n`, `core/platform`                                                            |
| `libs/frontend/features/*`        | `type:lib`, `layer:feature`, `feature:<name>` | One business feature's routes, components and feature state. No feature project exists yet. Created by later specs.                                  | `core/*`, `shared/*`                                                                                                                      |

Notes:

- `shared/ui`, `shared/forms` and `shared/testing` sit under `shared/` but carry `layer:core`, because they depend on Angular or on `core` libraries. A `layer:shared` library cannot import them.
- `core/auth` takes the API client through injection. It does not import `core/api` implementation files in production code, and `core/api` does not import `core/auth`.
- `core/layout` does not read the API directly. It reads the context through `core/auth` and `core/permissions`, and receives route guards from the app.
- The `shared/testing` row differs from the design table, which narrows `shared/testing` to `core/platform` types and fakes. The README and the lint rule allow any library. Both agree that production code must not import it.

### Boundary rules

Defined in `tools/eslint/boundaries.mjs` (Nx module boundaries by tag) and `tools/eslint/frontend.mjs` (restricted imports and APIs). `pnpm test:boundaries` runs failing-import fixtures against both.

By tag:

- A `scope:frontend` project depends only on `scope:frontend` projects. It cannot reach `libs/backend` or `libs/contracts`.
- `layer:shared` depends on `layer:shared`. `layer:core` on `shared` and `core`. `layer:feature` on `shared`, `core` and `feature`. `layer:app` on all four.
- `feature:<name>` never depends on another `feature:<other>`. Add a new feature name to `FRONTEND_FEATURES` in `boundaries.mjs` when the generator creates it.
- `type:lib` depends only on `type:lib`. `type:app` depends only on `type:lib`.

By import and API (ESLint `no-restricted-*`):

- No `@supabase/*` import anywhere in the frontend.
- `@capacitor/*` only in `core/platform` and `apps/frontend/mobile`.
- `electron` only in `apps/frontend/desktop`.
- `HttpClient` only in `core/api`.
- `shared/testing` only from test files.
- `@angular/material` and `@angular/cdk` only in `shared/ui`.
- `@angular/*` is forbidden in `apps/frontend/desktop` and in the `desktop-contract` entry point.
- `localStorage`, `sessionStorage`, `indexedDB`, `document.cookie`, `window.open` and assignment to `location` only in `core/platform`.
- Every component must use `ChangeDetectionStrategy.OnPush`. No `NgModule` in frontend sources (`pnpm test:frontend-no-ngmodule`). The dependency graph has no cycles (`pnpm test:frontend-graph`).

### Adding a feature library

Run `pnpm generate:frontend-feature <name>` (kebab-case). It creates `libs/frontend/features/<name>` with the standard layout and the `@pantryloop/frontend/features/<name>` alias. Then add the name to `FRONTEND_FEATURES` in `tools/eslint/boundaries.mjs` and a row to the Library Catalogue in the design document, as `pnpm test:frontend-catalogue` requires.

## Routing

Requirements 6, 7 and 17 of the PL-001 spec.

- **One config per feature.** A feature library exports one `FeatureRouteConfig` (from `core/layout`) with `path` (one lowercase kebab-case segment, no leading slash), `titleKey`, `navLabelKey`, `iconToken`, `order`, access fields (`roles`, `requiresActiveOrganization`, `requiredOrganizationStatus`) and `loadChildren`, a dynamic import of the feature entry point. `showInNavigation: false` hides it from the menu.
- **Registration.** The app registers configs with `provideFeatureRoutes(...)` and builds the route table with `registerFeatureRoutes(...)`. `validateFeatureRouteConfigs` throws at start-up on a bad path, duplicate path, bad key or unknown role. The Shell builds its navigation from the same configs through `injectFeatureRoutes()` and `buildNavigation`.
- **Lazy loading.** Every feature is lazy loaded. Each lazy route has its own `bundle` budget in `apps/frontend/web/project.json`.
- **Guards.** `core/auth` provides `authGuard`, `guestGuard`, `roleGuard(roles)`, `activeOrganizationGuard` and `organizationStatusGuard`, usable as `canActivate` and `canMatch`. A restricted route must carry a `canMatch` guard, which the app builds from the config through `FeatureRouteGuards`. A guard decides from the current context in the `AuthAdapter`. A guard is never the only access control.
- **Unauthenticated users.** `authGuard` redirects to the login route and keeps the requested path in memory only (`ReturnRouteStore`), not in storage.
- **Forbidden and suspended.** A 403 `FORBIDDEN` renders the in-place `ForbiddenStateComponent` and does not redirect. The text does not say whether the resource exists.
- **Titles and focus.** Each route sets the document title from `titleKey` through the translation function. On navigation the Shell moves focus to the page `h1` and announces the title in a live region. Titles contain no URL, query or private data.
- **URLs.** Route parameters and query strings carry no private address, contact detail or token.
- **Dev-only routes.** The component gallery (`gallery`) exists only in the development configuration. Production builds replace `src/dev/dev-routes.ts` with a no-op through `fileReplacements`, and `pnpm test:web-build-profiles` verifies that nothing dev-only is in the production output.

## State management

Requirements 12.1, 12.2, 12.4 and 12.5 of the PL-001 spec.

### Default approach: signals in injectable services

Client state lives in Angular signals held by injectable services. PL-001 does not use a global store library.

Scope each service to the smallest owner that needs the state:

| Scope   | How it is provided                               | Use for                                                                           |
| ------- | ------------------------------------------------ | --------------------------------------------------------------------------------- |
| Root    | `providedIn: "root"`                             | State shared by the whole app (for example the session and the active locale).    |
| Feature | Providers of the feature's lazy route group      | State shared by the screens of one feature.                                       |
| Route   | `providers` on a single route, or on a component | State that must start fresh each time the route is entered and be discarded after |

Conventions:

- A service owns its writable signals as private members and exposes `asReadonly()` signals or `computed()` values. Components never receive a `WritableSignal`.
- Components read state and call service methods. They do not mutate signals that belong to a service.
- Derived values use `computed()`. Use `effect()` only for side effects outside the signal graph.
- State is plain data. Do not put private addresses, contact details or tokens in client state that outlives the screen that needs them.

### Server state

Server state is fetched through the API client, never with `HttpClient` directly, and exposed to components as read-only signals with three explicit parts: loading, error and value.

The client is `ApiClient` in `libs/frontend/core/api`. Inject it with the `API_CLIENT` token (the class itself is not an injectable provider). Its `get`, `post`, `put`, `patch` and `delete` methods resolve with the 2xx response and reject with an `ApiError` (`libs/frontend/shared/models`, `ApiError` with `kind` and the stable error code). Mutating calls must pass an idempotency argument.

#### Recommended `ResourceState<T>` shape

The repository does not define a shared `ResourceState<T>` yet. This is the recommended shape. A feature may declare it locally until a shared type is agreed. If more than one feature needs it, move it to `libs/frontend/shared/models` rather than copying it.

```ts
import type { ApiError } from "@pantryloop/frontend/shared/models";

export type ResourceState<T> =
  | { readonly status: "idle" }
  | { readonly status: "loading"; readonly previous?: T }
  | {
      readonly status: "error";
      readonly error: ApiError;
      readonly previous?: T;
    }
  | { readonly status: "value"; readonly value: T };
```

Rules for this shape:

- One discriminated union, so a component cannot read a value while the state is `error`.
- `previous` carries the last good value during a reload or after a failed reload, so a screen can keep showing data. Omit it when the data must not stay visible (for example after an organization change, or for disclosure responses).
- The error is the normalized `ApiError`. Components show the translated message for its code, never a raw server message.
- Cancel in-flight requests when the owner is destroyed or the route changes, using `abortOnDestroy` and `abortOnNavigation` from `core/api`. A cancelled request does not become an `error` state.

A service exposes the state like this:

```ts
@Injectable()
export class ExampleListService {
  private readonly api = inject(API_CLIENT);
  private readonly state = sessionScopedSignal<ResourceState<readonly Item[]>>(
    { status: "idle" },
    "ExampleListService.state",
  );

  readonly list = this.state.asReadonly();

  async load(): Promise<void> {
    const previous = this.currentValue();
    this.state.set({ status: "loading", ...(previous && { previous }) });
    try {
      const response = await this.api.get<Page<Item>>("/examples");
      this.state.set({ status: "value", value: response.body.items });
    } catch (caught) {
      this.state.set({ status: "error", error: caught as ApiError });
    }
  }
}
```

The example is illustrative and is not compiled. Check the `ApiResponse` field names in `libs/frontend/core/api/src/api-client.ts` before copying it.

### Session-scoped state

State that belongs to the signed-in user or to the active organization is Session_Scoped_State. It must be cleared when the session ends or the active organization changes, so one user's data never shows to the next user or under another organization.

`SessionScope` is a root-provided registry in `libs/frontend/core/auth/src/session-scope.ts`. It holds clear functions and their names. Nothing else.

Register state in one of two ways:

- `sessionScopedSignal(initial, name?, options?)` returns a `WritableSignal` that resets to `initial` when the scope is cleared. Use it for a single value or a `ResourceState`.
- `registerSessionScoped(name, clearFn, options?)` registers any clear function, for state that is not one signal (several signals, a cache, a timer). It returns an unregister function.

Both must run in an injection context, or receive `scope` and `destroyRef` in the options. The registration is removed when the owner is destroyed, so route-scoped services do not leak entries.

When it is cleared:

| Trigger                           | Clear reason          | Source                                                                                                         |
| --------------------------------- | --------------------- | -------------------------------------------------------------------------------------------------------------- |
| Explicit sign-out                 | `signOut`             | `ON_SESSION_CLEARED`, called with the auth transition reason `signedOut`                                       |
| Session ends for any other reason | `sessionEnded`        | `ON_SESSION_CLEARED`, called with any other auth transition reason                                             |
| Active organization changes       | `organizationChanged` | `ON_ORGANIZATION_CHANGED`, called by `DefaultAuthAdapter.switchOrganization` before the new context is fetched |

`clearAll` runs every registered function. One failing function does not stop the others, and `clearAll` never rejects. A failure is reported by registration name only, never by message, so error text cannot leak user data into logs.

Give each registration a stable, unique `name`. It is the only identifier in a failure report.

A service that holds user data and is not registered is a defect. Task 26.2 adds a test that fails in that case.

### No persistence

Server state and Session_Scoped_State are never written to `localStorage`, `sessionStorage`, IndexedDB, Cache Storage, Capacitor Preferences, Electron storage or any other browser or native storage. They live in memory and are lost on reload. This is deliberate: persisted data would outlive sign-out and could expose private data. The service worker is configured the same way (it caches versioned static assets only).

### When to use NgRx SignalStore

A feature may adopt NgRx SignalStore only when plain signals in services no longer fit. The criteria are:

1. **Cross-route shared state with several writers.** State is read and changed from more than one route or feature, by more than one writer, and ordering or conflicting updates have caused or would cause defects.
2. **Event-sourced local workflows.** A local workflow is best modelled as a sequence of events applied to state (for example a multi-step flow with undo, replay or a log of user actions).

These are not reasons to adopt it: a preference for the library, a large component, state that is only read in several places, or a single writer.

Before adoption:

- A recorded decision (an ADR in `docs/architecture/adr/`) is required. It names the feature, states which criterion applies, explains why signals in a service are not enough, lists the alternatives considered, and describes how the store is registered with `SessionScope` if it holds Session_Scoped_State.
- The ADR is accepted before the store is merged.
- A store that holds user or organization data is registered with `SessionScope` like any other session-scoped state, and is not persisted.

[ADR-0009](adr/0009-frontend-state-i18n-pwa-caching.md) (Proposed) records the baseline decision to use signals in services. A feature that adopts SignalStore needs its own decision record, or an amendment to ADR-0009, as the Product Owner directs. The path is not fixed yet.

## Forms

Requirements 10.7 and 11 of the PL-001 spec. Code is in `libs/frontend/shared/forms`, with schemas in `libs/frontend/shared/validation`.

- **One schema per form.** Write the Zod schema in `shared/validation` or in the feature library. Schema messages are translation keys, not text.
- **Build the form from the schema.** `zodObjectToForm(schema)` returns the Angular `FormGroup` and a `required` map. Each control gets `zodControlValidator`, and the group gets `zodGroupValidator` for cross-field issues. Client errors appear under the control error key `zod` (`ZOD_ERROR`) and form-level errors under `zodForm`. Blank text on an optional field counts as missing.
- **Render with `FormFieldComponent`.** It associates the label, hint and error with the control, sets `aria-invalid` and `aria-describedby`, and translates the error key. Use `FieldControlDirective` on the input it wraps. Feature code does not hand-roll error markup.
- **The server stays the authority.** Client validation is a convenience. On a `VALIDATION_FAILED` response call `applyServerErrors(form, error)`. Issues that match a control set the `server` error on it (`SERVER_ERROR`). Other issues go to the form-level `serverForm` error. Both clear when the user edits the control. Other error codes are ignored by this function and shown through `ErrorStateComponent`.
- **Focus.** On submit with invalid fields, call `focusFirstInvalid(root)` with the form's DOM element so focus moves to the first invalid field. It returns false when no field is invalid.
- **Double submit.** Run the submit action through `SubmitGuard.run(action)`. A second call while one is in flight is ignored, and `pending` is a signal for the busy state. Pair every mutating call with an idempotency key from `core/api`, stable per submission and new for each new submission.
- **No private data in form state beyond the screen.** Do not copy addresses, phone numbers or emails into services that outlive the form. Register any user-data form state with `SessionScope`.
- **Text.** Labels, hints and errors are translation keys. Provide the translate function through `FORM_TRANSLATE`.

## Translation

Requirements 13 and 10.5 of the PL-001 spec, ADR-0009 (Transloco).

- **Library.** Transloco 8 with the MessageFormat plugin for plurals and parameters. `@angular/localize` and ngx-translate are not used (ADR-0009, Proposed).
- **Catalogs.** JSON files loaded at run time, one per scope and locale: `libs/frontend/core/i18n/src/assets/i18n/<scope>/<locale>.json`, served at `assets/i18n/<scope>/<locale>.json`. Current scopes are `shell`, `auth` and `ui`. A feature adds its own scope and registers it on its lazy route group with `provideI18nScope(...)`, so its catalog loads only when the route does.
- **Locales.** The code knows `en`, `gu` and `hi` (`SUPPORTED_LOCALES`). Only English catalogs exist today. Gujarati and Hindi are enabled in the language selector only after reviewed catalogs exist (OD-F5). The selector shows only the locales in `RuntimeConfig.enabledLocales`, built with `createLanguageSelectorModel`. A key missing in the active locale falls back to English.
- **Keys.** Dotted lowercase paths that start with the scope, for example `ui.state.loading.label`. Components and templates hold keys, never display text. `pnpm lint:i18n-literals` fails on a literal string in a component template, and `pnpm lint:i18n-keys` checks that used keys exist in the catalogs. A key built at run time cannot be seen by the checker, so declare it with an `// i18n-used: key.a, key.b` comment next to the code.
- **Components below `core/i18n`.** `shared/ui` and `shared/forms` may not import `core/i18n`. The app provides a translate function through `UI_TRANSLATE` and `FORM_TRANSLATE`, and the layout and route titles use a `TitleTranslate` function.
- **Formatting.** Dates, times, numbers and currencies go through `FormatService`, never `toLocaleString` in a component. Timestamps are stored and exchanged in UTC and shown in the user's locale and the configured time zone. The default zone is `Asia/Kolkata` (`DEFAULT_TIME_ZONE`).
- **Document language.** `<html lang>` is set to the active locale at start and on every change.
- **Fonts.** Latin, Devanagari and Gujarati glyphs use self-hosted Noto Sans faces, with no third-party request.
- **Expansion.** Layouts must tolerate 40 percent longer text. The development-only pseudo-locale `en-XA` (`pseudoLocale` option of `provideI18n`) expands and marks text for layout checks. `provideI18n` throws if it is enabled in a production build.
- **Missing keys.** In non-production builds each missing key is reported once per key and locale to `I18N_MISSING_KEY_SINK`, which the app wires to the telemetry port.
- **Server messages.** Show the translated message for the stable error code (`ui.errors.<kind>`), never the raw server message.

## Platform adapters

Requirements 2 and 24 to 27 of the PL-001 spec, ADR-0004 and ADR-0010.

- **Ports.** `core/platform` defines one TypeScript interface (a port) and one injection token for each platform capability: platform detection (`PLATFORM_DETECTION`), secure storage (`SECURE_STORAGE`), preferences (`PREFERENCES`), camera (`CAMERA`), geolocation (`GEOLOCATION`), network status (`NETWORK_STATUS`), permissions (`PERMISSIONS`), external links (`EXTERNAL_LINKS`), push readiness (`PUSH_READINESS`), lifecycle (`LIFECYCLE`) and window info (`WINDOW_INFO`). There is also a telemetry port.
- **Use the token, not the platform.** Feature and core code injects the token and calls the port. It does not check `Capacitor`, `window.electron` or the user agent. If a port needs a new capability, extend the port and every adapter and the shared contract tests.
- **Results.** A port call returns a `PortResult<T>`: `ok` with a value, or `unavailable` with a reason (`unsupported-platform`, `permission-denied`, `permission-permanently-denied`, `cancelled`, `disallowed` or `failed`). Expected absence is not an exception. Callers handle `unavailable` with a visible fallback, such as manual entry when the camera or location is unavailable.
- **One implementation per platform.** The web adapters are the default. Capacitor adapters live in files of `core/platform` that may import `@capacitor/*`. The Electron renderer uses the preload bridge `window.pantryloopDesktop` through the IPC contract in the `desktop-contract` entry point. `selectPlatformAdapters` (`selection.ts`) picks the implementation once, in the app composition root, from platform detection. Native implementations are loaded lazily.
- **Where browser APIs live.** Storage, cookies, `window.open` and `location` assignment are allowed only in `core/platform`. Everything else gets them through a port.
- **Storage and secrets.** Tokens never go to `localStorage`, `sessionStorage` or IndexedDB. The session model per platform is in ADR-0008 (Proposed). Access tokens are memory-only on every platform. The refresh token is kept in a Gateway-set httpOnly cookie on the web, in the OS secure store (Keychain or Keystore) on Capacitor, and in the Electron main process under `safeStorage`. The refresh token never enters the Electron renderer. Preferences hold only allowlisted keys (for example the theme).
- **Privacy.** Disclosure responses are `no-store`, are not cached, logged or placed in URLs or events. The service worker caches versioned static assets only (ADR-0009).
- **Testing.** Each port has unit tests and runs a shared contract test suite against every adapter. Fakes for tests are in `core/platform/testing` and `shared/testing`.
- **Electron.** `contextIsolation` true, `nodeIntegration` false, sandbox on, a preload bridge with an IPC allowlist, validated IPC (sender and payload), controlled navigation, and denied permission requests (ADR-0010).
- **Capacitor.** The wrapper loads only the bundled web build. No `server.url`, no cleartext, and a native permission allowlist checked by tests (ADR-0010).

## Manual accessibility release checklist

Requirement 10.9. This is a release gate on top of the automated checks (template lint, component tests, the axe-core run on each route state in the E2E suite, and the contrast test). Automation does not replace it. Run it on the release candidate build for each platform that ships, using the production web build for the web and the packaged wrappers for Capacitor and Electron where they differ.

Record the build identifier, date, tester, tools with versions, and a pass or fail per item with a note for each failure. A failed item blocks the release until it is fixed or the Product Owner accepts it in writing.

Keyboard only (no pointer):

- [ ] The first Tab stop is the skip-to-content link, and it moves focus to the main content.
- [ ] Every interactive control is reachable and operable with Tab, Shift+Tab, Enter, Space and arrow keys where the pattern needs them.
- [ ] The focus indicator is visible on every control and is not hidden by a sticky header, footer or bottom bar.
- [ ] Tab order follows the visual and reading order. There is no focus trap, except a modal that returns focus when it closes.
- [ ] After a route change, focus moves to the page heading and the new title is announced.
- [ ] A form with errors moves focus to the first invalid field on submit. Each error is reachable and read with its field.
- [ ] Sign-in, organization switch, a retry after an error, and a language change can be done without a pointer.

Screen reader smoke test (one desktop reader and one mobile reader; for example NVDA or VoiceOver on desktop, and TalkBack or VoiceOver on a phone):

- [ ] Landmarks (banner, navigation, main, contentinfo) are announced and let the user jump between regions.
- [ ] Headings form a sensible outline. Page titles are announced on navigation.
- [ ] Buttons, links, fields and the language selector have meaningful names, roles and states.
- [ ] Loading, empty, error, offline and forbidden states are announced once, with the right urgency (status or alert).
- [ ] The sign-in form can be completed, and the password field accepts paste and password-manager fill.
- [ ] Changing the language changes the announced language, and `<html lang>` matches.

Zoom and reflow:

- [ ] At 200 percent zoom (a 1280 px window shows 640 CSS px), nothing is clipped or overlaps, and every function stays usable.
- [ ] At a 320 CSS px wide viewport, content reflows to one column with no horizontal scrolling, except for content that needs two dimensions.
- [ ] Interactive targets are at least 24 by 24 CSS pixels.

Also check, once per release:

- [ ] The dark theme, and a forced-colors (high-contrast) mode, keep text, borders and focus indicators visible.
- [ ] With reduced motion on, no non-essential animation plays.
- [ ] The Gujarati and Hindi screens, once enabled, render without clipped or missing glyphs.

## Storybook decision

Decision OD-F12 (Requirement 35): **no Storybook in PL-001.** The workspace does not depend on Storybook. Components are reviewed in a development-only component gallery in `apps/frontend/web/src/dev/gallery/`, served at the `gallery` route. The gallery shows each `shared/ui` and `shared/forms` component in each state, theme and locale. It needs no session and shows no data. It is excluded from production output (file replacement of `dev-routes.ts`), is covered by the axe check in the E2E suite, and its absence from production is tested by `pnpm test:web-build-profiles`.

Why: the component set is small, the gallery already covers states, themes and locales with the real app configuration, and Storybook would add a second build and dependency tree to maintain, with its own version coupling to Angular.

Criteria that would reopen the decision. These are a proposal and need Product Owner acceptance, because the spec records the decision but does not list the criteria:

1. The exported components of `libs/frontend/shared/ui` and `libs/frontend/shared/forms` grow beyond what one gallery page can review without scrolling through unrelated cases, and reviewers report that the gallery is hard to use.
2. A designer or reviewer outside the engineering team needs to review components without running the application, and a hosted gallery from CI would meet that need.
3. Visual regression testing of components is adopted as a gate, and the gallery cannot provide stable, isolated component states for it.
4. Several feature libraries start publishing components of their own that need isolated documentation and interaction tests.
5. A UI foundation change under OD-F20 (ADR-0011) needs side-by-side component comparison that the gallery cannot give.

Reopening needs an ADR that names the criterion, the maintenance cost and the effect on bundle budgets and CI time. Storybook must stay out of every production build and must not add a runtime dependency to any app.
