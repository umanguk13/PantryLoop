# ADR-0009: Frontend state management, i18n library and PWA caching policy

Status: Proposed. Awaiting Product Owner acceptance. Implemented in PL-001.
Date: 2026-11-26

## Context

PL-001 needs three decisions that are cheap to change inside PL-001's own boundary but expensive to change once feature specs (PL-004 onward) start depending on them: how client state is held and cleared, which i18n mechanism loads Gujarati and Hindi content, and exactly which URL patterns and data classes the PWA service worker is forbidden from caching. `security.md` already requires that disclosure responses (ADR-0002) are never cached by the service worker; this ADR fixes the mechanism and the exact exclusion list that enforces that requirement, and the state and i18n decisions that sit next to it in `.kiro/specs/pl-001-frontend-foundation/design.md`.

## Decision (proposal)

### 1. State management: Angular signals in scoped services, no global store in PL-001

Client state is held in injectable services holding Angular signals, scoped to root, a feature, or a route. No NgRx store, no global state container, ships in PL-001. Server state is fetched through the API client and exposed as read-only signals with explicit loading/error/value states. Every service holding state that depends on the signed-in user or the active organization registers with a `SessionScope` registry, cleared on sign-out and on active-organization change (`.kiro/specs/pl-001-frontend-foundation/design.md`, Data Models and Component responsibilities).

Escalation path: a feature may adopt NgRx SignalStore once it has cross-route shared state with more than one writer, or an event-sourced local workflow, and only after a recorded decision citing which criterion applies. This keeps the default simple while leaving a named door open instead of silently reinventing one store per feature.

### 2. Internationalization: Transloco, runtime JSON catalogs, lazy per-scope loading

Transloco loads translation catalogs as JSON at runtime, lazily per feature scope, with an ICU plugin for plurals and parameters. `@angular/localize` is rejected for Phase 1 because it compiles one bundle per locale at build time, which would require three separate builds (English, Gujarati, Hindi) multiplied across three platform packages, directly conflicting with "one build, runtime locale switch" and with the lazy-loading requirement. English is the fallback for any missing key. Gujarati and Hindi appear in the language selector only once their catalogs are translator-reviewed, not merely machine-translated; PL-001 ships the infrastructure and the English shell strings, not reviewed Gujarati/Hindi content (that is OD-F5 in the PL-001 requirements, out of scope for content in PL-001 itself).

### 3. PWA caching policy: shell-only cache, explicit exclusion list, no data groups

The Angular service worker (`@angular/service-worker`) caches only the versioned application-shell and static assets through `assetGroups`. `ngsw-config.json` defines **no `dataGroups`** in PL-001 — there is no cached API data of any kind, removing an entire class of staleness and privacy bugs rather than configuring exceptions into it. The build output is checked by an automated configuration test (not a manual review) that fails if the generated `ngsw.json` contains any of:

- a `dataGroups` entry,
- an asset or navigation pattern matching `/api/`,
- any pattern that would match a response carrying `Cache-Control: no-store` (disclosure responses, ADR-0002),
- any pattern matching an authenticated response (one that required an `Authorization` header).

This exclusion list is the authoritative definition referenced by `.kiro/specs/pl-001-frontend-foundation/requirements.md` Requirement 23.3 and `design.md`'s Property reflection. A later spec that wants to cache read-only, non-private, non-authenticated public data (for example, a static list of food categories) adds a narrowly scoped `dataGroup` and must pass the same configuration test, which checks the four conditions above regardless of how many `dataGroups` exist.

Offline behavior follows from the same policy: because no API data is cached, the offline state always shows "no data available, reconnect to continue" rather than any previously fetched donation, reservation, pickup or delivery data, closing the risk of acting on stale fulfillment state while offline (`business-rules.md`, `testing.md` privacy and lifecycle tests).

## Alternatives considered

- **NgRx Store or NgRx SignalStore from the start** (state): more structure for a codebase that, in PL-001, has no feature state yet to justify it. Rejected for PL-001; the escalation path is the compromise.
- **`@angular/localize`** (i18n): build-time compilation, one bundle per locale, incompatible with runtime locale switching and lazy per-scope loading. Rejected.
- **ngx-translate** (i18n): unmaintained relative to Transloco at the time of this decision, and lacks Transloco's first-party lazy-scope and ICU plugin story. Rejected.
- **Allow a `dataGroups` cache for "safe" read-only endpoints from day one** (caching): defers the exclusion-list enforcement to per-endpoint judgment calls instead of a single structural rule, which is exactly the kind of exception that produced the web refresh-token risk ADR-0008 had to resolve carefully. Rejected for PL-001; revisit per-endpoint only when a concrete, audited need exists.

## Consequences

- No feature library inherits a store dependency it does not need; adopting NgRx SignalStore later is an additive, feature-scoped change, not a workspace migration.
- Gujarati and Hindi selector visibility is gated on translation review, which means PL-001 cannot claim full trilingual support at merge time — this is accurate rather than aspirational, consistent with `product.md`'s rule against overstating claims.
- The service worker provides no offline data access in PL-001. Any later spec proposing a `dataGroups` cache must pass the same four-condition configuration test, keeping the enforcement mechanical rather than relying on code review catching a regression.
- Because `SessionScope` clearing is enforced by a test that fails when a stateful service is unregistered, adding a new stateful service without registering it is a build-time failure, not a silent data-leak-across-sessions bug discovered later.

## Open points for PL-001 tasks

The exact `SessionScope` registration API, the Transloco plugin configuration, and the precise `ngsw-config.json` asset-group globs are implementation-level details decided in `.kiro/specs/pl-001-frontend-foundation/tasks.md`, not fixed here.
