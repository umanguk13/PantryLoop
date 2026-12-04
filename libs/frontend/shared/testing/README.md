# libs/frontend/shared/testing

## Responsibility

Test_Kit: fake `AuthAdapter`, fake ports, mock-gateway handlers, Contract_Fixtures, deterministic clock and id, axe helper.

## Public API

`src/index.ts`.

## Allowed dependencies

Any `libs/frontend` library (read-only test doubles).

## Forbidden dependencies

Being imported by non-test code (Requirement 2.7).

## App-specific or reusable

Reusable, test-only

## Testing expectations

Covered by its own unit tests.
