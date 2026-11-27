# libs/contracts

Shared contracts (tag `type:lib`, `scope:shared`).

- `schemas/`: error envelope and event envelope JSON Schemas (draft 2020-12).
- `events/`: per-event payload schemas (added by service specs).
- `api/<service>/`: per-service OpenAPI fragments and the pointer to that service's `openapi.yaml` (see `src/openapi-locations.ts`).
- `src/`: typed validators and the private-data guard.
- `scripts/validate-contracts.ts`: validation script.

```powershell
node --test src/contracts.test.ts            # tests (run from libs/contracts)
node scripts/validate-contracts.ts            # validate schemas and existing openapi.yaml files
node scripts/validate-contracts.ts --require-openapi   # CI gate once task 8 lands
```

Or `pnpm nx run contracts:test` and `pnpm nx run contracts:validate`. Requires Node 24 (native TypeScript type stripping).

Compatibility (proposal): additive changes keep `schemaVersion`; breaking changes bump it.
