# libs/frontend/core/layout

## Responsibility

Shell component, navigation model, `FeatureRouteConfig`, route-title and focus service.

## Public API

`src/index.ts`.

## Allowed dependencies

`shared/ui`, `shared/models`, `core/permissions`, `core/i18n`, `core/platform`.

## Forbidden dependencies

`core/api` directly (reads context via `core/auth` and `core/permissions`).

## App-specific or reusable

Reusable

## Testing expectations

Component tests.

## Layout verification

Real-browser layout checks (320px, 640 CSS px = 200% zoom of a 1280px window, 1024px, 1280px) run with `pnpm nx run core-layout:test:layout`. They need system Google Chrome (set `PL_PLAYWRIGHT_CHANNEL=msedge` for Edge, or empty to use Playwright's Chromium after `pnpm exec playwright install chromium`). They are not part of the `test` target.
