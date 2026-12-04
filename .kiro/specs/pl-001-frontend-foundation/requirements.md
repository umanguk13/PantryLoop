# Requirements Document

## Introduction

PL-001 delivers the reusable frontend foundation for PantryLoop: one Angular and TypeScript codebase in the existing Nx monorepo, delivered as a web PWA, a Capacitor wrapper for Android and iOS, and an Electron wrapper for Windows, macOS and Linux. It replaces the three no-op placeholder projects under `apps/frontend/{web,mobile,desktop}` created in PL-000 and adds the shared libraries under `libs/frontend`. It contains no business module. Donation, marketplace, matching, reservation, fulfillment, admin and impact screens belong to later specs, which plug into the conventions defined here.

Status: DRAFT, proposal. Nothing in this document is a Product Owner decision unless a decision record says so. Items marked OD-F are open decisions, listed with options and a recommendation at the end of this file and in `design.md`.

Authoritative inputs:

- `.kiro/steering/*.md` (tech, structure, security, testing, coding-standards, architecture, business-rules, product).
- `.kiro/specs/pl-000-foundation/*` and `docs/architecture/adr/0001` to `0008`.
- `docs/architecture/PL-001-PL-002-BASELINE-INSPECTION.md` and `docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md`. PL-001 implements the frontend side of that contract and does not change it.
- `.kiro/specs/pl-002-api-gateway-auth-authorization/*`. PL-001 consumes the Gateway and does not duplicate any Gateway, token-verification or authorization responsibility.

Facts verified against the repository on 2026-11-26 that shape these requirements:

- `apps/frontend/{web,mobile,desktop}` contain only a `project.json` (`nx:noop` build) and a README. No Angular code and no `libs/frontend` directory exist.
- `tsconfig.base.json` uses `module: NodeNext`, `composite: true`, `lib: ["ES2023"]` (no DOM) and `baseUrl`. It cannot be used unchanged by Angular projects.
- `tools/eslint/boundaries.mjs` lets `scope:frontend` depend on `scope:shared`. `libs/backend/common` (Express, amqplib) and `libs/contracts` (Ajv) are both `scope:shared`, so a frontend project could import them today.
- Root `package.json` pins TypeScript `^5.9.3`, Nx `^24.0.6`, pnpm `12.5.1`, Node `>=24 <25`. The latest Angular on npm is 22.3.0 and requires TypeScript `>=6.0 <6.1` and Node `^22.22.3 || ^24.15.0 || >=26` (see OD-F1).
- The Gateway skeleton forwards only GET and HEAD, has no `/api/v1/me` and no `/api/v1/auth/*` yet, and its planned CORS header allowlist omitted several headers the frontend needs. The cross-review added them to PL-002 (see Cross-spec change requests in `design.md`).

## Glossary

- **Workspace**: The PantryLoop Nx monorepo and its tooling configuration.
- **Boundary_Rules**: The Nx `@nx/enforce-module-boundaries` constraints and ESLint restricted-import rules defined in `tools/eslint/boundaries.mjs` and the frontend lint configuration.
- **Library_Catalogue**: The table in `design.md` listing every frontend project with its responsibility, public API, allowed dependencies, forbidden dependencies and tags.
- **Web_App**: The Angular application in `apps/frontend/web`. It is the only project containing Angular application code and is the single renderer for web, Capacitor and Electron.
- **Mobile_Wrapper**: The Capacitor project in `apps/frontend/mobile`. It holds Capacitor configuration and native projects, and no Angular code.
- **Desktop_Wrapper**: The Electron project in `apps/frontend/desktop`. It holds the main process, preload script and packaging configuration, and no Angular code.
- **Desktop_Main**: The Electron main process code in the Desktop_Wrapper.
- **Desktop_Preload**: The Electron preload script that exposes the Bridge to the renderer.
- **Bridge**: The narrow, typed, validated object that Desktop_Preload exposes to the renderer through `contextBridge`.
- **Shell**: The application frame in the Web_App: header, navigation, content outlet, global notices and error boundary.
- **Config_Loader**: The startup component that fetches and validates runtime configuration before the Web_App bootstraps.
- **Runtime_Config**: Public, non-secret configuration read at startup (for example the API base URL).
- **Platform_Layer**: The library `libs/frontend/core/platform`: platform detection and one adapter port per native capability.
- **Platform_Port**: A TypeScript interface and Angular injection token for one capability (for example secure storage or camera).
- **Auth_Adapter**: The port defined in `libs/frontend/core/auth` through which all UI code obtains authentication state, tokens and the user context.
- **Session_Strategy**: The per-platform implementation of refresh credential storage and renewal used by the Auth_Adapter (ADR-0008).
- **Route_Guards**: Angular functional guards that gate routes on authentication, role, active organization and organization status.
- **API_Client**: The central HTTP client in `libs/frontend/core/api` through which all Gateway calls pass.
- **Error_Normalizer**: The API_Client component that converts HTTP and network failures into typed `ApiError` values.
- **Gateway**: The PL-002 API Gateway. It is the only backend the frontend calls.
- **Service_Worker**: The Angular service worker (`@angular/service-worker`) used by the web build only.
- **Cache_Exclusion_List**: The list of URL patterns and data classes that must never be stored by the Service_Worker, the HTTP cache, or any client persistence.
- **Design_Tokens**: CSS custom properties defining color, spacing, typography, radius, elevation, motion and breakpoints.
- **UI_Library**: The library `libs/frontend/shared/ui`, containing design-system components and state components (loading, empty, error).
- **Translation_Service**: The runtime i18n service in `libs/frontend/core/i18n`.
- **Format_Service**: The locale-aware and time-zone-aware formatting utilities for dates, numbers and relative time.
- **Session_Scoped_State**: Any in-memory state that depends on the signed-in user or the active organization and must be cleared when either changes.
- **Test_Kit**: The library `libs/frontend/shared/testing`: test doubles, contract fixtures and mock-gateway handlers. It is imported only by tests and tooling.
- **Contract_Fixture**: A recorded or hand-authored example request or response used to develop and test the frontend before PL-002 is complete.
- **E2E_Suite**: The Playwright project `apps/frontend/e2e`.
- **CI_Pipeline**: The GitHub Actions workflow `.github/workflows/ci.yml` and its frontend jobs.
- **Telemetry_Port**: The port through which the frontend would emit privacy-safe performance and error events. It has a no-op implementation by default.
- **Private_Data**: Exact addresses, private coordinates, contact person names, phone numbers, email addresses, access tokens, refresh tokens and OTP values.
- **Disclosure_Response**: A Gateway response that carries `Cache-Control: no-store` because it contains exact address or route data (ADR-0002).
- **Supported_Locale**: One of `en`, `gu`, `hi` (English, Gujarati, Hindi).

## Requirements

### Requirement 1: Frontend project structure and ownership

**User Story:** As a developer, I want a small, fixed set of frontend projects with clear owners, so that I know where code belongs and the library count does not grow without justification.

#### Acceptance Criteria

1. THE Workspace SHALL contain exactly the frontend projects listed in the Library_Catalogue, and each project SHALL declare in its `project.json` the tags `scope:frontend`, one `type:` tag and one `layer:` tag.
2. THE Workspace SHALL expose each frontend library through a single public entry point `src/index.ts`, plus only the secondary entry points that the Library_Catalogue names.
3. THE Workspace SHALL keep all Angular application code, routes and components in the Web_App, the shared libraries and the feature libraries, and SHALL keep the Mobile_Wrapper and the Desktop_Wrapper free of Angular code and business logic.
4. THE Workspace SHALL name frontend import aliases `@pantryloop/frontend/<area>/<name>` and SHALL use the spelling `fulfillment` in every frontend path, alias, route and key.
5. WHEN a project is added to or removed from `libs/frontend`, `apps/frontend` or `tools/fixtures/boundary`, THE Workspace SHALL fail a catalogue check unless the Library_Catalogue is updated in the same change.
6. THE Workspace SHALL provide for each library a README stating its responsibility, public API, allowed dependencies, forbidden dependencies, whether it is app-specific or reusable, and its testing expectations.

### Requirement 2: Module boundary enforcement

**User Story:** As a maintainer, I want boundary rules that fail the build on violations, so that layering, platform isolation and backend isolation cannot erode silently.

#### Acceptance Criteria

1. THE Boundary_Rules SHALL forbid every project tagged `scope:frontend` from depending on any project tagged `scope:shared` or on any backend or service scope, including `libs/backend/common` and `libs/contracts`.
2. THE Boundary_Rules SHALL allow dependencies only in the direction `layer:shared` before `layer:core` before `layer:feature` before `layer:app`, with each layer allowed to depend on itself and on lower layers only.
3. THE Boundary_Rules SHALL forbid a `layer:feature` project from depending on a different `feature:<name>` project.
4. THE Boundary_Rules SHALL forbid imports of `@capacitor/*` outside `libs/frontend/core/platform` and `apps/frontend/mobile`, imports of `electron` outside `apps/frontend/desktop`, and imports of `@supabase/*` anywhere in the frontend, because the Gateway proxies sign-in, refresh and logout (ADR-0008 decision 6).
5. THE Boundary_Rules SHALL forbid direct use of `localStorage`, `sessionStorage`, `indexedDB`, `document.cookie`, `window.open` and `window.location` assignment outside the Platform_Layer.
6. THE Boundary_Rules SHALL forbid feature libraries from importing `HttpClient` and SHALL require them to use the API_Client.
7. THE Boundary_Rules SHALL forbid non-test code from importing `libs/frontend/shared/testing`.
8. THE Boundary_Rules SHALL forbid files in the `desktop-contract` secondary entry point and in `apps/frontend/desktop` from importing `@angular/*`.
9. WHEN a fixture project in `tools/fixtures/boundary` contains a deliberate violation of a rule in this requirement, THE Boundary_Rules SHALL fail lint on that fixture, and a Node test SHALL assert the failure for each rule.
10. WHEN the frontend boundary rules are added, THE Workspace SHALL keep the existing backend boundary fixture test (`pnpm test:boundaries`) passing without change to its assertions.

### Requirement 3: Build, type-check, lint, format and test conventions

**User Story:** As a developer, I want consistent Nx targets and strictness for every frontend project, so that CI gates behave the same for all of them.

#### Acceptance Criteria

1. THE Workspace SHALL provide the Nx targets `lint`, `typecheck` and `test` on every frontend library, and `lint`, `typecheck`, `test` and `build` on every frontend application, so that `nx affected -t lint typecheck test build` selects them.
2. THE Workspace SHALL compile frontend projects from a `tsconfig.frontend.base.json` that extends `tsconfig.base.json`, retains every `strict` family flag, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride` and `noPropertyAccessFromIndexSignature`, and overrides only the module, resolution, library and composite settings that Angular requires.
3. IF a frontend tsconfig disables or weakens any strict flag present in `tsconfig.base.json`, THEN THE CI_Pipeline SHALL fail a configuration test.
4. THE Workspace SHALL enable Angular strict templates, strict injection parameters and strict input access modifiers for every frontend project.
5. THE Workspace SHALL lint frontend templates with the `angular-eslint` accessibility rule set at error severity.
6. THE Workspace SHALL declare all `@angular/*` packages at one version through a single mechanism (a pnpm catalog or equivalent) so that versions cannot drift.
7. WHEN generated API types differ from the committed output, THE CI_Pipeline SHALL fail a `generate:api-types:check` step.
8. THE Workspace SHALL apply the Prettier and `.editorconfig` settings already present in the repository to frontend files, and SHALL ignore generated native projects and generated API types in `.prettierignore`.
9. WHEN the frontend dependency set is installed, THE Workspace SHALL keep `pnpm install --frozen-lockfile`, `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm build` passing for the existing backend projects.

### Requirement 4: Configuration and environments

**User Story:** As a platform engineer, I want public runtime configuration separated from build-time flags and secrets kept out of every bundle, so that one build can run in several environments safely.

#### Acceptance Criteria

1. WHEN the Web_App starts, THE Config_Loader SHALL fetch Runtime_Config, validate it against a Zod schema, and bootstrap the Shell only after validation succeeds.
2. IF Runtime_Config is missing, unreachable or invalid, THEN THE Config_Loader SHALL render a fixed configuration-error page that contains no configuration values and SHALL NOT bootstrap the Shell.
3. THE Web_App SHALL obtain the API base URL, environment name, enabled locales, default locale, default time zone and feature flags exclusively from Runtime_Config and SHALL NOT embed an API base URL in source code or build-time environment files.
4. THE Web_App SHALL limit build-time environment files to non-deployment flags: production mode, Service_Worker enablement, developer tools enablement and platform build target.
5. THE Workspace SHALL ship `config.example.json` containing placeholder values only, and SHALL ignore real per-environment configuration files in git.
6. THE CI_Pipeline SHALL scan every built bundle, the Capacitor web assets and the Electron package for secret patterns (service-role key names, private key headers, bearer token literals and `SERVICE_IDENTITY` names) and SHALL fail on any match.
7. THE Web_App SHALL NOT require, read or ship a Supabase anon key, Supabase URL or service-role key, because the Gateway proxies sign-in, refresh and logout (ADR-0008 decision 6).
8. WHILE the build profile is production, THE Web_App SHALL exclude developer tools, the component gallery route and mock providers from the output.
9. THE Web_App SHALL support at least a `development` profile (Gateway at `http://localhost:3000`, Service_Worker disabled) and a `production` profile (Service_Worker enabled on the web target only).

### Requirement 5: Angular and tooling baseline

**User Story:** As a developer, I want a current, supported Angular baseline compatible with the pinned Node version, so that the frontend does not start life on an end-of-support framework.

#### Acceptance Criteria

1. THE Workspace SHALL pin Angular, Angular CLI build packages, TypeScript, RxJS and zone-related packages to the versions approved in OD-F1, and SHALL record the verification date and source for each pin in `design.md`.
2. THE Web_App SHALL use standalone components, directives and pipes only, and SHALL NOT declare any `NgModule`.
3. THE Web_App SHALL run zoneless change detection and SHALL set `ChangeDetectionStrategy.OnPush` as the default for every component.
4. THE Web_App SHALL build and test on the Node version pinned in `.nvmrc` and `engines`, and the `engines` range SHALL satisfy the minimum Node version of the pinned Angular release.
5. IF the pinned Angular release requires a TypeScript version outside the range accepted by existing backend projects, THEN THE Workspace SHALL NOT merge the frontend until the backend typecheck, lint and test targets pass on that TypeScript version.
6. THE Web_App SHALL consume workspace libraries from source through TypeScript path aliases, and frontend libraries SHALL NOT define a `build` target.
7. THE Web_App SHALL declare no micro-frontend, module federation or iframe composition.

### Requirement 6: Application shell and routing

**User Story:** As a user, I want one consistent application frame with predictable navigation, so that every role sees the same structure.

#### Acceptance Criteria

1. THE Web_App SHALL define one root route table in which every feature area is a lazy-loaded route that uses `loadChildren` with a dynamic import of a feature library entry point.
2. WHEN no feature library is registered, THE Shell SHALL render a role-aware home page that states that no modules are enabled yet, and SHALL render without error.
3. THE Web_App SHALL provide a documented route-registration convention in which each feature declares its path, translation key for the label, required roles, required active-organization status and an icon token, through one `FeatureRouteConfig` type.
4. WHEN an unknown URL is requested, THE Web_App SHALL render a not-found page that offers a link to the home page and SHALL NOT reveal whether a restricted resource exists.
5. WHEN the route changes, THE Shell SHALL move keyboard focus to the main content heading and announce the new page title through a polite live region.
6. THE Web_App SHALL set the document title from a translation key on every route change.
7. THE Web_App SHALL use `canMatch` guards on role-restricted lazy routes so that the chunk of a route the user cannot access is not downloaded, and SHALL treat this as a convenience and never as authorization.
8. THE Web_App SHALL NOT place Private_Data, tokens or identifiers of private resources in router query parameters, fragments or history state.

### Requirement 7: Layout, navigation and responsive behavior

**User Story:** As a user on a phone, tablet or desktop, I want the layout to adapt without losing function, so that I can use PantryLoop on whatever device I have.

#### Acceptance Criteria

1. THE Shell SHALL define four layout breakpoints through Design_Tokens (compact, medium, expanded, large) and SHALL switch navigation between a bottom bar or drawer on compact widths and a side rail or side navigation on expanded widths.
2. THE Shell SHALL build its navigation from the registered `FeatureRouteConfig` entries filtered by the roles and active organization of the current session.
3. WHILE the session has more than one membership, THE Shell SHALL display an active-organization switcher that lists only the memberships returned by the Gateway context.
4. WHEN the user changes the active organization, THE Shell SHALL clear all Session_Scoped_State, re-fetch the context from the Gateway, and navigate to the home page.
5. THE Shell SHALL remain usable at a 320 CSS pixel viewport width and at 200 percent browser zoom without horizontal scrolling of the main content.
6. THE Shell SHALL honor the platform safe-area insets on Capacitor and the window chrome constraints on Electron through the Platform_Layer, and SHALL NOT contain platform-specific branches in feature code.
7. THE Shell SHALL show a persistent but dismiss-free offline banner while the Platform_Layer reports no connectivity.

### Requirement 8: Error handling, loading and empty states

**User Story:** As a user, I want clear and consistent feedback when something is loading, empty or has failed, so that I am never left guessing.

#### Acceptance Criteria

1. THE Web_App SHALL register one global error handler that records the error through the Telemetry_Port after redaction and shows a generic error notice with a copyable support reference that contains only the correlation ID.
2. THE UI_Library SHALL provide loading, empty, error, offline and forbidden state components with a fixed API, each usable inside a card, a list and a full page.
3. WHILE a request is pending longer than the configured loading delay, THE UI_Library loading component SHALL display a progress indicator with an accessible name and `aria-busy` set on the busy region.
4. WHEN a list request succeeds with zero items, THE UI_Library SHALL render the empty state with a title and description supplied by translation keys.
5. WHEN the API_Client returns an `ApiError`, THE UI_Library error component SHALL render a message chosen by the error code through a translation key, and SHALL NOT render the server-supplied `message` text as primary content.
6. IF an unhandled error occurs inside a route component, THEN THE Web_App SHALL contain the failure to the route outlet, keep the Shell and navigation usable, and offer a retry action.
7. THE Web_App SHALL NOT render stack traces, raw server messages or Private_Data in any user-visible error.

### Requirement 9: Theming and design tokens

**User Story:** As a designer and developer, I want a token-based theme, so that visual decisions are changed in one place and brand assets can arrive later.

#### Acceptance Criteria

1. THE UI_Library SHALL define Design_Tokens as CSS custom properties for color roles, spacing scale, typography scale, radius, elevation, motion durations, z-index layers and breakpoints, with no component stylesheet containing a literal color value.
2. THE UI_Library SHALL provide a light theme and a dark theme selected through the `prefers-color-scheme` media query, with a user override persisted through the Platform_Layer preferences port.
3. THE UI_Library SHALL provide a high-contrast adaptation that responds to `forced-colors: active`.
4. WHERE a user sets `prefers-reduced-motion: reduce`, THE UI_Library SHALL disable non-essential animation and transitions.
5. THE UI_Library SHALL wrap the chosen component kit (OD-F3) so that feature libraries import PantryLoop components and do not import the component kit directly.
6. THE UI_Library SHALL mark all logo, icon and color values that are not Product Owner supplied brand assets as placeholders in the token files and in the manifest.
7. THE UI_Library SHALL verify that every foreground and background token pair used for text meets a contrast ratio of 4.5 to 1, and every pair used for large text or interface components meets 3 to 1, through an automated test.

### Requirement 10: Accessibility baseline

**User Story:** As a user with a disability, I want the application to meet WCAG 2.2 level AA, so that I can use every function with a keyboard, a screen reader or magnification.

#### Acceptance Criteria

1. THE Web_App SHALL target WCAG 2.2 level AA for every Shell, UI_Library and authentication screen delivered in PL-001.
2. THE Shell SHALL provide a skip-to-content link as the first focusable element, and landmarks for banner, navigation, main and contentinfo.
3. THE UI_Library SHALL make every interactive component operable by keyboard alone, with a visible focus indicator that is not obscured by sticky headers or footers.
4. THE UI_Library SHALL give every interactive target a size of at least 24 by 24 CSS pixels.
5. THE Web_App SHALL set the `lang` attribute of the document to the active Supported_Locale on every locale change.
6. THE authentication screens SHALL allow pasting into and password-manager filling of the password field and SHALL NOT require a cognitive function test.
7. WHEN a form field fails validation, THE UI_Library SHALL associate the error message with the field through `aria-describedby`, set `aria-invalid`, and move focus to the first invalid field on submit.
8. WHEN an automated axe-core check runs against each PL-001 route state in the E2E_Suite, THE E2E_Suite SHALL report zero violations of impact serious or critical.
9. THE CI_Pipeline SHALL run a manual accessibility checklist as a documented release gate, covering keyboard-only operation, screen reader smoke on one desktop and one mobile reader, 200 percent zoom and 320 pixel reflow.

### Requirement 11: Form validation conventions

**User Story:** As a developer, I want one way to write forms and validation rules, so that forms behave the same everywhere and the server remains the authority.

#### Acceptance Criteria

1. THE `libs/frontend/shared/validation` library SHALL define validation rules as framework-free Zod schemas and SHALL provide a converter from a Zod schema to the form validation mechanism chosen in `design.md`.
2. THE `libs/frontend/shared/forms` library SHALL provide form field components that display label, hint, error and required state consistently and accessibly.
3. WHEN client validation passes and the Gateway rejects the request with `VALIDATION_FAILED`, THE `libs/frontend/shared/forms` library SHALL map the field-level `details` of the error envelope onto the corresponding form controls.
4. THE `libs/frontend/shared/validation` library SHALL treat client validation as a usability aid and SHALL document that the owning service re-validates every input.
5. THE `libs/frontend/shared/forms` library SHALL prevent a double submission by disabling the submit action while a submission is in flight.
6. WHEN a form submits a write that requires an idempotency key, THE API_Client SHALL generate the key once per user-initiated submission and reuse it for any retry of that submission.

### Requirement 12: State management

**User Story:** As a developer, I want a simple, consistent state approach, so that state is easy to reason about, to test and to clear safely.

#### Acceptance Criteria

1. THE Web_App SHALL manage client state with Angular signals held in injectable services scoped to a route, a feature or the root, and SHALL NOT introduce a global store library in PL-001.
2. THE Web_App SHALL fetch server state through the API_Client and expose it to components as read-only signals with explicit loading, error and value states.
3. WHEN the session ends or the active organization changes, THE Web_App SHALL clear every Session_Scoped_State registered with the `SessionScope` registry, and a test SHALL fail if a service holding user data is not registered.
4. THE Web_App SHALL NOT persist server state or Session_Scoped_State to any browser or native storage.
5. THE Web_App SHALL document the escalation criteria under which a feature may adopt NgRx SignalStore (cross-route shared state with several writers, or event-sourced local workflows) and SHALL require a recorded decision before adoption.

### Requirement 13: Internationalization readiness

**User Story:** As a user in Gujarat, I want the interface to be ready for Gujarati and Hindi as well as English, so that language is not a barrier to rescuing food.

#### Acceptance Criteria

1. THE Translation_Service SHALL load translations at runtime from per-scope JSON catalogs, load only the active locale and the English fallback, and load each feature scope lazily with its route.
2. THE Web_App SHALL render all user-visible text through translation keys and SHALL contain no user-visible literal strings in templates or component code, enforced by a lint rule.
3. THE Translation_Service SHALL support ICU message syntax for plurals and parameters, and SHALL forbid string concatenation of translated fragments.
4. WHEN a translation key is missing in the active locale, THE Translation_Service SHALL fall back to English and record a missing-key event through the Telemetry_Port in non-production builds.
5. THE CI_Pipeline SHALL fail when a key used in code is missing from the English catalog, when an English key is unused, or when a catalog contains a key that is not in the English catalog.
6. THE Web_App SHALL ship fonts for Latin, Gujarati and Devanagari scripts that are self-hosted, subset by `unicode-range`, and loaded without any third-party network request.
7. THE Format_Service SHALL format dates, times, numbers and relative times with `Intl` for the locales `en-IN`, `gu-IN` and `hi-IN`, and SHALL use the time zone `Asia/Kolkata` for display unless Runtime_Config overrides it.
8. THE Format_Service SHALL parse and emit API timestamps as UTC ISO 8601 strings and SHALL convert to and from local time only at the display and input boundary.
9. THE Web_App SHALL render without clipping or overlap when text is expanded by 40 percent in the pseudo-locale test build.
10. WHERE the locale catalogs for `gu` and `hi` have not been reviewed by a translator, THE Web_App SHALL list only the reviewed locales in the language selector, and SHALL NOT ship machine-generated translations as reviewed content.

### Requirement 14: Library contracts and dependency hygiene

**User Story:** As a maintainer, I want each library to have a narrow public API and documented dependencies, so that the dependency graph stays acyclic and comprehensible.

#### Acceptance Criteria

1. THE Workspace SHALL keep the frontend project graph free of circular dependencies, verified by a graph test.
2. THE Workspace SHALL restrict each library to the allowed dependencies listed for it in the Library_Catalogue, verified by the fixture and lint rules in Requirement 2.
3. THE `libs/frontend/shared/models` library SHALL contain only types, constants and pure functions with no Angular dependency.
4. THE `libs/frontend/shared/utilities` library SHALL contain only pure functions with no Angular dependency.
5. THE Workspace SHALL provide an Nx generator that scaffolds a feature library with the correct tags, alias, route-registration file, translation scope and test configuration.
6. WHEN a library exports a symbol that the Library_Catalogue does not list as public API, THE CI_Pipeline SHALL fail an API-surface test.

### Requirement 15: Authentication adapter boundary

**User Story:** As a developer, I want one auth interface, so that UI code never depends on how a platform stores or renews a session.

#### Acceptance Criteria

1. THE `libs/frontend/core/auth` library SHALL define an `AuthAdapter` port with the operations `login`, `logout`, `restoreSession`, `refresh`, `getAccessToken`, `switchOrganization`, and the observable state `authState`, `context`, `activeOrganization` and `sessionEvents`.
2. THE `AuthAdapter` SHALL expose authentication state as one of `initializing`, `unauthenticated`, `authenticated`, `refreshing` and `reauthRequired`, and SHALL expose the reason for every transition to `unauthenticated` or `reauthRequired`.
3. THE Auth_Adapter implementations SHALL call only the Gateway endpoints `/api/v1/auth/session`, `/api/v1/auth/refresh`, `/api/v1/auth/logout`, `/api/v1/me` and `/api/v1/me/active-organization` as defined in the integration contract.
4. THE frontend SHALL NOT call Supabase, PostgreSQL, the Supabase Data API or any `/internal/v1` path.
5. THE Auth_Adapter SHALL keep the shape of the port identical across web, Capacitor and Electron, and SHALL select the Session_Strategy by platform detection at startup.
6. THE Auth_Adapter SHALL NOT decode an access token for any authorization decision, and MAY read the `exp` claim of an access token only to schedule a proactive refresh when the Gateway response does not supply an expiry.
7. IF the Gateway does not yet expose an endpoint the Auth_Adapter needs, THEN THE Test_Kit SHALL supply a Contract_Fixture implementation so that development and tests proceed, and THE Auth_Adapter SHALL NOT contain a mock code path in production output.

### Requirement 16: Session and token handling

**User Story:** As a security reviewer, I want tokens held only where each platform can protect them, so that a cross-site scripting bug or a stolen device does not expose long-lived credentials.

#### Acceptance Criteria

1. THE Auth_Adapter SHALL hold the access token in memory only on every platform and SHALL NOT write it to any storage, URL, log, event or error report.
2. WHERE the platform is web, THE Session_Strategy SHALL NOT read or store a refresh token in JavaScript-accessible storage, and SHALL rely on the httpOnly cookie that the Gateway sets, sending credentialed requests only to the Gateway auth endpoints.
3. WHERE the platform is Capacitor, THE Session_Strategy SHALL store the refresh token only through a `SecureStoragePort` implementation backed by iOS Keychain or Android Keystore, and SHALL NOT use `@capacitor/preferences` or web storage for it.
4. WHERE the platform is Electron, THE Session_Strategy SHALL keep the refresh token in the Desktop_Main, encrypted with `safeStorage`, and SHALL perform login, refresh and logout calls to the Gateway from the Desktop_Main so that the refresh token never enters the renderer (OD-F17).
5. IF the Electron `safeStorage` backend is unavailable or reports a plaintext fallback, THEN THE Desktop_Main SHALL refuse to persist the refresh token and THE Auth_Adapter SHALL operate with a memory-only session.
6. WHEN the Gateway rejects a request with `TOKEN_EXPIRED`, THE Auth_Adapter SHALL perform exactly one refresh shared by all concurrent requests, and THE API_Client SHALL replay each affected request at most once.
7. WHEN a refresh fails or is rejected as already used, THE Auth_Adapter SHALL clear in-memory and platform-stored credentials, clear Session_Scoped_State, emit a `sessionEnded` event and transition to `unauthenticated`.
8. THE Auth_Adapter SHALL schedule a proactive refresh before access-token expiry using a safety margin that is a configuration value, and SHALL suspend the schedule while the application is in the background on Capacitor.
9. WHEN the user signs out, THE Auth_Adapter SHALL call `/api/v1/auth/logout`, clear all credentials and Session_Scoped_State even if the call fails, and navigate to the login route.
10. THE Auth_Adapter SHALL keep the storage mechanism of each platform replaceable behind the `SessionStrategy` interface so that a different decision on ADR-0008 changes one implementation file per platform.
11. THE Auth_Adapter SHALL preserve the intended return route only in memory and SHALL accept only same-origin relative paths as a return route.

### Requirement 17: Route guards and 401 and 403 handling

**User Story:** As a user, I want to be sent to sign in when my session ends and to see a clear message when I am not allowed, so that I understand what happened.

#### Acceptance Criteria

1. THE `libs/frontend/core/auth` library SHALL provide functional guards `authGuard`, `guestGuard`, `roleGuard(roles)`, `activeOrganizationGuard` and `organizationStatusGuard`, usable as both `canActivate` and `canMatch`.
2. WHEN an unauthenticated user requests a protected route, THE `authGuard` SHALL redirect to the login route and retain the requested path in memory as the return route.
3. WHEN the API_Client receives `401` with code `UNAUTHENTICATED` from any endpoint other than `/api/v1/auth/session`, THE Web_App SHALL end the session as in Requirement 16.7 and navigate to the login route; WHEN `/api/v1/auth/session` returns it, THE login form SHALL show a generic invalid-credentials message and SHALL NOT navigate.
4. WHEN the API_Client receives `403` with code `FORBIDDEN`, THE Web_App SHALL render the in-place forbidden state, SHALL NOT redirect to login, and SHALL NOT disclose whether the requested resource exists.
5. WHEN the API_Client receives `403` with code `ORGANIZATION_SUSPENDED`, THE Web_App SHALL render the suspended-organization state and SHALL block further write actions for that organization.
6. WHEN the API_Client receives `503` with code `AUTH_PROVIDER_UNAVAILABLE`, THE Web_App SHALL keep the session, show a retryable service-unavailable state and SHALL NOT sign the user out.
7. THE Route_Guards SHALL decide from the current context held by the Auth_Adapter and SHALL NOT be the only access control, because the Gateway and each service re-check every request.

### Requirement 18: Central API client

**User Story:** As a developer, I want every Gateway call to go through one client, so that headers, errors, retries and privacy rules are applied uniformly.

#### Acceptance Criteria

1. THE API_Client SHALL send every request to the API base URL from Runtime_Config with the path prefix `/api/v1` and SHALL reject any request whose path contains `/internal` before sending.
2. THE API_Client SHALL attach `Authorization: Bearer <access token>` from the Auth_Adapter to authenticated requests and SHALL NOT attach it to the Gateway authentication endpoints that do not require it.
3. THE API_Client SHALL generate a new `x-correlation-id` matching `^[A-Za-z0-9._-]{1,128}$` for every outbound request and SHALL expose the response correlation ID on every `ApiError`.
4. WHILE the session has an active organization, THE API_Client SHALL attach `X-Active-Organization-Id` with that organization identifier to every request that targets an organization-scoped route.
5. THE API_Client SHALL set the header `X-Client-Platform` with the value `web`, `capacitor` or `electron` on the auth endpoints only.
6. THE API_Client SHALL send `credentials: include` only on the web platform and only to the Gateway auth endpoints that use the refresh cookie.
7. THE API_Client SHALL send no request body, header or query value containing a token or Private_Data to any origin other than the API base URL origin.
8. THE API_Client SHALL treat a response carrying `Cache-Control: no-store` as a Disclosure_Response and SHALL deliver it to the requesting component only, without storing it in any shared cache, store, log or Telemetry_Port event.
9. THE API_Client SHALL request authenticated resources with a fetch cache mode that bypasses the HTTP cache.
10. THE API_Client SHALL send `Accept-Language` with the active Supported_Locale on every request, and SHALL choose user-visible error text by `code` and never by the server `message`.

### Requirement 19: Error normalization

**User Story:** As a developer, I want every failure expressed as one typed error, so that UI code handles outcomes consistently.

#### Acceptance Criteria

1. THE Error_Normalizer SHALL convert every HTTP error response whose body matches the shared error envelope into an `ApiError` carrying `kind`, `code`, `status`, `correlationId`, `retryable`, optional `details` and an `i18nKey`.
2. THE Error_Normalizer SHALL convert a network failure, a client timeout, a cancellation and a response that does not match the error envelope into `ApiError` values of kind `network`, `timeout`, `cancelled` and `contract` respectively.
3. THE Error_Normalizer SHALL map the stable codes `UNAUTHENTICATED`, `TOKEN_EXPIRED`, `FORBIDDEN`, `ORGANIZATION_SUSPENDED`, `NOT_FOUND`, `VALIDATION_FAILED`, `RATE_LIMITED`, `PAYLOAD_TOO_LARGE`, `UPSTREAM_UNAVAILABLE`, `UPSTREAM_TIMEOUT`, `AUTH_PROVIDER_UNAVAILABLE`, `BAD_REQUEST` and `INTERNAL_ERROR` to distinct kinds, and SHALL map any unrecognized code to the kind `unknown` while preserving the code.
4. WHEN the Error_Normalizer receives a `RATE_LIMITED` response with a `Retry-After` header, THE Error_Normalizer SHALL expose the delay in seconds on the `ApiError`.
5. THE Error_Normalizer SHALL discard every `details` value that does not match the safe shape `Record<string, string | number | boolean | string[]>`, with one exception: for `VALIDATION_FAILED` it SHALL keep an `issues` array whose entries are exactly `{ path: string, message: string }`, the shape the Gateway and every Node service already emit (integration contract section 17). THE Error_Normalizer SHALL NOT include the response body in any log.
6. THE Error_Normalizer SHALL produce the same `ApiError` for the same input regardless of platform.

### Requirement 20: Timeouts, cancellation, retries and idempotency

**User Story:** As a user on an unreliable mobile network, I want requests to fail cleanly or retry safely, so that I never create duplicate donations or reservations by accident.

#### Acceptance Criteria

1. THE API_Client SHALL apply a default timeout per request class, configurable in Runtime_Config, and SHALL surface expiry as an `ApiError` of kind `timeout`.
2. WHEN a component is destroyed or a route navigation supersedes a pending read request, THE API_Client SHALL cancel the request through `AbortSignal`.
3. THE API_Client SHALL retry only `GET` and `HEAD` requests, only on network failure and on status `502`, `503` and `504` and `429`, with a bounded number of attempts and exponential backoff with full jitter.
4. WHEN a retried response is `429` with `Retry-After`, THE API_Client SHALL wait at least the indicated delay, capped at a configured maximum.
5. THE API_Client SHALL NOT automatically retry `POST`, `PUT`, `PATCH` or `DELETE` requests, except the single replay after a successful refresh defined in Requirement 16.6, and only when the request carries an idempotency key.
6. THE API_Client SHALL require an idempotency key argument for every method that creates or mutates state, SHALL send it in the `Idempotency-Key` header, and SHALL reject at compile time a call that omits it unless the caller states an explicit exemption with a reason.
7. THE API_Client SHALL cap the number of concurrent requests per host and SHALL deduplicate identical in-flight `GET` requests.

### Requirement 21: Pagination and typed API contracts

**User Story:** As a developer, I want typed API calls derived from the published contract, so that a contract change breaks the build instead of production.

#### Acceptance Criteria

1. THE `libs/frontend/core/api` library SHALL define a `Page<T>` model and pagination parameters following the convention in integration contract section 18 (request `limit` and `cursor`, response `items` and `nextCursor`), and SHALL isolate that convention behind a `PageAdapter` so that a different server convention changes one file.
2. THE Workspace SHALL generate TypeScript request and response types from the published public OpenAPI description of the Gateway, SHALL commit the generated output under `libs/frontend/core/api/src/generated`, and SHALL NOT hand-edit that directory.
3. THE API_Client SHALL expose typed operations whose path, method, parameters and response types derive from the generated `paths` type.
4. WHERE a public endpoint is not yet in the published OpenAPI description, THE `libs/frontend/shared/models` library SHALL hold a hand-written type marked `TEMPORARY` that cites the missing contract, and a contract test SHALL fail when the generated types later conflict with it.
5. THE `libs/frontend/core/api` library SHALL validate at runtime only the error envelope and the auth and context responses, and SHALL trust the typed shape of other successful responses.
6. THE frontend SHALL NOT import `@pantryloop/contracts` or any other backend library at runtime or at compile time.

### Requirement 22: Progressive web app installability and update lifecycle

**User Story:** As a user on the web, I want to install PantryLoop and receive updates predictably, so that I always run a supported version without losing work.

#### Acceptance Criteria

1. THE Web_App SHALL ship a web app manifest with `id`, `name`, `short_name`, `start_url`, `scope`, `display: standalone`, `theme_color`, `background_color`, `lang` and icons of 192 and 512 pixels including a maskable icon.
2. WHERE the build target is web and the profile is production, THE Web_App SHALL register the Service_Worker, and the Capacitor and Electron builds SHALL NOT register it.
3. WHEN the Service_Worker reports a ready new version, THE Web_App SHALL show a non-blocking update notice and SHALL apply the update only on user action or at sign-out, and SHALL NOT reload the page while a form has unsaved input.
4. WHEN the Service_Worker reports an unrecoverable state, THE Web_App SHALL prompt the user to reload.
5. THE Web_App SHALL check for a new version when the application returns to the foreground and at a configured interval.
6. THE CI_Pipeline SHALL run a Lighthouse installability check against the production web build and SHALL fail when the manifest or Service_Worker criteria are not met.

### Requirement 23: Offline behavior and cache exclusion

**User Story:** As a donor or NGO coordinator with a weak connection, I want the app to say clearly that I am offline, so that I never act on stale reservation or pickup information.

#### Acceptance Criteria

1. THE Service_Worker configuration SHALL cache only the versioned application shell assets and static assets, and SHALL define no `dataGroups`.
2. THE Service_Worker SHALL NOT store any response from `/api/`, any response carrying `Cache-Control: no-store`, any Disclosure_Response, any authenticated response, any private organization data, or any response to a request carrying an `Authorization` header.
3. THE CI_Pipeline SHALL parse the generated `ngsw.json` and SHALL fail when it contains a `dataGroups` entry, an asset or navigation pattern that matches `/api/`, or a pattern outside the Cache_Exclusion_List rules recorded in ADR-0009.
4. WHEN the E2E_Suite signs in with the mocked Gateway and exercises authenticated calls, THE E2E_Suite SHALL assert that no Cache Storage entry and no IndexedDB record contains an `/api/` request or response.
5. WHILE the Platform_Layer reports no connectivity, THE Web_App SHALL show the offline state in place of any view that depends on server data, and SHALL NOT render previously loaded donation, reservation, pickup or delivery data as current.
6. WHILE the Platform_Layer reports no connectivity, THE Web_App SHALL disable actions that mutate server state and SHALL explain why, and SHALL NOT queue mutations for later submission.
7. WHEN connectivity returns, THE Web_App SHALL re-fetch the data of the visible view from the Gateway before showing it as current.
8. THE Web_App SHALL NOT use background sync, periodic sync or push-driven prefetch in PL-001.

### Requirement 24: Platform adapter ports

**User Story:** As a developer of a feature, I want platform differences hidden behind interfaces, so that feature code is identical on web, mobile and desktop.

#### Acceptance Criteria

1. THE Platform_Layer SHALL define Platform_Ports for platform detection, secure storage, preferences storage, camera, geolocation, network status, permissions, external links, push notification readiness, application lifecycle and window or safe-area information.
2. THE Platform_Layer SHALL provide a web implementation of every port as the default, and SHALL provide Capacitor and Electron implementations loaded by dynamic import after platform detection.
3. WHEN the application runs on web, THE Platform_Layer SHALL NOT download Capacitor plugin or Electron bridge code.
4. THE Platform_Layer SHALL return a typed `unavailable` result, and SHALL NOT throw, when a port operation is not supported on the current platform.
5. THE preferences port SHALL accept only keys from a closed allowlist and SHALL refuse values for any key classified as Private_Data or credential.
6. THE secure storage port SHALL report its security level (`os-keystore`, `memory-only` or `none`) so that callers can refuse to persist a credential when the level is insufficient.
7. THE external-link port SHALL open only `https:` URLs, and SHALL open them with `noopener` semantics outside the application window on every platform.
8. THE push readiness port SHALL define registration, permission state and a received-notification event, SHALL contain no provider, and SHALL carry only opaque identifiers in notification payload handling, never Private_Data.

### Requirement 25: Capacitor integration

**User Story:** As a mobile user, I want an Android and iOS app that runs the same interface as the web, so that I get the same features with native capabilities where needed.

#### Acceptance Criteria

1. THE Mobile_Wrapper SHALL package the Web_App production build built with the native build configuration and SHALL contain no business logic and no Angular code.
2. THE Mobile_Wrapper SHALL commit its `capacitor.config.ts`, its `android` project and its `ios` project, and SHALL exclude build outputs, dependency folders and signing material through `.gitignore`.
3. THE Mobile_Wrapper configuration SHALL set no `server.url` in any committed profile, SHALL disallow cleartext traffic, and SHALL keep `allowNavigation` empty or limited to the Gateway origin.
4. THE Mobile_Wrapper Android project SHALL set `allowBackup` to false, `usesCleartextTraffic` to false, and SHALL declare only the permissions that the delivered adapters require.
5. THE Mobile_Wrapper iOS project SHALL keep App Transport Security enabled and SHALL declare only the usage descriptions that the delivered adapters require.
6. THE Mobile_Wrapper SHALL NOT contain signing keys, keystores, provisioning profiles, push provider configuration files or store credentials, and SHALL document where each is supplied at release time (PL-014).
7. WHEN a Capacitor adapter requires an operating system permission, THE Platform_Layer permissions port SHALL present a rationale dialog before the operating system prompt, SHALL handle a denied and a permanently denied state, and SHALL offer a route to application settings.
8. THE Mobile_Wrapper SHALL provide a CI check that `cap sync` leaves no uncommitted change and that the committed native configuration meets criteria 3, 4 and 5.

### Requirement 26: Electron process security

**User Story:** As a desktop user, I want the desktop app to isolate web content from the operating system, so that a rendering bug cannot take over my computer.

#### Acceptance Criteria

1. THE Desktop_Main SHALL create every window with `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`, `allowRunningInsecureContent: false`, `webviewTag: false` and `nodeIntegrationInWorker: false`.
2. THE Desktop_Main SHALL load the Web_App from a privileged custom protocol or a verified local origin chosen in OD-F9, SHALL resolve file requests only inside the packaged application directory, and SHALL reject path traversal.
3. THE Desktop_Main SHALL deny every `window.open` and new-window request, and SHALL pass `https:` URLs that satisfy the external-link policy to the operating system browser through `shell.openExternal`.
4. THE Desktop_Main SHALL cancel every navigation of any frame to an origin other than the application origin and the Gateway API origin used for requests.
5. THE Desktop_Main SHALL deny all `<webview>` attachment and every permission request except those explicitly allowlisted with a recorded reason, and SHALL allowlist none in PL-001.
6. THE Desktop_Main SHALL apply a Content-Security-Policy through response headers and the document, with `default-src 'self'`, `object-src 'none'`, `base-uri 'self'`, `frame-ancestors 'none'`, and `connect-src` limited to the application origin and the Runtime_Config API origin.
7. THE Desktop_Wrapper packaging SHALL disable the Electron fuses `RunAsNode`, `EnableNodeOptionsEnvironmentVariable` and `EnableNodeCliInspectArguments`, and SHALL enable `OnlyLoadAppFromAsar` and `EnableEmbeddedAsarIntegrityValidation`.
8. THE Desktop_Wrapper SHALL NOT expose `ipcRenderer`, `require`, `process`, `fs`, `shell` or any generic channel-invoking function to the renderer.

### Requirement 27: Electron IPC and bridge

**User Story:** As a security reviewer, I want every message between renderer and main to be allowlisted and validated, so that a compromised renderer has a minimal attack surface.

#### Acceptance Criteria

1. THE Desktop_Preload SHALL expose one `Bridge` object through `contextBridge.exposeInMainWorld` whose methods map one-to-one onto channels in a closed allowlist defined in the `desktop-contract` secondary entry point.
2. WHEN the Desktop_Main receives an IPC message, THE Desktop_Main SHALL verify that the sender frame is the main frame of a window it created and that the frame URL origin equals the application origin before handling the message.
3. WHEN the Desktop_Main receives an IPC message, THE Desktop_Main SHALL validate the payload against the Zod schema registered for that channel and SHALL reject an invalid payload with a stable error code.
4. IF an IPC message arrives on a channel that is not in the allowlist, THEN THE Desktop_Main SHALL ignore it, SHALL log the channel name only, and SHALL return no data.
5. THE Desktop_Main SHALL return from every IPC handler only data that matches the response schema registered for that channel, and SHALL NOT return filesystem paths, environment variables or process information.
6. THE `desktop-contract` secondary entry point SHALL be the single source of channel names, request schemas and response schemas used by the Desktop_Preload, the Desktop_Main and the renderer adapter, and SHALL contain no Angular or Electron import.
7. THE Desktop_Main SHALL expose no IPC channel that returns a refresh token or an access token to the renderer, other than the access token returned by an authentication channel, which SHALL expire with the session.

### Requirement 28: Electron packaging and update readiness

**User Story:** As a release engineer, I want reproducible desktop builds for each operating system without secrets in the repository, so that releasing later is a configuration step and not a redesign.

#### Acceptance Criteria

1. THE Desktop_Wrapper SHALL bundle the Desktop_Main and Desktop_Preload into single files with no runtime `node_modules` dependency other than `electron`, and SHALL package them with the Web_App production build through the tool chosen in OD-F7.
2. THE Desktop_Wrapper SHALL define unsigned local package targets for Windows (NSIS), macOS (dmg and zip) and Linux (AppImage and deb), and SHALL NOT contain signing certificates, notarization credentials, update-server credentials or store credentials.
3. THE Desktop_Wrapper SHALL define signing, notarization and update-channel configuration as environment-variable references that are unset by default, so that PL-014 supplies them at release time.
4. THE Desktop_Wrapper SHALL include an auto-update port and a disabled implementation, and SHALL NOT contact an update server in PL-001.
5. THE Desktop_Wrapper SHALL store the encrypted refresh token under the operating system user data directory with permissions limited to the current user.
6. THE CI_Pipeline SHALL produce an unpacked Linux package on every frontend change and SHALL run the Windows and macOS unpacked builds on a scheduled or manual workflow.

### Requirement 29: Client-side privacy and disclosure handling

**User Story:** As a donor, I want my exact address and contact details to stay private, so that only authorized collectors see them for a purpose and a limited time.

#### Acceptance Criteria

1. THE Web_App SHALL render no exact address, private coordinate, contact person, phone number or email address in any marketplace or listing view, because the API contract supplies none, and the shared view-model types for marketplace data SHALL contain no such field.
2. THE `libs/frontend/shared/models` library SHALL separate public location types from private location types so that no single type contains both.
3. THE API_Client SHALL NOT place Private_Data or disclosure identifiers in URLs, query strings or fragments, and SHALL send Private_Data only in request bodies over HTTPS.
4. WHEN a view displays a Disclosure_Response, THE Web_App SHALL hold the data in component memory for the lifetime of the view, SHALL clear it when the view is destroyed, the session ends or the grant is reported expired, and SHALL NOT copy it into any shared service, store, log, analytics event or Service_Worker cache.
5. THE Web_App SHALL NOT include Private_Data in any local notification, push payload handler, page title, document history entry, clipboard operation or screenshot-visible task switcher preview on platforms where the operating system supplies a privacy-screen hook.
6. THE Telemetry_Port and the console logger SHALL redact tokens, email addresses, phone numbers and address-like fields from every event, using a redaction function covered by property tests.
7. THE Web_App SHALL show phone numbers and email addresses only where a later feature spec defines an explicit reveal action with consent, and PL-001 SHALL provide no component that renders them by default.

### Requirement 30: Unit, component and shared test tooling

**User Story:** As a developer, I want fast tests with shared fakes, so that every library is tested the same way and PL-001 can proceed before PL-002 is finished.

#### Acceptance Criteria

1. THE Workspace SHALL run unit and component tests with the Angular unit-test builder using Vitest, and SHALL run property-based tests with fast-check at a minimum of 100 iterations each.
2. THE Test_Kit SHALL provide a fake `AuthAdapter`, a fake Platform_Port set, a mock-gateway handler library with Contract_Fixtures, a deterministic clock and ID generator, and an accessibility test helper.
3. THE Test_Kit SHALL be excluded from every production and native build output, verified by a bundle-content test.
4. WHEN a Contract_Fixture is added for an endpoint that the published OpenAPI description covers, THE CI_Pipeline SHALL validate the fixture against that description.
5. THE Workspace SHALL define a coverage report per library without a global numeric gate in PL-001, and SHALL record baseline coverage after the first complete run so a later spec can set a threshold.

### Requirement 31: End-to-end testing

**User Story:** As a QA engineer, I want browser-level tests that run without the backend, so that the frontend can be verified before the services exist and extended into the full workflow later.

#### Acceptance Criteria

1. THE E2E_Suite SHALL run against the production web build served locally with a mocked Gateway implemented through Playwright network interception and the Test_Kit handlers.
2. THE E2E_Suite SHALL cover sign-in, session restore on reload, token expiry with refresh, refresh failure, sign-out, forbidden state, suspended-organization state, offline state and configuration error.
3. THE E2E_Suite SHALL run axe-core against each covered route state and fail on serious or critical violations.
4. THE E2E_Suite SHALL provide a multi-context fixture that opens a donor session and an NGO session in separate browser contexts, so that later specs implement the donor, NGO, fulfillment and verified-impact workflow tests defined in `testing.md` on top of it, for both self-pickup and delivery.
5. WHEN Playwright runs on a pull request, THE CI_Pipeline SHALL run the E2E_Suite on Chromium and, for the sign-in smoke test, on WebKit and Firefox.
6. THE E2E_Suite SHALL NOT use real Supabase credentials, real Gateway endpoints or any secret, and SHALL generate every fake token inside the test.

### Requirement 32: Platform smoke and security tests

**User Story:** As a release engineer, I want automated checks that the mobile and desktop wrappers are configured safely, so that a security setting cannot regress unnoticed.

#### Acceptance Criteria

1. THE CI_Pipeline SHALL run Capacitor smoke tests that verify `cap sync` produces no drift, the committed Android and iOS configuration meets Requirement 25, and the web assets in the native projects contain no Service_Worker registration.
2. THE CI_Pipeline SHALL run Electron unit tests for the IPC sender validator, the IPC payload validators, the navigation policy, the external-link policy, the protocol path resolver and the permission handler.
3. THE CI_Pipeline SHALL run an Electron Playwright smoke test that launches the built application and asserts that `require`, `process` and `ipcRenderer` are undefined in the renderer, that a non-allowlisted IPC channel is rejected, that navigation to an external origin is blocked, that `window.open` is denied, and that the CSP header is present.
4. THE CI_Pipeline SHALL inspect the packaged Electron binary and fail when a required fuse in Requirement 26.7 is not set.
5. WHEN a Platform_Port web implementation is used in a unit test, THE Platform_Layer SHALL pass the same port contract test suite as the Capacitor and Electron implementations, run against fakes of the native APIs.

### Requirement 33: Performance and monitoring readiness

**User Story:** As a product owner, I want size and speed budgets and a safe path to monitoring, so that the app stays fast on low-end phones and never leaks personal data to a tool.

#### Acceptance Criteria

1. THE Web_App build SHALL enforce initial bundle and per-lazy-route budgets, whose starting values task 28.7 records in `design.md` as proposals and SHALL be recalibrated against the first measured build.
2. WHEN the initial budget is exceeded, THE CI_Pipeline SHALL fail the build.
3. THE Web_App SHALL load route code, translation catalogs and locale fonts lazily so that the first view downloads only what it needs.
4. THE Telemetry_Port SHALL accept only typed events from a closed list, SHALL use route templates and never concrete URLs with identifiers, and SHALL drop any field that the redaction function marks sensitive.
5. THE Web_App SHALL ship with the no-op Telemetry_Port implementation, and SHALL NOT include a third-party analytics or error-reporting script in PL-001.
6. THE CI_Pipeline SHALL run Lighthouse against the production build on a mobile profile and report Core Web Vitals proxies, as a non-blocking report until a threshold decision is recorded (OD-F13).

### Requirement 34: Continuous integration

**User Story:** As a maintainer, I want the frontend gates to run in the existing pipeline, so that failing privacy, boundary, lifecycle or security checks block merging.

#### Acceptance Criteria

1. THE CI_Pipeline SHALL run format, lint, strict typecheck, unit and component tests and builds for affected frontend projects through `nx affected`, as it does for backend projects.
2. THE CI_Pipeline SHALL run the boundary fixture test, the catalogue check, the translation-key check, the API-types drift check, the bundle secret scan, the `ngsw.json` check, the Capacitor smoke tests and the Electron tests.
3. THE CI_Pipeline SHALL run the E2E_Suite as a required check on pull requests that change frontend projects or `libs/contracts`.
4. THE CI_Pipeline SHALL use only throwaway values for test configuration and SHALL NOT read repository secrets for frontend jobs.
5. THE CI_Pipeline SHALL run the existing backend jobs unchanged, and a failing frontend job SHALL NOT be bypassed by a passing backend job.
6. THE CI_Pipeline SHALL run the frontend dependency audit at the same severity threshold as the existing Node audit.

### Requirement 35: Storybook decision and component gallery

**User Story:** As a designer, I want a way to view and review shared components, so that visual consistency can be checked without running a feature.

#### Acceptance Criteria

1. THE Workspace SHALL NOT include Storybook in PL-001 (decision OD-F12 pending), and SHALL record the criteria that trigger reconsideration.
2. WHERE the build profile is development, THE Web_App SHALL provide a component gallery route that renders every UI_Library component in each state and theme and locale.
3. THE component gallery SHALL be covered by the E2E_Suite axe check and SHALL be absent from production output, verified by a bundle-content test.

### Requirement 36: Parallel development against PL-002 contracts

**User Story:** As a project lead, I want PL-001 to proceed before PL-002 is complete, so that the two specs do not block each other.

#### Acceptance Criteria

1. THE Test_Kit SHALL contain Contract_Fixtures and mock-gateway handlers for `/api/v1/auth/session`, `/api/v1/auth/refresh`, `/api/v1/auth/logout`, `/api/v1/me`, `/api/v1/me/active-organization` and every error code in Requirement 19.3, shaped from the integration contract.
2. THE Workspace SHALL mark each task that depends on a published PL-002 artifact, and SHALL state for each the fixture that lets it proceed.
3. WHEN PL-002 publishes its OpenAPI description, THE Workspace SHALL run a reconciliation task that validates every Contract_Fixture against it and replaces `TEMPORARY` models with generated types.
4. THE Workspace SHALL record every difference found between a Contract_Fixture and the published contract as a change request on PL-002 and SHALL NOT edit PL-002 files.

### Requirement 37: Documentation and developer setup

**User Story:** As a new developer, I want accurate setup and conventions documents, so that I can run and extend the frontend quickly.

#### Acceptance Criteria

1. THE Workspace SHALL extend `docs/deployment/developer-setup.md` with frontend setup, the commands to serve, test, build, package and run each platform wrapper, and the toolchain prerequisites for Android, iOS and Electron.
2. THE Workspace SHALL provide `docs/architecture/frontend.md` summarizing the architecture, the Library_Catalogue, and the conventions for routes, state, forms, translations and platform adapters.
3. THE Workspace SHALL update `apps/frontend/*/README.md` files so that none states that the project is a placeholder.
4. THE Workspace SHALL record in ADR-0009 and ADR-0010 the decisions that this spec proposes, and SHALL mark both Proposed.

## Non-functional requirements

- NFR-1. THE Web_App SHALL meet the performance budgets of Requirement 33 on a mid-range Android device profile over a throttled 4G connection.
- NFR-2. THE Web_App SHALL support the browsers in the Angular baseline for the pinned release, the Android WebView and iOS WebKit versions supported by the pinned Capacitor release, and the Chromium version bundled in the pinned Electron release.
- NFR-3. THE frontend source SHALL contain no `any` type without a justified comment, consistent with `coding-standards.md`.
- NFR-4. THE frontend SHALL store and exchange timestamps in UTC and display them in the user's locale and the configured time zone.
- NFR-5. THE frontend SHALL log in structured JSON form through a logger that redacts sensitive fields, and SHALL include the correlation ID of the request in every log line about a request.
- NFR-6. THE frontend SHALL use no cloud resource, SHALL NOT provision infrastructure, and SHALL NOT call any third-party service at runtime other than the Gateway and signed file URLs issued by backend services.

## Out of scope

- Donation, marketplace, matching, reservation, fulfillment, delivery, admin and impact screens and their state.
- Business AI user interface (the donor listing assistant belongs to a later spec).
- Backend services, the Gateway, a new authentication backend, Supabase provisioning and any cloud provisioning.
- Store publishing, code signing, notarization, update servers, push provider selection and mobile and desktop release builds (PL-014).
- Real localization content for Gujarati and Hindi, beyond the infrastructure and shell strings supplied under OD-F5.
- Maps (Leaflet and OpenStreetMap integration belongs to the first feature spec that needs a map).

## Open decisions for the Product Owner

Each item lists options and a recommendation. None is approved. Details and trade-offs are in `design.md`, section Open decisions.

| ID | Decision | Recommendation |
|---|---|---|
| OD-1 | Session and token storage model (ADR-0008, integration contract OD-1) | Option C of ADR-0008: native secure storage on Capacitor and Electron, Gateway-set httpOnly cookie on web. PL-001 builds all three behind one port so the decision can still change. |
| OD-F1 | Angular version: 22.3.x (needs TypeScript 6.0 workspace-wide and Node 24.15 or later) or 21.2.x (TypeScript 5.9, no workspace change, shorter remaining support) | 21.2.x. 22.x needs TypeScript `>=6.0 <6.1` ([angular.dev](https://angular.dev/reference/versions), checked 2026-11-26), which would change the locked backend baseline. Task 1 is a spike that confirms 21.2.x. 22.x is a separate Product Owner decision with its own TypeScript-upgrade spec. |
| OD-F3 | Component kit: Angular Material and CDK wrapped by `shared/ui`, or Angular Aria with custom components | Angular Material and CDK wrapped by `shared/ui`. |
| OD-F4 | State management: signals in services, or NgRx SignalStore from the start | Signals in services, with documented escalation criteria. |
| OD-F5 | i18n library (Transloco or `@angular/localize`) and who supplies reviewed Gujarati and Hindi text | Transloco. Enable `gu` and `hi` in the selector only after reviewed catalogs exist. |
| OD-F6 | API client: types-only generation plus typed wrapper, or full client generation | Types-only generation with `openapi-typescript` plus a typed wrapper. |
| OD-F7 | Electron packaging tool: electron-builder or Electron Forge | electron-builder, bundling main and preload to single files. |
| OD-F8 | Capacitor secure-storage plugin | Select by the criteria in `design.md` in a decision task before implementation. |
| OD-F9 | Renderer origin for Electron and Capacitor (custom protocol and hostnames) so the Gateway CORS allowlist can include them | `app://pantryloop` for Electron. For Capacitor, the default schemes of the installed version (`capacitor://` on iOS, `https://` on Android) with an explicit non-generic `server.hostname`, confirmed in task 1. The Gateway allowlist (integration contract section 14) lists the confirmed values. |
| OD-F10 | Production web topology (same-site subdomains for the app and the Gateway) | Same registrable domain for the web app and the Gateway, subject to domain ownership. |
| OD-F11 | Add `libs/frontend/core/i18n`, `libs/frontend/shared/testing` and `apps/frontend/e2e`, which `structure.md` does not list | Accept the three additions; each removes a dependency cycle or isolates test-only code. |
| OD-F12 | Storybook | No for PL-001, with a development-only component gallery. |
| OD-F13 | Performance budget numbers and Core Web Vitals thresholds | Accept the proposed starting values, recalibrate after the first build. |
| OD-F14 | Telemetry and error-reporting vendor | None in PL-001. |
| OD-F15 | Brand assets (logo, icon set, palette, typefaces) | Placeholders until supplied. |
| OD-F16 | Gateway-side conventions PL-001 needs: `Idempotency-Key` header, pagination shape, error-code catalogue, `permissions` in `/me` | Applied in the cross-review to PL-002 and the integration contract (sections 14, 17, 18), except `permissions` in `/me`, which is deferred (PL-002 OD-10). See `design.md`, Cross-spec change requests. |
| OD-F19 | How a `PLATFORM_ADMIN` and an account-disabled state appear in the `/me` response (PL-002 OD-9). The `Membership` type has an organization type that a platform admin does not have | PL-003 decides. PL-001 guards and the `RequestContext` type must tolerate a context with zero memberships and an optional top-level platform role. |
| OD-F17 | Electron main process owns the session (stricter than ADR-0008 decision 3) | Accept. |
| OD-F18 | Minimum supported OS and browser versions | Follow the Angular, Capacitor and Electron baselines of the pinned releases. |


## Amendment A1 (post-implementation review)

Status: DRAFT, proposal. Added after tasks 1 to 44 were implemented. Nothing above this heading has been edited. The supplied archive has been inspected; see `docs/architecture/frontend-cuba-inspection.md`. Amendment A2 initially recorded OD-F20 option (a); the Product Owner's later Amendment A3 supersedes it with a clean-room PantryLoop layout using the existing OD-F3 foundation. OD-F21 remains unverified, and no CUBA content is used.

### A1.1 Trigger

The Product Owner's new brief makes the CUBA Angular Theme the mandatory primary UI foundation. PL-001 implemented Angular Material and CDK behind `libs/frontend/shared/ui` under OD-F3. The archive was supplied and inspected after this amendment was drafted; findings are recorded in `docs/architecture/frontend-cuba-inspection.md`. Locked decisions that stay in force: pnpm 12.5.1, Node 24, Angular 21.2.x (OD-F1), TypeScript 5.9.x.

### A1.2 Additional glossary terms

- **CUBA_Theme**: The CUBA Angular Theme named in the Product Owner's brief.
- **CUBA_Archive**: The original ZIP file of the CUBA_Theme as supplied by the Product Owner.
- **CUBA_Working_Copy**: An extracted copy of the CUBA_Archive stored outside the repository working tree, used only for inspection.
- **Inspection_Report**: The document `docs/architecture/frontend-cuba-inspection.md` that records the findings of the CUBA source inspection.
- **Reuse_Matrix**: The table inside the Inspection_Report that maps each CUBA layout and component to a reuse decision.
- **Integration_Recommendation**: The section of the Inspection_Report that compares the three options of OD-F20 and recommends one.
- **Design_System_Document**: The document `docs/architecture/frontend-design-system.md`.

### A1.3 Brief coverage table

Each row of the Product Owner's new brief was checked against the existing requirements. "Covered" means no new requirement is added.

| Brief item | Existing requirement IDs | Existing tasks | Result |
|---|---|---|---|
| Branding (logo, icons, palette) | 9.1, 9.6, OD-F15 (placeholders until supplied) | 15.1, 15.3 | Covered for token and placeholder handling. Gap: no written guide for applying a brand and no mapping to the chosen UI foundation. Added as Requirement 41. |
| Design system | 9.1 to 9.7, 35 (component gallery), OD-F12 | 15.x, 28.8 | Covered for tokens, themes and gallery. Gap: no design-system document. Added as Requirement 41. |
| Header and sidebar navigation | 6.3, 7.1, 7.2, 7.3, 7.7, 10.2 | 25.1, 25.2, 25.5, 25.7 | Covered. Layout visuals may change under OD-F20, behavior requirements stay. |
| Responsive layouts | 7.1, 7.5, 7.6, 13.9 | 25.5, 11.8 | Covered. |
| Localization readiness en, gu, hi | 13.1 to 13.10, glossary Supported_Locale, OD-F5 | 11.x | Covered. |
| PWA | 22.1 to 22.6 | 31.x | Covered. |
| Offline | 23.1 to 23.8, 7.7 | 32.x, 33.x | Covered. |
| Camera adapter | 24.1, 24.2, 24.4 | 10.1, 10.2, 40.4 | Covered. |
| Location (geolocation) adapter | 24.1, 24.2, 24.4 | 10.1, 10.2, 40.4 | Covered. |
| Secure-storage adapter | 24.1, 24.6, 16.x, OD-F8 | 10.2, 40.3, 37.4 | Covered. |
| Notification adapter | 24.1 and 24.8 (push readiness: registration, permission state, received-notification event, no provider) | 10.1 | Partly covered. Local and in-app notification display scope is not decided (`business-rules.md` lists notification scope as not decided) and 23.8 excludes push-driven work. No requirement added. Recorded as OD-F22. |
| Unit, component and E2E testing | 10.8, 30.1 to 30.5, 31.1 to 31.6, 32.1 to 32.5 | 3.7, 13.x, 42.x | Covered. |
| CUBA as mandatory primary UI foundation | None. OD-F3 and Requirement 9.5 chose Angular Material. | 15.1 | Conflict. Added as Requirements 38 to 40 and 42. |
| CUBA source inspection, reuse matrix, integration recommendation | None | None | Added as Requirements 39 and 40. Inspection report is recorded; OD-F20 option (a) is decided and OD-F21 remains open. |

### A1.4 Additional requirements

### Requirement 38: Change control for the UI foundation conflict

**User Story:** As the Product Owner, I want the conflict between the implemented Angular Material foundation and the mandatory CUBA foundation handled as a change-control item, so that a locked decision is not changed silently.

#### Acceptance Criteria

1. THE Workspace SHALL record the OD-F3 and CUBA_Theme conflict as change-control item CC-PL001-01 in the design amendment and in a Proposed ADR, stating why the change is requested, the affected requirements, libraries and tests, and the alternatives (adopt CUBA_Theme fully, use CUBA_Theme as a styling and layout reference over the existing Angular Material kit, keep Angular Material and document the exception).
2. WHILE OD-F20 has no recorded Product Owner decision, THE Workspace SHALL keep Angular Material and the existing `libs/frontend/shared/ui` wrapper unchanged.
3. WHILE OD-F20 has no recorded Product Owner decision, THE Workspace SHALL add no CUBA_Theme code, style, asset or dependency to any project.
4. WHEN the Product Owner records a decision on OD-F20, THE Workspace SHALL record it as a further amendment that cites CC-PL001-01 and SHALL leave the original OD-F3 text unchanged.
5. WHEN OD-F20 selects an option other than keeping Angular Material, THE Workspace SHALL add a migration task list as a further amendment before any code change.

### Requirement 39: CUBA source inspection

**User Story:** As a technical lead, I want a documented inspection of the CUBA source before any adoption decision, so that the decision rests on evidence about compatibility, licensing and quality.

#### Acceptance Criteria

1. WHILE the CUBA_Archive has not been supplied, THE Workspace SHALL treat Requirements 39 and 40 as BLOCKED and SHALL record no inspection finding.
2. WHEN the Product Owner supplies the CUBA_Archive, THE Workspace SHALL record its file name, size in bytes and SHA-256 checksum in the Inspection_Report before extraction.
3. THE Workspace SHALL keep the CUBA_Archive byte-identical to the supplied file, and SHALL perform every inspection step on the CUBA_Working_Copy.
4. THE Workspace SHALL store the CUBA_Working_Copy outside the repository working tree and SHALL NOT commit CUBA_Theme files unless OD-F21 records that the licence permits it.
5. THE Inspection_Report SHALL record, with file-path evidence, a finding for each of these dimensions: Angular version; TypeScript version and compatibility with 5.9.x; runtime and development dependencies with versions; licence terms (permitted use, redistribution, number of projects or seats, attribution); layouts; components; navigation; styling and theming mechanism; routing; state management; build configuration; Nx compatibility; Capacitor compatibility; Electron compatibility.
6. THE Inspection_Report SHALL label each dimension `verified`, `not applicable` or `unverified`, and SHALL NOT label a dimension `verified` without file-path evidence.
7. IF the CUBA_Theme Angular major version differs from the Angular version locked by OD-F1, THEN THE Inspection_Report SHALL record the difference as a conflict and SHALL NOT recommend changing the Angular version except through OD-F1 change control.
8. THE Inspection_Report SHALL record the result of attempting an install and an Angular build of the CUBA_Working_Copy with pnpm 12.5.1 on Node 24.
9. THE Inspection_Report SHALL list each CUBA_Theme characteristic that conflicts with an existing requirement, citing the requirement ID, for these checks: `NgModule` use (5.2), zone-based change detection (5.3), runtime requests to third-party hosts including fonts and scripts (NFR-6, 13.6), literal color values in component styles (9.1), WCAG 2.2 AA results (10.1), bundle size (33.1) and `localStorage` or `document.cookie` use (2.5).

### Requirement 40: Reuse matrix and integration recommendation

**User Story:** As the Product Owner, I want a reuse matrix and a recommendation with trade-offs, so that I can choose how CUBA is integrated.

#### Acceptance Criteria

1. THE Reuse_Matrix SHALL contain one row per CUBA_Theme layout and per CUBA_Theme component that the Shell, the authentication screens, the state components or the form fields of PL-001 need.
2. THE Reuse_Matrix SHALL give for each row the existing PL-001 counterpart, the accessibility status against WCAG 2.2 AA, the mapping to Design_Tokens, the localization readiness for `en`, `gu` and `hi`, any Capacitor or Electron concern, and one decision from `reuse as is`, `adapt`, `reference only` or `reject`, with a rationale.
3. THE Integration_Recommendation SHALL compare the three options of OD-F20 on correctness against existing requirements, accessibility, bundle size, licensing, effort, and reversibility, and SHALL recommend one option.
4. THE Integration_Recommendation SHALL list every existing requirement, library, test and task that changes under each option, including at least Requirements 5.2, 5.3, 9, 10, 13.6, 33 and NFR-6 and the libraries `shared/ui`, `shared/forms` and `core/layout`.
5. THE Integration_Recommendation SHALL state that it takes effect only after the Product Owner records a decision on OD-F20.
6. WHILE the CUBA_Archive has not been supplied, THE Workspace SHALL record no Reuse_Matrix row and no Integration_Recommendation.

### Requirement 41: Design system documentation

**User Story:** As a developer and designer, I want one document describing the design system, so that components and brand assets are applied consistently.

#### Acceptance Criteria

1. THE Design_System_Document SHALL list the Design_Tokens, every exported `shared/ui` component with its states and usage rules, the accessibility rules of Requirement 10 as they apply to components, the placeholder status of each brand asset, and the name of the UI foundation in force.
2. WHEN an exported component of `libs/frontend/shared/ui` is not named in the Design_System_Document, THE CI_Pipeline SHALL fail a documentation check.
3. WHEN the Product Owner supplies brand assets, THE Workspace SHALL apply them only through Design_Tokens and the manifest, and SHALL update the placeholder status in the Design_System_Document.
4. WHEN OD-F20 is decided, THE Workspace SHALL add to the Design_System_Document the mapping from the chosen UI foundation to Design_Tokens.

### Requirement 42: Conformance after a UI foundation change

**User Story:** As a maintainer, I want any UI foundation change to keep the approved guarantees, so that adopting CUBA does not weaken accessibility, privacy or performance.

#### Acceptance Criteria

1. WHERE OD-F20 selects an option other than keeping Angular Material, THE Workspace SHALL keep every acceptance criterion of Requirements 2, 5, 9, 10, 13 and 33 and of NFR-6 satisfied by the existing automated tests before the change merges.
2. WHERE OD-F20 selects an option other than keeping Angular Material, THE `libs/frontend/shared/ui` library SHALL remain the only library that imports the UI foundation, so that feature libraries do not import CUBA_Theme code directly.
3. WHERE OD-F20 selects an option other than keeping Angular Material, THE Workspace SHALL keep the dependency additions inside the pnpm catalog and SHALL keep `pnpm install --frozen-lockfile` passing for all existing projects.

### A1.5 Additional decisions and open decisions

| ID | Decision | Recommendation |
|---|---|---|
| OD-F20 | UI foundation: (a) adopt CUBA_Theme fully, (b) use CUBA_Theme as a styling and layout reference over the existing Angular Material kit, (c) keep Angular Material and document the exception to the brief. | Amendment A2 initially selected (a); Amendment A3 supersedes that target with a clean-room layout on the existing OD-F3 foundation. No CUBA material is used. |
| OD-F21 | Whether CUBA_Theme licence terms allow committing theme files to this repository and shipping them in web, Capacitor and Electron builds | Requires authoritative licence terms or vendor/marketplace evidence; the supplied archive and its metadata do not establish these rights. |
| OD-F22 | Scope of the notification adapter beyond push readiness (local notifications, in-app notification center) | Defer to the first feature spec that defines notification content. No change in PL-001. |

### A1.6 Change log

| ID | Change | Location | Existing text edited |
|---|---|---|---|
| A1-R-1 | Added Amendment A1 section | End of file | No |
| A1-R-2 | Added glossary terms CUBA_Theme, CUBA_Archive, CUBA_Working_Copy, Inspection_Report, Reuse_Matrix, Integration_Recommendation, Design_System_Document | A1.2 | No |
| A1-R-3 | Added brief coverage table | A1.3 | No |
| A1-R-4 | Added Requirement 38 (change control, CC-PL001-01) | A1.4 | No |
| A1-R-5 | Added Requirement 39 (CUBA source inspection, BLOCKED) | A1.4 | No |
| A1-R-6 | Added Requirement 40 (reuse matrix and integration recommendation, BLOCKED) | A1.4 | No |
| A1-R-7 | Added Requirement 41 (design system documentation) | A1.4 | No |
| A1-R-8 | Added Requirement 42 (conformance after a UI foundation change, conditional) | A1.4 | No |
| A1-R-9 | Added open decisions OD-F20, OD-F21, OD-F22. OD-F3 is unchanged and is superseded only if OD-F20 selects (a) or (b). | A1.5 | No |

### A2 Product Owner decision (2026-12-02; CC-PL001-01)

The Product Owner selected **OD-F20 option (a), adopt the CUBA Angular Theme fully**. The original OD-F3 text remains unchanged; option (a) is the recorded target foundation. The deployed implementation remains Angular Material until the migration is authorized and validated.

The Product Owner reported that OD-F21 license evidence is unavailable. OD-F21 remains open; no CUBA source, styles, assets, or dependencies may be copied, committed, modified, or shipped until authoritative license terms establish the intended rights. The inspection report's option (b) recommendation is advisory and was not selected. The migration task list and implementation gates are in `design.md`, Amendment A2.

### A3 Product Owner decision: clean-room PantryLoop layout (2026-12-02; CC-PL001-01)

The Product Owner selected an original PantryLoop base layout using existing requirements and Design_Tokens, without CUBA source, assets, styles, dependencies, distinctive layout or source-derived design details. This supersedes the A2 OD-F20 option (a) target and retains OD-F3 Angular Material. The A2 choice and CUBA inspection remain historical records.

OD-F21 is still unverified; this decision does not grant, imply or document CUBA license rights. Since no CUBA material is used, OD-F21 does not block the clean-room layout. Tasks 45 and 48 remain open pending full-workspace verification.
