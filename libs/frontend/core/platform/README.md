# libs/frontend/core/platform

## Responsibility

Platform_Ports, platform detection, web/Capacitor/Electron adapter implementations.

## Public API

`src/index.ts` (ports, web implementation, detection). Secondary entry point `src/desktop-contract/index.ts` (IPC channel and schema definitions, Angular-free).

## Allowed dependencies

`shared/models`, `shared/utilities`, `@capacitor/*` (Capacitor implementation files only).

## Forbidden dependencies

`electron`. Only the `desktop-contract` entry point may be imported by `apps/frontend/desktop`.

## App-specific or reusable

Reusable

## Testing expectations

Unit tests per port and a shared contract-test suite.
