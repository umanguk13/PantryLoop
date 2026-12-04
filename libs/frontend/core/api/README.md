# libs/frontend/core/api

## Responsibility

API_Client, Error_Normalizer, generated OpenAPI types, idempotency-key helper, `PageAdapter`.

## Public API

`src/index.ts`. Secondary entry point `src/generated/index.ts` (types only, no logic).

## Allowed dependencies

`shared/models`, `shared/utilities`, `core/platform` (network status port).

## Forbidden dependencies

`core/auth` (receives the adapter by injection and does not import its implementation files).

## App-specific or reusable

Reusable

## Testing expectations

Unit and property tests, Contract_Fixture validation.
