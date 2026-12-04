# Implementation Plan: PL-013 Security Assessment and Release/Deployment Readiness

## Overview

Status: Proposed, waiting for Product Owner approval of `requirements.md`, `design.md` and this file, and specifically of the open decisions OD-01 to OD-12 in `requirements.md`, starting with OD-05/OD-01 (approval of a container-scanning tool and its failure severity). No task is complete. Implementation language is TypeScript (Node 24, plain scripts under `tools/scripts`, matching the existing `tools/scripts` style) for every script and test; the documents are Markdown. No language-selection question is needed because every existing analogous script in the repository is already plain Node/TypeScript with `node:test`.

This plan extends work already delivered in PL-000 through PL-003 without changing any accepted decision there. It adds no domain microservice, no Prisma schema, no database role and no HTTP route. It uses PL-003's delivered privacy/tenant-isolation tests and PL-002's delivered Gateway internal-route-blocking behavior as the concrete targets for several verification tasks; where a task needs PL-007, PL-008, PL-011 or PL-012 (not yet delivered), it is marked BLOCKED and the task records the result as "blocked, named spec" in the traceability table rather than inventing a stand-in test against nothing. This spec installs no new package before Product Owner approval (OD-05), runs no migration against a real environment, and provisions no cloud resource.

### Task type legend

Every sub-task starts with one of these tags. A task has exactly one primary tag. A task may also name a gate.

- **REQUIRED**: must be done for PL-013 to be complete. Includes every verification task this spec can run against code already delivered through PL-003.
- **OPTIONAL**: marked with `*` after the checkbox. Property-based tests that add confidence but do not gate completion. A skipped optional task is recorded in the checkpoint report.
- **BLOCKED**: cannot be finished until a named dependency exists (another spec's delivered route/table, or a Product Owner decision). The task names which part is blocked and records the current state (e.g., "runs in report-only mode") rather than doing nothing silently.
- **PO-APPROVAL**: needs an explicit Product Owner decision before the work starts (new dependency, new CI variable, policy value). The task names the OD identifier.

Gates use the identifiers of `requirements.md` (for example `OD-01`). A gate on a policy value never means "invent a default"; the code or CI job runs in report-only/non-blocking mode until the Product Owner supplies the value.

## Tasks

- [ ] 1. Threat model and security documentation foundation
  - [ ] 1.1 [REQUIRED] Write the threat model document
    - Depends on: none
    - Create `docs/security/threat-model.md` with one section per trust boundary (Gateway, each of the seven delivered Node services, the AI service, web/Capacitor/Electron clients) and the ADR-0002 disclosure flow as its own section. Each section has a table of `Threat (STRIDE category) | Description | Mitigation or Open Decision`, citing `security.md`, the relevant ADR, or a PL spec section instead of restating private design detail. Includes a maintenance note stating this file is the one to update when a later spec adds a trust boundary
    - Files: `docs/security/threat-model.md`
    - Acceptance: AC-001, AC-002
    - _Requirements: FR-001, FR-002, FR-003, FR-004, FR-005, SEC-006_
  - [ ] 1.2 [REQUIRED] Create the scan-exception register
    - Depends on: none
    - Create `docs/security/scan-exceptions.md` with the column headers `Finding | Tool | Reviewer | Reason | Recorded date | Expiry date` and an explanatory paragraph describing when an entry is added (a `pnpm audit`, `pip-audit` or Container_Scan finding accepted as risk rather than fixed immediately) and that expiry is not yet automatically enforced (OD-02)
    - Files: `docs/security/scan-exceptions.md`
    - _Requirements: FR-035, OD-02_

- [ ] 2. Production configuration validator (pure core, property-tested)
  - [ ] 2.1 [REQUIRED] Implement `validateProductionConfig`
    - Depends on: none
    - Create `tools/scripts/security/validate-production-config.mjs` exporting the pure function from the design (`ConfigFinding`, `ConfigValidationRules`, `validateProductionConfig`). Derive `requiredKeys` as a named constant from `.env.example`'s "Shared", database connection, Redis/RabbitMQ and Supabase-Auth technical sections (list the exact variable names in a code comment, matching `.env.example`). Derive `placeholderPatterns` from the literal placeholder strings already in `.env.example` (`local-dev-only-*`, `<...>`-bracketed values)
    - Implement the `NODE_ENV === "development"` and CORS-wildcard checks as additional finding codes in the same function
    - Files: `tools/scripts/security/validate-production-config.mjs`
    - _Requirements: FR-100, FR-101, FR-102, FR-103, SEC-004_
  - [ ] 2.2 [REQUIRED] Add the CLI wrapper
    - Depends on: 2.1
    - Add a `main()` that reads `process.env` (default) or a `--file <path>` JSON/`.env`-shaped file, calls `validateProductionConfig`, prints the findings (variable names and codes only, never a value) and exits non-zero when any finding exists
    - Files: `tools/scripts/security/validate-production-config.mjs` (same file, CLI section)
    - Register as `pnpm validate:production-config` in root `package.json`
    - _Requirements: FR-103, API-002, NFR-003_
  - [ ] 2.3 [REQUIRED] Write unit tests for the validator
    - Depends on: 2.1
    - Cases: empty config (all required keys missing), fully valid config (zero findings), exact `.env.example` placeholder values present, `NODE_ENV=development`, wildcard CORS origin, a config with several distinct issues all reported together
    - Files: `tools/scripts/security/validate-production-config.test.mjs`
    - Acceptance: AC-029, AC-030, AC-031, AC-032
    - _Requirements: FR-100, FR-101, FR-102, FR-103_
  - [ ]* 2.4 [OPTIONAL] Write property tests for the validator
    - Depends on: 2.1
    - **Property 1: Production config validator finds exactly the real issues, and never leaks a value**
    - **Property 2: Config validator flags insecure defaults consistently**
    - **Validates: Requirements FR-100, FR-101, FR-102, FR-103**

- [ ] 3. Extended secret scanner for deployment artifacts
  - [ ] 3.1 [REQUIRED] Extract or reuse the existing secret-pattern set
    - Depends on: none
    - Inspect `tools/scripts/frontend-secret-scan.mjs`. If its pattern list is already exported as a reusable value, import it; if not, extract the pattern list into a small shared module (e.g., `tools/scripts/security/secret-patterns.mjs`) with no behavior change to the existing frontend scan, and update `frontend-secret-scan.mjs` to import from it
    - Files: `tools/scripts/security/secret-patterns.mjs` (new, only if extraction is needed), `tools/scripts/frontend-secret-scan.mjs` (import only, no behavior change)
    - Tests: existing `tools/scripts/frontend-secret-scan.test.mjs` continues to pass unmodified
    - _Requirements: FR-034, SEC-002_
  - [ ] 3.2 [REQUIRED] Implement `scanForSecrets` and add deployment-relevant patterns
    - Depends on: 3.1
    - Create `tools/scripts/security/scan-deploy-secrets.mjs` exporting the pure `scanForSecrets` function from the design. Add pattern entries for an SSH private-key header, an AWS-access-key shape, and a generic `password=`/`secret=` assignment, in addition to the imported/reused patterns
    - Files: `tools/scripts/security/scan-deploy-secrets.mjs`
    - _Requirements: FR-034_
  - [ ] 3.3 [REQUIRED] Add the CLI wrapper and CI registration
    - Depends on: 3.2
    - Add a `main()` that walks `infrastructure/`, `tools/scripts/deploy/`, `tools/scripts/security/` and `docs/deployment/`, calls `scanForSecrets` per file, prints file/line/pattern-name findings only, and exits non-zero on any finding
    - Register as `pnpm scan:deploy-secrets` in root `package.json`. Add a step calling it to the existing `frontend-platform` job's secret-scan step area in `.github/workflows/ci.yml` (one new `run:` line, no job restructuring)
    - Files: `tools/scripts/security/scan-deploy-secrets.mjs` (CLI section), `package.json`, `.github/workflows/ci.yml`
    - _Requirements: SEC-002, FS-008_
  - [ ] 3.4 [REQUIRED] Write unit tests for the scanner
    - Depends on: 3.2
    - Fixtures: literal AWS-key-shaped string, JWT-shaped string, `password=` assignment, SSH private-key header, and a clean file with zero findings. Assert no finding's fields contain the matched substring
    - Files: `tools/scripts/security/scan-deploy-secrets.test.mjs`
    - Acceptance: AC-014
    - _Requirements: FR-034, FS-008_
  - [ ]* 3.5 [OPTIONAL] Write a property test for the scanner
    - Depends on: 3.2
    - **Property 3: Secret scanner never echoes a matched value**
    - **Validates: Requirements FR-034, SEC-002**

- [ ] 4. Checkpoint: configuration and secret-scanning tools
  - Ensure all tests pass, ask the user if questions arise. Run format, lint, strict typecheck and the new unit/property tests. Report the actual output and list any skipped optional task.

- [ ] 5. Database security verification (extends existing suite)
  - [ ] 5.1 [REQUIRED] Add the cross-schema denial loop
    - Depends on: none (extends an existing file)
    - Extend `tools/scripts/db/database-privileges.test.mjs` with a loop over every ordered pair `(serviceA, serviceB)` of bootstrapped schemas where `serviceA !== serviceB`: `serviceA_rt` attempts `SELECT` on a known table in `serviceB`'s schema and must fail with SQLSTATE `42501`; `serviceA_mig` attempts `CREATE TABLE`/`ALTER TABLE` in `serviceB`'s schema and must fail the same way. Reuse the existing `clients`, `rt()`/`mig()` helpers already in the file; do not duplicate the throwaway-container setup
    - Files: `tools/scripts/db/database-privileges.test.mjs`
    - Acceptance: AC-015, AC-016, AC-017
    - _Requirements: FR-040, FR-041, FR-042_
  - [ ] 5.2 [REQUIRED] Generalize the append-only-table check beyond `audit_event`
    - Depends on: none (extends an existing file)
    - Replace the file's current hard-coded `audit_event`-only UPDATE/DELETE denial check with a loop over a named, exported list of append-only table names per service (currently `audit_event` for every delivered service; PL-003's design names `status_history`, `membership_history`, `consent_record`, `capability_version` for the `organization` schema once its migration exists). Keep the list in one place so a later PL spec's migration only needs to add its table names to it
    - Files: `tools/scripts/db/database-privileges.test.mjs`, `tools/scripts/db/common.mjs` (if the list belongs there)
    - Acceptance: AC-018
    - _Requirements: FR-043_
  - [ ] 5.3 [REQUIRED] Confirm the PUBLIC/anon/authenticated lockdown statements are present in every bootstrap file
    - Depends on: none
    - Add a small structural test that parses every `database/<service>/bootstrap.sql` and `database/_shared/*.sql` file and asserts the PUBLIC-revocation and `anon`/`authenticated`-revocation statements from `database/_shared/00-admin.sql` are included (via the shared template), for every service directory present under `database/`
    - Files: `tools/scripts/db/bootstrap-lockdown.test.mjs`
    - _Requirements: FR-044_
  - [ ] 5.4 [REQUIRED] Run and report the extended database suite
    - Depends on: 5.1, 5.2, 5.3
    - Run `pnpm test:db` locally against the Compose/throwaway PostGIS container and report actual pass/fail output in the task completion note, consistent with the "Reporting" rule in `testing.md`
    - _Requirements: SEC-003, `testing.md` Database tests_

- [ ] 6. Gateway and per-service authentication verification
  - [ ] 6.1 [REQUIRED] Enumerate internal routes and assert Gateway 404
    - Depends on: none
    - For every delivered service's `openapi.yaml`, extract its `/internal/v1` route list (or confirm the design document's internal route inventory where `openapi.yaml` is not yet authored for a service) and add table-driven cases to the Gateway's existing internal-route-blocking test (extend, do not duplicate, the file implementing `R2`) asserting 404 for each real path, including a percent-encoded variant
    - Files: `apps/api-gateway/tests/app.test.ts` (extend) or a new `apps/api-gateway/tests/internal-routes-pl013.test.ts` if extending the existing file is impractical without restructuring it
    - Acceptance: AC-004
    - _Requirements: FR-011_
  - [ ] 6.2 [REQUIRED] Assert protected-route rejection for every delivered service
    - Depends on: none
    - For each delivered Node service, add or confirm one test (reusing the service's own shared `AuthProvider` test double) asserting that a request with no token, an expired token, and a token with `role !== "authenticated"` is rejected on at least one of that service's protected `/api/v1` routes. Where the service already has this test (PL-003's organization-service), cite the existing file in the traceability table instead of duplicating it; add it only for a service missing the check
    - Files: per-service `tests/` directory, only where the check is missing
    - Acceptance: AC-005
    - _Requirements: FR-012_
  - [ ]* 6.3 [OPTIONAL] Write a property test for token-shape rejection
    - Depends on: 6.2
    - Generate malformed token shapes (missing `sub`, wrong `role`, expired `exp`, disallowed algorithm) against one representative service's middleware and assert every generated malformed shape is rejected and every well-formed shape with the right claims is accepted
    - **Validates: Requirements FR-012, SEC-001 (architecture.md), SEC-002**
  - [ ] 6.4 [REQUIRED] Static review of Supabase Storage bucket privacy and OTP hashing
    - Depends on: none
    - Review PL-003's document-storage design/code (`infrastructure/storage/*`) and confirm, by static code and config reading (no live Supabase call), that the bucket is treated as private and access is only through signed URLs issued server-side; record the finding in the traceability table. If any OTP-handling code exists anywhere in the repository by this point, confirm it stores only a hash; otherwise record "not yet applicable, no OTP code exists" rather than fabricating a check
    - Files: none (review recorded in `docs/security/threat-model.md`'s disclosure-flow section and the traceability table in `tasks.md`)
    - Acceptance: AC-006 (bundle secret scan is covered by task 3)
    - _Requirements: FR-013, FR-014_

- [ ] 7. PL-003 privacy verification extension
  - [ ] 7.1 [REQUIRED] Extend PL-003's marketplace/public-profile payload test with varied fixtures
    - Depends on: none (PL-003 delivered)
    - Add fixture variation (several distinct exact-address/exact-coordinate values) to PL-003's existing public-profile/marketplace-shaping test so the assertion "no exact address or coordinate appears" is checked against more than one fixture, without rewriting the existing test's structure
    - Files: `apps/services/organization-service/tests/` (extend the existing privacy test file)
    - Acceptance: AC-007
    - _Requirements: FR-020_
  - [ ] 7.2 [REQUIRED] Confirm `no-store` header and audit-write coverage across PL-003's documented private-data routes
    - Depends on: none
    - Build the enumerated list of PL-003 routes documented as returning Private_Location/Private_Contact data (from `requirements.md`'s API route inventory) and confirm each has an existing test for the `Cache-Control: no-store` header and a corresponding `audit_event` row; add the missing assertion only where PL-003's existing tests do not already cover a route, citing existing coverage otherwise
    - Files: `apps/services/organization-service/tests/` (extend only where a gap exists)
    - Acceptance: AC-008, AC-009
    - _Requirements: FR-021, FR-022_
  - [ ] 7.3 [BLOCKED] Record ADR-0002-dependent privacy tests as blocked
    - Depends on: none. Blocked on PL-007 and PL-008 (not yet delivered)
    - Add an explicit entry to the traceability table (task 14) for every `testing.md` privacy test that depends on the `LocationAccessGrant` flow (grant expiry, revocation, reassignment, removed-member access loss on a task, cancelled-task exposure), each marked "blocked, PL-007/PL-008" rather than given a stub implementation
    - Files: none (table entry only, in `tasks.md` section 14)
    - Acceptance: AC-010
    - _Requirements: FR-023_

- [ ] 8. Checkpoint: database, gateway and privacy verification
  - Ensure all tests pass, ask the user if questions arise. Report the actual output of `pnpm test:db`, the Gateway test suite, and the organization-service test suite, and list every blocked item recorded in section 7.3.

- [ ] 9. Dependency and container scanning
  - [ ] 9.1 [REQUIRED] Document the existing Dependency_Scan exception process
    - Depends on: 1.2
    - Add a short section to `ci.yml`'s existing `audit` job comment block (or a linked doc) explaining that a `pnpm audit --audit-level=high` or `pip-audit --strict` finding must either be fixed or recorded in `docs/security/scan-exceptions.md` before being otherwise ignored; no code change to the job's pass/fail behavior (it already fails the build)
    - Files: `.github/workflows/ci.yml` (comment only), `docs/security/scan-exceptions.md` (reference)
    - _Requirements: FR-030, FR-035_
  - [ ] 9.2 [PO-APPROVAL] Approve the container-scanning tool
    - Depends on: none (Product Owner decision OD-05/OD-01)
    - Record the Product Owner's tool choice (Trivy proposed in `design.md`) and failure-severity decision (or explicit deferral to report-only) in `requirements.md`'s open-decisions section and in this task's completion note. No package is installed until this approval
    - _Requirements: OD-01, OD-05, OD-08_
  - [ ] 9.3 [BLOCKED] Add the `container-scan` CI job
    - Depends on: 9.2 (tool choice approved; severity may still be deferred, in which case the job runs report-only per FR-033)
    - Add the `container-scan` job to `.github/workflows/ci.yml` with the matrix of all nine Container_Images, building each from its existing Dockerfile and running the approved scanner. Gate the `exit-code`/`severity` behavior on a GitHub Actions repository variable (`vars.CONTAINER_SCAN_FAIL_SEVERITY`) left unset until OD-01/OD-08 is decided, exactly as shown in `design.md`
    - Files: `.github/workflows/ci.yml`
    - Acceptance: AC-012, AC-013
    - _Requirements: FR-031, FR-032, FR-033, SEC-001, FS-001, FS-002_

- [ ] 10. Dockerfile hardening review
  - [ ] 10.1 [REQUIRED] Review every delivered Dockerfile and add a structural test
    - Depends on: none
    - Write a table-driven `node:test` that parses each of the nine existing Dockerfiles (`apps/api-gateway/Dockerfile`, the seven `apps/services/*/Dockerfile`, `services/ai-intelligence-service/Dockerfile`) and asserts a non-root `USER` directive, a `HEALTHCHECK` instruction, and a minimal base image tag (`node:24-alpine` or `python:3.13-slim`) are present
    - Files: `tools/scripts/security/dockerfile-hardening.test.mjs`
    - Acceptance: AC-025
    - _Requirements: FR-085, SEC-007_
  - [ ] 10.2 [REQUIRED] Correct any Dockerfile found missing a required directive
    - Depends on: 10.1
    - If task 10.1's test fails for any Dockerfile, add only the missing directive(s), preserving the file's existing `HEALTHCHECK` command shape and build-layer ordering; if no Dockerfile is missing anything (as sampled during design), record that outcome in the task completion note instead of making an unnecessary change
    - Files: the specific Dockerfile(s) found missing a directive, if any
    - _Requirements: FR-085, SEC-007, DO-002_

- [ ] 11. Checkpoint: scanning and image hardening
  - Ensure all tests pass, ask the user if questions arise. Report the actual output of the Dockerfile hardening test and the container-scan job's first run (report-only if severity is unset).

- [ ] 12. Backup, restore and disaster recovery
  - [ ] 12.1 [REQUIRED] Implement the backup/restore script
    - Depends on: none
    - Create `tools/scripts/db/backup-restore.mjs` per the design's step sequence: start a source throwaway PostGIS container, bootstrap one service's schema and role, seed synthetic fixture rows (clearly prefixed, e.g. `SYNTHETIC_FIXTURE_`), `pg_dump`, start a fresh target throwaway container, bootstrap it, restore the dump, re-apply role/privilege bootstrap, assert row-count and sampled-content parity, and assert restored role privilege behavior matches `database-privileges.test.mjs`'s expectations for a fresh bootstrap. Honor `PANTRYLOOP_DB_TESTS_SKIP_WITHOUT_DOCKER` and `PANTRYLOOP_DB_TESTS_KEEP`, reusing `throwaway-postgres.mjs`
    - Files: `tools/scripts/db/backup-restore.mjs`
    - Register as `pnpm db:backup-restore-test` in root `package.json`, documented as on-demand, not a default CI gate
    - Acceptance: AC-019
    - _Requirements: FR-050, FR-051, FR-052, PRV-002, FS-003_
  - [ ] 12.2 [REQUIRED] Run the backup/restore script and report actual output
    - Depends on: 12.1
    - Execute `pnpm db:backup-restore-test` locally and report the actual pass/fail output, row counts and sampled content comparison in the task completion note
    - _Requirements: FR-050, FR-051_
  - [ ] 12.3 [REQUIRED] Write the disaster recovery runbook
    - Depends on: 12.1
    - Create `docs/deployment/disaster-recovery.md` with one section per scenario (compute loss, database loss, broker loss, secret compromise), each with Detection/Procedure/Verification/Open-decisions subsections. The database-loss section references `pnpm db:backup-restore-test` as the tested procedure. The secret-compromise section lists the rotation steps for every secret class in `.env.example` (database role passwords, Supabase keys, service-identity keys, OTP hash secret) by name only, with no real value, and states which command rotates each (`pnpm db:bootstrap` for database role passwords, re-issuing a Supabase key via its dashboard, etc.). States explicitly that no RPO/RTO value is committed (OD-04) and no backup schedule is committed (OD-03)
    - Files: `docs/deployment/disaster-recovery.md`
    - Acceptance: AC-020
    - _Requirements: FR-060, FR-061, FR-062, SEC-005_

- [ ] 13. Observability review and alert catalog
  - [ ] 13.1 [REQUIRED] Confirm health/ready/metrics presence and classification per service
    - Depends on: none
    - For each delivered service, confirm (by reading its `src/observability/*.ts` and its `/health`/`/ready` route wiring, and by running the service locally or its existing tests) that `/health`, `/ready` and `/metrics` exist and that `/ready` classifies each dependency as critical (fails readiness) or non-critical (degrades it), matching the `DependencyCheck` pattern already used by the Gateway and `organization-service`. Add a missing test only where a service lacks one; otherwise cite the existing test
    - Files: per-service `tests/` directory, only where a gap exists
    - Acceptance: AC-021
    - _Requirements: FR-070_
  - [ ] 13.2 [REQUIRED] Confirm redaction coverage and add a regression test for any gap
    - Depends on: none
    - Run each delivered service's existing logger/redaction tests (or `libs/backend/common`'s own `config-logger.test.ts`) and confirm every service uses the shared `createLogger`/`redact` functions rather than a bespoke logger. If a service is found logging a field not covered by `libs/backend/common/src/redaction.ts`'s pattern, add a regression test demonstrating the gap and a minimal pattern addition to `redaction.ts` to close it
    - Files: `libs/backend/common/src/redaction.ts` (only if a gap is found), `libs/backend/common/src/config-logger.test.ts` (regression test, only if a gap is found)
    - _Requirements: FR-071_
  - [ ] 13.3 [REQUIRED] Cite the existing correlation-ID propagation test
    - Depends on: none
    - Identify the existing test(s) proving HTTP `x-correlation-id` and RabbitMQ `correlationId` header propagation across at least one cross-service flow (e.g., `apps/api-gateway/tests/correlation.test.ts`, `libs/backend/common/src/messaging-amqp.integration.test.ts`) and record them in the traceability table rather than writing a new test
    - Files: none (traceability table entry only)
    - _Requirements: FR-072_
  - [ ] 13.4 [REQUIRED] Write the alert-rule catalog
    - Depends on: none
    - Add an "Alert rules" section to `docs/deployment/disaster-recovery.md` or a new `docs/deployment/alerting.md` listing, by condition only (no threshold number, no paging product), at minimum: `/ready` reporting a critical dependency as failing, a message reaching a dead-letter queue, an `audit_event` insert failure, and a `container-scan` failure on a published image. States that notification channel and paging mechanism are open decisions (OD-06)
    - Files: `docs/deployment/alerting.md`
    - Acceptance: AC-022
    - _Requirements: FR-073, FR-074_

- [ ] 14. Release-readiness aggregation (pure core, property-tested) and checklist
  - [ ] 14.1 [REQUIRED] Implement `aggregateReadiness`
    - Depends on: none
    - Create `tools/scripts/release/release-readiness.mjs` exporting the pure `ChecklistItem`/`OverallReadiness`/`aggregateReadiness` function from the design
    - Files: `tools/scripts/release/release-readiness.mjs`
    - _Requirements: FR-090, FR-092_
  - [ ] 14.2 [REQUIRED] Write unit tests for the aggregation function
    - Depends on: 14.1
    - Cases: zero items, all-pass, all-not-applicable, one mandatory item failing among many passing non-mandatory items, one non-mandatory item failing among all-passing mandatory items (must still be "ready")
    - Files: `tools/scripts/release/release-readiness.test.mjs`
    - Acceptance: AC-026, AC-027
    - _Requirements: FR-092_
  - [ ]* 14.3 [OPTIONAL] Write a property test for the aggregation function
    - Depends on: 14.1
    - **Property 4: Readiness aggregation is mandatory-item-dominant**
    - **Validates: Requirements FR-092, FR-090**
  - [ ] 14.4 [REQUIRED] Implement the CLI wrapper that builds real checklist items
    - Depends on: 14.1, 5.4, 6.1, 6.2, 9.3, 10.1, 12.2
    - Add a `main()` that shells out to the existing checkable commands (`pnpm format`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm validate:openapi`, `pnpm db:validate-migrations`, `pnpm test:db`, `pnpm audit --audit-level=high`, `pip-audit --strict`, `pnpm scan:deploy-secrets`, `pnpm validate:production-config` against a local fixture, the Dockerfile hardening test) and this spec's own Verification_Tasks, maps each exit code to a `ChecklistItem`, marks the reservation/privacy/lifecycle suites `mandatory: true` where a service implements them, marks every PL-007/PL-008/PL-011/PL-012-blocked item `not-applicable` with `blockedBy` set, calls `aggregateReadiness`, and prints a table plus the overall result
    - Files: `tools/scripts/release/release-readiness.mjs` (CLI section)
    - Register as `pnpm release:readiness` in root `package.json`
    - Acceptance: AC-026
    - _Requirements: FR-090, FR-091, FR-092_
  - [ ] 14.5 [REQUIRED] Write the release-readiness checklist document
    - Depends on: 14.4
    - Create `docs/deployment/release-readiness.md` listing every item the script checks plus the manual/document-review items it cannot run (Threat_Model reviewed for this release, Production_Topology reviewed if infrastructure changed, scan-exceptions register reviewed for expired entries). Cross-reference the script's `pnpm release:readiness` command
    - Files: `docs/deployment/release-readiness.md`
    - _Requirements: FR-090, FR-091_
  - [ ] 14.6 [REQUIRED] Build the acceptance-criteria and critical-rule traceability tables
    - Depends on: every task above
    - Add two tables to this file's "Acceptance criteria traceability" section (below): one mapping every AC-001 to AC-035 of `requirements.md` to the task(s) that verify it, and one mapping every mandatory-heading rule of `security.md` (per assumption A-07) and every bullet of `testing.md`'s "Privacy tests (mandatory)" section to a Verification_Task, a Release_Readiness_Checklist item, or a named open decision/blocked status, with none omitted
    - Files: `tasks.md` (this file, tables below)
    - Acceptance: AC-033, AC-034
    - _Requirements: FR-010, AC-033, AC-034_

- [ ] 15. Deployment automation and topology documents
  - [ ] 15.1 [REQUIRED] Implement the hackathon demo deployment script
    - Depends on: none
    - Create `tools/scripts/deploy/hackathon-demo.mjs` per the design's step sequence: `docker compose build`, `docker compose up -d --wait`, `pnpm rabbitmq:bootstrap`, `pnpm db:bootstrap`, `pnpm db:migrate`, then poll each service's `/health` then `/ready` with a bounded retry count and print a per-service status table, exiting non-zero if any service never reports healthy
    - Files: `tools/scripts/deploy/hackathon-demo.mjs`
    - Register as `pnpm deploy:hackathon-demo` in root `package.json`
    - _Requirements: FR-080, FR-081, A-03_
  - [ ] 15.2 [REQUIRED] Run the hackathon demo script and report actual output
    - Depends on: 15.1
    - Execute `pnpm deploy:hackathon-demo` against the local Docker host and report the actual per-service health output in the task completion note
    - Acceptance: AC-023
    - _Requirements: FR-081_
  - [ ] 15.3 [REQUIRED] Write the production topology proposal document
    - Depends on: none
    - Create `docs/deployment/production-topology.md` with a Mermaid architecture diagram for an AWS ap-south-1 Phase-1 production topology consistent with `tech.md` (no Kubernetes, no service mesh, no Kafka), a component list, a cost table using ADR-0001's planning-cap method and the same 15,000/20,000 INR targets explicitly labeled as unverified planning figures, a section discussing the staging-environment cost trade-off (ADR-0001 D11/OD-07) without resolving it, and an explicit statement that nothing in the document is provisioned by this spec and that provisioning needs Product Owner approval
    - Files: `docs/deployment/production-topology.md`
    - Acceptance: AC-024
    - _Requirements: FR-082, FR-083, FR-084_
  - [ ] 15.4 [REQUIRED] Write the rollback procedure document
    - Depends on: none
    - Create `docs/deployment/rollback.md` describing: reverting every Container_Image to its previous known-good tag and restarting the stack; the Prisma-consistent approach to reverting a migration (a new forward migration or a backup/restore via task 12's script, not an invented automatic down-migration); and the decision criteria for triggering a rollback stated as a documented judgment call (failed health check, failed smoke test, critical defect found post-release), explicitly not a numeric SLO trigger, and the open decision on rollback authority/approval (OD-10)
    - Files: `docs/deployment/rollback.md`
    - Acceptance: AC-028
    - _Requirements: FR-093, FR-094, OD-10_

- [ ] 16. Final checkpoint: completion gate
  - Ensure all tests pass, ask the user if questions arise. Run format, lint, strict typecheck, the new unit and property tests, `pnpm test:db` (including the PL-013 extensions), the Gateway and organization-service suites, `pnpm scan:deploy-secrets`, `pnpm validate:production-config` against a local fixture, the Dockerfile hardening test, `pnpm db:backup-restore-test`, `pnpm deploy:hackathon-demo` against the local Compose stack, and `pnpm release:readiness`. Report the actual output. Do not merge with failing reservation, privacy or lifecycle tests, consistent with `testing.md`'s CI gates rule.

## Completion criteria

PL-013 is complete only when all of the following hold. This file marks no task complete. The implementing agent marks tasks as work lands.

1. Every REQUIRED task is done and its tests pass with output reported (never assumed).
2. Every acceptance criterion AC-001 to AC-035 maps to at least one passing task/test, or is recorded blocked with its named dependency, in the traceability table of task 14.6.
3. Every PO-APPROVAL task has a recorded Product Owner decision, or the dependent CI job demonstrably runs report-only and the open decision is listed in the final report.
4. Every BLOCKED task either is unblocked and done, or is listed in the final report with its blocking dependency (PL-007, PL-008, PL-011 or PL-012).
5. The database, gateway and organization-service mandatory suites pass, including the PL-013 extensions.
6. No cloud resource was provisioned, no real secret is in git or in any document this spec creates, and no undecided numeric value (severity threshold, RPO/RTO, backup schedule, alert threshold) was invented anywhere.
7. Every critical rule of `security.md` (per A-07) and every bullet of `testing.md`'s mandatory privacy tests is mapped in the task 14.6 tables, with none omitted.
8. Optional tasks left undone are listed in the final report.

## Notes

- Tasks marked `*` are optional. Property tests use `fast-check` (already a workspace dependency), at least 100 iterations, and a tag comment of the form `// Feature: pl-013-security-release-deployment, Property N: <title>`.
- This spec extends `tools/scripts/db/database-privileges.test.mjs` and `tools/scripts/frontend-secret-scan.mjs` rather than duplicating them; a task that finds an extension impractical without restructuring should create a sibling file and record why in its completion note, rather than silently skipping the check.
- No task installs a new package before the Product Owner approves it (task 9.2, OD-05). The Container_Scan job (task 9.3) stays in report-only mode (FR-033) until OD-01/OD-08 sets a severity.
- Reference documents: `.kiro/steering/security.md`, `.kiro/steering/testing.md`, ADR-0001, ADR-0002, ADR-0003, ADR-0007, ADR-0010, and the delivered `pl-003-organization-membership-verification` spec as the concrete verification target.

## Acceptance criteria traceability

| Criterion | Verified by |
|---|---|
| AC-001, AC-002 | 1.1 |
| AC-003 | 14.6 |
| AC-004 | 6.1 |
| AC-005 | 6.2, 6.3 |
| AC-006 | 3.3, 6.4 |
| AC-007 | 7.1 |
| AC-008, AC-009 | 7.2 |
| AC-010 | 7.3 |
| AC-011 | 9.1 (existing `audit` job, extended by exception process) |
| AC-012, AC-013 | 9.3 |
| AC-014 | 3.4, 3.5 |
| AC-015, AC-016, AC-017 | 5.1 |
| AC-018 | 5.2 |
| AC-019 | 12.1, 12.2 |
| AC-020 | 12.3 |
| AC-021 | 13.1 |
| AC-022 | 13.4 |
| AC-023 | 15.1, 15.2 |
| AC-024 | 15.3 |
| AC-025 | 10.1, 10.2 |
| AC-026 | 14.4 |
| AC-027 | 14.2, 14.3 |
| AC-028 | 15.4 |
| AC-029, AC-030, AC-031, AC-032 | 2.3, 2.4 |
| AC-033 | 14.6 |
| AC-034 | 14.6 |
| AC-035 | 3.3 (existing `test:ci-no-secrets`), 9.1, 16 |

### Critical security.md and testing.md rule mapping (built in task 14.6)

Task 14.6 produces the authoritative, exhaustive version of this table inside the implementation. The rows below are the starting map prepared during design, covering `security.md`'s mandatory headings (Authorization, Internal calls, No direct client-to-database access, Location privacy (P0), Audit, Storage and images, Secrets, Data) and `testing.md`'s "Privacy tests (mandatory)" bullets, so task 14.6 extends rather than originates this list.

| Rule or test | Verified by / status |
|---|---|
| security.md Authorization (account/membership/role/ownership checks) | 6.2 (per-service), PL-003's own tests (cited) |
| security.md Internal calls (service tokens, `/internal/v1` not gateway-routed) | 6.1 |
| security.md No direct client-to-database access | design review (Supabase Data API restriction) — blocked, no Supabase project provisioned; recorded open in 14.6 |
| security.md Location privacy (P0): public/private separation | 7.1 |
| security.md Location privacy (P0): donor approval, grant flow | blocked, PL-007/PL-008 (7.3) |
| security.md Location privacy (P0): no-store, not logged/cached | 7.2 |
| security.md Audit: append-only, disclosure audited | 5.2, 7.2 |
| security.md Storage and images: private bucket, signed URL, EXIF/GPS strip | 6.4 (static review); PL-003's own upload tests (cited) |
| security.md Secrets: no secrets in bundles, server-only keys | 3.2, 3.3, 2.1 |
| security.md Data: least-privilege roles | 5.1, 5.2 |
| testing.md Privacy: marketplace never returns exact address | 7.1 |
| testing.md Privacy: NGO A cannot read NGO B's reservation address | blocked, PL-007 |
| testing.md Privacy: unassigned/reassigned operator access | blocked, PL-008 |
| testing.md Privacy: revoked/expired grants fail immediately | blocked, PL-007/PL-008 |
| testing.md Privacy: cancelled reservation/task exposes nothing | blocked, PL-007/PL-008 |
| testing.md Privacy: removed member loses access immediately | 7.2 (PL-003's own test, cited) |
| testing.md Privacy: notifications contain no private data | blocked, PL-009 (not yet delivered) |
| testing.md Privacy: disclosure is audited | 7.2 |
| testing.md Privacy: disclosure responses are no-store | 7.2 |
| testing.md Privacy: consent record exists for every grant | PL-003's own consent-record tests (cited); full grant flow blocked, PL-007/PL-008 |

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2", "2.1", "3.1", "5.1", "5.2", "5.3", "6.1", "6.2", "6.4", "7.1", "7.2", "7.3", "9.1", "10.1", "12.1", "13.1", "13.2", "13.3", "14.1", "15.1", "15.3", "15.4"] },
    { "id": 1, "tasks": ["2.2", "2.3", "3.2", "5.4", "6.3", "9.2", "10.2", "12.2", "13.4", "14.2", "14.3", "15.2"] },
    { "id": 2, "tasks": ["2.4", "3.3"] },
    { "id": 3, "tasks": ["3.4", "3.5", "9.3"] },
    { "id": 4, "tasks": ["4"] },
    { "id": 5, "tasks": ["8"] },
    { "id": 6, "tasks": ["11"] },
    { "id": 7, "tasks": ["12.3", "14.4"] },
    { "id": 8, "tasks": ["14.5", "14.6"] },
    { "id": 9, "tasks": ["16"] }
  ]
}
```
