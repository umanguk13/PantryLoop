# libs/frontend/core/i18n

## Responsibility

Translation_Service, Format_Service, locale catalog loading.

## Missing keys and language selector

- A key missing in the active locale resolves from English (Transloco fallback).
  `ReportingTranslocoService` also reports each miss once per key and locale to
  `I18N_MISSING_KEY_SINK`, in non-production builds only (`provideI18n({ production })`).
- `core/i18n` may not import `core/platform`, so the sink is a token the app wires to the
  Telemetry_Port:
  `{ provide: I18N_MISSING_KEY_SINK, useFactory: () => { const t = inject(TELEMETRY); return (r) => t.record({ type: "i18n-missing-key", ...r }); } }`
- `createLanguageSelectorModel(runtimeConfig.enabledLocales, activeLocale)` lists only the
  enabled, supported locales (Requirement 13.10).

## Public API

`src/index.ts`.

## Allowed dependencies

`shared/models`, `shared/utilities`, the i18n library chosen in OD-F5.

## Forbidden dependencies

`core/api`.

## App-specific or reusable

Reusable

## Testing expectations

Unit tests, missing-key lint rule.
