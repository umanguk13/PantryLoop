# libs/frontend/core/auth

## Responsibility

`AuthAdapter` port, per-platform `SessionStrategy`, route guards (`authGuard`, `guestGuard`, `roleGuard`, `activeOrganizationGuard`, `organizationStatusGuard`) and the in-memory `ReturnRouteStore`.

## Public API

`src/index.ts`. Secondary entry point `src/testing/index.ts` (`@pantryloop/frontend/core/auth/testing`): the fake `AuthAdapter`, test-only, never imported by app code.

## Allowed dependencies

`shared/models`, `shared/utilities`, `core/platform`, `core/permissions` (pure predicates for route guards), `core/api`. `shared/testing` in test files only.

## Forbidden dependencies

Any `@supabase/*` import (the Gateway proxies Supabase Auth).

## App-specific or reusable

Reusable

## Testing expectations

Unit tests, Contract_Fixture-backed integration tests.
