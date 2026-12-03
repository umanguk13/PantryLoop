# libs/frontend/features/delivery-operations

## Responsibility

Delivery Operations feature: routes, components and feature state.

## Public API

`src/index.ts`, exporting only `routes` and public types.

## Allowed dependencies

`core/*`, `shared/*`.

## Forbidden dependencies

Any other `feature:<name>` library.

## App-specific or reusable

Reusable within the app

## Testing expectations

Component + E2E, per owning spec.
