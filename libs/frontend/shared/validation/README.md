# libs/frontend/shared/validation

## Responsibility

Zod schemas for forms and runtime config, framework-free.

## Public API

`src/index.ts` exports:

- `runtimeConfigSchema`, `parseRuntimeConfig`, `RuntimeConfigParseResult`: validate the `RuntimeConfig` document.
- `validateWithSchema`, `FormValidationResult`: run a Zod schema and get `FieldErrors` (field path to translation message key).
- `mapIssuesToFieldErrors`, `ServerValidationIssue`: map `VALIDATION_FAILED` issues (`{ path, message }`) to `FieldErrors`.
- `FieldErrors`, `FORM_LEVEL_PATH` (the `""` path for form-level issues).

## Allowed dependencies

`shared/models`, `zod`.

## Forbidden dependencies

`@angular/*`.

## App-specific or reusable

Reusable

## Testing expectations

Unit tests.
