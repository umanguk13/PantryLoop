# libs/frontend/shared/models

## Responsibility

Pure types: `ApiError`, `Page<T>`, public/private location types, domain-free view models.

## Public API

`src/index.ts`, which exports the types below and small pure helpers (`src/guards.ts`):

- `ApiError`, `ApiErrorKind`: normalized API failure and its kind.
- `Page`: cursor page of items (`Page<T>`).
- `PublicLocation`: approximate locality and coordinates.
- `PrivateLocationDisclosure`: exact address, released only through a grant. Never combined with `PublicLocation`.
- `Membership`, `RequestContext`, `PlatformRole`: the signed-in user's context.
- `RuntimeConfig`: validated runtime configuration.
- `AuthState`: session lifecycle state.
- `isApiError`, `isApiErrorKind`, `isPlatformRole`, `isAuthState`: type guards.
- `createPage`: builds a `Page` and derives `hasNext` from the cursor.
- `API_ERROR_KINDS`, `PLATFORM_ROLES`, `AUTH_STATES`: the allowed values.

## Allowed dependencies

None within `libs/frontend`.

## Forbidden dependencies

`@angular/*`, any HTTP or storage API.

## App-specific or reusable

Reusable

## Testing expectations

Unit tests (type guards, factories).
