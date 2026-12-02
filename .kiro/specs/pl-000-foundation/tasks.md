# Implementation Plan: PL-000 Foundation

## Overview

Status: REVISION 2. The Product Owner approved the current documented assumptions and proposals on 2026-12-02. Tooling decisions are made: pnpm (exact pin), Node 24, Python 3.13. Final task verification and any external provisioning gates remain tracked below.
Cloud resources are never provisioned by these tasks. Task 18 is gated and needs separate approval.

Moved to PL-001 and not part of this list: Angular application shell, shared Angular libraries, PWA, Capacitor, Electron, platform adapters, translation setup, role navigation.

## Tasks

- [x] 1. Install a Node version manager, Node 24 and Python 3.13. Confirm the pnpm version and pin it exactly in `packageManager`. Add `.nvmrc`, `engines`, `.python-version`, `.editorconfig`. (R2)
- [x] 2. Repository hygiene: create `.gitignore` (node_modules, dist, coverage, env files except `.env.example`, Python virtualenvs, OS files) that does not ignore `.kiro`. Create a LICENSE placeholder (final license is decision D10). After approval, commit the `.kiro` and `docs` files. Verify with `git ls-files .kiro` and `git check-ignore .kiro`. (R1, R13, A10)
- [x] 3. Create the Nx workspace in the existing repo without overwriting README.md or history. Strict `tsconfig.base.json`. (R2, N4)
- [x] 4. Add Nx tags and boundary lint rules with a failing-import fixture. Add placeholder `web`, `mobile`, `desktop` projects with no-op build targets and a README pointing to PL-001. (R2, R3, A4, A12)
- [x] 5. Create `libs/contracts`: error envelope and event envelope JSON Schemas, validation script, per-service OpenAPI locations. (R6)
- [x] 6. Create `libs/backend/common`: config loader, JSON logger, correlation ID (HTTP and AMQP header), error envelope, health/ready router, metrics endpoint, graceful shutdown, service identity verifier interface. Unit tests. (R7, N3)
- [x] 7. Add outbox and inbox interfaces with in-memory doubles in `libs/backend/common`. Tests: published once after commit, duplicate eventId rejected. (R7, A11)
- [x] 8. Generate the gateway and seven Node service skeletons from the common library, each with Dockerfile, `/health`, `/ready`, `/metrics` and `openapi.yaml`. (R4, A2)
- [x] 9. OpenAPI validation: lint each `openapi.yaml`, check skeleton endpoint responses against the spec, and add an invalid-spec fixture that must fail. Wire into CI. (R8, A8)
- [x] 10. Gateway correlation ID propagation to one downstream service over HTTP, with a test. (A3)
- [x] 11. RabbitMQ topology definitions (exchange, queues, dead-letter queues). Integration test: correlation ID in a message header reaches the consumer logs and its emitted event, duplicate delivery gives one effect, a poison message reaches the dead-letter queue. (R12, A7)
- [x] 12. FastAPI skeleton: `/health`, `/ready`, `/metrics`, correlation ID middleware, Pydantic models, pytest, ruff. (R4)
- [x] 13. Register the Python service in Nx through `project.json` (lint, test, build via run-commands, tagged). Verify `nx affected` selects it when its files change, and use Python 3.13 in CI. (R5, A9)
- [x] 14. Docker Compose with PostGIS, Redis and RabbitMQ and health checks. (R9, A1)
- [x] 15. Database bootstrap SQL in `database/<service>/`: schema, runtime role (DML only), migration role (DDL only), grants, PostGIS extension. (R9, R10)
- [x] 16. Per-service Prisma baseline migration (outbox, inbox, append-only audit) run with the migration role over a direct connection. (R11)
- [x] 17. Database tests: runtime role cannot read another schema, cannot run DDL, cannot update or delete audit rows. Migration role cannot read another schema. (R10, A6)
- [x] 18. GATED, needs Product Owner approval to create a Supabase project: validate PostGIS, custom roles, Prisma with the pooler, Data API restriction and backup features on the chosen plan. Record results in ADR-0001. Skip if not approved. (risk)
- [x] 19. `.env.example` from the inventory with placeholders only. Confirm real env files are ignored. (R13)
- [x] 20. CI workflow with the gates in design.md section 18. (R14, A5)
- [x] 21. Lightweight `.kiro/hooks` for lint, typecheck and schema validation. They must not rewrite unrelated files.
- [x] 22. Write ADR-0004 (Angular cross-platform packaging), ADR-0005 (microservice boundaries and data ownership), ADR-0006 (reservation integrity), ADR-0007 (event reliability). ADR-0001 to 0003 already exist as Proposed. Update status of each ADR after review. (R15)
- [x] 23. Developer setup documentation and README setup section. Time a fresh setup against N1. (R16, N1)
- [x] 24. Run the full verification plan. Report real output, changed files, decisions and blockers. Stop for review before PL-001 and PL-002.

## Task Dependency Graph

```json
{
  "waves": [
    { "wave": 1, "tasks": [1, 22] },
    { "wave": 2, "tasks": [2, 3, 14] },
    { "wave": 3, "tasks": [4, 5, 6, 15, 19] },
    { "wave": 4, "tasks": [7, 8, 12, 16, 21] },
    { "wave": 5, "tasks": [9, 10, 13, 17, 18] },
    { "wave": 6, "tasks": [11, 20] },
    { "wave": 7, "tasks": [23] },
    { "wave": 8, "tasks": [24] }
  ],
  "dependencies": {
    "2": [1],
    "3": [1],
    "4": [3],
    "5": [3],
    "6": [3],
    "7": [6],
    "8": [5, 6],
    "9": [8],
    "10": [8],
    "11": [7, 8, 14],
    "12": [1],
    "13": [3, 12],
    "14": [1],
    "15": [14],
    "16": [15],
    "17": [16],
    "18": [15],
    "19": [14],
    "20": [9, 11, 13, 17],
    "21": [4, 5],
    "23": [20],
    "24": [2, 4, 10, 18, 19, 21, 22, 23]
  }
}
```

## Notes

- Task 18 is optional and gated. Task 24 treats it as satisfied when skipped without approval.
- The dependency graph is derived from the task descriptions. Adjust it if the design changes.
- Task 12 uses Python 3.13 from task 1 and does not need Nx until task 13.

### Traceability

| Requirement | Tasks |
|---|---|
| R1 | 2 |
| R2 | 1, 3, 4 |
| R3 | 4 |
| R4 | 8, 12 |
| R5 | 13 |
| R6 | 5 |
| R7 | 6, 7 |
| R8 | 9 |
| R9 | 14, 15 |
| R10 | 15, 17 |
| R11 | 16 |
| R12 | 11 |
| R13 | 2, 19 |
| R14 | 20 |
| R15 | 22 |
| R16 | 23 |
| A1 to A12 | A1:14, A2:8, A3:10, A4:4, A5:20, A6:17, A7:11, A8:9, A9:13, A10:2, A11:7, A12:4 |
