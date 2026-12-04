# PL-013 Design

Status: Proposed, waiting for Product Owner approval of `requirements.md`, this file and `tasks.md`, and specifically of the open decisions OD-01 to OD-12 in `requirements.md`. Depends on PL-000 through PL-003 (delivered), reads ADR-0001, ADR-0002, ADR-0003, ADR-0007, ADR-0010 without modifying them, and names PL-007, PL-008, PL-011, PL-012 as blocking several verification tasks until they are delivered. Items marked (proposal) are not yet Product Owner decisions.

## Overview

PL-013 is a verification-and-automation layer, not a domain service. It does three things: (1) writes a Threat_Model and a set of planning/runbook documents under `docs/security/` and `docs/deployment/`; (2) adds automated Verification_Tasks — scripts and tests — that prove security and privacy rules already mandated by `security.md` and `testing.md` actually hold for the services delivered through PL-003, each one wired into `ci.yml` as a new or extended job; (3) adds deployment automation (a Hackathon_Demo_Topology script and a Production_Topology proposal document) and release-process tooling (Release_Readiness_Checklist script, Production_Config_Validator, Rollback_Procedure document) within the locked technology baseline.

Three design choices shape everything below:

1. **Verify, don't reimplement.** Where a control already has a test (PL-003's tenant isolation tests, PL-000's `database-privileges.test.mjs`, the Gateway's `R2`/internal-route-blocking test), PL-013 extends or cites that test in its traceability table rather than writing a second copy. New Verification_Tasks are added only where a named `security.md`/`testing.md` rule has no existing automated check.
2. **Enumerate real things, don't fuzz fake ones.** Service names, schema names, Dockerfile paths and route lists are a small, fixed, named set (currently 7 Node services + Gateway + AI service, 8 database schemas, 9 Dockerfiles). Verification_Tasks over this set are parameterized/table-driven tests, matching the existing `database-privileges.test.mjs` style, not property-based generators — generating a random "schema name" has no meaning. Property-based testing is reserved for the small number of genuinely pure functions this spec adds with a real, structured input space: the Production_Config_Validator, the extended secret-pattern scanner, and the Release_Readiness_Checklist's status-aggregation function.
3. **Fail closed, report the gap, never invent a number.** Every numeric value this spec would otherwise need (scan severity threshold, RPO/RTO, backup schedule, alert threshold) is an open decision. Code that depends on one of these unset values runs in report-only/non-blocking mode and says so, rather than guessing a default, mirroring PL-003's `POLICY_NOT_CONFIGURED` pattern.

## Architecture

### Position in the system

```mermaid
flowchart TB
    subgraph Docs["docs/ (new)"]
        TM[docs/security/threat-model.md]
        DR[docs/deployment/disaster-recovery.md]
        RR[docs/deployment/release-readiness.md]
        PT[docs/deployment/production-topology.md]
        SE[docs/security/scan-exceptions.md]
    end
    subgraph CI["ci.yml (extended)"]
        AUDIT[audit job - existing, unchanged]
        CSCAN[container-scan job - new]
        DBSEC[database job - extended checks]
        SECSCAN[frontend-platform secret scan - extended paths]
        RRSCRIPT[release-readiness job - new, calls checklist script]
    end
    subgraph Scripts["tools/scripts/ (new)"]
        CFGVAL[security/validate-production-config.mjs]
        SECPAT[security/scan-deploy-secrets.mjs]
        RRCHECK[release/release-readiness.mjs]
        BRTEST[db/backup-restore.mjs]
        DEMODEPLOY[deploy/hackathon-demo.mjs]
    end
    subgraph Existing["Already delivered (PL-000 to PL-003)"]
        DBPRIV[tools/scripts/db/database-privileges.test.mjs]
        FESCAN[tools/scripts/frontend-secret-scan.mjs]
        CINOSEC[tools/scripts/ci-no-secrets.test.mjs]
        ORGTESTS[organization-service privacy/tenant-isolation tests]
        GWTESTS[api-gateway R2 internal-route-block test]
    end

    DBSEC --> DBPRIV
    SECSCAN --> FESCAN
    SECSCAN --> SECPAT
    RRSCRIPT --> RRCHECK
    RRCHECK --> DBPRIV
    RRCHECK --> ORGTESTS
    RRCHECK --> GWTESTS
    RRCHECK --> CINOSEC
    CSCAN -. report or fail per OD-01 .-> Docs
    CFGVAL -. used by .-> DEMODEPLOY
    BRTEST -. documents procedure for .-> DR
```

PL-013 adds no new running service and no new database schema. Every script runs as a `pnpm` CLI command or a CI job step, consistent with the existing `tools/scripts` layout.

### Component responsibilities

| Component | Responsibility |
|---|---|
| `docs/security/threat-model.md` | STRIDE threat model across Gateway, delivered services, AI service, client platforms; cites existing mitigations or records an open decision |
| `docs/security/scan-exceptions.md` | Accepted-risk register for Dependency_Scan/Container_Scan findings: reviewer, reason, expiry |
| `docs/deployment/disaster-recovery.md` | Runbook: compute loss, database loss, broker loss, secret compromise; backup/restore procedure reference; explicit "no RPO/RTO set" statement |
| `docs/deployment/release-readiness.md` | Enumerated checklist, cross-referencing the script's checkable items and the manual/document items |
| `docs/deployment/production-topology.md` | AWS ap-south-1 production architecture proposal, cost breakdown, staging trade-off discussion; explicitly not provisioned |
| `docs/deployment/rollback.md` | Image-tag revert procedure, Prisma-consistent migration rollback guidance, decision criteria |
| `tools/scripts/security/validate-production-config.mjs` | Production_Config_Validator: pure `validateConfig(shape)` function plus a CLI wrapper that reads `process.env` or a file and never logs a value |
| `tools/scripts/security/scan-deploy-secrets.mjs` | Extends the `frontend-secret-scan` pattern set to `infrastructure/`, `tools/scripts/`, `docs/deployment/` |
| `tools/scripts/release/release-readiness.mjs` | Runs/aggregates CI_Gate-equivalent checks locally where feasible and prints a pass/fail/not-applicable table; pure aggregation function is unit-tested separately |
| `tools/scripts/db/backup-restore.mjs` | Starts two throwaway PostGIS containers, seeds synthetic fixtures, dumps, restores, re-bootstraps roles, asserts row/content/privilege parity |
| `tools/scripts/deploy/hackathon-demo.mjs` | Builds every `Container_Image`, runs `docker compose up --wait`, `pnpm db:bootstrap`, `pnpm db:migrate`, polls every service's `/health` and `/ready` |
| CI job `container-scan` (new, `ci.yml`) | Builds each changed service's image, runs the chosen scanner, fails or reports per OD-01 |
| CI job extensions (`database`, `frontend-platform`, `audit`) | Add the new parameterized privilege checks, the extended secret scan, and a documented exception-aware audit step |

### Dependency map

New tool dependency proposed for Product Owner approval (OD-05, OD-01): a container vulnerability scanner. **Trivy** (Apache-2.0, single static binary, no daemon, already common in GitHub Actions via `aquasecurity/trivy-action`) is the candidate named for approval, chosen over Grype only as a default suggestion — either is acceptable and the choice does not affect any other design decision. No package is installed by this document; `tasks.md` gates the install behind approval. No other new dependency is needed: the Production_Config_Validator, secret-pattern scanner and release-readiness aggregator are plain Node scripts using only `node:fs`, `node:path` and `node:test`, matching the existing `tools/scripts` style, and the Backup_Restore_Test reuses the existing `pg` client and the Compose `postgis/postgis` image already in `docker-compose.yml`.

## Components and Interfaces

### Production configuration validator (pure core)

```ts
// tools/scripts/security/validate-production-config.mjs
export interface ConfigFinding {
  readonly code:
    | "MISSING_REQUIRED_KEY"
    | "PLACEHOLDER_VALUE"
    | "INSECURE_NODE_ENV"
    | "WILDCARD_CORS_ORIGIN"
    | "INSECURE_SAME_SITE";
  readonly key: string; // variable name only, never its value
}

export interface ConfigValidationRules {
  readonly requiredKeys: readonly string[]; // from .env.example's technical sections
  readonly placeholderPatterns: readonly RegExp[]; // "local-dev-only-*", "<...>" etc.
  readonly secretShapedKeys: readonly string[]; // keys checked against placeholderPatterns
}

/** Pure. Takes a plain key/value shape (never reads process.env itself) and returns every finding. */
export function validateProductionConfig(
  config: Readonly<Record<string, string | undefined>>,
  rules: ConfigValidationRules,
): readonly ConfigFinding[];
```

`validateProductionConfig` never returns or logs a value from `config`; a finding carries only the variable name and a code. The CLI wrapper (`main()`) reads `process.env` (or a `--file` path for a non-secret CI fixture) and exits non-zero when `findings.length > 0`, printing the list. `requiredKeys` is derived mechanically from `.env.example`'s "Shared", database connection, Redis/RabbitMQ and Supabase-Auth sections (the technical variables NFR-010-class code already refuses to start without); policy-only variables (rate limits, OTP, storage TTL) are intentionally excluded because PL-013 does not invent their required-ness beyond what the owning spec already enforces.

### Extended secret-pattern scanner

```ts
// tools/scripts/security/scan-deploy-secrets.mjs
export interface SecretFinding {
  readonly file: string;
  readonly line: number;
  readonly patternName: string; // e.g. "aws-access-key", "jwt-like", "password-assignment"
  // never a `match` or `value` field
}

/** Pure. Scans text content (not the filesystem) and returns findings with no matched substring. */
export function scanForSecrets(
  filePath: string,
  content: string,
  patterns: readonly { name: string; regex: RegExp }[],
): readonly SecretFinding[];
```

Reuses the pattern set already defined in `tools/scripts/frontend-secret-scan.mjs` (extracted to a shared module if that file does not already export its patterns; if it does not, `tasks.md` includes a small refactor task to export them without changing their behavior) and adds deployment-script-relevant patterns (SSH private key headers, AWS access key shape, generic `password=`/`secret=` assignment). The CLI wrapper walks `infrastructure/`, `tools/scripts/deploy/`, `tools/scripts/security/`, `docs/deployment/` and reports file/line only.

### Release-readiness aggregation (pure core)

```ts
// tools/scripts/release/release-readiness.mjs
export type ItemStatus = "pass" | "fail" | "not-applicable";

export interface ChecklistItem {
  readonly id: string; // e.g. "ci-gate:lint", "verification:tenant-isolation", "mandatory-suite:privacy"
  readonly status: ItemStatus;
  readonly mandatory: boolean; // true for reservation/privacy/lifecycle suites per testing.md
  readonly blockedBy?: string; // named spec, e.g. "PL-008"
}

export type OverallReadiness = "ready" | "not-ready";

/** Pure. For all item-list inputs: any mandatory item with status "fail" forces "not-ready". */
export function aggregateReadiness(
  items: readonly ChecklistItem[],
): OverallReadiness;
```

`aggregateReadiness` is the only piece of this spec with a genuinely combinatorial input space worth generating (any mix of pass/fail/not-applicable across any number of mandatory and non-mandatory items), so it is the target of the correctness property below. The CLI wrapper builds the real `ChecklistItem[]` by shelling out to existing scripts (`pnpm lint`, `pnpm test:db`, etc.) and existing test suites, mapping their exit codes to `ItemStatus`, and prints a table before calling `aggregateReadiness`.

### Database security verification (parameterized, extends existing suite)

`tools/scripts/db/database-privileges.test.mjs` already proves, per service, that the Runtime_Role cannot DDL and cannot UPDATE/DELETE `audit_event`, and that each role cannot touch another schema it directly tried in its own test block. PL-013 extends this file (not a new file) with:

- A cross-product loop: for every pair `(serviceA, serviceB)` where `serviceA !== serviceB`, `serviceA_rt` attempts `SELECT` against one table in `serviceB`'s schema and must receive SQLSTATE `42501`. This closes the gap that the existing suite tests "my own schema's denials" per service but does not loop over every other schema as the target.
- The same cross-product loop for `serviceA_mig` DDL attempts against `serviceB`'s schema.
- A table-driven loop over every Append_Only_Table name (`audit_event`, and — once each service's design document creates them — `status_history`, `membership_history`, `consent_record`, capability/version tables) rather than the current hard-coded `audit_event`-only check, driven by a list each service's own `tasks.md`/design keeps current.

This stays inside the existing throwaway-container test (`throwaway-postgres.mjs`), honors `PANTRYLOOP_DB_TESTS_SKIP_WITHOUT_DOCKER`, and requires no new infrastructure.

### Backup and restore procedure

```ts
// tools/scripts/db/backup-restore.mjs (CLI, not a unit-tested pure function — this is an integration script)
// 1. startThrowawayPostgres() (source), bootstrapServices(), run one service's Prisma baseline.
// 2. Seed synthetic fixture rows (clearly marked e.g. "SYNTHETIC_FIXTURE_" prefixed values) via the service's own rt role.
// 3. `pg_dump` the source container's data (plain SQL or custom format) to a temp file.
// 4. startThrowawayPostgres() (target, fresh), bootstrapServices() (recreates roles/schemas), `psql`/`pg_restore` the dump.
// 5. Re-run the bootstrap's role/privilege statements (pnpm db:bootstrap-equivalent) since a data-only restore
//    does not carry role definitions.
// 6. Assert: row counts per seeded table match; a sampled row's content matches; the restored rt/mig roles
//    have the same privilege behavior as database-privileges.test.mjs already proves for a fresh bootstrap.
// 7. Tear down both containers (or keep if PANTRYLOOP_DB_TESTS_KEEP=1, matching the existing convention).
```

This is deliberately an on-demand script (`pnpm db:backup-restore-test`), not a default CI gate, because it starts two containers and runs a full dump/restore cycle; `docs/deployment/disaster-recovery.md` references it as the tested procedure and states the CI-gate trade-off explicitly (FR-052).

### Hackathon demo deployment script

```ts
// tools/scripts/deploy/hackathon-demo.mjs (CLI)
// 1. docker compose build (every service image, from the existing Dockerfiles, unchanged).
// 2. docker compose up -d --wait.
// 3. pnpm rabbitmq:bootstrap, pnpm db:bootstrap, pnpm db:migrate (existing scripts, reused, not reimplemented).
// 4. For each service URL (from .env-equivalent config), poll /health then /ready with a bounded retry count
//    and print a per-service status table.
// 5. Exit non-zero if any service's /health never returns 200 within the retry budget.
```

Targets the existing local/CI Docker host only (A-03); it never touches AWS. `docs/deployment/production-topology.md` states explicitly that this script is not the production deployment mechanism and that production deployment is undesigned pending Product Owner approval of the topology.

### Container image hardening review

For each of the nine existing Dockerfiles (`apps/api-gateway`, seven `apps/services/*`, `services/ai-intelligence-service`), the review checks three things already true in the sampled files read during design: a non-root `USER` directive (`USER node` / `useradd --system` + `USER appuser`), a `HEALTHCHECK` instruction, and a minimal base image (`node:24-alpine`, `python:3.13-slim`). Where PL-013 implementation finds a Dockerfile missing one of these (none were found missing one during design-time sampling of the Gateway and the AI service; `tasks.md` directs the implementer to check all nine), the task is to add the missing directive only, preserving the existing `HEALTHCHECK` command shape (`SEC-007`) and build-layer caching order. This is a build-file edit, not a service code change, consistent with `DO-002`.

### Container_Scan CI job (new)

```yaml
# .github/workflows/ci.yml — new job, pattern-consistent with existing jobs
container-scan:
  name: Container image scan
  runs-on: ubuntu-latest
  timeout-minutes: 20
  strategy:
    matrix:
      service: [api-gateway, organization-service, donation-service, matching-service,
                reservation-service, fulfillment-service, notification-service, impact-service,
                ai-intelligence-service]
  steps:
    - uses: actions/checkout@v4
    - name: Build image
      run: docker build -f <dockerfile-for-matrix.service> -t pl-scan/${{ matrix.service }}:ci .
    - name: Scan (Trivy, pending OD-05 approval)
      uses: aquasecurity/trivy-action@<pinned-version>
      with:
        image-ref: pl-scan/${{ matrix.service }}:ci
        severity: ${{ vars.CONTAINER_SCAN_FAIL_SEVERITY || '' }}   # empty => report-only, OD-01/FR-033
        exit-code: ${{ vars.CONTAINER_SCAN_FAIL_SEVERITY != '' && '1' || '0' }}
```

`vars.CONTAINER_SCAN_FAIL_SEVERITY` is a GitHub Actions repository variable (not a secret, not committed), left unset until the Product Owner decides OD-01/OD-08; while unset the job always exits 0 after printing the scan report, satisfying FR-033 without a code branch that could silently swallow a real tool failure (a tool crash still fails the step itself, per FS-001).

## Data Models

PL-013 defines no Prisma schema, no database table and no new domain entity. It defines only the plain TypeScript interfaces shown above (`ConfigFinding`, `SecretFinding`, `ChecklistItem`) and the document structures below, which are headings/sections inside the markdown files this spec creates, not stored data:

- `docs/security/threat-model.md`: one section per trust boundary, each with a table of `Threat (STRIDE category) | Description | Mitigation or Open Decision`.
- `docs/security/scan-exceptions.md`: one row per exception with `Finding | Tool | Reviewer | Reason | Recorded date | Expiry date`.
- `docs/deployment/disaster-recovery.md`: one section per scenario (`compute loss`, `database loss`, `broker loss`, `secret compromise`) with `Detection | Procedure | Verification | Open decisions (RPO/RTO)`.
- `docs/deployment/release-readiness.md`: the checklist table the script's output mirrors, plus manual/document-review items the script cannot run (e.g., "Threat_Model reviewed for this release").
- `docs/deployment/production-topology.md`: architecture diagram (Mermaid), component list, cost table (same shape as ADR-0001's), staging trade-off section, explicit non-provisioning statement.
- `docs/deployment/rollback.md`: procedure steps, decision-criteria list, and the Prisma-rollback guidance.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

Most of this spec's acceptance criteria verify documents, CI wiring, or enumerate a small fixed set of real services/schemas/Dockerfiles (see prework analysis); those are implemented as unit, integration or structural/document tests, not property-based tests, per the PBT applicability guidance. Three functions in this design have a genuine "for all inputs" shape and a non-trivial input space, and are the only property-based tests in this spec.

### Property 1: Production config validator finds exactly the real issues, and never leaks a value

For any configuration key/value map, any set of required keys, and any set of placeholder patterns, `validateProductionConfig` SHALL report a `MISSING_REQUIRED_KEY` finding for every required key absent from the map and for no other key; SHALL report a `PLACEHOLDER_VALUE` finding for every secret-shaped key whose value matches a placeholder pattern and for no other key; and no `ConfigFinding` in the result SHALL contain any substring of any value present in the input map.

**Validates: Requirements FR-100, FR-101, FR-103, AC-029, AC-030, AC-032**

### Property 2: Config validator flags insecure defaults consistently

For any configuration map, `validateProductionConfig` SHALL report `INSECURE_NODE_ENV` if and only if the map's `NODE_ENV` value equals `"development"`, and SHALL report `WILDCARD_CORS_ORIGIN` if and only if a present CORS-origin-shaped value equals `"*"` or contains a `"*"` segment.

**Validates: Requirements FR-102, AC-031**

### Property 3: Secret scanner never echoes a matched value

For any text content and any pattern set, every `SecretFinding` `scanForSecrets` returns SHALL carry a `file` and `line` that locate a real match in that content, and no `SecretFinding` field SHALL contain the matched substring itself or any substring of it longer than the pattern name.

**Validates: Requirements FR-034, SEC-002, AC-014, FS-008**

### Property 4: Readiness aggregation is mandatory-item-dominant

For any list of `ChecklistItem`, `aggregateReadiness` SHALL return `"not-ready"` if and only if at least one item has `mandatory: true` and `status: "fail"`; for any list where every mandatory item has `status` of `"pass"` or `"not-applicable"`, the non-mandatory items' statuses SHALL NOT change the result to `"not-ready"`.

**Validates: Requirements FR-092, FR-090, AC-026, AC-027, FS-007**

## Error Handling

| Condition | Handling |
|---|---|
| Container_Scan tool itself errors (non-zero exit not caused by a finding) | CI step fails regardless of severity configuration (`FS-001`); never conflated with "no findings" |
| `CONTAINER_SCAN_FAIL_SEVERITY` unset | Job exits 0 after printing the report; logged as "scan gate not yet enforced, see OD-01" (`FS-002`) |
| Backup_Restore_Test's throwaway container fails to start | Script exits non-zero with the Docker error surfaced, consistent with `throwaway-postgres.mjs`'s existing failure mode (`FS-003`) |
| Production_Config_Validator given a map missing a required key | Returns a `MISSING_REQUIRED_KEY` finding; CLI exits 1 and prints only the key name (`FS-004`) |
| Production_Config_Validator given a placeholder-matching secret-shaped value | Returns a `PLACEHOLDER_VALUE` finding; CLI exits 1 and prints only the key name (`FS-005`) |
| Database privilege check run with no Docker daemon | Skips with the existing `PANTRYLOOP_DB_TESTS_SKIP_WITHOUT_DOCKER` message, or fails loudly without the flag, matching current behavior exactly (`FS-006`) |
| Release-readiness run with a mandatory suite failing | `aggregateReadiness` returns `"not-ready"`; CLI exit code is non-zero (`FS-007`) |
| Secret scanner finds a credential-shaped string in a new script | CI step fails; report lists file/line/pattern name only (`FS-008`) |

## Testing Strategy

**Property-based tests** (fast-check, already a workspace dependency, minimum 100 iterations each, tag format `// Feature: pl-013-security-release-deployment, Property N: <title>`):

- Property 1 and 2 against `validateProductionConfig`: generate random subsets of a known key list to omit, random placeholder-matching and non-matching values, random `NODE_ENV`/CORS values.
- Property 3 against `scanForSecrets`: generate random surrounding text with an embedded pattern instance at a random position/line, assert detection and non-leakage.
- Property 4 against `aggregateReadiness`: generate random-length lists of `ChecklistItem` with random `status`/`mandatory` combinations.

**Unit tests** (examples and edge cases, not iterated):

- `validateProductionConfig` with an empty config, a fully valid config, and the exact `.env.example` placeholder strings (`local-dev-only-change-me`, `<server-only-...>` patterns) as literal fixtures.
- `scanForSecrets` against literal AWS-key-shaped, JWT-shaped and `password=` fixtures, and against a clean file (zero findings).
- `aggregateReadiness` with zero items, all-pass, all-not-applicable and one-mandatory-fail fixtures.
- Dockerfile hardening review: a static assertion per Dockerfile (9 files) for `USER`, `HEALTHCHECK`, base image, implemented as a table-driven `node:test` over the file list — an enumeration, not a property.

**Integration tests** (real or throwaway infrastructure, 1–3 representative runs, not iterated):

- Extended `database-privileges.test.mjs` cross-schema and append-only-table loops (enumerated over the real, fixed service/schema list).
- Gateway `/internal/v1` 404 check extended to every delivered service's internal route list (enumerated from each service's `openapi.yaml`).
- Protected-route rejection check (missing/expired/wrong-role token) run once per delivered service against that service's own protected route, reusing the shared `AuthProvider` middleware test double already used in each service's existing auth tests.
- PL-003 marketplace/public-profile payload inspection for exact address/coordinate absence, and `no-store` header presence on its documented private-data routes, both by extending PL-003's own existing privacy test files rather than duplicating them.
- `backup-restore.mjs` run on demand (`pnpm db:backup-restore-test`), documented as not a default CI gate.
- `hackathon-demo.mjs` run against the local/CI Compose stack as a smoke test.

**Smoke/structural tests** (single execution, document- or config-shape checks, not iterated):

- `release-readiness.mjs` CLI wrapper runs once against the current repository and prints its table; its correctness is the `aggregateReadiness` property above plus its item-building logic being covered by integration tests of the underlying checks it shells out to.
- Document-content checks (Threat_Model STRIDE coverage, DR runbook's four scenarios, Alert_Rule catalog's four conditions, traceability-table completeness against `security.md`/`testing.md`) are reviewed manually and, where mechanically checkable, verified by a script asserting the required section headings exist — a structural parse, not a property.

**Why PBT does not apply more broadly**: the remaining acceptance criteria verify CI tool behavior (Dependency_Scan, Container_Scan pass/fail wiring), infrastructure procedures (backup/restore, demo deployment), or document content. These vary by configuration state or document text, not by a meaningful, generatable input space, so example-based and structural tests give equivalent confidence at far lower cost, consistent with the "When NOT to Use Property-Based Testing" guidance.
