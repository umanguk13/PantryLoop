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

`apps/frontend/mobile` and `apps/frontend/desktop` are tagged `scope:frontend` but **not** `layer:app` in the Angular sense: `mobile`'s only content is Capacitor config and native projects (no imports from `libs/frontend` at all — it packages a build artifact, not source); `desktop` imports only the `desktop-contract` secondary entry point of `libs/frontend/core/platform` (channel/schema definitions with no Angular or Electron cross-import) plus `electron` itself. This keeps Requirement 2.3/2.8's "no Angular code in the wrappers" literal.

### Library Catalogue

| Project | Tags | Responsibility | Public API (`index.ts` unless noted) | Allowed deps | Forbidden deps | App-specific / Reusable | Testing |
|---|---|---|---|---|---|---|---|
| `apps/frontend/web` | `type:app`,`scope:frontend`,`layer:app` | Angular application shell, bootstrap, routes, manifest, service worker config | n/a (application) | `layer:feature`,`layer:core`,`layer:shared` | `libs/backend/*`, `libs/contracts` | App-specific | Component tests, E2E host |
| `apps/frontend/mobile` | `type:app`,`scope:frontend` | Capacitor packaging of the web build; native Android/iOS projects | n/a | none (no `libs/frontend` import; consumes the built web assets) | `@angular/*`, any `libs/frontend` import | App-specific | Capacitor smoke tests |
| `apps/frontend/desktop` | `type:app`,`scope:frontend` | Electron main process, preload bridge, packaging | n/a | `electron`, `libs/frontend/core/platform` (`desktop-contract` entry point only) | `@angular/*`, any other `libs/frontend` entry point | App-specific | Electron unit + Playwright smoke tests |
| `apps/frontend/e2e` | `type:e2e`,`scope:frontend` | Playwright E2E_Suite against the built web app with a mocked Gateway | n/a | `@playwright/test`, `libs/frontend/shared/testing` | app source other than the built artifact | App-specific | Is itself the test project |
| `libs/frontend/shared/models` | `type:lib`,`scope:frontend`,`layer:shared` | Pure types: `ApiError`, `Page<T>`, public/private location types, domain-free view models | `index.ts` | none within `libs/frontend` | `@angular/*`, any HTTP or storage API | Reusable | Unit tests (type guards, factories) |
| `libs/frontend/shared/utilities` | `type:lib`,`scope:frontend`,`layer:shared` | Pure functions: id/correlation-id generation, retry/backoff decision function, redaction function | `index.ts` | `shared/models` | `@angular/*` | Reusable | Unit + property tests |
| `libs/frontend/shared/validation` | `type:lib`,`scope:frontend`,`layer:shared` | Zod schemas for forms and runtime config, framework-free | `index.ts` | `shared/models`, `zod` | `@angular/*` | Reusable | Unit tests |
| `libs/frontend/core/platform` | `type:lib`,`scope:frontend`,`layer:core` | Platform_Ports, platform detection, web/Capacitor/Electron adapter implementations | `index.ts` (ports + web impl + detection); secondary entry point `desktop-contract` (IPC channel/schema definitions, Angular-free) | `shared/models`,`shared/utilities`, `@capacitor/*` (capacitor impl files only) | `electron` (only `desktop-contract` may be imported by `apps/frontend/desktop`) | Reusable | Unit tests per port + shared contract-test suite (Requirement 32.5) |
| `libs/frontend/core/i18n` | `type:lib`,`scope:frontend`,`layer:core` | Translation_Service, Format_Service, locale catalog loading | `index.ts` | `shared/models`,`shared/utilities`, i18n library (OD-F5) | `core/api` | Reusable | Unit tests, missing-key lint rule |
| `libs/frontend/core/api` | `type:lib`,`scope:frontend`,`layer:core` | API_Client, Error_Normalizer, generated OpenAPI types, idempotency-key helper, `PageAdapter` | `index.ts`; secondary entry point `generated` (types only, no logic) | `shared/models`,`shared/utilities`,`core/platform` (network status port) | `core/auth` (receives the adapter by injection, does not import its implementation files) | Reusable | Unit + property tests, Contract_Fixture validation |
| `libs/frontend/core/auth` | `type:lib`,`scope:frontend`,`layer:core` | `AuthAdapter` port, per-platform `SessionStrategy`, route guards | `index.ts` | `shared/models`,`shared/utilities`,`core/platform`,`core/api` (calls it to reach the Gateway) | any `@supabase/*` import (the Gateway proxies Supabase Auth) | Reusable | Unit tests, Contract_Fixture-backed integration tests |
| `libs/frontend/core/permissions` | `type:lib`,`scope:frontend`,`layer:core` | Pure predicates over the `/me` context: `hasRole`, `canAccessRoute`, `isOrganizationActive` | `index.ts` | `shared/models` | `core/auth` implementation files (depends on the context type only) | Reusable | Unit + property tests |
| `libs/frontend/core/layout` | `type:lib`,`scope:frontend`,`layer:core` | Shell component, navigation model, `FeatureRouteConfig`, route-title/focus service | `index.ts` | `shared/ui`,`shared/models`,`core/permissions`,`core/i18n`,`core/platform` | `core/api` directly (reads context via `core/auth`/`core/permissions`) | Reusable | Component tests |
| `libs/frontend/shared/ui` | `type:lib`,`scope:frontend`,`layer:core` | Design_Tokens, themed wrapper components, state components (loading/empty/error/offline/forbidden) | `index.ts` | `shared/models`,`shared/utilities`, component kit (OD-F3) | `core/api`,`core/auth` | Reusable | Component tests, contrast test, axe |
| `libs/frontend/shared/forms` | `type:lib`,`scope:frontend`,`layer:core` | Form field components, Zod-to-form-control bridge, double-submit guard | `index.ts` | `shared/ui`,`shared/validation`,`shared/models` | `core/api` | Reusable | Component tests |
| `libs/frontend/shared/testing` | `type:lib`,`scope:frontend`,`layer:core`,`testOnly:true` | Test_Kit: fake `AuthAdapter`, fake ports, mock-gateway handlers, Contract_Fixtures, deterministic clock/id, axe helper | `index.ts` | any `libs/frontend` library (read-only test doubles) | being imported by non-test code (Requirement 2.7) | Reusable, test-only | Is itself test infrastructure; covered by its own unit tests |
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
| `Translation_Service` / `Format_Service` (`core/i18n`) | Runtime catalog loading, ICU messages, `Intl` formatting, UTC↔local conversion | New |
| `UI_Library` (`shared/ui`) | Design tokens, themed components, state components | New |
| `Test_Kit` (`shared/testing`) | Fakes and Contract_Fixtures for development ahead of PL-002 | New |
| `Desktop_Main`/`Desktop_Preload`/`Bridge` (`apps/frontend/desktop`) | Window creation, navigation policy, IPC validation, secure token storage via `safeStorage` | New |
| `Mobile_Wrapper` native config | Android/iOS project settings, permission rationale wiring | New |
| `E2E_Suite` (`apps/frontend/e2e`) | Browser-level tests against the mocked Gateway | New |

## Data Models

The frontend persists no server data (Requirement 12.4). The models below are in-memory/transient, defined in `libs/frontend/shared/models` unless noted.

```ts
// shared/models — pure, no Angular import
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

// Public vs private location — never the same type (Requirement 29.2)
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
// core/platform — secondary entry point `desktop-contract`, no Angular/Electron import
export interface IpcChannelDef<Req, Res> { readonly channel: string; readonly request: ZodType<Req>; readonly response: ZodType<Res>; }
export const AuthLoginChannel: IpcChannelDef<{ email: string; password: string }, { accessToken: string; expiresAt: string }> = /* ... */;
```

No new database schema, no new Prisma model, no new `database/<service>/` entry; the frontend owns no persistent schema anywhere, consistent with the PL-000 service ownership matrix having no row for a frontend data store.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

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

**Reflection on property coverage.** Requirement 19.6 (platform-independent output) is not a separate property: it is a consequence of Properties 1–3 being pure functions with no platform branching, verified by the same tests rather than a new one. Requirement 19.4 (`Retry-After` seconds surfaced on `ApiError`) is folded into Property 1 as one additional field assertion rather than a standalone property, since it is a narrow extension of the same classification function. Property 8 merges what would otherwise be two near-duplicate properties (18.8's "no-store responses aren't cached" and 29.4's "disclosure responses aren't logged/cached") because both reduce to the same "zero storage/log side effects for this response class" invariant, varying only in which requirement names the response class. Properties 9, 10 and 11 stay separate despite all being "security gate" shaped, because each gates a materially different input space (structured payload shape, boolean+string sender identity, URL/origin matching) and a bug in one would not be caught by testing the others. Requirements 2.4–2.9 (boundary rules), 14.1 (acyclic graph), and 23.2/23.3 (`ngsw.json` shape) stay as fixture-based or configuration-validation tests per the prework analysis, not properties, because they check a fixed artifact or a deliberately fixed scenario against a rule, not a function's behavior across a generated input space.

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
| Network offline (Platform_Layer) | Offline state replaces server-dependent views; mutating actions disabled; no optimistic/stale data shown (Requirement 23.5–23.6) |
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

Generators produce: arbitrary error-envelope-shaped and malformed response bodies (Properties 1–3), arbitrary payload objects mixing safe and sensitive-looking fields (Property 4), arbitrary paginated response shapes (Property 5), arbitrary retry-attempt sequences and submission identifiers (Properties 6–7), arbitrary response payload content paired with a no-store header (Property 8), arbitrary IPC payload mutations against each registered schema (Property 9), arbitrary sender-identity and origin-string combinations including look-alike origins (Properties 10–11). None of these call a real network, a real Electron process, or a real browser; they exercise the pure decision/transformation functions directly, the same way PL-002's properties exercise its middleware's pure logic with fakes.

### Boundary and configuration tests

Following the existing `tools/scripts/boundary-fixture.test.mjs` pattern, new fixtures under `tools/fixtures/boundary/frontend-*` each contain one deliberate violation (cross-scope import, layer-order violation, cross-feature import, `@capacitor/*` outside the allowed paths, `electron` outside `apps/frontend/desktop`, `@supabase/*` anywhere in the frontend, direct storage API use outside `core/platform`, `HttpClient` outside `core/api`, `shared/testing` import from non-test code) and one compliant counterpart, each asserted by a Node test. A separate configuration test parses the generated `ngsw.json` for the forbidden patterns in Requirement 23.3, and another verifies the frontend tsconfig retains every strict flag from `tsconfig.base.json` (Requirement 3.3).

### End-to-end and platform tests

Playwright (`apps/frontend/e2e`) runs against the production web build with Test_Kit mock-gateway handlers, covering the scenarios in Requirement 31.2, axe-core per route state (Requirement 31.3), and a multi-context donor/NGO fixture (Requirement 31.4) that later specs extend into the full workflow E2E required by `testing.md`. Capacitor smoke tests and Electron security/build tests (Requirement 32.1–32.4) run in CI as described in Error Handling above.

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

## Open decisions

In addition to the Product-Owner-facing table in `requirements.md`, this section gives the trade-offs behind the recommended defaults, so implementation can proceed without waiting.

**OD-F1 (Angular version).** Angular 22.3.0 is the npm `latest` tag but requires TypeScript `>=6.0 <6.1` ([angular.dev version compatibility table](https://angular.dev/reference/versions), checked 2026-11-26) and Node `^22.22.3 || ^24.15.0 || >=26.0.0` (verified from the published `@angular/core@22.3.0` package manifest). The workspace pins TypeScript `^5.9.3` and Node `>=24 <25` (`package.json`, `.nvmrc`), both locked technology-baseline decisions. Angular 21.2.26 requires TypeScript `>=5.9.0 <6.0.0` and Node `^20.19.0 || ^22.12.0 || >=24.0.0` ([angular.dev](https://angular.dev/reference/versions)), which is already satisfied by the current pins with no change anywhere else in the workspace. **Recommendation: Angular 21.2.x.** It is in Angular's "Active support" window (per angular.dev's supported-versions table, checked 2026-11-26), costs nothing in the shared `tsconfig.base.json` or Node pin, and defers the TypeScript 6.0 migration to a moment when it can be evaluated workspace-wide (it affects the backend's `tsconfig.base.json` too, which is out of this spec's scope to change unilaterally per the technology-baseline change-control rule). Task 1 is a short spike that installs Angular 21.2.x in isolation and confirms `nx run-many -t typecheck` still passes for every existing project before any other PL-001 task proceeds; if that spike fails for an unrelated reason, the fallback is to stay on 21.2.x and re-raise 22.x as a dedicated, explicit Product Owner decision with its own TypeScript-upgrade spec, never a silent bump.

**OD-F3 (component kit).** Angular Material + CDK is mature, accessible out of the box (APG-aligned), has first-party RTL and theming support useful for three scripts, and every component is wrapped by `shared/ui` (Requirement 9.5) so swapping it later touches one library, not feature code. Angular Aria (newer, unstyled, APG-first) is lower-risk for future design flexibility but immature relative to the Phase 1 timeline. Recommendation: Material + CDK now, revisit if Aria matures before PL-001 implementation starts.

**OD-F5 (i18n library).** Transloco (runtime JSON loading, lazy per-scope catalogs, ICU plugin, no build-time compilation step) fits the lazy-loading and runtime-catalog requirements directly. `@angular/localize` compiles per-locale bundles at build time, which conflicts with Requirement 13.1's "load only the active locale at runtime" and would need one build per locale (3 builds instead of 1), complicating both the PWA and the three platform wrappers. Recommendation: Transloco.

**OD-F6 (API client generation).** `openapi-typescript` generates types only (no runtime code), keeping `core/api`'s hand-written `API_Client` in control of headers, retries and idempotency; a full client generator (e.g. `openapi-typescript-codegen`) would fight those same concerns. Recommendation: types-only generation, typed wrapper hand-written.

**OD-F7 (Electron packaging).** electron-builder has broader auto-update integration precedent and simpler single-command multi-target config; Electron Forge is more plugin-oriented. Recommendation: electron-builder, consistent with Requirement 28.

**OD-F9 (Electron/Capacitor origins).** Needed so PL-002's CORS allowlist (integration contract section 14) has concrete values. Recommendation: `app://pantryloop` custom protocol for Electron (avoids `file://`'s weaker CSP/origin semantics); Capacitor's own default scheme per platform (`capacitor://localhost` / `https://localhost` depending on Capacitor version — confirmed against the installed Capacitor version in task 1 of the implementation, per OD-F8's sibling decision).

**OD-F11 (new libraries not in `structure.md`).** `structure.md` lists `libs/frontend/core/{auth,api,permissions,layout,platform}` and `libs/frontend/shared/{ui,forms,models,utilities,validation}` but not `core/i18n`, `shared/testing`, or `apps/frontend/e2e`. Each is added because: `core/i18n` would otherwise force translation logic into `core/layout` or duplicate it per feature; `shared/testing` isolates test-only code from the forbidden-import rule (Requirement 2.7) that would otherwise be unenforceable if fakes lived inside `core/*`; `apps/frontend/e2e` is the only way to run Playwright as an Nx project with its own `lint`/`test` targets. Recommendation: accept all three as the minimum necessary additions; no other library beyond the catalogue is added without the same justification bar.

## Traceability (requirement → design section)

| Requirement(s) | Design section |
|---|---|
| 1, 2, 14 | Library Catalogue; Dependency map and layering; boundary fixtures in Testing Strategy |
| 3, 5 | Angular and tooling baseline open decision OD-F1; Error Handling risks |
| 4 | Component responsibilities (`Config_Loader`); Data Models (`RuntimeConfig`) |
| 6, 7, 8, 9, 10 | Shell, UI_Library rows in Library Catalogue; Error Handling (route/UI failure modes) |
| 11, 12 | `shared/forms`, `shared/validation` rows; state-management convention in Library Catalogue (`core/layout`, signals-in-services) |
| 13 | `core/i18n` row; OD-F5 |
| 15, 16, 17 | `AuthAdapter`/`SessionStrategy`/`Route_Guards` rows; Data Models (`AuthState`, `Membership`, `RequestContext`); Error Handling session rows |
| 18, 19, 20, 21 | `API_Client`/`Error_Normalizer` row; Data Models (`ApiError`, `Page<T>`); Properties 1–3, 5–8 |
| 22, 23 | Error Handling (Service_Worker rows); Testing Strategy (`ngsw.json` configuration test) |
| 24, 25, 26, 27, 28 | `Platform_Layer`, `Mobile_Wrapper`, `Desktop_Main`/`Desktop_Preload`/`Bridge` rows; Properties 9–11 |
| 29 | Data Models (public/private location split); Property 4, 8 |
| 30, 31, 32 | Testing Strategy (all subsections) |
| 33 | Risks (bundle budget); not independently propertied, covered by the Lighthouse CI check |
| 34 | Testing Strategy; Cross-spec change requests (CI does not depend on PL-002 being deployed) |
| 35 | Library Catalogue (`shared/ui`); component gallery noted as a development-only route |
| 36 | Cross-spec change requests; Test_Kit row |
| 37 | Overview; this document and `tasks.md` are the artifacts it requires |


## Amendment A1 (post-implementation review)

Status: DRAFT, proposal. Nothing above this heading has been edited. This amendment responds to the Product Owner's brief that makes the CUBA Angular Theme the mandatory primary UI foundation. The CUBA archive is not in the workspace (searched), so nothing here describes CUBA's contents. Open questions are marked "to verify". Requirements are in `requirements.md`, Amendment A1 (Requirements 38 to 42). Locked and unchanged: pnpm 12.5.1, Node 24, Angular 21.2.x, TypeScript 5.9.x.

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

| Option | Description | Expected effect (hypotheses, not findings) |
|---|---|---|
| (a) Adopt CUBA fully | CUBA replaces Angular Material as the component and layout base inside `shared/ui`. | Meets the brief literally. Largest rework of `shared/ui`, `core/layout` and tests. Risks: Angular and TypeScript version mismatch with OD-F1, NgModule or zone.js dependence, third-party runtime assets, accessibility gaps, licence limits on redistribution. All to verify. |
| (b) CUBA as reference | Keep the Material kit and wrapper. Reproduce CUBA's layout, navigation and visual language through Design_Tokens and `shared/ui` components. | Keeps tested accessibility and boundary work. Smaller change. Departs from "mandatory primary foundation" unless the Product Owner accepts reference use. |
| (c) Keep Material and document | No CUBA integration. Record the exception. | No rework. Does not meet the brief. Needs explicit Product Owner acceptance of the exception. |

**Decision owner and gate.** Product Owner, recorded as OD-F20. Until recorded, Requirement 38.2 and 38.3 apply: Material stays, no CUBA content enters the repository. No recommendation is made here because the CUBA source has not been inspected.

**Proposed ADR.** `docs/architecture/adr/0011-frontend-ui-foundation-cuba.md`, status Proposed (confirm the number against existing ADRs at write time).

### A1.2 Inspection protocol (BLOCKED until the ZIP is supplied)

1. Intake: record file name, size and SHA-256 of the CUBA_Archive. Mark the original read-only. Never open it for writing.
2. Extract to a CUBA_Working_Copy outside the repository working tree (path recorded in the report, for example a user-profile scratch folder). Do not commit it unless OD-F21 permits.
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
