# Implementation Plan: PL-001 Frontend Foundation

## Overview

Status: Proposed, waiting for Product Owner approval of `requirements.md`, `design.md` and this file, and specifically of open decisions OD-1 and OD-F1 through OD-F19. Implementation language is TypeScript with Angular (version per OD-F1, default Angular 21.2.x per `design.md`'s recommendation), matching the workspace's existing strict TypeScript baseline; no language-selection question is needed because the design document is not pseudocode.

Convert the feature design into a series of prompts for a code-generation LLM that will implement each step with incremental progress. Each task below builds on the previous ones and ends with wiring the new library, route, guard or middleware into the running `apps/frontend/web` application (or, for tasks 23-30, into the Capacitor/Electron wrappers). No task leaves orphaned code that is not integrated into a previous step.

Tasks marked **independent of PL-002** can be implemented and tested now against `libs/frontend/shared/testing` Contract_Fixtures. Tasks marked **needs PL-002 contract** proceed now against the same fixtures but their fixture-vs-real-contract reconciliation is deferred to task 46. Tasks that depend on a Product Owner decision proceed with `design.md`'s recommended default and are isolated behind one named constant, config value, or file per the design's stated mitigation.

## Tasks

- [ ] 1. Spike: confirm the Angular 21.2.x baseline and pin frontend tooling versions
  - Install `@angular/core`, `@angular/cli`, `@angular/build`, `@angular/compiler`, `@angular/compiler-cli`, `@angular/platform-browser`, `@angular/router`, `@angular/forms`, `@angular/common`, `@angular/animations`, `@angular/service-worker`, `rxjs`, `zone.js` at the versions resolved by OD-F1 (21.2.x), plus `@nx/angular` at a compatible version, in an isolated branch/commit
  - Run `pnpm install --frozen-lockfile=false` once to resolve the lockfile, then run `pnpm exec nx run-many -t typecheck lint test` for every existing backend project and confirm no regression
  - Record the exact resolved versions, the Node/TypeScript compatibility check, the installed Capacitor and Electron major versions, and the resulting Capacitor renderer origins on Android and iOS (for OD-F9 and the Gateway CORS allowlist) in `design.md`'s Open decisions section
  - Add a single pnpm catalog entry (or equivalent single-source version list) for all `@angular/*` packages per Requirement 3.6
  - _Requirements: 5.1, 5.4, 5.5, 3.6, 3.9_

- [ ] 2. Checkpoint — confirm toolchain spike
  - Run `pnpm format`, `pnpm lint`, `pnpm typecheck`, `pnpm test` for the whole workspace and confirm the existing backend suite is unaffected by the new frontend dependencies. Ask the user if questions arise before writing any Angular source file.

- [ ] 3. Create the frontend tsconfig base and Nx generator scaffolding
  - [ ] 3.1 Create `tsconfig.frontend.base.json` extending `tsconfig.base.json`, overriding only `module`, `moduleResolution`, `target`, `lib` (add `DOM`, `DOM.Iterable`), `composite`, `useDefineForClassFields` and `experimentalDecorators`/`angularCompilerOptions` as Angular requires, keeping every `strict*`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`, `noPropertyAccessFromIndexSignature` flag
    - _Requirements: 3.2_
  - [ ] 3.2 Add the `apps/frontend/web`, `libs/frontend/**` folder skeleton with `project.json` files declaring `tags: ["type:app"|"type:lib", "scope:frontend", "layer:<x>"]` per the Library Catalogue, each with `lint`, `typecheck`, `test` targets (and `build` only for `apps/frontend/web`)
    - _Requirements: 1.1, 1.2, 3.1, 1.3, 1.4, 5.6_
  - [ ]* 3.3 Write a configuration test asserting every flag present in `tsconfig.base.json`'s `strict` family also appears, unweakened, in `tsconfig.frontend.base.json`
    - _Requirements: 3.3_
  - [ ] 3.4 Create `tools/generators/frontend-feature/generate.mjs`, an Nx generator that scaffolds a new `libs/frontend/features/<name>` library with correct tags, alias, a `routes.ts` stub, a translation scope folder and a test file
    - _Requirements: 14.5_
  - [ ] 3.5 Create `tools/scripts/frontend-catalogue.test.mjs`: compare the Nx project list under `apps/frontend`, `libs/frontend` and `tools/fixtures/boundary` with the Library_Catalogue table in `design.md`, check each library has a README with the six required headings, check each project declares the three required tags and a single `src/index.ts` public entry point (plus the named secondary entry points), and compare each library's exports with the catalogue's public API column
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 14.2, 14.6_
  - [ ] 3.6 Enable Angular strict templates, strict injection parameters and strict input access modifiers in the frontend tsconfig, add the `angular-eslint` template accessibility rule set at error severity, and add generated native projects and generated API types to `.prettierignore`
    - _Requirements: 3.4, 3.5, 3.8_
  - [ ] 3.7 Configure the Angular unit-test builder with Vitest and a shared `fast-check` helper that sets the minimum of 100 iterations, and enable a per-library coverage report without a numeric gate
    - _Requirements: 30.1, 30.5_

- [ ] 4. Extend Nx module boundary rules for the frontend
  - [ ] 4.1 Extend `tools/eslint/boundaries.mjs`: remove `scope:shared` from `scope:frontend`'s `onlyDependOnLibsWithTags` (so frontend can no longer reach `libs/backend/common` or `libs/contracts`), add `layer:shared` → `layer:core` → `layer:feature` → `layer:app` ordering constraints, and add a `feature:<name>` isolation constraint. The import restrictions are task 4.5
    - _Requirements: 2.1, 2.2, 2.3, 21.6_
  - [ ] 4.5 Add the restricted-import and restricted-API ESLint rules to the frontend lint configuration, forbidding `@capacitor/*` outside `libs/frontend/core/platform` and `apps/frontend/mobile`, `electron` outside `apps/frontend/desktop`, any `@supabase/*` import in the frontend, direct `localStorage`/`sessionStorage`/`indexedDB`/`document.cookie`/`window.open`/`window.location` assignment outside `libs/frontend/core/platform`, `HttpClient` outside `libs/frontend/core/api`, `libs/frontend/shared/testing` outside test files, and `@angular/*` in the `desktop-contract` entry point and `apps/frontend/desktop`
    - _Requirements: 2.4, 2.5, 2.6, 2.7, 2.8_
  - [ ] 4.2 Create ten deliberate-violation fixture pairs under `tools/fixtures/boundary/frontend-*` (one violating file, one compliant file, per rule in task 4.1) following the existing `tools/fixtures/boundary/{a,b}` pattern
    - _Requirements: 2.9, 14.2_
  - [ ] 4.3 Extend `tools/scripts/boundary-fixture.test.mjs` (or add a sibling `boundary-fixture-frontend.test.mjs`) asserting every new fixture fails lint with the expected rule and every compliant counterpart passes, and confirm the existing backend fixture assertions in the original file are unchanged
    - _Requirements: 2.9, 2.10_
  - [ ] 4.4 Add a project-graph test asserting the frontend portion of the Nx dependency graph has no cycle
    - _Requirements: 14.1_

- [ ] 5. Checkpoint — boundary rules enforced
  - Run `pnpm test:boundaries` (extended) and the graph-cycle test; ensure all pass before any frontend library gains real content. Ask the user if questions arise.

- [ ] 6. Build `libs/frontend/shared/models`
  - [ ] 6.1 Implement `ApiError`, `ApiErrorKind`, `Page<T>`, `PublicLocation`, `PrivateLocationDisclosure`, `Membership`, `RequestContext`, `PlatformRole`, `RuntimeConfig`, `AuthState` exactly as specified in `design.md`'s Data Models section, with no Angular import
    - _Requirements: 29.2, 14.3, 29.1, 29.7_
  - [ ]* 6.2 Write unit tests for type-guard/factory helpers on these models
    - _Requirements: 14.3_
  - [ ] 6.3 Write unit tests asserting the marketplace view-model types contain no address, private coordinate, contact person, phone or email field, that no exported type combines public and private location fields, and that no component in `shared/ui` or `shared/forms` renders a phone number or email by default
    - _Requirements: 29.1, 29.2, 29.7_

- [ ] 7. Build `libs/frontend/shared/utilities`
  - [ ] 7.1 Implement the redaction function (token/email/phone/address-like pattern matching, mirroring `libs/backend/common/src/redaction.ts`'s approach without importing it), a correlation-id generator, and the retry/backoff decision function described in `design.md`
    - _Requirements: 18.3, 20.3, 20.4, 29.6, 14.4_
  - [ ]* 7.2 Write property test for redaction soundness
    - **Property 4: Sensitive values never survive redaction**
    - **Validates: Requirements 29.6**
  - [ ]* 7.3 Write property test for the retry decision function
    - **Property 7: Retry decisions depend only on method, status and attempt count**
    - **Validates: Requirements 20.3, 20.4**

- [ ] 8. Build `libs/frontend/shared/validation`
  - [ ] 8.1 Implement Zod schemas for `RuntimeConfig` and for the form-validation bridge contract used by task 14
    - _Requirements: 4.1, 11.1_
  - [ ]* 8.2 Write unit tests for valid/invalid `RuntimeConfig` payloads
    - _Requirements: 4.2_

- [ ] 9. Checkpoint — shared layer complete
  - Run `pnpm exec nx run-many -t lint typecheck test -p shared-models shared-utilities shared-validation` (or equivalent project names). Ask the user if questions arise.

- [ ] 10. Build `libs/frontend/core/platform`: ports and web implementations
  - [ ] 10.1 Define every Platform_Port interface and injection token listed in Requirement 24.1 (platform detection, secure storage, preferences, camera, geolocation, network status, permissions, external links, push readiness, lifecycle, window/safe-area)
    - _Requirements: 24.1, 24.8_
  - [ ] 10.2 Implement the web adapter for every port (secure storage reporting `security-level: "none"`, preferences backed by a allowlisted-key wrapper over `localStorage` isolated inside this library, network status via `navigator.onLine`/online/offline events, external links via `window.open` with `noopener`, camera/geolocation via browser APIs, push readiness as `unsupported` by default)
    - _Requirements: 24.2, 24.4, 24.5, 24.6, 24.7_
  - [ ] 10.3 Implement platform detection that selects the web implementation by default and dynamically imports a Capacitor or Electron implementation only when running on that platform
    - _Requirements: 24.2, 24.3_
  - [ ] 10.5 Define the `Telemetry_Port` with a closed list of typed events (route templates only, never concrete URLs with identifiers), a no-op default implementation, redaction applied to every event by the function from task 7.1, and a structured JSON console logger that redacts and carries the request correlation ID
    - _Requirements: 8.1, 29.6, 33.4, 33.5, NFR-5_
  - [ ]* 10.4 Write the shared port-contract test suite (one suite, parameterized over the web implementation now, extended to Capacitor and Electron fakes in tasks 40.6 and 37.5)
    - _Requirements: 32.5_

- [ ] 11. Build `libs/frontend/core/i18n`
  - [ ] 11.1 Install and configure the chosen i18n library (Transloco, OD-F5) with lazy per-scope catalog loading, ICU plugin, an English `shell` scope catalog, and setting the document `lang` attribute on every locale change
    - _Requirements: 13.1, 13.3, 10.5_
  - [ ] 11.2 Implement `Format_Service` using `Intl` for `en-IN`, `gu-IN`, `hi-IN`, defaulting the time zone to `Asia/Kolkata` from `RuntimeConfig`, with UTC parse/emit helpers at the display/input boundary
    - _Requirements: 13.7, 13.8_
  - [ ] 11.3 Implement the missing-key fallback-to-English behavior, the non-production missing-key Telemetry_Port event, and a language selector model that lists only the locales present in `RuntimeConfig.enabledLocales`
    - _Requirements: 13.4, 13.10_
  - [ ] 11.4 Add a lint rule (or static check script) forbidding literal user-visible strings in templates/components outside translation-key usage
    - _Requirements: 13.2_
  - [ ]* 11.5 Write unit tests for ICU plural/parameter messages and for the fallback behavior
    - _Requirements: 13.3, 13.4_
  - [ ] 11.8 Add a pseudo-locale build profile that expands every string by 40 percent and a component test that renders the Shell and each state component under it without clipping or overlap
    - _Requirements: 13.9_
  - [ ] 11.6 Add the key-consistency CI script comparing code usage, the English catalog, and other locale catalogs
    - _Requirements: 13.5_
  - [ ] 11.7 Source and subset self-hosted fonts for Latin, Gujarati and Devanagari scripts by `unicode-range`, loaded with no third-party network request
    - _Requirements: 13.6_

- [ ] 12. Checkpoint — platform and i18n layers complete
  - Run lint/typecheck/test for `core/platform` and `core/i18n`. Ask the user if questions arise.

- [ ] 13. Build `libs/frontend/shared/testing` (Test_Kit)
  - [ ] 13.1 Implement a fake `AuthAdapter`, fake implementations of every Platform_Port, a deterministic clock and ID generator, and an axe-core test helper
    - _Requirements: 30.2_
  - [ ] 13.2 Implement mock-gateway request handlers and Contract_Fixtures for `/api/v1/auth/session`, `/api/v1/auth/refresh`, `/api/v1/auth/logout`, `/api/v1/me`, `/api/v1/me/active-organization`, and one fixture per stable error code in Requirement 19.3, shaped from `docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md`
    - _Requirements: 36.1, 36.2_
  - [ ] 13.3 Add a bundle-content test asserting no production or native build output references `libs/frontend/shared/testing`
    - _Requirements: 30.3_

- [ ] 14. Build `libs/frontend/shared/forms` and the Zod-to-form bridge
  - [ ] 14.1 Implement the Zod-schema-to-form-control converter and the accessible form field components (label, hint, error, required state)
    - _Requirements: 11.1, 11.2, 11.4_
  - [ ] 14.2 Implement the `VALIDATION_FAILED` `details` to form-control mapping and the double-submission guard
    - _Requirements: 11.3, 11.5_
  - [ ]* 14.3 Write component tests for field error announcement (`aria-describedby`, `aria-invalid`, focus-on-submit)
    - _Requirements: 10.7_

- [ ] 15. Build `libs/frontend/shared/ui`: design tokens and theming
  - [ ] 15.1 Install and wrap the chosen component kit (Angular Material + CDK, OD-F3); define Design_Tokens as CSS custom properties for color, spacing, typography, radius, elevation, motion, z-index and breakpoints with no literal color value in any component stylesheet
    - _Requirements: 9.1, 9.5_
  - [ ] 15.2 Implement light/dark theme selection via `prefers-color-scheme` with a persisted override through the preferences port, a `forced-colors: active` adaptation, and a `prefers-reduced-motion: reduce` adaptation
    - _Requirements: 9.2, 9.3, 9.4_
  - [ ] 15.3 Mark placeholder brand tokens (logo, icon set, palette) in the token files and a manifest comment
    - _Requirements: 9.6_
  - [ ]* 15.4 Write an automated contrast-ratio test over every foreground/background token pair
    - _Requirements: 9.7_

- [ ] 16. Build `libs/frontend/shared/ui`: state components
  - [ ] 16.1 Implement loading, empty, error, offline and forbidden state components with the fixed API from `design.md`, each usable in a card, a list and a full page
    - _Requirements: 8.2, 8.3, 8.4, 8.5_
  - [ ] 16.2 Wire the error state component to render a message from `ApiError.i18nKey`, never `ApiError`'s raw server message
    - _Requirements: 8.5, 8.7_
  - [ ]* 16.3 Write component tests for each state component's accessible name, `aria-busy` and keyboard operability
    - _Requirements: 10.3, 10.4_

- [ ] 17. Checkpoint — shared UI and forms complete
  - Run lint/typecheck/test for `shared/ui`, `shared/forms`, `shared/testing`. Ask the user if questions arise.

- [ ] 18. Build `libs/frontend/core/auth`: `AuthAdapter` port and web `SessionStrategy`
  - [ ] 18.1 Define the `AuthAdapter` interface (`login`, `logout`, `restoreSession`, `refresh`, `getAccessToken`, `switchOrganization`, `authState`, `context`, `activeOrganization`, `sessionEvents`) and the `SessionStrategy` interface per platform
    - _Requirements: 15.1, 15.2, 15.5, 15.4, 16.10_
  - [ ] 18.2 Implement the web `SessionStrategy`: access token in memory only, no refresh-token read/write from JavaScript-accessible storage, `credentials: include` only on the Gateway auth endpoints; this is the one file in the frontend allowed to be shaped around the Gateway's cookie-based refresh flow (no direct `@supabase/*` import is needed here because the web strategy never talks to Supabase directly, consistent with ADR-0008 decision 6)
    - _Requirements: 16.1, 16.2, 4.7, 18.6_
  - [ ] 18.3 Implement single-flight refresh scheduling, the proactive-refresh timer with a safety margin from configuration, and the `sessionEnded`/`reauthRequired` transitions. On web, take a cross-tab lock (Web Locks API where available) around refresh so two tabs do not race on the single-use refresh cookie
    - _Requirements: 16.6, 16.7, 16.8, 15.6_
  - [ ] 18.4 Implement `restoreSession` against `/api/v1/me` via `core/api` (built in task 19) and the Test_Kit fixtures from task 13
    - _Requirements: 15.3, 15.7, 21.5_
  - [ ]* 18.5 Write unit tests for single-flight refresh under concurrent calls, refresh failure clearing state, and session restore success/failure
    - _Requirements: 16.6, 16.7_

- [ ] 19. Build `libs/frontend/core/api`: `API_Client` and `Error_Normalizer`
  - [ ] 19.1 Implement the `Error_Normalizer`: maps the shared error envelope's stable codes to `ApiErrorKind`, maps network/timeout/cancellation/non-envelope bodies, strips unsafe `details` shapes while keeping the `VALIDATION_FAILED` `issues` entries, maps `BAD_REQUEST` and `INTERNAL_ERROR`, and exposes `Retry-After` seconds
    - _Requirements: 19.1, 19.2, 19.3, 19.5, 19.4, 19.6, 21.5_
  - [ ]* 19.2 Write property test for error classification
    - **Property 1: Error classification is total and sound**
    - **Validates: Requirements 19.1, 19.3**
  - [ ]* 19.3 Write property test for non-HTTP failure classification
    - **Property 2: Non-HTTP failures classify without a response body**
    - **Validates: Requirements 19.2**
  - [ ]* 19.4 Write property test for unsafe `details` stripping
    - **Property 3: Unsafe error details never survive normalization**
    - **Validates: Requirements 19.5**
  - [ ] 19.5 Implement the `API_Client`: base URL and `/api/v1` prefix from `RuntimeConfig`, `/internal` path rejection before sending, `Authorization` header attachment from the `AuthAdapter`, `x-correlation-id` generation, `X-Active-Organization-Id` attachment, `X-Client-Platform` header on the auth endpoints only, `Accept-Language` from the active locale, `credentials: include` on web auth endpoints only, no token or Private_Data to any other origin, fetch cache-mode bypass for authenticated requests
    - _Requirements: 18.1, 18.2, 18.3, 18.4, 18.5, 18.9, 18.6, 18.7, 18.10, 29.3_
  - [ ] 19.6 Implement timeout-per-request-class, `AbortSignal` cancellation on component destroy/navigation, a per-host concurrency cap, and in-flight `GET` deduplication
    - _Requirements: 20.1, 20.2, 20.7_
  - [ ] 19.7 Implement the idempotency-key helper (one key per user-initiated submission, reused on the single post-refresh replay, compile-time-required argument for mutating calls with an explicit-exemption escape)
    - _Requirements: 20.5, 20.6, 11.6_
  - [ ] 19.14 Implement the retry policy in the `API_Client` using the decision function from task 7.1: GET and HEAD only, bounded attempts, exponential backoff with full jitter, `Retry-After` honored and capped
    - _Requirements: 20.3, 20.4_
  - [ ]* 19.8 Write property test for idempotency key stability
    - **Property 6: Idempotency keys are stable per submission and distinct across submissions**
    - **Validates: Requirements 20.6**
  - [ ] 19.9 Implement Disclosure_Response handling: detect `Cache-Control: no-store`, deliver to the caller only, never write to any cache/store/log
    - _Requirements: 18.8, 29.4_
  - [ ]* 19.10 Write property test for no-store response handling
    - **Property 8: No-store responses never reach a storage or logging call**
    - **Validates: Requirements 18.8, 29.4**
  - [ ] 19.11 Implement the `Page<T>` model consumer: `PageAdapter` isolating the pagination convention behind one file
    - _Requirements: 21.1_
  - [ ]* 19.12 Write property test for pagination normalization
    - **Property 5: Pagination normalization preserves identity and order**
    - **Validates: Requirements 21.1**
  - [ ] 19.13 Wire `18.2`'s refresh call and `18.3`'s single-flight scheduling into the `API_Client`'s `401`/`TOKEN_EXPIRED` handling path, completing the circular dependency between `core/auth` and `core/api` through dependency injection only (never a direct file import in the forbidden direction per `design.md`'s Library Catalogue)
    - _Requirements: 16.6_

- [ ] 20. Checkpoint — auth and API client complete against fixtures
  - Run lint/typecheck/test for `core/auth` and `core/api`, including all property tests from tasks 7, 19. Ask the user if questions arise.

- [ ] 21. Generate typed API contracts and reconcile with hand-written temporary models
  - [ ] 21.1 Add the `generate:api-types` script (`openapi-typescript` against `apps/api-gateway/openapi.yaml` and, once published, PL-002's delta) writing to `libs/frontend/core/api/src/generated`, and a `generate:api-types:check` CI script
    - _Requirements: 21.2, 21.3, 3.7_
  - [ ] 21.2 Mark every hand-written temporary model (the `/api/v1/me`-shaped `RequestContext`, auth endpoint request/response shapes) with a `TEMPORARY` comment citing the missing contract, per Requirement 21.4
    - _Requirements: 21.4_
  - [ ]* 21.3 Write a contract test that fails when a generated type later conflicts with a `TEMPORARY`-marked model
    - _Requirements: 21.4_
  - [ ] 21.4 Add a CI script that validates every Contract_Fixture whose endpoint appears in the published OpenAPI description against that description, and reports fixtures for endpoints not yet published as pending
    - _Requirements: 30.4_

- [ ] 22. Build `libs/frontend/core/permissions`
  - [ ] 22.1 Implement `hasRole`, `canAccessRoute`, `isOrganizationActive` as pure predicates over `RequestContext`
    - _Requirements: 6.7, 17.1_
  - [ ]* 22.2 Write unit tests for each predicate's role/membership/status combinations
    - _Requirements: 6.7_

- [ ] 23. Build `libs/frontend/core/auth`: route guards
  - [ ] 23.1 Implement `authGuard`, `guestGuard`, `roleGuard(roles)`, `activeOrganizationGuard`, `organizationStatusGuard` as functional guards usable as `canActivate` and `canMatch`, keeping the return route in memory only and accepting only same-origin relative paths
    - _Requirements: 17.1, 17.2, 6.7, 16.11, 17.7_
  - [ ] 23.2 Wire the guards to the `401`/`403` outcomes from `core/api`: `UNAUTHENTICATED` ends the session and navigates to login (except from `/api/v1/auth/session`, where the login form shows a generic invalid-credentials message); `FORBIDDEN` renders in-place; `ORGANIZATION_SUSPENDED` renders the suspended state and blocks writes; `AUTH_PROVIDER_UNAVAILABLE` preserves the session and shows a retryable state
    - _Requirements: 17.3, 17.4, 17.5, 17.6_
  - [ ]* 23.3 Write unit tests for each guard outcome and for the two-case forbidden/not-found non-disclosure comparison (resource belongs to another org vs. does not exist)
    - _Requirements: 6.4, 17.4_

- [ ] 24. Checkpoint — guards and permissions complete
  - Run lint/typecheck/test for `core/permissions` and the guard additions to `core/auth`. Ask the user if questions arise.

- [ ] 25. Build `libs/frontend/core/layout`: Shell and routing convention
  - [ ] 25.1 Implement the `FeatureRouteConfig` type and the route-registration convention (path, translation key, required roles, required active-organization status, icon token)
    - _Requirements: 6.3_
  - [ ] 25.2 Implement the `Shell` component: landmarks, skip-to-content link, header, role-filtered navigation built from registered `FeatureRouteConfig` entries, document-title-on-navigation, focus-and-announce-on-navigation
    - _Requirements: 6.5, 6.6, 7.1, 7.2, 10.2, 10.1, 29.5_
  - [ ] 25.3 Implement the active-organization switch flow: clear Session_Scoped_State via the `SessionScope` registry (built in task 26), re-fetch context, navigate home
    - _Requirements: 7.4, 12.3_
  - [ ] 25.7 Implement the active-organization switcher (lists only Gateway-returned memberships, calls the switch flow of 25.3) and the persistent offline banner driven by the network-status port
    - _Requirements: 7.3, 7.7_
  - [ ] 25.4 Implement the not-found page and the role-aware empty home page shown when no feature library is registered
    - _Requirements: 6.2, 6.4_
  - [ ] 25.5 Implement responsive layout breakpoints (compact/medium/expanded/large) switching bottom bar/drawer vs. side rail/navigation, verified at 320px width and 200% zoom
    - _Requirements: 7.1, 7.5, 7.6_
  - [ ]* 25.6 Write component tests for Shell navigation filtering, focus management on route change, and the two-case not-found/forbidden non-disclosure comparison
    - _Requirements: 10.2, 6.4_

- [ ] 26. Build the `SessionScope` registry and signals-based state convention
  - [ ] 26.1 Implement the `SessionScope` registry that services holding Session_Scoped_State register with, and the clearing call triggered on sign-out and active-organization change
    - _Requirements: 12.3, 12.4_
  - [ ]* 26.2 Write a test that fails when a service holding user data is not registered with `SessionScope` (using a deliberately unregistered fixture service)
    - _Requirements: 12.3_
  - [ ] 26.3 Document the signals-in-services convention and the NgRx SignalStore escalation criteria in `docs/architecture/frontend.md` (started in task 44)
    - _Requirements: 12.1, 12.2, 12.5_

- [ ] 27. Checkpoint — Shell, routing and state convention complete
  - Run lint/typecheck/test for `core/layout` and the `SessionScope` addition. Ask the user if questions arise.

- [ ] 28. Build the Web_App: bootstrap, `Config_Loader`, and root routes
  - [ ] 28.1 Create `apps/frontend/web` with standalone bootstrap, zoneless change detection, `ChangeDetectionStrategy.OnPush` default, no `NgModule`
    - _Requirements: 5.2, 5.3, 5.7_
  - [ ] 28.2 Implement the `Config_Loader`: fetch `config.json`, validate against the Zod schema from task 8, render the fixed configuration-error page on failure, bootstrap the Shell only on success
    - _Requirements: 4.1, 4.2, 4.3_
  - [ ] 28.3 Create `config.example.json` with placeholder values, git-ignore real per-environment config files, and define the `development`/`production` build profiles (Service_Worker enabled on web production only, dev tools/mock providers excluded from production)
    - _Requirements: 4.4, 4.5, 4.8, 4.9_
  - [ ] 28.4 Wire the root route table with the Shell as the top-level layout route, `authGuard`/`guestGuard` on the login/app branches, the not-found route, and the development-only component gallery route excluded from production
    - _Requirements: 6.1, 35.2, 35.3, 6.8_
  - [ ] 28.5 Implement the global error handler: route-outlet containment, generic error notice with correlation-id support reference, Telemetry_Port recording after redaction
    - _Requirements: 8.1, 8.6, 8.7_
  - [ ]* 28.6 Write an E2E test for the configuration-error page (task 41 extends this)
    - _Requirements: 4.2_
  - [ ] 28.7 Configure Angular initial-bundle and per-lazy-route budgets as errors in the production build, record the starting numbers in `design.md` as proposals, and confirm route code, translation catalogs and locale fonts load lazily
    - _Requirements: 33.1, 33.2, 33.3_
  - [ ] 28.8 Add the development-only component gallery route that renders every UI_Library component in each state, theme and locale, excluded from production output and covered by a bundle-content test
    - _Requirements: 35.2, 35.3_
  - [ ] 28.9 Write a test that feeds a Disclosure_Response fixture through the Shell and asserts none of its values reaches the router URL, query string, fragment, history state, document title or any shared service
    - _Requirements: 6.8, 29.3, 29.5_

- [ ] 29. Checkpoint — Web_App boots against fixtures
  - Serve `apps/frontend/web` against the Test_Kit fixtures and confirm the Shell renders, login redirects work, and the configuration-error page renders on a deliberately broken config. Ask the user if questions arise.

- [ ] 30. Implement sign-in, sign-out and session-restore screens
  - [ ] 30.1 Build the login form using `shared/forms`, calling `AuthAdapter.login`, with paste-allowed and password-manager-compatible password field
    - _Requirements: 10.6, 15.1_
  - [ ] 30.2 Wire `AuthAdapter.restoreSession` into app bootstrap so a page reload re-authenticates before the Shell renders protected content
    - _Requirements: 15.1_
  - [ ] 30.3 Wire sign-out (navigation to login, full state clear even on a failed logout call)
    - _Requirements: 16.9_
  - [ ]* 30.4 Write component tests for the login form's accessible error association (`aria-describedby`, `aria-invalid`, focus-on-submit)
    - _Requirements: 10.7_

- [ ] 31. Implement the PWA manifest and installability
  - [ ] 31.1 Add the web app manifest (`id`, `name`, `short_name`, `start_url`, `scope`, `display: standalone`, `theme_color`, `background_color`, `lang`, 192/512px icons including maskable) with placeholder icons marked per task 15.3
    - _Requirements: 22.1_
  - [ ] 31.2 Add `@angular/service-worker` registered on the web production build only, with an update-check on foreground-return and on a configured interval, a non-blocking update notice deferring reload to user action or sign-out, and an unrecoverable-state reload prompt
    - _Requirements: 22.2, 22.3, 22.4, 22.5, 23.8_

- [ ] 32. Implement the Service_Worker cache-exclusion configuration
  - [ ] 32.1 Author `ngsw-config.json` caching only versioned shell/static assets, defining no `dataGroups`, and excluding `/api/` and disclosure patterns from every asset group
    - _Requirements: 23.1, 23.2_
  - [ ] 32.2 Add a build-output configuration test parsing the generated `ngsw.json` for `dataGroups`, `/api/` patterns, or any pattern outside the Cache_Exclusion_List rules recorded in ADR-0009
    - _Requirements: 23.3_
  - [ ]* 32.3 Write an E2E test (extends task 41) asserting no Cache Storage entry or IndexedDB record contains an `/api/` request or response after an authenticated session
    - _Requirements: 23.4_

- [ ] 33. Implement offline behavior
  - [ ] 33.1 Wire the network-status Platform_Port into the offline banner (task 25) and into a route-level offline state that replaces server-dependent views without showing stale data, disables mutating actions with an explanation, and re-fetches on reconnect
    - _Requirements: 7.7, 23.5, 23.6, 23.7_
  - [ ]* 33.2 Write a component test simulating offline/online transitions
    - _Requirements: 23.5, 23.7_

- [ ] 34. Checkpoint — PWA shell complete
  - Run the Lighthouse installability check (task 44.7 wires this into CI) locally and confirm manifest/Service_Worker criteria pass. Ask the user if questions arise.

- [ ] 35. Build the `desktop-contract` secondary entry point
  - [ ] 35.1 In `libs/frontend/core/platform`, add the `desktop-contract` secondary entry point: `IpcChannelDef<Req, Res>` type and one definition per channel (auth login/logout/refresh/get-token, secure-storage read/write/delete), each with a Zod request and response schema, with no Angular or Electron import
    - _Requirements: 27.1, 27.6_
  - [ ]* 35.2 Write property test for IPC payload validation exactness
    - **Property 9: IPC payload validation is an exact gate**
    - **Validates: Requirements 27.3**

- [ ] 36. Build `apps/frontend/desktop`: main process security baseline
  - [ ] 36.1 Implement `Desktop_Main` window creation with `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`, `allowRunningInsecureContent: false`, `webviewTag: false`, `nodeIntegrationInWorker: false`
    - _Requirements: 26.1_
  - [ ] 36.2 Implement the custom protocol handler (`app://pantryloop` per OD-F9) that resolves requests only inside the packaged application directory and rejects path traversal
    - _Requirements: 26.2_
  - [ ] 36.3 Implement the navigation policy function: deny all `window.open`/new-window requests, route allowed `https:` external links to `shell.openExternal`, cancel navigation of any frame to a non-application, non-API origin
    - _Requirements: 26.3, 26.4, 32.2_
  - [ ]* 36.4 Write property test for the navigation policy function
    - **Property 11: Electron navigation policy allows only the application and API origins**
    - **Validates: Requirements 26.3, 26.4**
  - [ ] 36.5 Implement `<webview>` denial, permission-request denial-by-default with an empty allowlist, and the Content-Security-Policy header (`default-src 'self'`, `object-src 'none'`, `base-uri 'self'`, `frame-ancestors 'none'`, `connect-src` limited to app and API origins)
    - _Requirements: 26.5, 26.6_

- [ ] 37. Build `apps/frontend/desktop`: IPC bridge and validation
  - [ ] 37.1 Implement `Desktop_Preload`'s `Bridge` object via `contextBridge.exposeInMainWorld`, mapping one method per channel from the `desktop-contract` allowlist, exposing no `ipcRenderer`, `require`, `process`, `fs` or `shell`
    - _Requirements: 27.1, 26.8_
  - [ ] 37.2 Implement the IPC sender validator (main-frame check, origin-equality check) and the payload validator (Zod schema from `desktop-contract`, stable rejection code, non-allowlisted channel silently ignored with only the channel name logged)
    - _Requirements: 27.2, 27.3, 27.4, 32.2_
  - [ ]* 37.3 Write property test for IPC sender validation
    - **Property 10: IPC sender validation accepts only the application's own main frame**
    - **Validates: Requirements 27.2**
  - [ ] 37.4 Implement the Electron `SessionStrategy`: login/refresh/logout calls made from `Desktop_Main`, refresh token encrypted via `safeStorage` and held only in the main process, access token delivered to the renderer only through the auth IPC channel and never persisted there; if `safeStorage` is unavailable or reports a plaintext fallback, refuse persistence and operate memory-only
    - _Requirements: 16.4, 16.5, 27.7_
  - [ ]* 37.5 Write unit tests for the IPC response-schema enforcement (no filesystem path, environment variable or process information ever returned) and for the `safeStorage`-unavailable fallback
    - _Requirements: 27.5, 16.5_

- [ ] 38. Checkpoint — Electron main/preload/IPC complete
  - Run the Electron unit tests from tasks 36–37 and the property tests. Ask the user if questions arise.

- [ ] 39. Package `apps/frontend/desktop`
  - [ ] 39.1 Configure electron-builder (OD-F7) bundling `Desktop_Main`/`Desktop_Preload` into single files with no runtime `node_modules` dependency besides `electron`, packaged with the Web_App production build
    - _Requirements: 28.1_
  - [ ] 39.2 Define unsigned local package targets: Windows NSIS, macOS dmg and zip, Linux AppImage and deb; leave signing, notarization and update-channel configuration as unset environment-variable references
    - _Requirements: 28.2, 28.3_
  - [ ] 39.3 Add the disabled auto-update port (no update-server contact in PL-001)
    - _Requirements: 28.4_
  - [ ] 39.4 Enable the Electron fuses `OnlyLoadAppFromAsar` and `EnableEmbeddedAsarIntegrityValidation`, disable `RunAsNode`, `EnableNodeOptionsEnvironmentVariable`, `EnableNodeCliInspectArguments`
    - _Requirements: 26.7_
  - [ ] 39.5 Confirm the refresh token storage location is the OS user-data directory with current-user-only permissions
    - _Requirements: 28.5_
  - [ ]* 39.6 Write a packaged-binary inspection test asserting the required fuses are set
    - _Requirements: 32.4_
  - [ ] 39.7 Write the Electron Playwright smoke test: launch the built application and assert `require`, `process` and `ipcRenderer` are undefined in the renderer, a non-allowlisted channel is rejected, external navigation is blocked, `window.open` is denied and the CSP header is present
    - _Requirements: 26.8, 27.4, 32.3_

- [ ] 40. Build `apps/frontend/mobile`: Capacitor wrapper
  - [ ] 40.1 Create `capacitor.config.ts` with no `server.url` in any committed profile, an explicit non-generic `server.hostname`, cleartext traffic disallowed, `allowNavigation` empty or limited to the Gateway origin
    - _Requirements: 25.3, 25.1_
  - [ ] 40.2 Generate and commit the `android` project with `allowBackup: false`, `usesCleartextTraffic: false`, and only the permissions the delivered adapters require; generate and commit the `ios` project with App Transport Security enabled and only the required usage descriptions
    - _Requirements: 25.2, 25.4, 25.5_
  - [ ] 40.3 Implement the Capacitor `SessionStrategy` using the secure-storage plugin selected in OD-F8, backed by iOS Keychain / Android Keystore, never `@capacitor/preferences` or web storage for the refresh token
    - _Requirements: 16.3_
  - [ ] 40.4 Implement the Capacitor implementations of every Platform_Port from task 10.1 (camera, geolocation, network status, preferences, external links, push readiness, lifecycle), loaded by dynamic import after platform detection
    - _Requirements: 24.2, 7.6_
  - [ ] 40.5 Implement the permissions port's rationale-dialog flow: rationale before the OS prompt, denied and permanently-denied states, a route to application settings
    - _Requirements: 25.7_
  - [ ]* 40.6 Run the shared Platform_Port contract-test suite (task 10.4) against Capacitor fakes
    - _Requirements: 32.5_
  - [ ] 40.7 Add `.gitignore` entries excluding native build outputs, dependency folders and signing material from the committed `android`/`ios` projects, and document where signing material is supplied at release time (PL-014)
    - _Requirements: 25.2, 25.6_
  - [ ] 40.8 Write the Capacitor smoke-check script: `cap sync` leaves no uncommitted change, the committed native configuration meets Requirements 25.3 to 25.5, and the web assets in the native projects contain no Service_Worker registration
    - _Requirements: 25.8, 32.1_

- [ ] 41. Checkpoint — Capacitor wrapper complete
  - Run `cap sync` and confirm no uncommitted drift; run the Capacitor-targeted unit tests from task 40. Ask the user if questions arise.

- [ ] 42. Build the Playwright `E2E_Suite`
  - [ ] 42.1 Create `apps/frontend/e2e` configured to serve the production web build locally with Playwright network interception routing to the Test_Kit mock-gateway handlers from task 13
    - _Requirements: 31.1_
  - [ ] 42.2 Write E2E tests for sign-in, session restore on reload, token expiry with refresh, refresh failure, sign-out, forbidden state, suspended-organization state, offline state and the configuration-error page
    - _Requirements: 31.2_
  - [ ] 42.3 Wire axe-core into each covered route state, failing on serious or critical violations
    - _Requirements: 10.8, 31.3_
  - [ ] 42.4 Implement the multi-context donor/NGO session fixture that later specs extend into the full workflow E2E
    - _Requirements: 31.4_
  - [ ] 42.5 Confirm no real Supabase credential, real Gateway endpoint or secret is used; every fake token is generated inside the test
    - _Requirements: 31.6_

- [ ] 43. Checkpoint — E2E suite complete
  - Run the full `E2E_Suite` on Chromium locally. Ask the user if questions arise.

- [ ] 44. Wire CI: frontend gates
  - [ ] 44.1 Extend `.github/workflows/ci.yml`'s affected job (or add a sibling job) to run `nx affected -t lint typecheck test build` across frontend projects, reusing the existing `nx affected` invocation
    - _Requirements: 34.1, 34.5_
  - [ ] 44.2 Add CI steps for: the boundary fixture test extension (task 4.3), the catalogue check (task 3.2's tag/README consistency), the translation-key check (task 11.6), the `generate:api-types:check` (task 21.1), the bundle secret scan (task 44.8), the `ngsw.json` configuration test (task 32.2), the Capacitor smoke checks (task 41), the Electron unit and packaged-binary tests (tasks 38, 39.6)
    - _Requirements: 34.2, 4.6_
  - [ ] 44.3 Add the `E2E_Suite` as a required check on pull requests touching frontend projects or `libs/contracts`, running on Chromium for the full suite and on WebKit/Firefox for the sign-in smoke test only
    - _Requirements: 34.3, 31.5_
  - [ ] 44.4 Add the frontend dependency audit step at the same severity threshold as the existing Node audit job
    - _Requirements: 34.6_
  - [ ] 44.5 Confirm every new frontend CI job uses only throwaway test configuration and reads no repository secret
    - _Requirements: 34.4_
  - [ ] 44.6 Add the CI job that produces an unpacked Linux Electron package on every frontend change, and a scheduled or manual workflow for the Windows and macOS unpacked builds
    - _Requirements: 28.6_
  - [ ] 44.7 Add the CI steps that run Lighthouse installability against the production web build (blocking) and the mobile-profile performance report (non-blocking until OD-F13 is decided)
    - _Requirements: 22.6, 33.6_
  - [ ] 44.8 Create `tools/scripts/frontend-secret-scan.mjs` and a Node test: scan the built web bundle, the Capacitor web assets and the Electron package for service-role key names, private key headers, bearer token literals and `SERVICE_IDENTITY` names, and fail on a match
    - _Requirements: 4.6_

- [ ] 45. Checkpoint — full CI green
  - Run the complete CI workflow (or its local equivalent) end to end and confirm every gate from task 44 passes alongside the unchanged existing backend jobs. Ask the user if questions arise.

- [ ] 46. Reconciliation task against the published PL-002 contract (runs once PL-002 publishes its OpenAPI delta)
  - [ ] 46.1 Re-run `generate:api-types` against PL-002's published OpenAPI description and resolve every `TEMPORARY`-marked model from task 21.2
    - _Requirements: 36.3_
  - [ ] 46.2 Validate every Contract_Fixture from task 13.2 against the published description and record any mismatch found as a PL-002 change request (not an edit to PL-002 files), updating the Cross-spec change requests section of `design.md` with the actual outcome
    - _Requirements: 36.3, 36.4_

- [ ] 47. Documentation
  - [ ] 47.1 Extend `docs/deployment/developer-setup.md` with frontend serve/test/build/package commands and the Android, iOS and Electron toolchain prerequisites
    - _Requirements: 37.1_
  - [ ] 47.2 Create `docs/architecture/frontend.md` summarizing the architecture, the Library Catalogue, the routing/state/forms/translation/platform-adapter conventions, the manual accessibility release checklist, and the Storybook decision with the criteria that would reopen it
    - _Requirements: 37.2, 10.9, 35.1_
  - [ ] 47.3 Update `apps/frontend/{web,mobile,desktop}/README.md` so none states the project is a placeholder
    - _Requirements: 37.3_
  - [ ] 47.4 Write ADR-0009 (frontend state management, i18n library and PWA caching policy) and ADR-0010 (Electron and Capacitor security baseline) as Proposed, and add index rows to `docs/architecture/adr/README.md`
    - _Requirements: 37.4_

- [ ] 48. Final checkpoint — PL-001 complete
  - Run the full workspace verification (`pnpm format`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`, the frontend-specific scripts from task 44, and the E2E suite). Report actual output. Ask the user if questions arise before closing the spec.

## Notes

- Tasks marked with `*` are optional property/unit/component test sub-tasks. Skipping one leaves the corresponding Correctness Property or acceptance criterion unverified; it does not remove the requirement.
- Checkpoints (tasks 2, 5, 9, 12, 17, 20, 24, 27, 29, 34, 38, 41, 43, 45, 48) gate forward progress on a clean run of the relevant tests; do not start the next unchecked task block before the preceding checkpoint passes.
- Tasks 13.2, 18.4, 19 and 42 are **independent of PL-002's implementation state**: they are built and tested against `libs/frontend/shared/testing` Contract_Fixtures now and only need the reconciliation in task 46 once PL-002 publishes its OpenAPI delta and the Gateway is actually running.
- Tasks 1 and 4 depend on Product Owner decisions OD-F1 (Angular version) and the boundary-rule direction; both proceed with `design.md`'s recommended defaults, which are reversible: OD-F1's fallback is to stay on Angular 21.2.x (already the recommendation), and the boundary rule change in task 4.1 only tightens an existing rule, it does not loosen anything a later decision would need to re-open.
- Tasks 18.2, 37.4 and 40.3 depend on OD-1/ADR-0008 (session storage model). The Gateway proxies sign-in, refresh and logout (PL-002 tasks 9.4 to 9.7); each implements the design's recommended Option-C-equivalent default behind the `SessionStrategy` port, so a different Product Owner decision changes one file per platform, not the port or the calling code in `core/api` or the Shell.
- Task 15.1 depends on OD-F3 (component kit); proceeding with Angular Material + CDK is reversible because every consumer imports `shared/ui`, never the kit directly.
- Task 11.1 depends on OD-F5 (i18n library); proceeding with Transloco is reversible because `Translation_Service`'s public API, not the underlying library, is what feature code imports.
- Task 39.1 depends on OD-F7 (Electron packaging tool); proceeding with electron-builder affects only `apps/frontend/desktop`'s packaging configuration, not application code.
- Task 40.3 depends on OD-F8 (Capacitor secure-storage plugin selection), made inside task 40.3 itself as a small recorded decision citing the criteria in `design.md`, since it is implementation-scoped and reversible behind the `SecureStoragePort`.
- Task 36.2 depends on OD-F9 (Electron/Capacitor origin values); proceeding with `app://pantryloop` is a single constant.
- No task in this plan provisions a cloud resource, installs a production secret, or implements a business feature module; feature libraries are out of scope per `requirements.md`'s Out of scope section.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1"] },
    { "id": 1, "tasks": ["2"] },
    { "id": 2, "tasks": ["3.1", "3.2"] },
    { "id": 3, "tasks": ["3.3", "3.4", "3.5", "3.6", "3.7"] },
    { "id": 4, "tasks": ["4.1"] },
    { "id": 5, "tasks": ["4.5"] },
    { "id": 6, "tasks": ["4.2"] },
    { "id": 7, "tasks": ["4.3", "4.4"] },
    { "id": 8, "tasks": ["5"] },
    { "id": 9, "tasks": ["6.1", "7.1", "8.1"] },
    { "id": 10, "tasks": ["6.2", "7.2", "7.3", "8.2", "6.3"] },
    { "id": 11, "tasks": ["9"] },
    { "id": 12, "tasks": ["10.1"] },
    { "id": 13, "tasks": ["10.2", "10.3", "10.5"] },
    { "id": 14, "tasks": ["10.4", "11.1"] },
    { "id": 15, "tasks": ["11.2", "11.3", "11.4"] },
    { "id": 16, "tasks": ["11.5", "11.6", "11.7", "11.8"] },
    { "id": 17, "tasks": ["12"] },
    { "id": 18, "tasks": ["13.1"] },
    { "id": 19, "tasks": ["13.2"] },
    { "id": 20, "tasks": ["13.3", "14.1"] },
    { "id": 21, "tasks": ["14.2", "15.1"] },
    { "id": 22, "tasks": ["14.3", "15.2", "15.3"] },
    { "id": 23, "tasks": ["15.4", "16.1"] },
    { "id": 24, "tasks": ["16.2"] },
    { "id": 25, "tasks": ["16.3"] },
    { "id": 26, "tasks": ["17"] },
    { "id": 27, "tasks": ["18.1"] },
    { "id": 28, "tasks": ["18.2"] },
    { "id": 29, "tasks": ["18.3"] },
    { "id": 30, "tasks": ["19.1"] },
    { "id": 31, "tasks": ["19.2", "19.3", "19.4", "19.5"] },
    { "id": 32, "tasks": ["19.6", "19.7", "19.14"] },
    { "id": 33, "tasks": ["19.8", "19.9"] },
    { "id": 34, "tasks": ["19.10", "19.11"] },
    { "id": 35, "tasks": ["19.12", "19.13", "18.4"] },
    { "id": 36, "tasks": ["18.5"] },
    { "id": 37, "tasks": ["20"] },
    { "id": 38, "tasks": ["21.1"] },
    { "id": 39, "tasks": ["21.2"] },
    { "id": 40, "tasks": ["21.3", "22.1", "21.4"] },
    { "id": 41, "tasks": ["22.2", "23.1"] },
    { "id": 42, "tasks": ["23.2"] },
    { "id": 43, "tasks": ["23.3"] },
    { "id": 44, "tasks": ["24"] },
    { "id": 45, "tasks": ["25.1", "26.1"] },
    { "id": 46, "tasks": ["25.2"] },
    { "id": 47, "tasks": ["25.3", "25.4", "25.5", "25.7"] },
    { "id": 48, "tasks": ["25.6"] },
    { "id": 49, "tasks": ["26.2", "26.3"] },
    { "id": 50, "tasks": ["27"] },
    { "id": 51, "tasks": ["28.1"] },
    { "id": 52, "tasks": ["28.2"] },
    { "id": 53, "tasks": ["28.3"] },
    { "id": 54, "tasks": ["28.4"] },
    { "id": 55, "tasks": ["28.5"] },
    { "id": 56, "tasks": ["28.6", "28.7", "28.8", "28.9"] },
    { "id": 57, "tasks": ["29"] },
    { "id": 58, "tasks": ["30.1"] },
    { "id": 59, "tasks": ["30.2"] },
    { "id": 60, "tasks": ["30.3"] },
    { "id": 61, "tasks": ["30.4", "31.1"] },
    { "id": 62, "tasks": ["31.2"] },
    { "id": 63, "tasks": ["32.1"] },
    { "id": 64, "tasks": ["32.2"] },
    { "id": 65, "tasks": ["32.3", "33.1"] },
    { "id": 66, "tasks": ["33.2"] },
    { "id": 67, "tasks": ["34"] },
    { "id": 68, "tasks": ["35.1"] },
    { "id": 69, "tasks": ["35.2", "36.1"] },
    { "id": 70, "tasks": ["36.2"] },
    { "id": 71, "tasks": ["36.3"] },
    { "id": 72, "tasks": ["36.4", "36.5"] },
    { "id": 73, "tasks": ["37.1"] },
    { "id": 74, "tasks": ["37.2"] },
    { "id": 75, "tasks": ["37.3", "37.4"] },
    { "id": 76, "tasks": ["37.5"] },
    { "id": 77, "tasks": ["38"] },
    { "id": 78, "tasks": ["39.1"] },
    { "id": 79, "tasks": ["39.2", "39.3", "39.4", "39.5"] },
    { "id": 80, "tasks": ["39.6", "39.7"] },
    { "id": 81, "tasks": ["40.1"] },
    { "id": 82, "tasks": ["40.2"] },
    { "id": 83, "tasks": ["40.3", "40.4"] },
    { "id": 84, "tasks": ["40.5", "40.6", "40.7", "40.8"] },
    { "id": 85, "tasks": ["41"] },
    { "id": 86, "tasks": ["42.1"] },
    { "id": 87, "tasks": ["42.2"] },
    { "id": 88, "tasks": ["42.3", "42.4", "42.5"] },
    { "id": 89, "tasks": ["43"] },
    { "id": 90, "tasks": ["44.1", "44.8"] },
    { "id": 91, "tasks": ["44.2"] },
    { "id": 92, "tasks": ["44.3"] },
    { "id": 93, "tasks": ["44.4"] },
    { "id": 94, "tasks": ["44.6"] },
    { "id": 95, "tasks": ["44.7"] },
    { "id": 96, "tasks": ["44.5"] },
    { "id": 97, "tasks": ["45"] },
    { "id": 98, "tasks": ["46.1"] },
    { "id": 99, "tasks": ["46.2"] },
    { "id": 100, "tasks": ["47.1", "47.2", "47.3", "47.4"] },
    { "id": 101, "tasks": ["48"] },
    { "id": 102, "tasks": ["49.1", "49.4", "50.1", "53.1"] },
    { "id": 103, "tasks": ["49.2", "50.2", "51.1", "51.2", "51.3", "53.2"] },
    { "id": 104, "tasks": ["51.4"] },
    { "id": 105, "tasks": ["52.1"] },
    { "id": 106, "tasks": ["52.2"] },
    { "id": 107, "tasks": ["52.3"] },
    { "id": 108, "tasks": ["49.3", "53.3"] },
    { "id": 109, "tasks": ["54.1"] },
    { "id": 110, "tasks": ["54.2"] },
    { "id": 111, "tasks": ["55"] }
  ]
}
```

### Traceability

Requirement to tasks. Generated from the `_Requirements:` and `Validates:` lines of this file and checked per acceptance criterion by the review script (every criterion of Requirements 1 to 37 is cited by at least one task).

| Requirement | Tasks |
|---|---|
| 1 | 3.2, 3.5 |
| 2 | 4.1, 4.2, 4.3, 4.5 |
| 3 | 1, 3.1, 3.2, 3.3, 3.6, 21.1 |
| 4 | 8.1, 8.2, 18.2, 28.2, 28.3, 28.6, 44.2, 44.8 |
| 5 | 1, 3.2, 28.1 |
| 6 | 22.1, 22.2, 23.1, 23.3, 25.1, 25.2, 25.4, 25.6, 28.4, 28.9 |
| 7 | 25.2, 25.3, 25.5, 25.7, 33.1, 40.4 |
| 8 | 10.5, 16.1, 16.2, 28.5 |
| 9 | 15.1, 15.2, 15.3, 15.4 |
| 10 | 11.1, 14.3, 16.3, 25.2, 25.6, 30.1, 30.4, 42.3, 47.2 |
| 11 | 8.1, 14.1, 14.2, 19.7 |
| 12 | 25.3, 26.1, 26.2, 26.3 |
| 13 | 11.1, 11.2, 11.3, 11.4, 11.5, 11.6, 11.7, 11.8 |
| 14 | 3.4, 3.5, 4.2, 4.4, 6.1, 6.2, 7.1 |
| 15 | 18.1, 18.3, 18.4, 30.1, 30.2 |
| 16 | 18.1, 18.2, 18.3, 18.5, 19.13, 23.1, 30.3, 37.4, 37.5, 40.3 |
| 17 | 22.1, 23.1, 23.2, 23.3 |
| 18 | 7.1, 18.2, 19.5, 19.9, 19.10 |
| 19 | 19.1, 19.2, 19.3, 19.4 |
| 20 | 7.1, 7.3, 19.6, 19.7, 19.8, 19.14 |
| 21 | 4.1, 18.4, 19.1, 19.11, 19.12, 21.1, 21.2, 21.3 |
| 22 | 31.1, 31.2, 44.7 |
| 23 | 31.2, 32.1, 32.2, 32.3, 33.1, 33.2 |
| 24 | 10.1, 10.2, 10.3, 40.4 |
| 25 | 40.1, 40.2, 40.5, 40.7, 40.8 |
| 26 | 36.1, 36.2, 36.3, 36.4, 36.5, 37.1, 39.4, 39.7 |
| 27 | 35.1, 35.2, 37.1, 37.2, 37.3, 37.4, 37.5, 39.7 |
| 28 | 39.1, 39.2, 39.3, 39.5, 44.6 |
| 29 | 6.1, 6.3, 7.1, 7.2, 10.5, 19.5, 19.9, 19.10, 25.2, 28.9 |
| 30 | 3.7, 13.1, 13.3, 21.4 |
| 31 | 42.1, 42.2, 42.3, 42.4, 42.5, 44.3 |
| 32 | 10.4, 36.3, 37.2, 39.6, 39.7, 40.6, 40.8 |
| 33 | 10.5, 28.7, 44.7 |
| 34 | 44.1, 44.2, 44.3, 44.4, 44.5 |
| 35 | 28.4, 28.8, 47.2 |
| 36 | 13.2, 46.1, 46.2 |
| 37 | 47.1, 47.2, 47.3, 47.4 |
| NFR-5 | 10.5 |
| NFR-1 | 28.7, 44.7 |
| NFR-2 | 1, 40.1, 39.1 |
| NFR-3 | 3.6, 4.5 |
| NFR-4 | 11.2 |
| NFR-6 | 42.5, 44.5 |


## Amendment A1 (post-implementation review)

Status: DRAFT, proposal. Nothing above this heading has been edited, and no existing task status is changed. New tasks continue after task 48 and are all unchecked. Tags: `PO-APPROVAL` means the task needs a recorded Product Owner decision before it starts. `BLOCKED` means it cannot start until the CUBA ZIP is supplied. The CUBA archive is not in the workspace, so no CUBA inspection has been done. Spec authoring only: these tasks are for later execution, none was run by this amendment.

Existing task 48 ("Final checkpoint — PL-001 complete") predates this amendment. Whether PL-001 can close before the A1 tasks finish is a Product Owner decision (OD-F20 gates tasks 49 to 54).

### Added tasks

- [ ] 49. Change-control item CC-PL001-01 (OD-F3 versus CUBA) — PO-APPROVAL
  - [ ] 49.1 Write the Proposed ADR `docs/architecture/adr/0011-frontend-ui-foundation-cuba.md` from design.md A1.1: why, affected requirements/libraries/tests, three alternatives, no recommendation until the Inspection_Report exists
    - _Requirements: 38.1_
  - [ ] 49.2 PO-APPROVAL: record the Product Owner decision on OD-F20 and OD-F21 as a further amendment that cites CC-PL001-01, leaving the OD-F3 text unchanged
    - _Requirements: 38.4_
  - [ ] 49.3 BLOCKED (on 49.2): if the decision is option (a) or (b), add a migration task list as a further amendment before any code change
    - _Requirements: 38.5_
  - [ ] 49.4 Add a guard test asserting that no file under `apps`, `libs` or `tools` references CUBA package names or CUBA asset paths while OD-F20 is undecided, and that `libs/frontend/shared/ui` still imports Angular Material
    - _Requirements: 38.2, 38.3_

- [ ] 50. CUBA archive intake — BLOCKED (CUBA ZIP not supplied)
  - [ ] 50.1 BLOCKED: record the archive file name, size and SHA-256 in `docs/architecture/frontend-cuba-inspection.md`, mark the original read-only, and extract a CUBA_Working_Copy outside the repository working tree
    - _Requirements: 39.1, 39.2, 39.3, 39.4_
  - [ ] 50.2 BLOCKED: add a script `tools/scripts/verify-cuba-archive.mjs` that recomputes the SHA-256 of the original archive and fails if it differs from the recorded value, and a note in the report stating the working copy path
    - _Requirements: 39.3_

- [ ] 51. CUBA source inspection — BLOCKED (depends on 50.1)
  - [ ] 51.1 BLOCKED: record findings with file-path evidence for Angular version, TypeScript compatibility, dependencies and versions, and licensing, labelling each `verified`, `not applicable` or `unverified`
    - _Requirements: 39.5, 39.6, 39.7_
  - [ ] 51.2 BLOCKED: record findings for layouts, components, navigation, styling and theming, routing, and state management
    - _Requirements: 39.5, 39.6_
  - [ ] 51.3 BLOCKED: record findings for build configuration, Nx compatibility, Capacitor compatibility and Electron compatibility, and the result of an install and build attempt with pnpm 12.5.1 on Node 24
    - _Requirements: 39.5, 39.8_
  - [ ] 51.4 BLOCKED: record the conflict checks against Requirements 5.2, 5.3, NFR-6, 13.6, 9.1, 10.1, 33.1 and 2.5 as pass, fail or unverified
    - _Requirements: 39.9_

- [ ] 52. Reuse matrix and integration recommendation — BLOCKED (depends on 51)
  - [ ] 52.1 BLOCKED: fill the Reuse_Matrix per design.md A1.3 for each layout and component the Shell, authentication screens, state components and form fields need
    - _Requirements: 40.1, 40.2_
  - [ ] 52.2 BLOCKED: write the Integration_Recommendation comparing options (a), (b), (c) on correctness, accessibility, bundle size, licensing, effort and reversibility, listing every affected requirement, library, test and task for each option
    - _Requirements: 40.3, 40.4, 40.5_
  - [ ] 52.3 BLOCKED, PO-APPROVAL: present the report to the Product Owner and request the OD-F20 and OD-F21 decision (feeds 49.2)
    - _Requirements: 40.5, 38.4_

- [ ] 53. Design system documentation
  - [ ] 53.1 Write `docs/architecture/frontend-design-system.md` covering Design_Tokens, every exported `shared/ui` component with states and usage rules, accessibility rules, brand placeholder status, and the UI foundation in force (Angular Material until OD-F20 says otherwise)
    - _Requirements: 41.1, 41.3_
  - [ ] 53.2 Add `tools/scripts/design-system-doc.test.mjs` that fails when an exported component of `libs/frontend/shared/ui` is not named in the document, and wire it into the existing frontend CI job and the `nx` test target of `shared-ui`
    - _Requirements: 41.2_
  - [ ] 53.3 BLOCKED (on 49.2): add the mapping from the chosen UI foundation to Design_Tokens to the document
    - _Requirements: 41.4_

- [ ] 54. Conformance after a UI foundation change — BLOCKED, PO-APPROVAL (depends on 49.3)
  - [ ] 54.1 BLOCKED: implement the migration task list produced by 49.3 inside `libs/frontend/shared/ui` only, adding dependencies through the pnpm catalog
    - _Requirements: 42.2, 42.3_
  - [ ] 54.2 BLOCKED: re-run the existing contrast, state-component, Shell, bundle-budget, gallery, axe E2E, pseudo-locale, template-lint, boundary and secret-scan tests unchanged and report actual output
    - _Requirements: 42.1_

- [ ] 55. Checkpoint — Amendment A1 complete
  - Ensure all tests pass for the tasks that were runnable. List every BLOCKED task still open and the missing input (CUBA ZIP, OD-F20, OD-F21). Ask the user if questions arise.

### Amendment A1 task dependency graph

Waves 102 to 111 were appended to the single Task Dependency Graph above (the format validator reads one graph). Waves 0 to 101 are unchanged. Tasks 49.2, 49.3, 50.x to 52.x and 54.x cannot start until their BLOCKED or PO-APPROVAL condition is met, so the waves are ordering only.

### Amendment A1 traceability

| Requirement | Tasks |
|---|---|
| 38 | 49.1, 49.2, 49.3, 49.4, 52.3 |
| 39 | 50.1, 50.2, 51.1, 51.2, 51.3, 51.4 |
| 40 | 52.1, 52.2, 52.3 |
| 41 | 53.1, 53.2, 53.3 |
| 42 | 54.1, 54.2 |

### Amendment A1 change log

| ID | Change | Location | Existing text edited |
|---|---|---|---|
| A1-T-1 | Added Amendment A1 section | End of file | No |
| A1-T-2 | Added tasks 49 to 55 (all unchecked), tagged PO-APPROVAL or BLOCKED where they depend on a decision or the CUBA ZIP | Added tasks | No |
| A1-T-3 | Appended dependency waves 102 to 111 to the existing graph JSON (additive only, waves 0 to 101 untouched) | Task Dependency Graph | Additive edit only |
| A1-T-4 | Added traceability rows for Requirements 38 to 42 | A1 traceability | No |
| A1-T-5 | Existing task statuses (including 45 in progress, 46, 47, 48) unchanged | None | No |
