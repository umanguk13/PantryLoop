# PL-008 verification

## Running the service checks

From the repository root, with local PostgreSQL bootstrapped and fulfillment migrations applied:

```powershell
pnpm nx test fulfillment-service --output-style=static
pnpm exec tsc --project apps\services\fulfillment-service\tsconfig.json --noEmit
pnpm exec eslint apps\services\fulfillment-service apps\api-gateway\src\authorization\route-registry.ts
pnpm nx build fulfillment-service
node libs\contracts\scripts\validate-contracts.ts
pnpm validate:openapi
```

The Nx test and serve targets load the root `.env` if present. Database tests require both fulfillment runtime and migration URLs and refuse non-loopback hosts. Missing local database configuration or Docker produces explicit skips, not acceptance evidence: the final checkpoint requires zero skips. Test files run serially to avoid unrelated fixture cleanup causing PostgreSQL serializable conflicts; the concurrency tests still race operations explicitly within each test.

The real messaging test creates its own uniquely named RabbitMQ and PostGIS containers, binds random loopback ports, and removes both afterward. It never relays the shared development database's outbox into a temporary broker.

## Required acceptance matrix

Paths below are relative to `apps/services/fulfillment-service/tests`.

| Area | Executable evidence | Acceptance |
|---|---|---|
| Configuration and errors | `config.test.ts`, `errors.test.ts`, `adapters/auth.test.ts` | Unset policies, disabled evidence, invalid technical settings, safe envelopes, no-store |
| Domain | `domain/*.test.ts` | Every legal/illegal lifecycle triple, decimal bounds, OTP outcomes, disclosure prerequisites, completion and Hold |
| Database | `integration/schema-privileges.test.ts`, `integration/unit-of-work.test.ts` | Append-only facts, incident resolution-only updates, runtime/migration isolation, quantity and consent constraints, transactional rollback |
| Mandatory concurrency | `concurrency/*.test.ts` | AC-001, AC-003, AC-013: creation, competing assignment/claim, exactly-once completion |
| Lifecycle | `lifecycle/*.test.ts` | AC-002 to AC-011, AC-014 to AC-018: both modes, OTP lockout/reissue, separate quantities, incidents, corrections, upstream ordering and cancellation |
| HTTP contracts | `contract/http.test.ts` | Successful schema-validated responses for all 31 documented domain operations; idempotency, invalid input and service-token enforcement |
| Messaging | `messaging/*.test.ts` | Event allowlists/schema/privacy, transactional writers, real inbox/outbox, publisher-confirmed delivery, correlation, duplicates, bounded retry, poison/exhausted DLQ, broker restart/reconnect |
| AI independence | `boundary/no-ai-dependency.test.ts` | No AI-service imports or custody-changing application scheduler |

### Privacy tests

| Criteria | Evidence |
|---|---|
| AC-P01, AC-P09 | HTTP response/event private-data guard, emitted-schema allowlists and global privacy property |
| AC-P02, AC-P03, AC-P14 | Cross-tenant/incorrect-subject HTTP checks, scoped reads, pure live disclosure conditions; nonparty pickup-detail denials audit the requested identifier without an unscoped lookup |
| AC-P04, AC-P05, AC-P07, AC-P08 | `privacy/grant-revocation.test.ts`: next-request failure after reassignment, removal, suspension, cancellation, failure, Hold and completion |
| AC-P06 | Grant expiry tests plus generated expiry/replacement disclosure failures |
| AC-P10 | Typed address-free successful/denied disclosure audits, grant association and denied-attempt counts |
| AC-P11 | Contract and error tests for no-store on disclosure, OTP, evidence and free-text responses |
| AC-P12 | Consent foreign-key constraints and 100 generated collector/consent/revocation cases |
| AC-P13 | Owner adapter failures and live disclosure dependency-failure HTTP checks; no cache fallback |

Successful disclosure tests use deterministic owner doubles. They verify the exact authorized private response, rather than passing it through the public private-data guard. Production pickup disclosure remains disabled pending ADR-0002; production drop-off disclosure also needs an authoritative location identifier contract.

### Impact acceptance

`impact-acceptance/impact-contract.test.ts` and the lifecycle suites verify:

- Reserved, handed-over, partner-collected, delivered, received and verified quantities remain separate.
- Every custody stage enforces its own bound and requires a discrepancy reason.
- Delivery alone records no primary completion impact.
- Recipient receipt produces one `DonationCompleted`, with `completionId` equal to the fulfillment identifier.
- Receipt/delivery/idempotency replays cannot double count; corrections emit separate append-only facts.
- Held receipt completes through the same completion path only after platform-authorized incident resolution.

These are fulfillment's acceptance contracts for downstream impact, not a claim that PL-010's impact application is complete.

## Optional property coverage

All property suites run at least 100 cases; pure domain properties run 1,000 cases. No optional property is intentionally skipped in the acceptance run.

| Design properties | Test evidence |
|---|---|
| 1, 9 | `integration/workflow-properties.test.ts`: replay/stale creation and authorization, full aggregate/history/inbox/audit/outbox rollback |
| 2, 4, 6, 7, 8, 10, 15 | `domain/properties.test.ts`: generated lifecycle sequences, OTP, decimal bounds/reconciliation, receipt-only completion, live disclosure, Hold derivation |
| 3, 18 | `integration/workflow-properties.test.ts`: 100 concurrent reassignments preserve one current assignment and complete same-timestamp history ordered by aggregate version |
| 5, 6, 7, 8 | `impact-acceptance/impact-contract.test.ts`: OTP material confinement, generated invalid bounds/reasons at all four custody steps, delivery/receipt replays |
| 10, 11, 12 | Domain disclosure properties and generated real collector grants, consent bindings, expiry/replacement next-request denial |
| 13, 14 | `adapters/evidence-properties.test.ts`: generated JPEG/PNG validation and EXIF removal; storage adapter rejection tests |
| 16, 17 | `integration/workflow-properties.test.ts`: arbitrary cross-tenant callers, forged admin flags, internal-token rejection and platform-only incident resolution |
| 19 | `contract/http.test.ts` and `messaging/events-writers.test.ts`: generated invalid/private inputs and allowlisted response/event shapes |
| 20 | `integration/workflow-properties.test.ts`: generated audited corrections and actual PostgreSQL rejection of adjustment updates/deletes |

## Migration and runtime gates

Fresh-container verification uses `tools/scripts/db/throwaway-postgres.mjs` and the real bootstrap SQL, followed by fulfillment `migrate deploy` twice and `migrate diff --exit-code`. It checks all five migrations, zero drift and append-only/runtime/cross-schema privileges. Only the created container is removed.

The build produces `apps/services/fulfillment-service/dist/server.mjs`. Keeping it under the service preserves resolution of external workspace/runtime dependencies. The built entry point was started against isolated migrated PostGIS with no shared RabbitMQ configuration; `/health` returned 200 and the mounted unauthenticated domain route returned 401. The temporary server and container were stopped afterward. Docker's production image separately generates the Prisma client during its build stage.

Business policy values remain unset in `.env.example`. Tests supply synthetic policies explicitly; passing tests does not approve their numeric values, accept an ADR, enable real private-address disclosure, or deliver frontend business screens.
