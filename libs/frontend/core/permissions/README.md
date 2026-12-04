# libs/frontend/core/permissions

## Responsibility

Pure predicates over the `/me` context: `hasRole`, `canAccessRoute`, `isOrganizationActive`.

## Public API

`src/index.ts`.

## Allowed dependencies

`shared/models`.

## Forbidden dependencies

`core/auth` implementation files (depends on the context type only).

## App-specific or reusable

Reusable

## Testing expectations

Unit and property tests.
