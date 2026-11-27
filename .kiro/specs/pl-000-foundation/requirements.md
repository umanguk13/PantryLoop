# Requirements Document

## Introduction

PL-000 establishes the product baseline, architecture and engineering foundation for PantryLoop: an Nx monorepo, shared backend libraries, service skeletons, local infrastructure, CI, observability and documentation. It contains no feature logic.

Status: REVISION 2, corrections applied after the Product Owner review. Waiting for Product Owner approval. No PL-000 task has been executed.

## Glossary

- **PL-000 / PL-001**: Spec identifiers. PL-000 is this foundation spec. PL-001 holds the Angular application shell and the Capacitor and Electron applications.
- **Nx**: The monorepo build and task orchestration tool.
- **Service skeleton**: A deployable service with health, readiness and metrics endpoints, logging, correlation ID middleware and an OpenAPI file, but no feature logic.
- **Correlation ID**: An identifier carried through HTTP requests and RabbitMQ message headers so logs and events can be traced end to end.
- **Error envelope / Event envelope**: The standard JSON Schemas for API errors and for published events, held in `libs/contracts`.
- **Outbox / Inbox**: Database tables and interfaces that give reliable event publication and duplicate-free consumption.
- **Runtime role / Migration role**: Per-service database roles. The runtime role has DML on its own schema only. The migration role has DDL on its own schema only.
- **Dead-letter queue**: A RabbitMQ queue that receives messages that cannot be processed.
- **ADR**: Architecture Decision Record, stored in `docs/architecture/adr`.
- **Product Owner**: The person who approves decisions recorded in this document.

## Requirements

### Scope
In PL-000:
- Nx monorepo foundation with enforced module boundaries.
- Minimal placeholder Nx projects for `web`, `mobile` and `desktop`, only so the workspace validates. No Angular, Capacitor or Electron application code.
- Shared backend foundation (`libs/backend/common`, `libs/contracts`).
- API Gateway and seven Node service skeletons. Python FastAPI AI service skeleton.
- Docker Compose, database roles, baseline migrations, CI, observability foundations.
- Steering files, ADRs, developer setup.

Moved to PL-001 (not in PL-000): complete Angular application shell, shared Angular libraries, PWA, Capacitor mobile application, Electron desktop application, platform adapters, translation setup, role navigation.

### Repository reconnaissance (inspected facts)
- Branch `main`, tracking `origin/main` (github.com/umanguk13/PantryLoop). One commit ("Initial commit").
- Files at inspection time: `README.md` only. No code, package files, `.env`, CI or `.kiro`. The `.kiro` and `docs` folders created during planning are untracked.
- Tooling present: Node v26.13.1, npm 11.5.2, pnpm 12.5.1, Docker 29.8.1.
- Tooling absent: Python (Windows Store stub only), Nx, Angular CLI.

### Decisions recorded (Product Owner)
| Topic | Decision |
|---|---|
| Package manager | pnpm, exact version pinned (proposed 12.5.1, confirmed in task 1) |
| Node.js | 24 (maintenance LTS since 2026-10-20, supported to 2028-04-30) |
| Python | 3.13 |
| Cloud and region | AWS ap-south-1 |
| Budget | 15,000 INR per month target, 20,000 INR per month planning ceiling |
| Database | Supabase PostgreSQL (Mumbai) preferred, subject to PostGIS and database-role validation. Fallback RDS |
| Deployment | Single EC2 with Docker Compose acceptable for hackathon demonstration only. No Kubernetes in Phase 1 |
| Provisioning | No cloud resources are provisioned without explicit approval |
| Fulfillment spelling | `fulfillment` in code, paths, schemas, events, identifiers |
| Self-collection address | Donor approval required by default before exact address release |
| Phase 1 delivery assignment | Admin-assisted assignment allowed |
| PL-000 versus PL-001 | Frontend app scaffolding moved to PL-001 |

### Gaps and risks
- Python is not installed. Task 1 installs it.
- Node 26 is installed locally and Node 24 is pinned. A version manager is required.
- Supabase database use is unvalidated for: PostGIS, custom roles with least privilege, pooler behavior with Prisma, Data API exposure, backup features on the chosen plan. Validation is a gated task needing approval to create a Supabase project.
- Eight Node deployables plus one Python service is large for a hackathon. Mitigation: skeletons only in PL-000.
- Staging and production separation on one budget is unresolved (decision D11).

### User stories
1. As a developer, I can clone the repo, run one setup command and start PostgreSQL/PostGIS, Redis and RabbitMQ locally.
2. As a developer, I see a documented monorepo layout and service boundaries so I know where code belongs.
3. As a reviewer, I can read steering files and ADRs that record locked decisions and open proposals.
4. As a reviewer, CI blocks changes that fail format, lint, typecheck, test, contract validation or build.
5. As an operator, every service exposes health, readiness and metrics endpoints and logs with a correlation ID that also follows RabbitMQ messages.
6. As a security reviewer, each service has separate runtime and migration database roles, and no service can read another's schema.

### Functional requirements
- R1. `.kiro/steering` has the eight steering files, and `.kiro` is tracked by Git and not ignored.
- R2. Nx workspace matches the target tree in `structure.md`, with module boundaries enforced by tags and lint.
- R3. Placeholder Nx projects `web`, `mobile` and `desktop` exist with a no-op build target and a README pointing to PL-001.
- R4. Skeletons for the gateway and seven Node services: Express, Dockerfile, `/health`, `/ready`, `/metrics`, structured logging, correlation ID middleware, safe error envelope, `openapi.yaml`. FastAPI skeleton with `/health`, `/ready`, `/metrics`, correlation ID middleware and Pydantic models.
- R5. The Python service is a registered Nx project (`project.json` run-commands targets) so it takes part in `nx affected`.
- R6. `libs/contracts` holds the error envelope and event envelope JSON Schemas, a validation script and per-service OpenAPI locations.
- R7. `libs/backend/common` provides: config loader, JSON logger, correlation ID (HTTP and AMQP), error envelope, health/ready router, metrics endpoint, graceful shutdown, outbox and inbox interfaces with in-memory test doubles, and a service identity verification interface.
- R8. OpenAPI skeleton per Node service and the gateway, linted in CI. Runtime responses of skeleton endpoints are checked against the spec.
- R9. Docker Compose starts PostgreSQL+PostGIS, Redis and RabbitMQ with health checks. Bootstrap SQL creates, for each service, a schema, a runtime role and a separate migration role.
- R10. Runtime role has DML on its own schema only and no DDL. Migration role has DDL on its own schema only. Neither can read another service's schema.
- R11. Per-service Prisma baseline migration creates outbox, inbox and append-only audit tables. The audit table grants insert and select only to the runtime role.
- R12. RabbitMQ definitions create a topic exchange, consumer queues and dead-letter queues.
- R13. `.env.example` lists every variable. `.gitignore` exists. A LICENSE placeholder exists until the license is chosen.
- R14. CI runs format, lint, typecheck, tests, OpenAPI and event schema validation, migration validation, dependency audit and affected builds including the Python service.
- R15. ADRs 0001 to 0007 exist in `docs/architecture/adr`. ADR-0001 to 0003 are written in this revision. 0004 to 0007 are written in task 22.
- R16. Developer setup documentation and updated README.

### Non-functional requirements
- N1. Fresh clone to running infrastructure within 15 minutes on a machine with Docker and Node (target, unconfirmed, see D7).
- N2. No service imports another service's code or ORM models (lint-enforced).
- N3. All logs are JSON with a correlation ID and contain no tokens or private data.
- N4. Strict TypeScript across all Node projects.
- N5. No cloud resources are provisioned.

### Acceptance criteria
- A1. `docker compose up` brings PostgreSQL/PostGIS, Redis and RabbitMQ to healthy.
- A2. Each service `/health` returns 200, `/ready` reflects dependency state and `/metrics` returns metrics.
- A3. A request through the gateway carries one correlation ID into downstream service logs.
- A4. A lint rule fails a deliberate cross-service import in a test fixture.
- A5. CI passes on a clean branch, reported with real output.
- A6. Database tests prove: a runtime role cannot read another service's schema, cannot run DDL, and cannot update or delete audit rows. A migration role cannot read another service's schema.
- A7. A correlation ID in a RabbitMQ message header appears in the consumer's logs and in events it emits. Duplicate delivery produces one effect. A poison message reaches the dead-letter queue.
- A8. OpenAPI linting passes for every Node service and the gateway. A deliberately invalid spec fails CI.
- A9. Changing a file under `services/ai-intelligence-service` makes `nx affected` select that project.
- A10. `git ls-files .kiro` lists every steering and spec file. `git check-ignore .kiro` returns nothing.
- A11. Outbox and inbox interface tests pass using the in-memory doubles: outbox rows are published once after commit, inbox rejects duplicate eventId.
- A12. `web`, `mobile` and `desktop` placeholders pass `nx build` as no-ops.

### Failure modes handled in PL-000
RabbitMQ unavailable (outbox keeps rows, `/ready` reports degraded). PostgreSQL unavailable (`/ready` fails). Redis unavailable (`/ready` reports degraded, behavior of rate limits is decided in PL-002). Duplicate event (inbox skips). Poison message (dead-letter queue). Missing correlation ID (generate one and return it). Invalid configuration (service refuses to start). Failed migration (transactional, restore procedure in design.md).

### Out of scope
Feature logic (auth, donations, reservations, matching, AI behavior), Angular application, Capacitor and Electron applications, platform adapters, production deployment, provisioning cloud resources, mobile and desktop release builds (PL-014).

### Open decisions for Product Owner
Resolved: package manager, Node, Python, cloud region, budget currency and period, single-host demo, naming, address approval default, admin-assisted delivery assignment, PL-000/PL-001 split.

Still open:
- D7. Is the 15-minute setup target (N1) acceptable?
- D9. Where to host the consolidated audit read model and admin dashboard read models. Proposal: Impact Service. This widens the blueprint's Impact Service responsibility, so it needs approval.
- D10. License choice. A placeholder is used until decided.
- D11. Staging versus production under the budget. Options are in ADR-0001.
- D12. Move to Node 26 LTS later? Not needed now.

Reserved for later specs by the blueprint (no values set here): timeouts and reminders, cancellation windows, no-show policy, OTP format and limits, evidence rules, food categories, service-area and distance rules, matching weights, incident workflow, retention, notification scope, SLOs, state transition and actor matrix, signed-URL expiry value.
