# Design Document: PL-001 Frontend Foundation

Status: Proposed, waiting for Product Owner approval. Depends on `.kiro/specs/pl-000-foundation` (documents PASS; see `docs/architecture/PL-001-PL-002-BASELINE-INSPECTION.md` for what is actually built and tested) and on `docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md`, which this design implements the frontend side of without modifying. PL-002 (`.kiro/specs/pl-002-api-gateway-auth-authorization`) is also Proposed, not yet implemented; PL-001 proceeds against the integration contract and its own Contract_Fixtures (Requirement 36), not against running PL-002 code. Items marked (proposal) are not yet Product Owner decisions. Open decisions are listed inline and summarized in the Open decisions section.

## Overview

PL-001 replaces the three no-op placeholder projects in `apps/frontend/{web,mobile,desktop}` with one Angular application (`apps/frontend/web`) rendered three ways: directly as a PWA, wrapped by Capacitor for Android/iOS (`apps/frontend/mobile`), and wrapped by Electron for Windows/macOS/Linux (`apps/frontend/desktop`). Shared code lives in `libs/frontend/{core,shared,features}`, following ADR-0004's adapter pattern: platform differences sit behind ports in `libs/frontend/core/platform`, and feature code never branches on platform.

This spec delivers no business feature. It delivers the shell, routing convention, design tokens, accessibility baseline, forms/validation convention, state-management convention, i18n infrastructure, the `AuthAdapter` and `API_Client` ports (implemented against Contract_Fixtures until PL-002 ships), the PWA/Capacitor/Electron platform wrappers and their security configuration, and the test tooling (unit, property-based, Playwright E2E, platform smoke/security tests) that later feature specs build on.

## Architecture

### Position in the system

```mermaid
graph TB
    subgraph Clients
        WEB[Web PWA<br/>apps/frontend/web]
        MOB[Capacitor app<br/>apps/frontend/mobile]
        DESK[Electron app<br/>apps/frontend/desktop]
    end
    subgraph "Shared Angular code (libs/frontend)"
        FEAT[features/* - later specs]
        CORE[core: auth, api, permissions, layout, platform, i18n]
        SHARED[shared: ui, forms, models, utilities, validation, testing]
    end
    MOB -->|packages the same build| WEB
    DESK -->|packages the same renderer| WEB
    WEB --> FEAT --> CORE --> SHARED
    WEB --> CORE
    CORE -->|HTTPS, /api/v1 only| GW[API Gateway - PL-002]
    GW --> ORG[Organization Service]
    GW --> DOM[Donation / Matching / Reservation / Fulfillment / etc.]
    CORE -. no direct access .-x SB[(Supabase)]
    CORE -. no direct access .-x PG[(PostgreSQL)]
```

The frontend never calls a domain service, Supabase, or PostgreSQL directly (integration contract principle 0.1). `libs/frontend` never depends on `libs/backend/*` or `libs/contracts` (Requirement 2.1); it depends only on its own generated API types (Requirement 21.6).

### Project structure (delta within the workspace)

```
apps/frontend/
  web/                      # Angular application: app.config.ts, app.routes.ts, bootstrap, manifest, ngsw-config.json
  mobile/                   # Capacitor: capacitor.config.ts, android/, ios/ (committed, no business code)
  desktop/                  # Electron: src/main/, src/preload/ (no Angular import)
  e2e/                      # Playwright E2E_Suite (new, OD-F11)
libs/frontend/
  core/
    auth/                   # AuthAdapter port, session strategies, guards
    api/                    # API_Client, Error_Normalizer, generated/ (OpenAPI types)
    permissions/            # role/permission predicates derived from /me context
    layout/                 # Shell, navigation model, FeatureRouteConfig
    platform/               # Platform_Ports + web/capacitor/electron implementations
    i18n/                   # Translation_Service, Format_Service (new, OD-F11)
  shared/
    ui/                     # Design_Tokens, UI_Library components, themes
    forms/                  # form field components, Zod-to-form-control bridge
    models/                 # pure types (public/private location split, Page<T>, ApiError)
    validation/             # Zod schemas, framework-free
    utilities/              # pure functions (formatting helpers, id generation)
    testing/                # Test_Kit: fakes, Contract_Fixtures, mock-gateway handlers (new, OD-F11)
  features/
    README.md                # convention + generator pointer; no feature code in PL-001
tools/
  generators/frontend-feature/   # Nx generator (Requirement 14.5)
  fixtures/boundary/frontend-*/  # new deliberate-violation fixtures (Requirement 2.9)
docs/
  architecture/frontend.md       # new (Requirement 37.2)
```

### Dependency map and layering

```
layer:shared  (shared/models, shared/utilities, shared/validation)      -> nothing in libs/frontend
layer:core    (core/platform, core/i18n, core/api, core/auth,
               core/permissions, core/layout, shared/ui, shared/forms,
               shared/testing)                                          -> layer:shared only
layer:feature (features/<name>)                                        -> layer:core, layer:shared (never another feature:<name>)
layer:app     (apps/frontend/web)                                      -> layer:feature, layer:core, layer:shared
```

`apps/frontend/mobile` and `apps/frontend/desktop` are tagged `scope:frontend` but **not** `layer:app` in the Angular sense: `mobile`'s only content is Capacitor config and native projects (no imports from `libs/frontend` at all Ã¢â‚¬â€ it packages a build artifact, not source); `desktop` imports only the `desktop-contract` secondary entry point of `libs/frontend/core/platform` (channel/schema definitions with no Angular or Electron cross-import) plus `electron` itself. This keeps Requirement 2.3/2.8's "no Angular code in the wrappers" literal.

### Library Catalogue

| Project | Tags | Responsibility | Public API (`index.ts` unless noted) | Allowed deps | Forbidden deps | App-specific / Reusable | Testing |
|---|---|---|---|---|---|---|---|
| `apps/frontend/web` | `type:app`,`scope:frontend`,`layer:app` | Angular application shell, bootstrap, routes, manifest, service worker config | n/a (application) | `layer:feature`,`layer:core`,`layer:shared` | `libs/backend/*`, `libs/contracts` | App-specific | Component tests, E2E host |
| `apps/frontend/mobile` | `type:app`,`scope:frontend` | Capacitor packaging of the web build; native Android/iOS projects | n/a | none (no `libs/frontend` import; consumes the built web assets) | `@angular/*`, any `libs/frontend` import | App-specific | Capacitor smoke tests |
| `apps/frontend/desktop` | `type:app`,`scope:frontend` | Electron main process, preload bridge, packaging | n/a | `electron`, `libs/frontend/core/platform` (`desktop-contract` entry point only) | `@angular/*`, any other `libs/frontend` entry point | App-specific | Electron unit + Playwright smoke tests |
| `apps/frontend/e2e` | `type:e2e`,`scope:frontend` | Playwright E2E_Suite against the built web app with a mocked Gateway | n/a | `@playwright/test`, `libs/frontend/shared/testing` | app source other than the built artifact | App-specific | Is itself the test project |
| `libs/frontend/shared/models` | `type:lib`,`scope:frontend`,`layer:shared` | Pure types: `ApiError`, `Page<T>`, public/private location types, domain-free view models | `index.ts` exporting types `ApiError`, `ApiErrorKind`, `Page`, `PublicLocation`, `PrivateLocationDisclosure`, `Membership`, `RequestContext`, `PlatformRole`, `RuntimeConfig`, `AuthState` and helpers `isApiError`, `isApiErrorKind`, `isPlatformRole`, `isAuthState`, `createPage`, `API_ERROR_KINDS`, `PLATFORM_ROLES`, `AUTH_STATES` | none within `libs/frontend` | `@angular/*`, any HTTP or storage API | Reusable | Unit tests (type guards, factories) |
| `libs/frontend/shared/utilities` | `type:lib`,`scope:frontend`,`layer:shared` | Pure functions: id/correlation-id generation, retry/backoff decision function, redaction function | `index.ts` exporting `REDACTED`, `isSensitiveKey`, `redact`, `redactString`, `generateCorrelationId`, `decideRetry` and types `RetryDecision`, `RetryInput`, `RetryOutcome`, `RetryPolicy` | `shared/models` | `@angular/*` | Reusable | Unit + property tests |
| `libs/frontend/shared/validation` | `type:lib`,`scope:frontend`,`layer:shared` | Zod schemas for forms and runtime config, framework-free | `index.ts` exporting `runtimeConfigSchema`, `parseRuntimeConfig`, `RuntimeConfigParseResult`, `validateWithSchema`, `mapIssuesToFieldErrors`, `FORM_LEVEL_PATH`, `FieldErrors`, `FormValidationResult`, `ServerValidationIssue` | `shared/models`, `zod` | `@angular/*` | Reusable | Unit tests |
| `libs/frontend/core/platform` | `type:lib`,`scope:frontend`,`layer:core` | Platform_Ports, platform detection, web/Capacitor/Electron adapter implementations | `index.ts` exporting `UNAVAILABLE_REASONS`, `UnavailableReason`, `PortOk`, `PortUnavailable`, `PortResult`, `portOk`, `portUnavailable`, `Unsubscribe`, `PLATFORM_KINDS`, `PlatformKind`, `OPERATING_SYSTEMS`, `OperatingSystem`, `PlatformInfo`, `PlatformDetectionPort`, `SECURITY_LEVELS`, `SecurityLevel`, `SecureStoragePort`, `PREFERENCE_KEYS`, `PreferenceKey`, `isPreferenceKey`, `PreferencesPort`, `CapturedPhoto`, `CameraPort`, `GeoPosition`, `GeolocationPort`, `NetworkStatusPort`, `PERMISSION_NAMES`, `PermissionName`, `PERMISSION_STATES`, `PermissionState`, `PermissionsPort`, `ExternalLinkPort`, `PUSH_PERMISSION_STATES`, `PushPermissionState`, `PushNotificationPayload`, `PushRegistration`, `PushReadinessPort`, `LIFECYCLE_EVENTS`, `LifecycleEvent`, `LifecyclePort`, `SafeAreaInsets`, `WindowInfo`, `WindowInfoPort`, `PLATFORM_DETECTION`, `SECURE_STORAGE`, `PREFERENCES`, `CAMERA`, `GEOLOCATION`, `NETWORK_STATUS`, `PERMISSIONS`, `EXTERNAL_LINKS`, `PUSH_READINESS`, `LIFECYCLE`, `WINDOW_INFO`, `detectWebOperatingSystem`, `WebPlatformDetection`, `WebSecureStorage`, `WebNetworkStatus`, `WebExternalLinks`, `WebCamera`, `WebPushReadiness`, `WebLifecycle`, `WebWindowInfo`, `WEB_PREFERENCE_PREFIX`, `MAX_PREFERENCE_VALUE_LENGTH`, `isPrivateOrCredentialLike`, `WebPreferences`, `createWebPlatformAdapters`, `PlatformAdapters`, `PlatformImplementation`, `PlatformLoader`, `NativePlatformKind`, `PlatformLoaders`, `DEFAULT_PLATFORM_LOADERS`, `DESKTOP_BRIDGE_GLOBAL`, `PlatformEnvironment`, `browserPlatformEnvironment`, `detectPlatformKind`, `selectPlatformAdapters`, `PlatformProviderOptions`, `providePlatformAdapters`, `LOG_LEVELS`, `LogLevel`, `LogContext`, `Logger`, `ConsoleLike`, `ConsoleLoggerOptions`, `createConsoleLogger`, `TELEMETRY_EVENT_TYPES`, `TelemetryEventType`, `RouteTemplate`, `UiErrorEvent`, `ApiErrorEvent`, `I18nMissingKeyEvent`, `NavigationTimingEvent`, `TelemetryEvent`, `TelemetryPort`, `isRouteTemplate`, `isValidTelemetryEvent`, `NOOP_TELEMETRY`, `TelemetrySink`, `createRedactingTelemetry`, `TELEMETRY`, `LOGGER`, `PermissionFlowUi`, `PermissionFlowOutcome`, `runPermissionFlow` (ports, web implementation, detection, permission-flow helper); secondary entry point `desktop-contract` (IPC channel/schema definitions, Angular-free, exporting `IpcChannelDef`, `IPC_INVALID_PAYLOAD`, `SECURE_STORAGE_KEY_MAX_LENGTH`, `SECURE_STORAGE_VALUE_MAX_LENGTH`, `secureStorageKeySchema`, `AuthLoginRequest`, `AccessTokenResult`, `AuthLoginChannel`, `AuthLogoutChannel`, `AuthRefreshChannel`, `AuthGetTokenChannel`, `SecureStorageReadChannel`, `SecureStorageWriteChannel`, `SecureStorageDeleteChannel`, `IPC_CHANNELS`, `IPC_CHANNEL_NAMES`, `findIpcChannel`); secondary entry point `testing` (test-only port contract suite, exporting `PlatformPortImplementation`, `PlatformPortFactory`, `runPlatformPortContract`; imports vitest, never re-exported from `index.ts`) | `shared/models`,`shared/utilities`, `@capacitor/*` (capacitor impl files only) | `electron` (only `desktop-contract` may be imported by `apps/frontend/desktop`) | Reusable | Unit tests per port + shared contract-test suite (Requirement 32.5) |
| `libs/frontend/core/i18n` | `type:lib`,`scope:frontend`,`layer:core` | Translation_Service, Format_Service, locale catalog loading | `index.ts` exporting `I18N_CATALOG_BASE_URL`, `I18N_CATALOG_FETCH`, `I18N_PSEUDO_LOCALE_ENABLED`, `ScopeCatalogLoader`, `CatalogFetch`, `DEFAULT_TIME_ZONE`, `FormatService`, `INTL_LOCALES`, `createFormatService`, `DateStyle`, `FormatServiceConfig`, `FALLBACK_LOCALE`, `SHELL_SCOPE`, `SUPPORTED_LOCALES`, `isSupportedLocale`, `SupportedLocale`, `I18N_MISSING_KEY_SINK`, `I18N_REPORT_MISSING_KEYS`, `ReportingTranslocoService`, `MissingKeyReport`, `MissingKeySink`, `LOCALE_NATIVE_NAMES`, `createLanguageSelectorModel`, `resolveSelectableLocale`, `selectableLocales`, `LanguageOption`, `provideI18n`, `provideI18nScope`, `I18nOptions`, `PSEUDO_EXPANSION_FACTOR`, `PSEUDO_LOCALE`, `isPseudoLocale`, `pseudoLocalizeCatalog`, `pseudoLocalizeMessage` | `shared/models`,`shared/utilities`, i18n library (OD-F5) | `core/api` | Reusable | Unit tests, missing-key lint rule |
| `libs/frontend/core/api` | `type:lib`,`scope:frontend`,`layer:core` | API_Client, Error_Normalizer, generated OpenAPI types, idempotency-key helper, `PageAdapter` | `index.ts` exporting `CLIENT_FAILURE_CODES`, `ERROR_CODE_KINDS`, `errorI18nKey`, `normalizeHttpError`, `normalizeNonEnvelopeFailure`, `parseRetryAfter`, `sanitizeDetails`, `sanitizeIssues`, `API_CLIENT`, `API_INTERCEPTORS`, `ApiClient`, `createHttpClientTransport`, `provideApiClient`, `API_PREFIX`, `AUTH_ENDPOINT_PATHS`, `buildRequest`, `isAuthEndpointPath`, `isSafeApiPath`, `API_ACCESS_TOKEN_SOURCE`, `API_CLIENT_PLATFORM`, `API_REQUEST_CONTEXT`, `API_RUNTIME_CONFIG`, `IDEMPOTENCY_HEADER`, `MUTATING_METHODS`, `applyIdempotency`, `createSubmission`, `idempotencyExempt`, `isIdempotencyExempt`, `isMutatingMethod`, `API_RETRY_CONFIG`, `DEFAULT_RETRY_POLICY`, `createRetryInterceptor`, `provideRetryInterceptor`, `API_TOKEN_REFRESHER`, `createRefreshReplayInterceptor`, `provideRefreshReplay`, `abortOnDestroy`, `abortOnNavigation`, `cancelledError`, `mergeAbortSignals`, `DEFAULT_MAX_CONCURRENT_PER_HOST`, `createConcurrencyInterceptor`, `DISCLOSURE_REDACTED`, `hasNoStore`, `isDisclosureResponse`, `markDisclosure`, `createDedupeInterceptor`, `dedupeKey`, `DEFAULT_REQUEST_TIMEOUTS_MS`, `createTimeoutInterceptor`, `requestClassOf`, `provideRequestControl`, `API_OUTCOME_BUS`, `API_OUTCOME_KINDS`, `API_WRITE_BLOCKER`, `createApiOutcomeBus`, `createOutcomeInterceptor`, `createWriteBlockInterceptor`, `provideApiOutcomes`, `PAGE_CURSOR_PARAM`, `PAGE_LIMIT_PARAM`, `nextPageQuery`, `pageQuery`, `toPage` and types `ApiOutcome`, `ApiOutcomeBus`, `ApiOutcomeKind`, `WriteBlocker`, `WirePage`, `DisclosureResponse`, `ConcurrencyInterceptorOptions`, `RequestTimeouts`, `TimeoutInterceptorOptions`, `RequestClass`, `ApiCallSpec`, `IdempotencyArg`, `IdempotencyExempt`, `MutatingCallSpec`, `MutatingMethod`, `SafeCallSpec`, `SafeMethod`, `Submission`, `RetryInterceptorOptions`, `RefreshReplayOptions`, `TokenRefresher`, `HttpErrorInput`, `NonEnvelopeFailureInput`, `NonEnvelopeFailureKind`, `ApiClientDeps`, `ApiHandler`, `ApiHttpResponse`, `ApiInterceptor`, `ApiResponse`, `ApiTransport`, `ApiRequestSpec`, `BuildRequestInput`, `BuildRequestResult`, `HttpMethod`, `PreparedRequest`, `QueryValue`, `AccessTokenSource`, `ApiRequestContext`, `ApiRuntimeSettings`, `ClientPlatform`; secondary entry point `generated` (types only, no logic, written by `generate:api-types`; exports one namespace per OpenAPI input: `gateway`, `pl002Delta`). `provideApiClient()` registers the `API_INTERCEPTORS` pipeline in one fixed order, outermost first: dedupe, write block (task 23.2, rejects mutating requests locally with `organizationSuspended` while the app's `API_WRITE_BLOCKER` says so; auth endpoints and the active-organization switch are exempt), outcome publishing (23.2, publishes the final `unauthenticated`, `forbidden`, `organizationSuspended` and `authProviderUnavailable` outcomes to `API_OUTCOME_BUS` as classification facts only, never bodies or headers, and never for `/auth/session`), refresh replay (task 19.13, a pass-through until the app binds `API_TOKEN_REFRESHER`), retry (19.14), concurrency, timeout, then the transport. `provideRetryInterceptor`/`provideRefreshReplay` are only for custom pipelines and must not be combined with `provideApiClient()` | `shared/models`,`shared/utilities`,`core/platform` (network status port), `shared/testing` (tests only) | `core/auth` (receives the adapter by injection, does not import its implementation files) | Reusable | Unit + property tests, Contract_Fixture validation |
| `libs/frontend/core/auth` | `type:lib`,`scope:frontend`,`layer:core` | `AuthAdapter` port, per-platform `SessionStrategy`, route guards | `index.ts` exporting `LoginCredentials`, `AUTH_TRANSITION_REASONS`, `AuthTransitionReason`, `AuthOperationResult`, `SessionEvent`, `AuthAdapter`, `AUTH_ADAPTER`, `OutcomeHandler`, `OUTCOME_HANDLER`, `provideOutcomeHandler`, `provideApiOutcomeBinding`, `provideWriteBlocker`, `ObservedOutcomeKind`, `ObservedApiOutcome`, `ApiOutcomeSource`, `WriteBlockSource`, `ForbiddenState`, `ServiceUnavailableState`, `OutcomeAdapter`, `OutcomeHandlerDeps`, `AUTH_STATE_TRANSITIONS`, `canTransition`, `transitionRequiresReason`, `isValidSessionEvent`, `SESSION_STRATEGY_KINDS`, `SessionStrategyKind`, `SESSION_SECURITY_LEVELS`, `SessionSecurityLevel`, `SessionGrant`, `SESSION_FAILURE_CODES`, `SessionFailureCode`, `SessionStrategyResult`, `CREDENTIAL_ENDING_FAILURES`, `SessionStrategy`, `SESSION_STRATEGY`, `SESSION_STRATEGY_BY_PLATFORM`, `endsCredential`, `AUTH_ENDPOINT_PATHS`, `AuthEndpointPath`, `AuthTransportRequest`, `AuthTransportResponse`, `AuthTransport`, `AUTH_TRANSPORT`, `WebCookieSessionStrategy`, `AuthConfig`, `AUTH_CONFIG`, `assertValidAuthConfig`, `AuthContextResult`, `AuthContextSource`, `AUTH_CONTEXT_SOURCE`, `CONTEXT_FAILURE_CODES`, `ContextFailureCode`, `isTransientContextFailure`, `ApiAuthContextSource`, `ApiAuthContextSourceDeps`, `ContextApi`, `ContextApiResponse`, `ME_PATH`, `ACTIVE_ORGANIZATION_PATH`, `parseMeBody`, `RefreshLock`, `AUTH_REFRESH_LOCK`, `AUTH_REFRESH_LOCK_NAME`, `LockManagerLike`, `NO_REFRESH_LOCK`, `WebRefreshLockOptions`, `createWebRefreshLock`, `SessionClearedCallback`, `ON_SESSION_CLEARED`, `OrganizationChangedCallback`, `ON_ORGANIZATION_CHANGED`, `SessionClearReason`, `SessionClearReport`, `SessionClearFn`, `SessionScope` (`register(name, clearFn)` returns an unregister function, `clearAll(reason)` never rejects and reports failing registrations by name only, `registeredNames()`), `SessionScopeIntrospection`, `toSessionClearReason`, `SessionScopedOptions`, `registerSessionScoped`, `sessionScopedSignal` (task 26.1: root-provided registry of Session_Scoped_State clear functions, in memory only, Requirement 12.4. `ON_SESSION_CLEARED` and `ON_ORGANIZATION_CHANGED` default to clearing it; `DefaultAuthAdapter.switchOrganization` clears it before the new context is fetched, only for an organization in the context and different from the active one), `MIN_REFRESH_DELAY_MS`, `DefaultAuthAdapterDeps`, `DefaultAuthAdapter`, `provideAuthAdapter`, `AuthTokenRefresher`, `RefreshingAdapter`, `createAuthTokenRefresher`, `provideAuthTokenRefresher`, `isSafeReturnRoute`, `ReturnRouteStore`, `AuthRoutes`, `AUTH_ROUTES`, `DualGuard`, `authGuard`, `guestGuard`, `roleGuard`, `activeOrganizationGuard`, `organizationStatusGuard` (task 23.1: functional guards usable as `canActivate` and `canMatch`; they decide from `AUTH_ADAPTER`, wait while it is `initializing`, treat `reauthRequired` as signed out, redirect with `createUrlTree([login])` only, and keep the return route in the in-memory `ReturnRouteStore`, which accepts only same-origin relative paths; a denied `canMatch` returns `false`, a denied `canActivate` redirects to `AUTH_ROUTES.forbidden`; `organizationStatusGuard` reads route data `requiredOrganizationStatus`, default `VERIFIED`) (task 23.2: `OutcomeHandler` reacts to `core/api` outcomes without importing it. `ObservedApiOutcome`, `ApiOutcomeSource` and `WriteBlockSource` are structural twins of `ApiOutcome`, `ApiOutcomeBus` and `WriteBlocker`, and the composition root adds `provideOutcomeHandler()`, `provideApiOutcomeBinding(API_OUTCOME_BUS)` and `provideWriteBlocker(API_WRITE_BLOCKER)`. `unauthenticated` ends the session through `DefaultAuthAdapter.handleUnauthenticated()` (reason `unauthenticatedResponse`), keeps the route in `ReturnRouteStore` and navigates to login; `forbidden` sets the in-place `forbidden` signal (a correlation id only, no redirect); `organizationSuspended` sets `organizationSuspended`/`writesBlocked` for the active organization and fails closed when none is known; `authProviderUnavailable` sets the retryable `serviceUnavailable` signal and keeps the session; everything resets on `sessionEnded`) (task 19.13: binds a caller-supplied token, the app passes `core/api`'s `API_TOKEN_REFRESHER`, to `AUTH_ADAPTER.refresh()`; `AuthTokenRefresher` is the structural twin of `core/api`'s `TokenRefresher`, so no `core/api` import); `CAPACITOR_REFRESH_CREDENTIAL_KEY`, `CapacitorKeychainSessionStrategy` (Capacitor session strategy); secondary entry point `testing` (test-only fake `AuthAdapter`, exporting `FakeAuthAdapter`, `createFakeAuthAdapter`, `FakeAuthAccount`, `FakeAuthAdapterOptions`, `FakeAuthCall`; never re-exported from `index.ts`, so `shared/testing` does not depend on `core/auth`) | `shared/models`,`shared/utilities`,`core/platform`, `core/permissions` (pure predicates for the route guards; catalogue amendment in task 23.1, no cycle because `core/permissions` depends only on `shared/models`), `shared/testing` (tests only), and the `AuthTransport` and `ContextApi` ports (backed by `core/api`'s `API_Client` through injection: `ApiAuthContextSource` takes the client structurally, the app composition root passes `inject(API_CLIENT)`, task 19.13 wires the refresh replay: the composition root adds `provideAuthTokenRefresher(API_TOKEN_REFRESHER)` and binds `API_ACCESS_TOKEN_SOURCE` to `AUTH_ADAPTER`; no production `core/api` import; test files only import `core/api` to run the real `ApiClient`, which never imports `core/auth`, so there is no cycle) | any `@supabase/*` import (the Gateway proxies Supabase Auth) | Reusable | Unit tests, Contract_Fixture-backed integration tests |
| `libs/frontend/core/permissions` | `type:lib`,`scope:frontend`,`layer:core` | Pure predicates over the `/me` context: `hasRole`, `canAccessRoute`, `isOrganizationActive` | `index.ts` exporting `hasRole`, `canAccessRoute`, `isOrganizationActive` and types `OrganizationStatus`, `RouteAccessRequirement` (reused by `FeatureRouteConfig`) | `shared/models` | `core/auth` implementation files (depends on the context type only) | Reusable | Unit + property tests |
| `libs/frontend/core/layout` | `type:lib`,`scope:frontend`,`layer:core` | Shell component, navigation model, `FeatureRouteConfig`, route-title/focus service | `index.ts` exporting `FEATURE_ROUTES`, `provideFeatureRoutes`, `injectFeatureRoutes`, `registerFeatureRoutes`, `sortFeatureRoutes`, `validateFeatureRouteConfigs`, `isRestricted`, `featureRouteData`, `createTitleResolver`, `ShellComponent`, `ConnectivityService`, `DisableWhenOfflineDirective`, `OFFLINE_ACTION_DISABLED_KEY`, `HomePageComponent`, `NotFoundPageComponent`, `shellBaseRoutes`, `homeAudience`, `SHELL_MAIN_ID`, `SHELL_SESSION`, `buildNavigation`, `SHELL_LAYOUT_BREAKPOINTS`, `SHELL_STYLES`, `ShellViewportService`, `NAV_BLOCK_SIZE_PROPERTY`, `SAFE_AREA_PROPERTIES`, `applyNavigationInset`, `applySafeAreaInsets`, `observeBottomNavigation`, `ActiveOrganizationSwitchService`, `ORGANIZATION_SWITCH_FAILED_KEY`, `ORGANIZATION_SWITCH_HOME_PATH`, `ActiveOrganizationSwitcherComponent`, `OfflineBannerComponent`, `OFFLINE_BANNER_KEY` and types `ShellSession`, `ShellOperationResult`, `OrganizationSwitchResult`, `ShellLayoutName`, `HomeAudience`, `FeatureRouteConfig`, `FeatureRouteData`, `FeatureRouteGuards`, `FeatureRouteGuardFactory`, `RegisterFeatureRoutesOptions`, `TitleTranslate` (task 25.1: `FeatureRouteConfig` extends `RouteAccessRequirement` and adds `path`, `titleKey`, `navLabelKey`, `iconToken` (a token name, not an asset), `order`, `loadChildren` (dynamic import of the feature entry point) and optional `showInNavigation`. Feature libraries export a config, the app registers it with `provideFeatureRoutes(...)` (multi-provider `FEATURE_ROUTES`, which the Shell reads through `injectFeatureRoutes()`, sorted by `order`, empty when none) and builds the route table with `registerFeatureRoutes(configs, {guards, translate})`. `core/layout` does not import `core/auth`: the app passes `guards.canMatchFor(config)` built from `core/auth` guards, and a restricted config with no guard throws at startup (fail closed, guards are not authorization). Routes carry `data` (`titleKey`, `navLabelKey`, `iconToken`, `order`, `roles`, and `requiredOrganizationStatus` read by `organizationStatusGuard`) and, when `translate` is given, a `title` resolver; the document-title and focus behavior is task 25.2) (task 25.2: `pl-shell` (`ShellComponent`) is the app frame. DOM and keyboard order is skip-to-content link (the first focusable element, moves focus to `main#pl-shell-main` without changing the URL), `header` (banner), `nav` (aria-label from `shell.navigationLabel`), `main` (an `h1` plus `router-outlet`), `footer` (contentinfo), and a polite live region. Page components start their headings at `h2`. The navigation is `buildNavigation(injectFeatureRoutes(), context)`: configs with `showInNavigation !== false` that `core/permissions` `canAccessRoute` allows for the `/me` context, none without a context; it hides links only and is never authorization. `core/layout` does not import `core/auth`: the Shell reads the session through the `SHELL_SESSION` port (`ShellSession`: `context` and `activeOrganization` observables and `switchOrganization`, the same shape as `AuthAdapter`), which the app binds with `{ provide: SHELL_SESSION, useExisting: AUTH_ADAPTER }`. On each route path change (query-only and fragment-only changes are ignored, and the first navigation after start-up does not take focus) the Shell takes the deepest route `data.titleKey`, translates it through `core/i18n` (key form `scope.key`, the scope is loaded with the lookup), sets the document title to `<page> | <app name>` (only the app name when the route has no key or the catalog fails), puts the text in the `h1`, focuses the `h1` and announces it in the live region (Requirements 6.5, 6.6); the title never contains URL, query or private data (Requirement 29.5). Header: brand link, `[plShellHeaderActions]` slot, optional `notificationCount` input (count only, `shell.notificationCount` plural), and a language `select` built with `createLanguageSelectorModel(enabledLocales, active)` that is shown only when more than one locale is enabled (`enabledLocales` input, normally `RuntimeConfig.enabledLocales`). `shell.loading` is the status text shown, with `aria-busy` on `main`, while a navigation is pending. Extension slots for later tasks: `[plShellHeaderActions]` and `[plShellBanner]` (organization switcher and offline banner, 25.7) and `[plShellFooter]`. Layouts: compact (below `BREAKPOINTS.sm`, 600px) bottom bar, medium (sm) side rail, expanded (md, 900px) side navigation, large (lg, 1200px) wide side navigation; `SHELL_LAYOUT_BREAKPOINTS` holds these numbers and a test keeps the stylesheet media queries equal to them; the stylesheet uses only `--pl-*` tokens, no literal colors. Verification at 320px and 200% zoom is task 25.5) (task 25.5: the stylesheet is the string `SHELL_STYLES` (`shell-styles.ts`), used by the Shell and by the browser harness. `ShellViewportService` (root, started by the Shell after first render, idempotent, undone on destroy) reads the optional `WINDOW_INFO` port and sets `--pl-safe-area-top|right|bottom|left` on the document root for each side with a positive inset and removes the variable otherwise, so the stylesheet falls back to `env(safe-area-inset-*)` and then 0 (web adapter reports 0). While the viewport is below the medium breakpoint it also publishes the measured bottom-bar height as `--pl-shell-nav-block-size` and sets `scroll-padding-block-end` to it on the root, so a focused element is scrolled above the sticky bar (WCAG 2.4.11); the properties are removed in the side layouts. The helpers (`applySafeAreaInsets`, `applyNavigationInset`, `observeBottomNavigation`) are framework-free; feature code reads only the CSS variables. Real-browser measurement lives in `libs/frontend/core/layout/e2e` and runs with `pnpm nx run core-layout:test:layout` (Playwright, system Chrome; not part of `test`). It uses a static copy of the Shell markup, so the Angular component at 320px and 200% zoom in the built app remains task 41) (task 25.3: `ActiveOrganizationSwitchService.switchTo(organizationId)` returns `OrganizationSwitchResult` (`switched`, `unchanged`, `inProgress`, `failed` with `code` and `messageKey` `shell.organizationSwitchFailed`). It calls `SHELL_SESSION.switchOrganization` (structural twin of `AuthAdapter.switchOrganization`; `DefaultAuthAdapter` clears the `SessionScope` registry before it posts and re-reads the context), is single-flight, does nothing for the already-active organization, and on success navigates to `/` with `replaceUrl: true` and no query or state, so no id is in router state; on failure it does not navigate. Tests use a local stub of the port because `core/layout` may not import `core/auth`) (task 25.4: `HomePageComponent` (`pl-home-page`) and `NotFoundPageComponent` (`pl-not-found-page`) are standalone OnPush pages whose headings start at `h2`, with text from the `shell` scope and styles from `--pl-*` tokens. Home reads only `SHELL_SESSION.context` and fetches no data: `homeAudience(context)` picks the wording group (`admin`, `donor`, `ngo`, `delivery`, else `default`) from `hasRole`, and the page lists links to the registered feature routes that `buildNavigation` allows, otherwise the text `shell.homeNoModules` (Requirement 6.2). Not-found reads neither URL nor session, never echoes the path, and offers one link to `/`, so every unknown URL, restricted or absent, renders the same output (Requirement 6.4). `shellBaseRoutes(featureRoutes?)` returns home at the empty path with `data.titleKey` `shell.homeTitle`, the given feature routes, then `**` with `shell.notFoundTitle`, so `**` stays last) (task 25.7: the Shell composes two standalone OnPush components by default, so the app projects nothing. `ActiveOrganizationSwitcherComponent` (`pl-active-organization-switcher`, in `[plShellHeaderActions]` after projected content) renders a labelled native `select` only while `SHELL_SESSION.context.memberships` has more than one entry, with exactly the Gateway memberships (repeated ids dropped) as options. Each option reads `<type label> - <role label> - <first 8 characters of organization id>` because a `Membership` has no name; no address or contact is shown. The selection calls `ActiveOrganizationSwitchService.switchTo`; on `failed` it restores the active selection and shows `shell.organizationSwitchFailed` in a polite status region. `OfflineBannerComponent` (`pl-offline-banner`, in the header before `[plShellBanner]`) injects the optional `NETWORK_STATUS` port from `core/platform`, reads `online` and subscribes with `onChange` (unsubscribed on destroy). While offline it shows `shell.offlineBanner` inside an always-present `role="status" aria-live="polite"` region, with no dismiss control, and it hides when connectivity returns; without the port it renders nothing. Export `OFFLINE_BANNER_KEY`. New `shell` keys: `offlineBanner`, `organizationSwitcherLabel`, `organizationType<TYPE>`, `roleLabel<ROLE>`) | `shared/ui`,`shared/models`,`core/permissions`,`core/i18n`,`core/platform`,`shared/testing` (tests only) | `core/api` directly (reads context via `core/auth`/`core/permissions`) | Reusable | Component tests |
| `libs/frontend/shared/ui` | `type:lib`,`scope:frontend`,`layer:core` | Design_Tokens, themed wrapper components, state components (loading/empty/error/offline/forbidden) | `index.ts` exporting `BREAKPOINTS`, `TOKEN_PREFIX`, `token`, `BreakpointName`, `THEME_PREFERENCE_KEY`, `THEME_STORAGE`, `ThemeService`, `ResolvedTheme`, `ThemeMode`, `ThemeStorage`, `ButtonComponent`, `ButtonVariant`, `CardComponent`, `UI_TRANSLATE`, `UiTranslateFn`, `StateVariant`, `DEFAULT_LOADING_DELAY_MS`, `LOADING_LABEL_KEY`, `LoadingStateComponent`, `EmptyStateComponent`, `ERROR_TITLE_KEY`, `ErrorStateComponent`, `RETRY_LABEL_KEY`, `OFFLINE_DESCRIPTION_KEY`, `OFFLINE_TITLE_KEY`, `OfflineStateComponent`, `FORBIDDEN_DESCRIPTION_KEY`, `FORBIDDEN_TITLE_KEY`, `ForbiddenStateComponent` | `shared/models`,`shared/utilities`, component kit (OD-F3) | `core/api`,`core/auth` | Reusable | Component tests, contrast test, axe |
| `libs/frontend/shared/forms` | `type:lib`,`scope:frontend`,`layer:core` | Form field components, Zod-to-form-control bridge, double-submit guard | `index.ts` exporting `FORM_TRANSLATE`, `FormTranslateFn`, `ZOD_ERROR`, `ZOD_FORM_ERROR`, `controlErrorKey`, `zodControlValidator`, `zodGroupValidator`, `zodObjectToForm`, `SchemaForm`, `SchemaFormControls`, `SERVER_ERROR`, `SERVER_FORM_ERROR`, `SubmitGuard`, `applyServerErrors`, `focusFirstInvalid`, `formServerErrors`, `ServerErrorResult`, `ServerIssue`, `FieldControlDirective`, `FormFieldComponent` | `shared/ui`,`shared/validation`,`shared/models` | `core/api` | Reusable | Component tests |
| `libs/frontend/shared/testing` | `type:lib`,`scope:frontend`,`layer:core`,`testOnly:true` | Test_Kit: fake ports, mock-gateway handlers, Contract_Fixtures, deterministic clock/id, axe helper | `index.ts` exporting `assertNoClippingOrOverlap`, `expectNoClippingUnderPseudoLocale`, `findClipping`, `findLayoutViolations`, `findOverlaps`, `findTruncationRisks`, `hasLayout`, `renderUnderPseudoLocale`, `LayoutCheckOptions`, `LayoutViolation`, `LayoutViolationKind`, `PseudoRenderOptions`, `PseudoRenderResult`, `FAKE_CLOCK_START`, `createFakeClock`, `createIdGenerator`, `FakeClock`, `IdGenerator`, `expectNoAxeViolations`, `runAxe`, `AxeCheckOptions`, `AxeViolationSummary`, `FakePlatformDetection`, `FakeSecureStorage`, `FakePreferences`, `FakeCamera`, `FakeGeolocation`, `FakeNetworkStatus`, `FakePermissions`, `FakeExternalLinks`, `FakePushReadiness`, `FakeLifecycle`, `FakeWindowInfo`, `FakePlatformPorts`, `createFakePlatformPorts`, `FixtureStatus`, `FixtureResponse`, `ContractFixture`, `SessionResponseBody`, `MeResponseBody`, `ErrorEnvelopeBody`, `STABLE_ERROR_CODES`, `StableErrorCode`, `FIXTURE_USER_ID`, `FIXTURE_ORG_ID_DONOR`, `FIXTURE_ORG_ID_NGO`, `FIXTURE_EXPIRES_AT`, `SUCCESS_FIXTURES`, `errorEnvelope`, `ERROR_FIXTURES`, `ALL_FIXTURES`, `isPending`, `MockGatewayRequest`, `MockGateway`, `MOCK_VALID_EMAIL`, `MOCK_VALID_PASSWORD`, `createMockGateway` | `core/platform` types and fakes only (read-only test doubles); never `core/auth` (the fake `AuthAdapter` lives in `core/auth/testing`, which breaks the `core-auth` <-> `shared-testing` cycle) | being imported by non-test code (Requirement 2.7) | Reusable, test-only | Is itself test infrastructure; covered by its own unit tests |
| `libs/frontend/features/*` | `type:lib`,`scope:frontend`,`layer:feature`,`feature:<name>` | One business feature's routes, components, feature state (created by later specs) | `index.ts` exporting only `routes` and public types | `core/*`,`shared/*` | another `feature:<name>` | Reusable within the app | Component + E2E, per owning spec |

No feature library is created in PL-001; the row above documents the convention and the generator (Requirement 14.5) that later specs use.

## Components and Interfaces

### Component responsibilities

| Component | Responsibility | New or existing |
|---|---|---|
| `Config_Loader` (`apps/frontend/web/src/bootstrap`) | Fetch and validate `config.json`/`config.<env>.json`, block bootstrap on failure | New |
| `Shell` (`core/layout`) | App frame, navigation, active-organization switcher, offline banner, focus/title management | New |
| `AuthAdapter` + `SessionStrategy` (`core/auth`) | Login/logout/refresh/restore/switch-organization, per-platform token storage | New |
| `Route_Guards` (`core/auth`) | `authGuard`, `guestGuard`, `roleGuard`, `activeOrganizationGuard`, `organizationStatusGuard` | New |
| `API_Client` + `Error_Normalizer` (`core/api`) | Single HTTP boundary to the Gateway: headers, correlation id, retries, idempotency, error typing | New |
| `Platform_Layer` (`core/platform`) | Platform detection + one port per native capability, three implementations each | New |
| `Translation_Service` / `Format_Service` (`core/i18n`) | Runtime catalog loading, ICU messages, `Intl` formatting, UTCÃ¢â€ â€local conversion | New |
| `UI_Library` (`shared/ui`) | Design tokens, themed components, state components | New |
| `Test_Kit` (`shared/testing`) | Fakes and Contract_Fixtures for development ahead of PL-002 | New |
| `Desktop_Main`/`Desktop_Preload`/`Bridge` (`apps/frontend/desktop`) | Window creation, navigation policy, IPC validation, secure token storage via `safeStorage` | New |
| `Mobile_Wrapper` native config | Android/iOS project settings, permission rationale wiring | New |
| `E2E_Suite` (`apps/frontend/e2e`) | Browser-level tests against the mocked Gateway | New |

## Data Models

The frontend persists no server data (Requirement 12.4). The models below are in-memory/transient, defined in `libs/frontend/shared/models` unless noted.

```ts
// shared/models Ã¢â‚¬â€ pure, no Angular import
export type ApiErrorKind =
  | "unauthenticated" | "tokenExpired" | "forbidden" | "organizationSuspended"
  | "notFound" | "validation" | "badRequest" | "internal" | "rateLimited" | "payloadTooLarge"
  | "upstreamUnavailable" | "upstreamTimeout" | "authProviderUnavailable"
  | "network" | "timeout" | "cancelled" | "contract" | "unknown";

export interface ApiError {
  readonly kind: ApiErrorKind;
  readonly code: string;            // preserved verbatim, even when kind is "unknown"
  readonly status?: number;
  readonly correlationId?: string;
  readonly retryable: boolean;
  readonly retryAfterSeconds?: number;
  readonly details?: Readonly<Record<string, string | number | boolean | readonly string[]>>;
  readonly issues?: readonly { readonly path: string; readonly message: string }[]; // VALIDATION_FAILED only
  readonly i18nKey: string;
}

// Convention: integration contract section 18. The server sends { items, nextCursor }, PageAdapter derives hasNext.
export interface Page<T> {
  readonly items: readonly T[];
  readonly nextCursor?: string;
  readonly hasNext: boolean;
}

// Public vs private location Ã¢â‚¬â€ never the same type (Requirement 29.2)
export interface PublicLocation { readonly localityLabel: string; readonly approxLat: number; readonly approxLng: number; }
export interface PrivateLocationDisclosure { readonly exactAddress: string; readonly exactLat: number; readonly exactLng: number; readonly grantExpiresAt: string; }

export type AuthState = "initializing" | "unauthenticated" | "authenticated" | "refreshing" | "reauthRequired";

export interface Membership { readonly organizationId: string; readonly organizationType: "DONOR" | "NGO" | "DELIVERY_PARTNER"; readonly role: PlatformRole; readonly organizationStatus: "PENDING" | "VERIFIED" | "REJECTED" | "SUSPENDED"; }

export interface RequestContext { readonly userId: string; readonly memberships: readonly Membership[]; readonly activeOrganizationId?: string; }

export type PlatformRole = "PLATFORM_ADMIN" | "DONOR_ADMIN" | "DONOR_STAFF" | "NGO_ADMIN" | "NGO_STAFF" | "DELIVERY_ADMIN" | "DELIVERY_OPERATOR";

export interface RuntimeConfig {
  readonly apiBaseUrl: string;
  readonly environmentName: "development" | "staging" | "production";
  readonly defaultLocale: "en" | "gu" | "hi";
  readonly enabledLocales: readonly ("en" | "gu" | "hi")[];
  readonly defaultTimeZone: string; // "Asia/Kolkata"
  readonly featureFlags: Readonly<Record<string, boolean>>;
}
```

```ts
// core/platform Ã¢â‚¬â€ secondary entry point `desktop-contract`, no Angular/Electron import
export interface IpcChannelDef<Req, Res> { readonly channel: string; readonly request: ZodType<Req>; readonly response: ZodType<Res>; }
export const AuthLoginChannel: IpcChannelDef<{ email: string; password: string }, { accessToken: string; expiresAt: string }> = /* ... */;
```

No new database schema, no new Prisma model, no new `database/<service>/` entry; the frontend owns no persistent schema anywhere, consistent with the PL-000 service ownership matrix having no row for a frontend data store.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system Ã¢â‚¬â€ essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

PL-001 is mostly UI composition, platform wiring and security configuration, which is better verified by component tests, configuration/schema checks, and E2E/platform smoke tests than by property-based testing. A minority of PL-001's code is pure decision/transformation logic with a wide input space, and that subset gets correctness properties below, mirroring the backend's existing `redact`/`isSensitiveKey` and claim-verification property style.

### Property 1: Error classification is total and sound

For any HTTP response whose body matches the shared error envelope and carries one of the stable codes `UNAUTHENTICATED`, `TOKEN_EXPIRED`, `FORBIDDEN`, `ORGANIZATION_SUSPENDED`, `NOT_FOUND`, `VALIDATION_FAILED`, `RATE_LIMITED`, `PAYLOAD_TOO_LARGE`, `UPSTREAM_UNAVAILABLE`, `UPSTREAM_TIMEOUT`, `AUTH_PROVIDER_UNAVAILABLE`, `BAD_REQUEST` or `INTERNAL_ERROR`, the Error_Normalizer SHALL produce an `ApiError` whose `kind` is the one distinct kind mapped to that code and whose `code` equals the input code exactly; for any other code string, it SHALL produce `kind: "unknown"` with `code` preserved, and SHALL never throw.
**Validates: Requirements 19.1, 19.3**

### Property 2: Non-HTTP failures classify without a response body

For any simulated network failure, abort/cancellation, client-side timeout, or a response body that does not match the error envelope shape, the Error_Normalizer SHALL produce an `ApiError` of kind `network`, `cancelled`, `timeout` or `contract` respectively, with no `code` fabricated from partial or absent data.
**Validates: Requirements 19.2**

### Property 3: Unsafe error details never survive normalization

For any arbitrarily shaped `details` value (including nested objects, arrays of objects, functions-as-strings, and values of disallowed type), the Error_Normalizer SHALL retain only the entries whose value is a string, number, boolean or array of strings, plus, for `VALIDATION_FAILED` only, an `issues` array reduced to its `{ path, message }` string entries, and SHALL drop every other entry without throwing.
**Validates: Requirements 19.5**

### Property 4: Sensitive values never survive redaction

For any event payload built from a mix of safe fields and fields containing a bearer-token-shaped string, an email address, a phone-number-shaped string, or an address-like string, the redaction function SHALL ensure none of those sensitive substrings appear anywhere in the redacted output, while every safe field's value SHALL be preserved unchanged.
**Validates: Requirements 29.6**

### Property 5: Pagination normalization preserves identity and order

For any raw paginated response with an arbitrary (possibly empty) item array and an arbitrary cursor/offset shape, the `PageAdapter` SHALL produce a `Page<T>` whose `items` equals the input items in the same order and count, and whose `hasNext` SHALL be true if and only if the adapter's own "more data available" signal was present in the input.
**Validates: Requirements 21.1**

### Property 6: Idempotency keys are stable per submission and distinct across submissions

For any sequence of simulated retry attempts grouped by submission identifier, the `Idempotency-Key` header value generated by the API_Client SHALL be identical across every attempt that shares a submission identifier, and SHALL differ between any two submissions with different identifiers.
**Validates: Requirements 20.6**

### Property 7: Retry decisions depend only on method, status and attempt count

For any combination of HTTP method, response status or network-failure marker, and current attempt count, the retry decision function SHALL return "retry" if and only if the method is `GET` or `HEAD`, the outcome is a network failure or one of `429`, `502`, `503`, `504`, and the attempt count is below the configured bound; for every other combination it SHALL return "stop", and when `Retry-After` is present on a `429` the computed wait SHALL be at least that value capped at the configured maximum.
**Validates: Requirements 20.3, 20.4**

### Property 8: No-store responses never reach a storage or logging call

For any response payload content (including one containing address-like or token-like substrings) carrying `Cache-Control: no-store`, the API_Client's handling of that response SHALL make zero calls to any cache-write, persistent-store-write, or structured-logger call that includes the response body, regardless of the payload's content.
**Validates: Requirements 18.8, 29.4**

### Property 9: IPC payload validation is an exact gate

For any IPC channel's registered Zod schema and any generated payload, including payloads produced by deleting, retyping or adding fields to a valid example, the Desktop_Main handler SHALL accept and process the payload if and only if it satisfies the schema, and SHALL reply with the channel's stable validation-error code (never an unhandled exception) otherwise.
**Validates: Requirements 27.3**

### Property 10: IPC sender validation accepts only the application's own main frame

For any combination of a boolean "is main frame of a window this process created" and a candidate frame origin string (including strings that merely start with, end with, or embed the application origin), the Desktop_Main SHALL accept the message if and only if the boolean is true and the origin string equals the application origin exactly.
**Validates: Requirements 27.2**

### Property 11: Electron navigation policy allows only the application and API origins

For any candidate target URL, including same-origin paths, the configured API origin, and look-alike origins that merely contain the application origin as a substring, the navigation policy function SHALL allow navigation if and only if the URL's origin equals the application origin or the configured API origin exactly, and `window.open`/new-window requests SHALL be denied for every URL without exception.
**Validates: Requirements 26.3, 26.4**

**Reflection on property coverage.** Requirement 19.6 (platform-independent output) is not a separate property: it is a consequence of Properties 1Ã¢â‚¬â€œ3 being pure functions with no platform branching, verified by the same tests rather than a new one. Requirement 19.4 (`Retry-After` seconds surfaced on `ApiError`) is folded into Property 1 as one additional field assertion rather than a standalone property, since it is a narrow extension of the same classification function. Property 8 merges what would otherwise be two near-duplicate properties (18.8's "no-store responses aren't cached" and 29.4's "disclosure responses aren't logged/cached") because both reduce to the same "zero storage/log side effects for this response class" invariant, varying only in which requirement names the response class. Properties 9, 10 and 11 stay separate despite all being "security gate" shaped, because each gates a materially different input space (structured payload shape, boolean+string sender identity, URL/origin matching) and a bug in one would not be caught by testing the others. Requirements 2.4Ã¢â‚¬â€œ2.9 (boundary rules), 14.1 (acyclic graph), and 23.2/23.3 (`ngsw.json` shape) stay as fixture-based or configuration-validation tests per the prework analysis, not properties, because they check a fixed artifact or a deliberately fixed scenario against a rule, not a function's behavior across a generated input space.

## Performance budgets (task 28.7, Requirement 33) - PROPOSALS

Needs Product Owner acceptance (OD-F13 covers the Lighthouse thresholds, not these). The values are starting points set from the first measured build and are to be recalibrated (Requirement 33.1).

Measured production build (`nx build web -c production`, 2026-11-29, no source maps):

| File | Raw | Estimated transfer |
|---|---|---|
| `main-*.js` | 696.52 kB | 137.61 kB |
| shared chunk (Angular runtime, Material, rxjs) | 147.59 kB | 43.80 kB |
| shared chunk (Angular router and common) | 131.71 kB | 28.58 kB |
| `styles-*.css` | 8.21 kB | 1.62 kB |
| **Initial total** | **984.03 kB** | **211.60 kB** |
| lazy `forbidden-page-component` | 684 B | 684 B |
| lazy `login-placeholder-component` | 359 B | 359 B |

Largest contributors to the initial JavaScript (esbuild bytes in output): `zod` 455 kB (the classic `zod` entry also pulls in all 65 locale files), `@angular/core` 122 kB, application and libraries 104 kB, `@angular/router` 77 kB, `@messageformat/core` 71 kB, `@angular/material` 55 kB, `@angular/common` 28 kB, `rxjs` 22 kB, `@jsverse/transloco` 12 kB.

Proposed thresholds, identical for `production` and `production-native` (`apps/frontend/web/project.json`). Angular reads `kb` as 1024 bytes. Exceeding a warning prints a warning. Exceeding an error fails the build, and so the CI build job (Requirement 33.2).

| Budget | Warning | Error | Headroom over measured |
|---|---|---|---|
| `initial` (all files that `index.html` loads) | 1050 kb | 1150 kb | about 17 % at error |
| `anyScript` (any single script, including lazy chunks) | 750 kb | 800 kb | about 15 % over `main` |
| `bundle` `forbidden-page-component` | 6 kb | 10 kb | route chunk, measured under 1 kB |
| `bundle` `login-placeholder-component` | 6 kb | 10 kb | route chunk, measured under 1 kB |
| `anyComponentStyle` | 7 kb | 10 kb | largest today is the shell component, 5.71 kB |

Notes:

- Angular has no wildcard for lazy chunk names. Each lazy route is a named `bundle` budget, and `anyScript` is the catch-all cap on a single file. A task that adds a lazy feature route adds its own `bundle` budget entry.
- Transfer size is not budgeted by Angular. The estimated transfer figure is recorded here for the Lighthouse report (Requirement 33.6).
- Recalibration is expected when the first real feature routes land. Lowering a limit does not need approval, raising one does.

Lazy loading findings (Requirement 33.3), checked by `tools/scripts/web-build-profiles.test.mjs` (build output) and `apps/frontend/e2e/src/lazy-loading.spec.ts` (browser):

- Route components (forbidden, login) are separate lazy chunks and their selectors are absent from every initial file.
- Translation catalogs are copied assets under `assets/i18n/<scope>/<lang>.json`. No catalog text is in any JS or in `index.html`. In a browser with English as the active locale, only `en.json` files are requested, once each.
- Fonts are six self-hosted `woff2` files (Latin, Devanagari, Gujarati at 400 and 700) selected by `unicode-range`. `index.html` holds the inlined critical CSS, including the `@font-face` rules, but no font bytes (no `data:` URL). The first view fetches the Latin files plus the 400 weight of the Devanagari and Gujarati files, because the language selector renders the native names of Hindi and Gujarati. This is by design.
- Only English catalogs exist today. The one-active-plus-fallback behaviour for Gujarati and Hindi is covered by the catalog loader unit tests, not by a browser test, until those catalogs are added.

Reduction candidate, not applied: `zod` is about 46 % of the initial JavaScript. The runtime-config schema imports `z` from `"zod"`, which keeps all locale files. Moving to `zod/mini` or a narrower import would cut several hundred kB but changes the form-bridge types in `shared/validation` and `shared/forms`, so it is a design change for a separate task. `@messageformat/core` (71 kB) is needed for ICU messages (Requirement 13). No reduction was applied in task 28.7.

## Error Handling

### Failure modes

| Failure | Behavior |
|---|---|
| Runtime config missing/invalid/unreachable | Config_Loader renders the fixed configuration-error page; Shell never bootstraps (Requirement 4.2) |
| Access token expired (`TOKEN_EXPIRED`) | Single-flight refresh, replay once, else session ends (Requirement 16.6) |
| Refresh rejected/reused/expired | Session ends, Session_Scoped_State cleared, redirect to login (Requirement 16.7) |
| `FORBIDDEN` | In-place forbidden state, no redirect, no existence disclosure (Requirement 17.4) |
| `ORGANIZATION_SUSPENDED` | Suspended-organization state, writes blocked for that organization (Requirement 17.5) |
| `AUTH_PROVIDER_UNAVAILABLE` (503) | Retryable service-unavailable state; session preserved, user is not signed out (Requirement 17.6) |
| `RATE_LIMITED` (429) | API_Client waits `Retry-After` (capped) before any automatic retry; UI shows a "try again shortly" state for user-initiated actions that exhaust retries |
| `UPSTREAM_UNAVAILABLE` / `UPSTREAM_TIMEOUT` | Retried (idempotent GET only) per Property 7; UI shows a retryable error state if retries exhaust |
| Network offline (Platform_Layer) | Offline state replaces server-dependent views; mutating actions disabled; no optimistic/stale data shown (Requirement 23.5Ã¢â‚¬â€œ23.6) |
| Unhandled error inside a route component | Contained to the route outlet by the global error handler; Shell and navigation stay usable (Requirement 8.6) |
| Service_Worker update ready | Non-blocking notice; apply on user action or sign-out, never mid-form (Requirement 22.3) |
| Service_Worker unrecoverable state | Prompt to reload (Requirement 22.4) |
| Electron `safeStorage` unavailable/plaintext fallback | Refresh token not persisted; memory-only session for that run (Requirement 16.5) |
| IPC payload fails schema validation | Stable validation error code returned; channel not processed (Property 9) |
| IPC sender fails origin/frame check | Message silently ignored, only the channel name logged (Requirement 27.4) |
| Electron navigation to a non-allowed origin | Cancelled before load; `window.open` always denied (Property 11) |
| PL-002 contract not yet published | Contract_Fixture used; difference later found against the real OpenAPI description becomes a PL-002 change request, not a silent edit (Requirement 36.4) |

### Risks

- Angular 21.2.26 is "Active support" rather than the newest minor (22.3.0); staying on 21.2.x avoids a workspace-wide TypeScript 6.0 upgrade this spec does not otherwise need, at the cost of a shorter remaining LTS window (see OD-F1). This is the single largest risk in this design and is resolved by a dedicated spike task before any other Angular code is written.
- The Organization-membership shape in `RequestContext` is written against the integration contract's illustrative response, not a running PL-002. A later mismatch is handled by the reconciliation task (Requirement 36.3), not by silently editing PL-002.
- `tools/eslint/boundaries.mjs` already lets `scope:frontend` depend on `scope:shared`, which includes `libs/backend/common` and `libs/contracts`; left unchanged, nothing stops a future accidental import. This design tightens the rule (Requirement 2.1) rather than relying on review discipline.
- Electron and Capacitor security configuration is easy to regress one dependency bump at a time; this is mitigated by making the configuration checks (Requirement 32) part of required CI, not a manual release checklist item alone.
- Building three Session_Strategy implementations (web cookie, Capacitor keychain, Electron safeStorage) behind one port before ADR-0008 is Accepted means part of this work could need adjustment once the Product Owner decides OD-1; the port boundary (Requirement 16.10) is designed specifically to contain that change to one file per platform.
- Running on Contract_Fixtures instead of a real Gateway means a class of integration bugs (header casing, actual CORS behavior, actual cookie attributes) will only surface once PL-002 is deployed; the reconciliation task and the explicit cross-spec change requests below are the mitigation, not a claim that PL-001 alone proves end-to-end correctness.

## Testing Strategy

### Unit and component tests

Angular's unit-test builder on Vitest (Requirement 30.1) runs: Error_Normalizer and redaction unit cases, `PageAdapter` examples, route guard examples (authenticated/unauthenticated/wrong role/no active organization), Shell navigation filtering by role and membership, UI_Library component rendering in each state, form field accessibility wiring, Translation_Service fallback-to-English behavior, Config_Loader success/failure rendering, Platform_Port web implementations, and the Electron unit tests in Requirement 32.2 (IPC sender validator, payload validators, navigation policy, external-link policy, protocol path resolver, permission handler) run under Node's test runner against Electron API fakes, consistent with how `apps/api-gateway` already tests Express middleware without a real server.

### Property-based tests

Each Correctness Property above is implemented as one `fast-check` property test (same library choice as PL-002, keeping one PBT library across the whole workspace) at a minimum of 100 iterations, tagged:

```
// Feature: pl-001-frontend-foundation, Property 6: Idempotency keys are stable per submission and distinct across submissions
```

Generators produce: arbitrary error-envelope-shaped and malformed response bodies (Properties 1Ã¢â‚¬â€œ3), arbitrary payload objects mixing safe and sensitive-looking fields (Property 4), arbitrary paginated response shapes (Property 5), arbitrary retry-attempt sequences and submission identifiers (Properties 6Ã¢â‚¬â€œ7), arbitrary response payload content paired with a no-store header (Property 8), arbitrary IPC payload mutations against each registered schema (Property 9), arbitrary sender-identity and origin-string combinations including look-alike origins (Properties 10Ã¢â‚¬â€œ11). None of these call a real network, a real Electron process, or a real browser; they exercise the pure decision/transformation functions directly, the same way PL-002's properties exercise its middleware's pure logic with fakes.

### Boundary and configuration tests

Following the existing `tools/scripts/boundary-fixture.test.mjs` pattern, new fixtures under `tools/fixtures/boundary/frontend-*` each contain one deliberate violation (cross-scope import, layer-order violation, cross-feature import, `@capacitor/*` outside the allowed paths, `electron` outside `apps/frontend/desktop`, `@supabase/*` anywhere in the frontend, direct storage API use outside `core/platform`, `HttpClient` outside `core/api`, `shared/testing` import from non-test code) and one compliant counterpart, each asserted by a Node test. A separate configuration test parses the generated `ngsw.json` for the forbidden patterns in Requirement 23.3, and another verifies the frontend tsconfig retains every strict flag from `tsconfig.base.json` (Requirement 3.3).

### End-to-end and platform tests

Playwright (`apps/frontend/e2e`) runs against the production web build with Test_Kit mock-gateway handlers, covering the scenarios in Requirement 31.2, axe-core per route state (Requirement 31.3), and a multi-context donor/NGO fixture (Requirement 31.4) that later specs extend into the full workflow E2E required by `testing.md`. Capacitor smoke tests and Electron security/build tests (Requirement 32.1Ã¢â‚¬â€œ32.4) run in CI as described in Error Handling above.

### Dual testing approach

Unit and component tests cover concrete scenarios: one wrong-role guard case, one Config_Loader failure case, one Shell rendering snapshot per breakpoint. Property tests cover the input space of the pure functions identified above, the same split PL-002 uses: unit tests catch wiring mistakes quickly, property tests catch the edge cases (unusual header casing, look-alike origins, malformed `details`) that hand-picked examples would likely miss. E2E and platform tests cover what neither can: real rendering, real navigation, real IPC, real service worker behavior.

## Cross-spec change requests

Status after the PL-001 / PL-002 cross-review: items 1 to 6 were applied to the PL-002 spec files and to the integration contract by the review (the review owner may edit both). PL-001 still ships Contract_Fixtures for them and reconciles in task 46. Items 7 and 8 are standing notes.

1. **`Idempotency-Key`**: applied. PL-002 R34 and R38 forward it unchanged and allow it in CORS. Integration contract section 17 names it. PL-001 sends it per Requirement 20.6.
2. **`permissions` on `/api/v1/me`**: reviewed and not applied (PL-002 OD-10). No permission catalog exists and route policies use roles only. `core/permissions` derives UI visibility from `role`. A later spec adds a `permissions` array only with a catalog.
3. **Pagination convention**: applied as a proposal in integration contract section 18: request `limit` and opaque `cursor`, response `{ items, nextCursor }`. The Gateway passes it through. The first list endpoint (PL-003 or later) confirms it. `PageAdapter` still isolates it.
4. **CORS allowed and exposed headers**: applied. PL-002 R38 allows `Authorization`, `Content-Type`, `x-correlation-id`, `X-Active-Organization-Id`, `Idempotency-Key`, `Accept-Language`, `X-Client-Platform` and exposes `x-correlation-id` and `Retry-After`. Exposure matters: without it a cross-origin client cannot read the correlation ID or the retry delay that Requirements 18.3 and 19.4 depend on.
5. **`X-Client-Platform`**: applied. Values `web`, `capacitor`, `electron`, sent on the auth endpoints only (Requirement 18.5). PL-002 R35 to R37 define what the Gateway does with it, including that a client-declared value can never cause a refresh credential held in the cookie to be returned in a body.
6. **Electron and Capacitor origins**: applied as proposals in integration contract section 14 (`app://pantryloop`, Capacitor scheme plus explicit hostname). Concrete Capacitor values are confirmed in task 1 and then set in `CORS_ALLOWED_ORIGINS`. Electron main-process calls carry no `Origin` header and are not subject to CORS.
7. **No stable error code exists for "runtime configuration invalid" or any frontend-only failure**, which is correct. The Gateway needs none. No later spec should invent a Gateway-side code for a client-only failure.
8. **Validation error shape**: the repository's `errorHandler` already emits `details.issues[] = { path, message }` for `VALIDATION_FAILED`. Requirement 19.5 originally discarded that shape. It now keeps it, and the integration contract section 17 records it.

None of these block starting PL-001 implementation.

**Task 46 outcome (reconciliation against the published PL-002 description).** PL-002 publishes `/api/v1/me`, `/api/v1/me/active-organization` and `/api/v1/auth/{session,refresh,logout}` in `apps/api-gateway/openapi.yaml`, together with the shared parameters, the error envelope and the Amendment A1 responses.
- 46.1: `pnpm generate:api-types` regenerated `libs/frontend/core/api/src/generated/gateway.ts`. Twelve of the thirteen `TEMPORARY` markers were resolved and their registry entries removed from `tools/scripts/api-types/temporary-models.json`. `shared/models` and `core/auth` may not import `core/api`, and `shared/testing` may not either (that would be a project cycle). Their types therefore stay as hand-written shapes, and `libs/frontend/core/api/src/gateway-contract.test.ts` and `libs/frontend/core/auth/src/gateway-contract.test.ts` check them against the generated types at typecheck time. Runtime parsers are unchanged. One marker remains: `WirePage` in `core/api/src/page-adapter.ts`. The gateway publishes a generic `Page` schema but no list endpoint, so the first list endpoint resolves it.
- 46.2: `pnpm validate:fixtures` reported 5 validated, 13 pending and 3 failed before correction, and 21 validated, 0 pending and 0 failed after. The three failures were the `/me*` fixtures, which lacked `platformRoles` (Amendment A1). `validate-fixtures.mjs` now also fails when a fixture's declared `status` disagrees with the result, and counts error-envelope fixtures that match the published `ErrorEnvelope` as validated.
- Change requests: `docs/api/pl-002-change-requests-from-pl-001.md`. CR-1: body-mode logout, where the client sends `{ refreshToken }` and the gateway requires an empty body. CR-2: enumerate the stable error codes. CR-3: `format: date-time` on `expiresAt`. Items 1 to 6 above need no further change request. Open on the PL-001 side: `RequestContext` does not carry `platformRoles`, so a platform-admin-only caller is not recognized from `/api/v1/me`.

## Open decisions

In addition to the Product-Owner-facing table in `requirements.md`, this section gives the trade-offs behind the recommended defaults, so implementation can proceed without waiting.

**OD-F1 (Angular version).** Angular 22.3.0 is the npm `latest` tag but requires TypeScript `>=6.0 <6.1` ([angular.dev version compatibility table](https://angular.dev/reference/versions), checked 2026-11-26) and Node `^22.22.3 || ^24.15.0 || >=26.0.0` (verified from the published `@angular/core@22.3.0` package manifest). The workspace pins TypeScript `^5.9.3` and Node `>=24 <25` (`package.json`, `.nvmrc`), both locked technology-baseline decisions. Angular 21.2.26 requires TypeScript `>=5.9.0 <6.0.0` and Node `^20.19.0 || ^22.12.0 || >=24.0.0` ([angular.dev](https://angular.dev/reference/versions)), which is already satisfied by the current pins with no change anywhere else in the workspace. **Recommendation: Angular 21.2.x.** It is in Angular's "Active support" window (per angular.dev's supported-versions table, checked 2026-11-26), costs nothing in the shared `tsconfig.base.json` or Node pin, and defers the TypeScript 6.0 migration to a moment when it can be evaluated workspace-wide (it affects the backend's `tsconfig.base.json` too, which is out of this spec's scope to change unilaterally per the technology-baseline change-control rule). Task 1 is a short spike that installs Angular 21.2.x in isolation and confirms `nx run-many -t typecheck` still passes for every existing project before any other PL-001 task proceeds; if that spike fails for an unrelated reason, the fallback is to stay on 21.2.x and re-raise 22.x as a dedicated, explicit Product Owner decision with its own TypeScript-upgrade spec, never a silent bump.

**OD-F3 (component kit).** Angular Material + CDK is mature, accessible out of the box (APG-aligned), has first-party RTL and theming support useful for three scripts, and every component is wrapped by `shared/ui` (Requirement 9.5) so swapping it later touches one library, not feature code. Angular Aria (newer, unstyled, APG-first) is lower-risk for future design flexibility but immature relative to the Phase 1 timeline. Recommendation: Material + CDK now, revisit if Aria matures before PL-001 implementation starts.

**OD-F5 (i18n library).** Transloco (runtime JSON loading, lazy per-scope catalogs, ICU plugin, no build-time compilation step) fits the lazy-loading and runtime-catalog requirements directly. `@angular/localize` compiles per-locale bundles at build time, which conflicts with Requirement 13.1's "load only the active locale at runtime" and would need one build per locale (3 builds instead of 1), complicating both the PWA and the three platform wrappers. Recommendation: Transloco.

**OD-F6 (API client generation).** `openapi-typescript` generates types only (no runtime code), keeping `core/api`'s hand-written `API_Client` in control of headers, retries and idempotency; a full client generator (e.g. `openapi-typescript-codegen`) would fight those same concerns. Recommendation: types-only generation, typed wrapper hand-written.

**OD-F7 (Electron packaging).** electron-builder has broader auto-update integration precedent and simpler single-command multi-target config; Electron Forge is more plugin-oriented. Recommendation: electron-builder, consistent with Requirement 28.

**OD-F8 (Capacitor secure storage, decided in task 40.3).** `@aparajita/capacitor-secure-storage` 8.0.1, pinned exactly. It uses iOS Keychain and Android Keystore, needs no Android permission or iOS usage description, is MIT licensed and tracks the Capacitor major version (peer `@capacitor/core ^8`). `capacitor-secure-storage-plugin` 0.14.2 was the alternative. Its web fallback is `localStorage`, so the adapter reports `os-keystore` only on a native platform and the plugin is configured with no iCloud sync and `whenUnlockedThisDeviceOnly`. Reversible behind `SecureStoragePort` (one bridge block in `core/platform/src/capacitor/index.ts`).

**OD-F9 (Electron/Capacitor origins).** Needed so PL-002's CORS allowlist (integration contract section 14) has concrete values. Recommendation: `app://pantryloop` custom protocol for Electron (avoids `file://`'s weaker CSP/origin semantics); Capacitor's own default scheme per platform (`capacitor://localhost` / `https://localhost` depending on Capacitor version Ã¢â‚¬â€ confirmed against the installed Capacitor version in task 1 of the implementation, per OD-F8's sibling decision).

**OD-F11 (new libraries not in `structure.md`).** `structure.md` lists `libs/frontend/core/{auth,api,permissions,layout,platform}` and `libs/frontend/shared/{ui,forms,models,utilities,validation}` but not `core/i18n`, `shared/testing`, or `apps/frontend/e2e`. Each is added because: `core/i18n` would otherwise force translation logic into `core/layout` or duplicate it per feature; `shared/testing` isolates test-only code from the forbidden-import rule (Requirement 2.7) that would otherwise be unenforceable if fakes lived inside `core/*`; `apps/frontend/e2e` is the only way to run Playwright as an Nx project with its own `lint`/`test` targets. Recommendation: accept all three as the minimum necessary additions; no other library beyond the catalogue is added without the same justification bar.

**Task 1 spike record (Angular baseline, verified 2026-11-27 on branch `spike/pl-001-angular-baseline`).**

- Resolved versions (pnpm lockfile, `pnpm ls --depth 0`): `@angular/{animations,build,cli,common,compiler,compiler-cli,core,forms,platform-browser,router,service-worker}` 21.2.26, `@angular-devkit/{core,schematics}` 21.2.26, `@schematics/angular` 21.2.26, `rxjs` 7.8.2 (`~7.8.2`), `zone.js` 0.16.3 (`~0.16.3`), `@nx/angular` 24.0.6 (pinned to match installed `nx`/`@nx/js` 24.0.6; 24.1.0 is the registry latest and requires `@nx/js` 24.1.0), `typescript` 5.9.3 (unchanged). Source: npm registry via `pnpm view`.
- Single source (Requirement 3.6): the `catalog:` block in `pnpm-workspace.yaml` lists every `@angular/*`, `@angular-devkit/*` and `@schematics/angular` version; root `package.json` references them as `catalog:`. A bump edits one file.
- Node/TypeScript compatibility: `@angular/core@21.2.26` and `@angular/cli@21.2.26` declare Node `^20.19.0 || ^22.12.0 || >=24.0.0`, satisfied by `.nvmrc` 24 and `engines` `>=24 <25`. `@angular/build@21.2.26` requires TypeScript `>=5.9 <6.0`, satisfied by 5.9.3. A minimal standalone component compiled with `ngc` (strictTemplates) on TypeScript 5.9.3 with exit code 0. `ng version` on the dev machine (Node 26.13.1) prints "Node 26.13.1 is not supported by Angular". Node 26 is outside Angular 21's declared range; this is a dev-machine warning only, since the project pins Node 24. A Node 24 run of the backend and Angular checks has not been done yet (the dev machine has only Node 26), so CI on Node 24 is the first real confirmation.
- Backend regression check: `pnpm exec nx run-many -t typecheck lint test --skip-nx-cache` passed for all 11 projects before the change (1m 13s) and after it (1m 20s). `pnpm test:boundaries` was also run after the change.
- pnpm install scripts: the new tree adds four packages with install scripts (`esbuild`, `lmdb`, `msgpackr-extract`, `@parcel/watcher`). `pnpm install` exits non-zero until each is explicitly allowed or denied. They are set to `false` in `allowBuilds` (these packages ship prebuilt binaries as optional dependencies). Revisit if the first real Angular build (task 3 onward) fails without them.
- Capacitor and Electron: not installed yet (no PL-001 task before 23 installs them). Latest registry majors on the check date: `@capacitor/cli` 8.6.3 (Capacitor 8) and `electron` 45.5.0 (Electron 45). The final major pins are recorded when tasks 23 and 36 install them.
- Capacitor renderer origins (per the [Capacitor config reference](https://capacitorjs.com/docs/config), `server.hostname` default `localhost`, `iosScheme` default `capacitor`, `androidScheme` default `https`): Android `https://localhost`, iOS `capacitor://localhost`. Electron stays `app://pantryloop` (OD-F9). These three origins are the values for the Gateway CORS allowlist, and the Capacitor values must be re-confirmed against the installed Capacitor version in task 23. Content was rephrased for compliance with licensing restrictions.

## Traceability (requirement Ã¢â€ â€™ design section)

| Requirement(s) | Design section |
|---|---|
| 1, 2, 14 | Library Catalogue; Dependency map and layering; boundary fixtures in Testing Strategy |
| 3, 5 | Angular and tooling baseline open decision OD-F1; Error Handling risks |
| 4 | Component responsibilities (`Config_Loader`); Data Models (`RuntimeConfig`) |
| 6, 7, 8, 9, 10 | Shell, UI_Library rows in Library Catalogue; Error Handling (route/UI failure modes) |
| 11, 12 | `shared/forms`, `shared/validation` rows; state-management convention in Library Catalogue (`core/layout`, signals-in-services) |
| 13 | `core/i18n` row; OD-F5 |
| 15, 16, 17 | `AuthAdapter`/`SessionStrategy`/`Route_Guards` rows; Data Models (`AuthState`, `Membership`, `RequestContext`); Error Handling session rows |
| 18, 19, 20, 21 | `API_Client`/`Error_Normalizer` row; Data Models (`ApiError`, `Page<T>`); Properties 1Ã¢â‚¬â€œ3, 5Ã¢â‚¬â€œ8 |
| 22, 23 | Error Handling (Service_Worker rows); Testing Strategy (`ngsw.json` configuration test) |
| 24, 25, 26, 27, 28 | `Platform_Layer`, `Mobile_Wrapper`, `Desktop_Main`/`Desktop_Preload`/`Bridge` rows; Properties 9Ã¢â‚¬â€œ11 |
| 29 | Data Models (public/private location split); Property 4, 8 |
| 30, 31, 32 | Testing Strategy (all subsections) |
| 33 | Risks (bundle budget); not independently propertied, covered by the Lighthouse CI check |
| 34 | Testing Strategy; Cross-spec change requests (CI does not depend on PL-002 being deployed) |
| 35 | Library Catalogue (`shared/ui`); component gallery noted as a development-only route |
| 36 | Cross-spec change requests; Test_Kit row |
| 37 | Overview; this document and `tasks.md` are the artifacts it requires |


## Amendment A1 (post-implementation review)

Status: DRAFT, proposal. Nothing above this heading has been edited. This amendment responds to the Product Owner's brief that makes the CUBA Angular Theme the mandatory primary UI foundation. The archive was supplied and inspected; findings are in `docs/architecture/frontend-cuba-inspection.md`. The Product Owner selected OD-F20 option (a) on 2026-12-02. OD-F21 remains unresolved because license evidence is unavailable. Requirements are in `requirements.md`, Amendment A1 (Requirements 38 to 42). Locked and unchanged: pnpm 12.5.1, Node 24, Angular 21.2.x, TypeScript 5.9.x.

### A1.1 Change-control item CC-PL001-01: OD-F3 versus CUBA (per `.kiro/steering/architecture.md`)

**Why the change is requested.** The Product Owner's new brief names the CUBA Angular Theme as the mandatory primary UI foundation. OD-F3 chose Angular Material and CDK wrapped by `libs/frontend/shared/ui`, and task 15.1 implemented that choice. Both cannot be the primary foundation. Widening or replacing the UI kit is a change to an approved decision, so it needs explicit Product Owner approval. `tech.md` does not name a UI kit, so the technology baseline table is not itself changed by this item.

**Status of implemented work.** Tasks 1 to 44 are complete and stay complete. No code is changed by this amendment.

**Affected items (what changes depending on the option).**

| Area | Items | Notes |
|---|---|---|
| Requirements | 5.2, 5.3 (standalone, zoneless), 9.1 to 9.7 (tokens, themes, wrapper, contrast), 10.x (WCAG 2.2 AA), 13.6 and 13.9 (self-hosted fonts, 40 percent expansion), 33.x (budgets), 4.8 (gallery excluded from production), 2.5 (no direct storage APIs), NFR-6 (no third-party runtime calls) | Each is a constraint a CUBA integration must still meet. |
| Libraries | `shared/ui` (primary), `shared/forms`, `core/layout` (Shell), `apps/frontend/web` styles and build config | Feature libraries are unaffected because they import only `shared/ui` (Requirement 9.5). |
| Tests | 15.4 contrast test, 16.3 state component tests, 25.6 Shell tests, 28.7 bundle budgets, 28.8 gallery test, 42.3 axe E2E, 11.8 pseudo-locale, 3.6 template lint | Re-run unchanged after any foundation change. |
| Tasks | 15.1 to 15.4, 16.x, 25.x, 28.7, 28.8 | Completion status is not changed by this amendment. |

**Alternatives.**

| Option | Description | Inspection implications |
|---|---|---|
| (a) Adopt CUBA fully | CUBA replaces Angular Material as the component and layout base inside `shared/ui`. | Not recommended: Angular 19/TypeScript 5.6 and Node 24 conflicts, zone-based detection, external requests, storage use, literal colors, unverified licensing/accessibility, and a failed starter-kit build require substantial remediation. |
| (b) CUBA as reference | Keep the Material kit and wrapper. Reproduce CUBA's layout, navigation and visual language through Design_Tokens and `shared/ui` components. | Conditionally recommended if OD-F21 confirms rights for the intended use and the Product Owner accepts this interpretation under OD-F20. No CUBA source, styles, or assets should be copied. |
| (c) Keep Material and document | No CUBA integration. Record the exception. | Fallback if rights are absent or option (b) is declined. Requires explicit Product Owner acceptance of the exception. |

**Decision owner and gate.** The Product Owner recorded OD-F20 as option (a), adopt CUBA fully, on 2026-12-02 (see Amendment A2 below). This supersedes OD-F3 as the target foundation but does not edit the original OD-F3 text. The inspection report's conditional recommendation of option (b) was not selected. OD-F21 remains unresolved; no CUBA code, style, asset or dependency may be added until authoritative license evidence confirms the intended use is permitted.

**ADR.** `docs/architecture/adr/0011-frontend-ui-foundation-cuba.md`; OD-F20 is recorded and OD-F21 remains pending.

### A1.2 Inspection protocol and status

The intake and static inspection were completed on 2026-12-02. See `docs/architecture/frontend-cuba-inspection.md` for the archive name, size and SHA-256, working-copy path, findings, conflict checks, reuse matrix and conditional recommendation. The original remains read-only and the working copy remains outside the repository. OD-F20 is recorded as option (a); license terms and OD-F21 remain open.

The steps below are the repeatable inspection protocol; they were followed for the supplied archive. Repeat them only if a replacement archive is supplied.

1. For any replacement archive, record its file name, size and SHA-256 before extraction. Keep the original unchanged.
2. Extract to a CUBA_Working_Copy outside the repository working tree. Do not commit it unless OD-F21 permits.
3. Inspect each dimension and record file-path evidence. Dimensions and the question to answer:

| Dimension | Question to answer |
|---|---|
| Angular version | Which major and minor? Does it equal 21.2.x? |
| TypeScript compatibility | Which TypeScript range? Compatible with 5.9.x? |
| Dependencies | Which runtime and dev packages and versions? Which are deprecated, unmaintained or loaded from a network host? |
| Licensing | Permitted use, redistribution in a repository and in app bundles, project or seat limits, attribution, third-party licences inside the package. |
| Layouts | Which layout shells exist (header, sidebar, footer, customizer)? |
| Components | Which component set? Standalone or NgModule? |
| Navigation | How are menus defined and role-filtered? Can they consume `FeatureRouteConfig`? |
| Styling and theming | Preprocessor, CSS variables or SCSS variables, dark mode, how colors are defined. Can they map to Design_Tokens? |
| Routing | Route structure, guards, lazy loading. |
| State management | Any store library or service state? |
| Build configuration | Builder, bundler, assets, budgets, scripts, i18n. |
| Nx compatibility | Can the code live as `shared/ui` inside the existing Nx workspace with tags and boundary rules? |
| Capacitor compatibility | Any browser-only assumptions, absolute paths, CDN use. |
| Electron compatibility | Any `file://` or CSP-hostile inline scripts, remote resources. |

4. Run the conflict checks listed in Requirement 39.9 and record each as pass, fail or unverified.
5. Attempt `pnpm install` and an Angular build of the working copy with pnpm 12.5.1 on Node 24, and record the result.
6. Produce the Inspection_Report at `docs/architecture/frontend-cuba-inspection.md`, then the Reuse_Matrix and the Integration_Recommendation.

### A1.3 Reuse_Matrix template

The completed matrix for the supplied archive is in `docs/architecture/frontend-cuba-inspection.md`.

| CUBA layout or component | PL-001 counterpart | WCAG 2.2 AA status | Token mapping | en/gu/hi readiness | Capacitor/Electron concern | Decision | Rationale |
|---|---|---|---|---|---|---|---|
| (to fill after inspection) | e.g. `core/layout` Shell, `shared/ui` state components, `shared/forms` fields | | | | | reuse as is, adapt, reference only, reject | |

### A1.4 Design constraints any CUBA integration must meet

- All CUBA imports live inside `libs/frontend/shared/ui` (and styles referenced by `apps/frontend/web`); feature libraries never import them (Requirements 9.5, 42.2).
- Boundary rules and restricted-import rules (Requirement 2) stay unchanged. CUBA code must not use `localStorage`, `document.cookie` or `window.open` outside `core/platform`.
- No runtime request to a third-party host. Fonts and icon sets are self-hosted and subset (Requirement 13.6, NFR-6).
- Component stylesheets use Design_Tokens only. CUBA theme variables are mapped into tokens in one file (Requirement 9.1).
- Angular stays 21.2.x. If CUBA needs another major, that goes through OD-F1 change control, which already notes that Angular 22 needs TypeScript 6.
- Nx tags, `project.json` targets and the Library_Catalogue are updated in the same change (Requirement 1.5).

### A1.5 Design System Document (Requirement 41)

`docs/architecture/frontend-design-system.md` describes tokens, components, states, accessibility rules, brand placeholder status and the UI foundation in force. A Node script compares the exported components of `libs/frontend/shared/ui` with the names in the document and fails when one is missing, reusing the pattern of `tools/scripts/frontend-catalogue.test.mjs`. This is not a property-based test target (fixed artifact comparison), consistent with the Correctness Properties reflection above. No new correctness property is added by this amendment.

### A1.6 Items checked and left unchanged

Branding placeholders, header and sidebar navigation, responsive layouts, en/gu/hi readiness, PWA, offline, camera, geolocation and secure-storage adapters, and the unit, component and E2E testing layers are already specified and implemented. See the coverage table in `requirements.md` A1.3. The notification adapter beyond push readiness is not extended (OD-F22).

### A1.7 Traceability additions

| Requirement(s) | Design section |
|---|---|
| 38 | A1.1 |
| 39 | A1.2 |
| 40 | A1.3 |
| 41 | A1.5 |
| 42 | A1.4 |

### A1.8 Change log

| ID | Change | Location | Existing text edited |
|---|---|---|---|
| A1-D-1 | Added Amendment A1 section | End of file | No |
| A1-D-2 | Added change-control item CC-PL001-01 (OD-F3 versus CUBA) with why, affected items and alternatives | A1.1 | No |
| A1-D-3 | Added inspection protocol | A1.2 | No |
| A1-D-4 | Added Reuse_Matrix template | A1.3 | No |
| A1-D-5 | Added integration constraints | A1.4 | No |
| A1-D-6 | Added design-system document design and check | A1.5 | No |
| A1-D-7 | Recorded unchanged items | A1.6 | No |
| A1-D-8 | Added traceability rows for Requirements 38 to 42 | A1.7 | No |
| A1-D-9 | OD-F3 text above is unchanged. It is superseded only if OD-F20 selects option (a) or (b). | A1.1 | No |

### A2 Product Owner decision and migration gate (2026-12-02)

The Product Owner selected **OD-F20 option (a), adopt the CUBA Angular Theme fully**, in response to the decision request. This decision cites CC-PL001-01. It changes the target foundation; the original OD-F3 decision remains unchanged as historical text. The deployed application still uses Angular Material until a licensed migration is implemented and validated.

**OD-F21 is not decided.** The Product Owner reported that license evidence is unavailable. Do not copy, commit, modify, or ship CUBA source, styles, assets, or dependencies until authoritative terms establish permission for the repository and web, Capacitor, and Electron distributions. The inspection report's option (b) recommendation is advisory and was not selected.

#### A2.1 Migration task list (task 49.3; required before implementation)

1. **Resolve the license gate.** Obtain authoritative vendor/marketplace terms covering modification, repository storage, attribution, and distribution to every target. Keep all CUBA files out of the repository until OD-F21 records the permitted use.
2. **Remediate framework compatibility.** Port the selected foundation from Angular 19.2/TypeScript 5.6 to the locked Angular 21.2/TypeScript 5.9 baseline. Align or replace incompatible peer dependencies and remove zone-based change detection while preserving standalone bootstrap.
3. **Make the build complete and reproducible.** Resolve missing `@angular/localize`, `chartist`, and Dropzone references; build with Node 24 and pnpm 12.5.1; keep dependency additions in the pnpm catalog and frozen-lockfile install passing.
4. **Integrate within PantryLoop boundaries.** Place foundation imports in `libs/frontend/shared/ui`; update `shared/forms`, `core/layout`, and web styles/configuration as needed. Keep feature libraries using only the shared UI API and preserve Nx tags, route contracts, and the Library Catalogue.
5. **Map styling to Design_Tokens.** Replace literal component colors and external font/icon loads with token-backed, self-hosted resources. Keep all runtime requests off third-party hosts and satisfy localization for `en`, `gu`, and `hi`.
6. **Preserve platform and privacy guarantees.** Remove direct browser-storage access from imported UI code; route persistence through `core/platform`. Validate browser, Capacitor, Electron, and CSP behavior.
7. **Meet accessibility and performance gates.** Validate WCAG 2.2 AA, keyboard/focus/contrast states, dark and forced-color modes, pseudo-localization, responsive behavior, and the existing approximately 1.15 MB initial bundle error budget. Do not carry the template's 8 MB budget forward.
8. **Run conformance before merge.** Re-run contrast, state-component, Shell, bundle-budget, gallery, axe E2E, pseudo-locale, template-lint, boundary, secret-scan, typecheck, and relevant web/mobile/desktop builds. Update the design-system document and migration record with actual results.

This was the A2 implementation gate. Amendment A3 records a later Product Owner decision to retain Angular Material and use a clean-room PantryLoop layout, so the CUBA migration task list is no longer the implementation target. No CUBA source, assets, styles or theme-specific layout are used; OD-F21 remains unverified for any future CUBA use.

### A3 Product Owner decision: clean-room PantryLoop layout (2026-12-02; CC-PL001-01)

The Product Owner selected the clean-room route after being offered either an original PantryLoop layout built from existing requirements and Design_Tokens, or CUBA integration after authoritative license evidence. This supersedes the earlier A2 choice of OD-F20 option (a) as the current implementation target and retains the original OD-F3 Angular Material foundation.

The Shell visual refinement uses only existing PantryLoop tokens and requirements. It does not use CUBA source code, assets, styles, dependencies, distinctive layout, or source-derived design details. The archive inspection and A2 decision remain historical records; no license permission is inferred. OD-F21 remains unverified, but is not a gate for the clean-room layout.

Tasks 49.2 and 54 are updated to record this decision and implement/test the clean-room layout. Full-workspace checkpoints 45 and 48 remain open and are required before PL-001 can be declared complete.
