# Requirements Document

## Introduction

PL-013 delivers a cross-cutting security assessment, threat model, and production-readiness verification layer for PantryLoop, plus the deployment automation that turns the existing per-service Dockerfiles and `docker-compose.yml` local-development setup into a documented, repeatable AWS ap-south-1 deployment. It does not add a domain microservice. It adds: a threat model document, automated verification tasks that check security rules already mandated in `security.md` and `testing.md` against the services delivered so far (PL-000 to PL-011), vulnerability/dependency/container scanning wired into CI, database security verification (runtime/migration role isolation, audit-table append-only enforcement), backup-and-restore test procedures, disaster-recovery documentation, observability wiring (structured logs, metrics, alerts) within the already-approved stack, deployment automation scripts and Dockerfiles/Compose overlays for a hackathon single-EC2 demonstration, a separate production-grade AWS architecture design, a release-readiness checklist, and rollback and production-configuration-validation procedures.

PL-013 is a verification and automation layer over work already specified in PL-000 through PL-011. It writes no new domain business logic and creates no new domain microservice. Where a security rule or privacy test named in `security.md` or `testing.md` depends on a route, table or event that another PL spec has not yet delivered, PL-013 defines the verification task and marks it blocked on that spec, consistent with the pattern used in `pl-011-admin-audit-incidents`.

Status: DRAFT, waiting for Product Owner review. Items that need a Product Owner decision proceed on a documented assumption (section "Assumptions") and are listed in "Open decisions for Product Owner". No undecided value from `business-rules.md` ("Not decided yet") is invented in this document. In particular, no SLO, no RPO/RTO, no retention period and no numeric alert threshold is defined here; each is listed as an open decision.

This spec does not provision any cloud resource, install any package, or run any migration against a real environment. It produces documents, scripts, CI job definitions, Dockerfile/Compose changes, and verification tests that run against the local Docker Compose stack or a throwaway container, exactly like PL-000 through PL-011.

Depends on `.kiro/specs/pl-000-foundation` (service skeletons, `libs/backend/common`, bootstrap SQL, CI baseline), `.kiro/specs/pl-002-api-gateway-auth-authorization` (gateway auth, rate limiting, service identity), `.kiro/specs/pl-003-organization-membership-verification` (tenant isolation, consent, disclosure pattern) and ADR-0001 (hosting), ADR-0002 (address disclosure), ADR-0003 (cross-service interaction), ADR-0007 (event reliability), ADR-0010 (Electron/Capacitor security baseline). It reads but does not modify `docker-compose.yml`, `database/`, `.github/workflows/ci.yml` and the per-service Dockerfiles; it extends them.

ID namespaces in this document are local to PL-013: `FR` functional, `NFR` non-functional, `SEC` security, `PRV` privacy, `DO` data ownership, `API` API, `EVT` event, `FS` failure scenario, `A` assumption, `OD` open decision, `AC` acceptance criterion. IDs are stable and are never renumbered or reused.

## Glossary

- **Threat_Model**: The STRIDE-based document at `docs/security/threat-model.md` enumerating assets, trust boundaries, data flows, threats and mitigations across the Gateway, the seven Node services, the Python AI service, PostgreSQL/PostGIS, Redis, RabbitMQ and Supabase Auth/Storage.
- **Verification_Task**: An automated test or script that checks one security rule, privacy test or lifecycle test already mandated by `security.md` or `testing.md` against the services delivered so far.
- **Hackathon_Demo_Topology**: The single-EC2, Docker-Compose topology explicitly scoped as demonstration-only in ADR-0001, documented separately from the production topology.
- **Production_Topology**: The target AWS ap-south-1 architecture for Phase 1 production operation, consistent with the budget and "Avoid in Phase 1" constraints of `tech.md` (no Kubernetes, no service mesh, no Kafka).
- **Runtime_Role**: Per-service PostgreSQL role (`<svc>_rt`) with DML on its own schema only, as bootstrapped by `database/_shared/service.sql`.
- **Migration_Role**: Per-service PostgreSQL role (`<svc>_mig`) with DDL on its own schema only.
- **Append_Only_Table**: `audit_event` and the other tables listed in `SEC-010`-class requirements (`status_history`, `membership_history`, `consent_record`, capability/version history tables) where the Runtime_Role has INSERT and SELECT only.
- **Container_Image**: A built Docker image for one of the nine services (Gateway, seven Node services, one Python service) or the Angular web build.
- **Dependency_Scan**: `pnpm audit` (Node) and `pip-audit` (Python), already run in CI (`ci.yml` job `audit`); PL-013 adds a severity gate review and a documented exception process.
- **Container_Scan**: A vulnerability scan of a built Container_Image (e.g., Trivy or Grype class tool) run in CI before an image is published.
- **Secret_Scan**: The existing frontend bundle secret scan (`tools/scripts/frontend-secret-scan.mjs`) and CI-no-secrets check (`tools/scripts/ci-no-secrets.test.mjs`), extended by PL-013 to cover backend Dockerfiles, Compose overlays and deployment scripts.
- **Backup_Restore_Test**: A scripted procedure that takes a backup of a throwaway PostgreSQL/PostGIS instance seeded with fixture data, restores it into a second throwaway instance, and asserts data and role integrity are intact.
- **Disaster_Recovery_Runbook**: `docs/deployment/disaster-recovery.md`, documenting failure scenarios (compute loss, database loss, broker loss, secret compromise) and the recovery procedure for each, without inventing an RPO/RTO value.
- **Release_Readiness_Checklist**: `docs/deployment/release-readiness.md`, an enumerated, scriptable-where-possible checklist gating a release candidate.
- **Rollback_Procedure**: The documented and scripted procedure to revert a deployed Container_Image set to the previous known-good tag and, where a migration was applied, to apply a compensating down-migration or restore from backup.
- **Production_Config_Validator**: A script that checks a candidate `.env`-equivalent configuration (never the file itself, only its shape and presence of required keys) for missing required technical variables, placeholder/example values, and insecure defaults, before deployment.
- **Alert_Rule**: A documented condition (e.g., `/ready` degraded, dead-letter queue depth above zero, audit table write failure) that should trigger operator notification; thresholds are open decisions (`PL-012` scope, OD-24 of PL-003, OD of this spec).
- **CI_Gate**: A required GitHub Actions job that must pass before merge, per `testing.md` "CI gates".
- **Safe_Error_Envelope**: The `{ error: { code, message, correlationId, details? } }` response shape already defined in `libs/backend/common`.

## Requirements

### Objective

Give PantryLoop a documented threat model, a verified security posture across every service delivered through PL-011, and a repeatable, budget-constrained AWS deployment story — separating the hackathon single-EC2 demonstration from the production-grade design — with automated scanning, database security verification, backup/restore and disaster-recovery procedures, observability wiring, and a release-readiness and rollback process, without provisioning any cloud resource or writing new domain business logic.

### Business context

PantryLoop handles exact pickup addresses, private contact details and verification documents — the platform's highest privacy risk per `security.md`. The architecture mandates per-service database roles, append-only audit tables, purpose-bound disclosure grants and a `no-store` discipline, all specified in PL-000 through PL-011 but not yet collected into a single verified, release-gating checklist. ADR-0001 fixes the budget (15,000 INR/month target, 20,000 ceiling) and the hackathon-only single-EC2 topology, explicitly deferring the production architecture to a later ADR. PL-013 is that later work: it writes the production topology proposal, the verification tasks that prove the mandated controls actually hold, and the deployment and release automation needed to operate safely within the approved technology baseline (no Kubernetes, no service mesh, no Kafka).

### Scope

In PL-013:

- A Threat_Model document (STRIDE-based) covering the Gateway, all delivered Node services, the AI service, the data stores, and the client platforms (web, Capacitor, Electron) at the level already designed in PL-000 to PL-011 and ADR-0002, ADR-0003, ADR-0007, ADR-0010.
- Verification_Tasks that exercise, with real or throwaway infrastructure (never a provisioned cloud resource), the security rules of `security.md` and the privacy/database/lifecycle tests of `testing.md` that are testable against code already delivered, each mapped to the specific rule or test it verifies.
- Dependency_Scan severity-gate policy and documented exception process for `pnpm audit` and `pip-audit` (both already running in `ci.yml`).
- A new Container_Scan CI_Gate for every service's Container_Image.
- Secret_Scan extension to backend Dockerfiles, Compose overlays, deployment scripts and Infrastructure-as-config files added by this spec.
- Database security Verification_Tasks: Runtime_Role/Migration_Role isolation across every delivered service schema (extending `tools/scripts/db/database-privileges.test.mjs`), Append_Only_Table enforcement, cross-schema read denial.
- A Backup_Restore_Test procedure and script against a throwaway PostgreSQL/PostGIS container, run on demand (not necessarily in every CI run, given cost/time), with documented pass criteria.
- A Disaster_Recovery_Runbook covering compute loss, database loss, broker loss and secret compromise, with assumptions stated and RPO/RTO left as open decisions.
- Observability wiring review: confirms every delivered service's `/health`, `/ready`, `/metrics`, structured JSON logging and correlation-ID propagation (already built in PL-000/PL-002) meet the stated rules, and documents the Alert_Rule catalog (conditions only; thresholds are open decisions).
- Deployment automation: a documented, scripted Hackathon_Demo_Topology (single EC2 + Docker Compose, as ADR-0001 option A) and a separate Production_Topology proposal document (not implemented, not provisioned), both within the approved technology baseline.
- Container_Image build hardening review (non-root user, minimal base image, `HEALTHCHECK`, pinned base image digest policy) for every existing Dockerfile.
- A Release_Readiness_Checklist, partly automated as a script that runs the relevant CI_Gates and Verification_Tasks and reports pass/fail per item.
- A Rollback_Procedure document and script skeleton (image tag revert; migration rollback guidance referencing the existing Prisma migration tooling).
- A Production_Config_Validator script that checks configuration-shape correctness (required keys present, no placeholder value, no insecure default) without reading or logging actual secret values.
- Mapping tables that tie every critical rule in `security.md` and every privacy test in `testing.md` to at least one Verification_Task, Release_Readiness_Checklist item, or a documented open decision/blocked status.

### Out of scope

- Any new domain business logic, domain microservice, or change to an existing service's domain behavior. PL-013 adds verification, scripts and documentation only.
- Provisioning any AWS, Supabase, or other cloud resource. No task in this spec creates a real EC2 instance, RDS instance, Supabase project, S3 bucket, IAM role, or DNS record.
- Installing any new package before Product Owner approval of the specific tool choice (e.g., which container-scanning tool), tracked as an open decision.
- Kubernetes, a service mesh, Kafka, or any other item listed under "Avoid in Phase 1" in `tech.md`.
- Defining SLOs, RPO/RTO values, retention periods, alert threshold numbers, incident severity workflow, or any other value listed under "Not decided yet" in `business-rules.md`. These are listed as open decisions.
- The consolidated audit read model and admin console (owned by `pl-011-admin-audit-incidents`). PL-013 verifies that each service's own audit table behaves per `security.md`; it does not build the cross-service read model.
- Full observability platform build-out (tracing backend, dashboards, paging integration) beyond what PL-000/PL-002 already deliver and what this spec documents as an Alert_Rule catalog. Implementing an alerting pipeline (e.g., wiring a specific paging tool) is PL-012 scope or a later decision.
- PL-015. This spec does not create or reference any PL-015 artifact.
- Mobile app store / Electron code-signing release pipeline mechanics (named PL-014 in existing documentation) beyond confirming that no signing material is committed, which is already enforced.
- Penetration testing, red-team engagement, or any offensive security activity against a live target. PL-013 is a design, verification-script and documentation deliverable.

### Actors

- **Platform engineer**: Implements and maintains the Verification_Tasks, deployment scripts and CI_Gates produced by this spec.
- **Security reviewer**: Uses the Threat_Model and Release_Readiness_Checklist to assess a release candidate.
- **Release operator**: Executes the Hackathon_Demo_Topology deployment, and later the Production_Topology deployment once provisioned and approved, following the documented procedures. Executes Rollback_Procedure when needed.
- **CI system**: Runs Dependency_Scan, Container_Scan, Secret_Scan and database/privacy/lifecycle Verification_Tasks on every push and pull request per the CI_Gate policy.
- **Product Owner**: Approves new tool dependencies, the Production_Topology proposal, and every open decision below.

### Functional requirements

#### Threat model

- FR-001. THE Threat_Model SHALL enumerate, for the Gateway, every delivered Node service, the AI service and the three client platforms, the assets, trust boundaries and data flows already defined in `architecture.md` and the per-service design documents of PL-000 through PL-011.
- FR-002. THE Threat_Model SHALL classify at least one threat per STRIDE category (spoofing, tampering, repudiation, information disclosure, denial of service, elevation of privilege) against each trust boundary identified under FR-001.
- FR-003. THE Threat_Model SHALL state, for every identified threat, the existing mitigation already specified in `security.md`, an ADR, or a PL spec, or SHALL record the threat as an open decision when no mitigation exists yet.
- FR-004. THE Threat_Model SHALL list the exact address and private contact disclosure flow of ADR-0002 as a distinct trust-boundary crossing with its own threat analysis, because `security.md` names it a P0 risk.
- FR-005. WHEN a new trust boundary is introduced by a later PL spec, THE Threat_Model SHALL be the named document to update, recorded as a maintenance note in the document itself.

#### Verification tasks mapped to security.md

- FR-010. THE Verification_Task set SHALL include at least one automated test for every bullet of `security.md`'s "Authorization" section that is testable against a service delivered through PL-011, and SHALL mark as blocked, with the blocking spec named, any bullet that depends on an undelivered route.
- FR-011. THE Verification_Task set SHALL include an automated test confirming that every `/internal/v1` route of a delivered service is unreachable through the Gateway's routing table (extends the Gateway's existing `R2` test).
- FR-012. THE Verification_Task set SHALL include an automated test confirming that a request to a delivered service's protected `/api/v1` route with no token, an expired token, or a token of the wrong `role` claim is rejected, for every such service, not only the Gateway.
- FR-013. THE Verification_Task set SHALL include an automated test confirming that Supabase Storage buckets referenced by a delivered service's design (e.g., PL-003 verification documents) are documented as private with signed-URL-only access, where the check is a static review of configuration and code rather than a live Supabase call, because no Supabase project is provisioned by this spec.
- FR-014. THE Verification_Task set SHALL include an automated test confirming the OTP-handling code of a delivered service, if any exists by the time this spec is implemented, stores OTP values only as a salted or keyed hash, never plaintext.
- FR-015. THE Verification_Task set SHALL include an automated test confirming no delivered service's Electron or Capacitor bundle embeds a Supabase service-role key or other server-only secret (extends the existing `frontend-secret-scan`).

#### Verification tasks mapped to testing.md privacy tests

- FR-020. THE Verification_Task set SHALL include an automated test, against PL-003 (the only service with location-privacy behavior delivered as of this spec), confirming the marketplace/public-profile payload never contains an exact address or exact coordinate.
- FR-021. THE Verification_Task set SHALL include an automated test confirming a response carrying Private_Location or Private_Contact data sets `Cache-Control: no-store`, for every route of a delivered service documented as returning such data.
- FR-022. THE Verification_Task set SHALL include an automated test confirming a disclosure of private data is written to the owning service's `audit_event` table, for every route of a delivered service documented as disclosing such data.
- FR-023. THE Verification_Task set SHALL mark as blocked, with the blocking spec (PL-007, PL-008) named, every privacy test in `testing.md` that depends on the `LocationAccessGrant` flow of ADR-0002, because that flow is not implemented until those specs land.
- FR-024. THE Verification_Task set SHALL include an automated test confirming a removed Organization member's next request for that organization's private data is rejected, reusing PL-003's own test as the verification evidence and recording it in the PL-013 traceability table rather than duplicating it.

#### Dependency, container and secret scanning

- FR-030. THE CI_Gate set SHALL continue to run `pnpm audit --audit-level=high` and `pip-audit --strict` on every push and pull request, as already configured in `ci.yml`.
- FR-031. THE CI_Gate set SHALL add one Container_Scan job per Container_Image, run on every push and pull request that changes the owning service's Dockerfile or source, after the image is built.
- FR-032. IF a Container_Scan finds a vulnerability at or above the configured failure severity, THEN THE CI_Gate SHALL fail the job and report the finding, and SHALL NOT publish the image.
- FR-033. IF the Container_Scan's configured failure severity is not set, THEN the Container_Scan job SHALL run in report-only mode and SHALL NOT fail the build, until the Product Owner sets the severity (gated, OD).
- FR-034. THE Secret_Scan SHALL be extended to scan every Dockerfile, Compose file and deployment script added by this spec for a real credential pattern, using the same pattern set as `tools/scripts/frontend-secret-scan.mjs` where applicable.
- FR-035. THE CI_Gate set SHALL document a severity-exception process: an accepted-risk entry with reviewer, reason, and expiry date, recorded in a file this spec creates, rather than silently suppressing a scan finding.

#### Database security verification

- FR-040. THE Verification_Task set SHALL extend `tools/scripts/db/database-privileges.test.mjs`-style checks to assert, for every schema bootstrapped in `database/`, that the schema's Runtime_Role cannot `SELECT` from any other service's schema.
- FR-041. THE Verification_Task set SHALL assert that every Runtime_Role is rejected when attempting `CREATE TABLE`, `ALTER TABLE` or `DROP TABLE` in its own schema.
- FR-042. THE Verification_Task set SHALL assert that every Migration_Role is rejected when attempting to read or write another service's schema.
- FR-043. THE Verification_Task set SHALL assert that every Append_Only_Table's Runtime_Role grant is exactly `SELECT, INSERT` and that `UPDATE` and `DELETE` are rejected, for every such table across every delivered service schema, extending the existing `pl_admin.enforce_audit_append_only()` mechanism's test coverage.
- FR-044. THE Verification_Task set SHALL assert that `database/_shared/00-admin.sql`'s PUBLIC-privilege lockdown and `anon`/`authenticated` revocation statements are present and unchanged in intent for every bootstrap file added since PL-000.

#### Backup and restore

- FR-050. THE Backup_Restore_Test SHALL seed a throwaway PostgreSQL/PostGIS container with representative fixture rows across at least one delivered service's schema, take a backup using a documented method (e.g., `pg_dump`), restore it into a second throwaway container, and assert the restored row counts and a sample of row content match the source.
- FR-051. THE Backup_Restore_Test SHALL assert that the restored database's per-service roles and their privileges match the source after the restore procedure is re-applied (`pnpm db:bootstrap`-equivalent), because a raw data restore does not include role definitions.
- FR-052. THE Backup_Restore_Test script SHALL be runnable on demand (`pnpm` script) and SHALL document why it is not a default CI_Gate (cost and runtime), per `testing.md`'s CI gates guidance, which lists it among gates rather than mandating every gate run on every push.
- FR-053. THE Disaster_Recovery_Runbook SHALL document the backup method, restore procedure, and verification steps as a referenced, repeatable runbook, without inventing a backup frequency or retention period (open decision).

#### Disaster recovery

- FR-060. THE Disaster_Recovery_Runbook SHALL document a recovery procedure for at least these scenarios: loss of the compute host, loss of the database, loss of the message broker, and suspected secret compromise.
- FR-061. THE Disaster_Recovery_Runbook SHALL document, for the suspected-secret-compromise scenario, the rotation procedure for every secret class named in `.env.example` (database role passwords, Supabase keys, service-identity keys, OTP hash secret), without listing any real value.
- FR-062. THE Disaster_Recovery_Runbook SHALL state that no RPO or RTO value is committed in this document and SHALL list it as an open decision for the Product Owner.

#### Observability

- FR-070. THE PL-013 observability review SHALL confirm, for every delivered service, that `/health`, `/ready` and `/metrics` endpoints exist and that `/ready` reports each service's critical dependencies as failing and non-critical dependencies as degraded, consistent with the existing `DependencyCheck` pattern.
- FR-071. THE PL-013 observability review SHALL confirm that every delivered service's logger redacts the field-name and free-text patterns of `libs/backend/common/src/redaction.ts` and SHALL add a regression test if a gap is found.
- FR-072. THE PL-013 observability review SHALL confirm that the HTTP correlation-ID header and the RabbitMQ `correlationId` message header propagate end to end for at least one cross-service flow already covered by an existing integration test, citing that test rather than duplicating it.
- FR-073. THE Alert_Rule catalog SHALL list, by condition only (no threshold number), at minimum: `/ready` reporting a critical dependency as failing, a dead-letter queue receiving a message, an `audit_event` insert failure, and a Container_Scan failure on a published image.
- FR-074. THE Alert_Rule catalog SHALL state that notification channel and paging mechanism are open decisions, and SHALL NOT assume or configure a specific paging product.

#### Deployment automation

- FR-080. THE Hackathon_Demo_Topology SHALL be documented as a single EC2 instance running `docker-compose.yml` plus the service containers, with an explicit statement, copied from ADR-0001, that it is a demonstration topology and not the production architecture.
- FR-081. THE Hackathon_Demo_Topology deployment procedure SHALL be a script or documented command sequence that builds every Container_Image, starts the stack with Compose, runs `pnpm db:bootstrap` and `pnpm db:migrate`-equivalent steps, and reports health of every service, runnable against a local or throwaway Compose stack without provisioning a cloud resource.
- FR-082. THE Production_Topology document SHALL propose an AWS ap-south-1 architecture consistent with `tech.md`'s approved baseline (no Kubernetes, no service mesh, no Kafka) and ADR-0001's options, and SHALL include a cost breakdown against the 15,000 INR/month target and 20,000 INR ceiling using the same planning-cap method as ADR-0001, explicitly labeled as unverified planning figures.
- FR-083. THE Production_Topology document SHALL propose a separation between staging and production or document the cost trade-off of omitting staging, consistent with ADR-0001's open decision D11, without resolving D11 itself.
- FR-084. THE Production_Topology document SHALL state that no resource described in it is provisioned by this spec, and that provisioning requires explicit Product Owner approval per `tech.md`.
- FR-085. EACH Container_Image's Dockerfile SHALL be reviewed by this spec for a non-root `USER` directive, a `HEALTHCHECK`, and a minimal base image, and any delivered Dockerfile found missing one of these SHALL be corrected as part of this spec's tasks (code change, not a new service).

#### Release readiness and rollback

- FR-090. THE Release_Readiness_Checklist SHALL enumerate, as discrete items, every CI_Gate named in `testing.md`'s "CI gates" section and every Verification_Task category of this spec, each marked pass, fail, or not-applicable-yet with the blocking spec named.
- FR-091. THE Release_Readiness_Checklist SHALL be partially automated by a script that runs the checkable items (format, lint, typecheck, unit, contract, migration validation, dependency/container/secret scan, affected build) and reports a per-item pass/fail summary.
- FR-092. THE Release_Readiness_Checklist SHALL require that the mandatory suites named in `testing.md` (reservation, privacy, lifecycle) pass before a release candidate is marked ready, for every service that implements them.
- FR-093. THE Rollback_Procedure SHALL document reverting every Container_Image to its previous known-good tag and restarting the stack, and SHALL document that a Prisma migration rollback uses a new forward migration or a backup restore, consistent with Prisma's lack of automatic down-migrations, rather than inventing a down-migration mechanism.
- FR-094. THE Rollback_Procedure SHALL state the decision criteria for triggering a rollback only as a documented judgment call (failed health check, failed smoke test, critical defect found post-release) without inventing a numeric SLO-based trigger.

#### Production configuration validation

- FR-100. THE Production_Config_Validator SHALL check that every required technical environment variable named in the "Shared", "Database", "Redis/RabbitMQ" and auth sections of `.env.example` is present in a candidate configuration, without reading or printing its value.
- FR-101. IF a candidate configuration's value for a secret-shaped variable matches a known placeholder pattern from `.env.example` (e.g., `local-dev-only-change-me`, `<server-only-...>`), THEN THE Production_Config_Validator SHALL fail with a finding naming the variable, never the value.
- FR-102. THE Production_Config_Validator SHALL check that `NODE_ENV` is not `development` and that `AUTH_COOKIE_SAME_SITE` and CORS-origin-shaped variables are set to a non-wildcard value, when those variables are present.
- FR-103. THE Production_Config_Validator SHALL exit non-zero on any finding and SHALL list all findings in one run rather than stopping at the first.

### Non-functional requirements

- NFR-001. Every script and test this spec adds SHALL compile under the workspace's strict TypeScript configuration (or pass `ruff`/`mypy` if Python) with no `any` lacking a justified comment.
- NFR-002. Every Verification_Task SHALL run against the local Docker Compose stack or a throwaway container started by the test itself, and SHALL NOT require network access to a provisioned cloud resource.
- NFR-003. Every script this spec adds SHALL write structured JSON logs or plain deterministic console output suitable for CI capture, and SHALL NOT print a secret value.
- NFR-004. THE Release_Readiness_Checklist script and the Production_Config_Validator SHALL be idempotent: running them twice against the same inputs SHALL produce the same result.
- NFR-005. Every new CI_Gate job SHALL have a timeout consistent with the existing jobs in `ci.yml` (15 to 45 minutes) and SHALL NOT be allowed to hang indefinitely.
- NFR-006. THE documents this spec creates (Threat_Model, Disaster_Recovery_Runbook, Release_Readiness_Checklist, Production_Topology) SHALL each state their own open decisions inline, consistent with this document's "Open decisions for Product Owner" pattern, so a reader does not need to cross-reference to find an unresolved item.

### Security requirements

- SEC-001. THE Container_Scan CI_Gate SHALL scan every published Container_Image and SHALL be configured to fail closed (report-only until OD sets severity, per FR-033) rather than silently passing when the tool itself errors.
- SEC-002. THE Secret_Scan extension SHALL cover every file path this spec adds under `infrastructure/`, `tools/scripts/` and `docs/deployment/`, and SHALL be registered as a CI_Gate step.
- SEC-003. THE database security Verification_Tasks SHALL run with `PANTRYLOOP_DB_TESTS_SKIP_WITHOUT_DOCKER` honored consistently with the existing `tools/scripts/db` test suite, so CI behavior is unchanged for contributors without Docker.
- SEC-004. THE Production_Config_Validator SHALL be runnable without Supabase, AWS or any other live credential, operating only on the shape of a supplied configuration object or file.
- SEC-005. THE Disaster_Recovery_Runbook's secret-rotation procedure SHALL state that rotated values are written only to the deployment target's secret store or environment, never to a document, log or commit, consistent with `security.md` "Secrets".
- SEC-006. THE Threat_Model SHALL be stored under `docs/security/` and SHALL contain no real credential, real hostname of a provisioned resource, or real IP address, because no resource is provisioned by this spec.
- SEC-007. EACH Container_Image's Dockerfile correction under FR-085 SHALL preserve the existing `HEALTHCHECK` command shape already used by the delivered Dockerfiles, changing only what is missing.

### Privacy requirements

- PRV-001. THE Verification_Tasks of this spec SHALL themselves never log, print or persist a real private address, phone number, email address or document name; fixture data used in tests SHALL be synthetic, consistent with `product.md`'s synthetic-and-labelled-demo-data rule.
- PRV-002. THE Backup_Restore_Test's fixture data SHALL be synthetic and clearly labelled as such in the script, so a restored backup used in CI or local testing carries no real personal data.
- PRV-003. THE Threat_Model's disclosure-flow analysis (FR-004) SHALL reference the Consent_Record and audit requirements of `security.md` and PL-003 rather than restate private field values.

### Data ownership requirements

- DO-001. PL-013 SHALL own only the documents, scripts and CI job definitions it creates under `docs/security/`, `docs/deployment/`, `infrastructure/` and `tools/scripts/`. It SHALL own no PostgreSQL schema, no new database role beyond what existing bootstrap scripts already define, and no domain data.
- DO-002. PL-013 SHALL NOT modify a service's domain logic, Prisma schema, or OpenAPI contract. A Dockerfile correction under FR-085 is a build/ops change, not a domain change.
- DO-003. PL-013 SHALL NOT create a new database schema or role; its database Verification_Tasks run against roles already bootstrapped by `database/<service>/bootstrap.sql`.

### API requirements

- API-001. PL-013 adds no public or internal HTTP route. Any script it adds that resembles an endpoint (e.g., a local health-check aggregator for the demo topology) SHALL be a CLI script, not a served route, unless a later spec adopts it as a route.
- API-002. THE Release_Readiness_Checklist script and the Production_Config_Validator SHALL be exposed as `pnpm` scripts in the root `package.json`, following the naming convention of existing scripts (`validate:*`, `test:*`, `scan:*`).

### Event requirements

- EVT-001. PL-013 adds no new domain event. Where a Verification_Task needs to observe an existing event (e.g., to confirm `correlationId` propagation), it SHALL consume the event through the existing test doubles or a throwaway RabbitMQ container, consistent with `ci.yml`'s `rabbitmq` job.

### Failure scenarios

| ID | Scenario | Behavior |
|---|---|---|
| FS-001 | Container_Scan tool errors (not a finding, a tool failure) | CI_Gate fails the job and reports the tool error, does not treat it as a clean scan |
| FS-002 | Container_Scan severity gate not yet configured (OD) | Job runs report-only, does not fail the build, logs that the gate is not yet enforced |
| FS-003 | Backup_Restore_Test's throwaway container fails to start | Script exits non-zero with a clear message, does not report false success |
| FS-004 | Production_Config_Validator given a configuration missing a required key | Exits non-zero, lists the missing key name, never a value |
| FS-005 | Production_Config_Validator given a configuration with a known placeholder value | Exits non-zero, names the variable, never echoes the placeholder value verbatim if it resembles a credential shape |
| FS-006 | Database privilege Verification_Task run without Docker available | Skipped with a clear message when `PANTRYLOOP_DB_TESTS_SKIP_WITHOUT_DOCKER=1`, otherwise fails loudly |
| FS-007 | Release_Readiness_Checklist script finds a mandatory suite (privacy, lifecycle, reservation concurrency) failing | Checklist reports overall not-ready, regardless of other items passing |
| FS-008 | Secret_Scan extension finds a real-looking credential in a new deployment script | CI_Gate fails, finding is reported with file and line, never the matched secret value |

### Dependencies

- PL-000: service skeletons, `libs/backend/common` (redaction, logger, health/ready, metrics, outbox/inbox), Docker Compose stack, `database/` bootstrap SQL, `ci.yml` baseline jobs (`affected`, `database`, `rabbitmq`, `audit`).
- PL-002: Gateway auth, rate limiting, service identity, CORS allowlist, internal-route blocking (`R2`), already-delivered Verification_Task targets.
- PL-003: tenant isolation, consent records, disclosure audit pattern, the only delivered service with Private_Location/Private_Contact behavior as of this spec, used as the concrete Verification_Task target for FR-020 to FR-022.
- ADR-0001 (hosting, budget, hackathon topology), ADR-0002 (address disclosure, referenced by the Threat_Model and marked blocked for full verification until PL-007/PL-008), ADR-0003 (cross-service interaction, audit), ADR-0007 (event reliability, dead-letter), ADR-0010 (Electron/Capacitor security baseline).
- `testing.md` and `security.md` (`.kiro/steering/`), which this spec's traceability tables map against.
- PL-007, PL-008, PL-011, PL-012: not yet delivered; FR-023 and several traceability rows name them as blocking.
- No new third-party dependency is installed before Product Owner approval (OD-05): specifically, the Container_Scan tool choice (e.g., Trivy or Grype).

### Assumptions

- A-01. The Container_Scan tool is assumed to be a free, CI-friendly, widely used open-source scanner (the design document names a specific candidate for Product Owner approval); no license cost is assumed to affect the budget.
- A-02. The Backup_Restore_Test targets PostgreSQL/PostGIS only, because Redis and RabbitMQ hold no durable domain data requiring a tested restore in Phase 1 (RabbitMQ messages are transient by design, Redis is cache/rate-limit state); this is recorded as an open decision rather than a certainty.
- A-03. The Hackathon_Demo_Topology deployment script targets a Linux EC2-class host or an equivalent local Linux container host, consistent with the existing Dockerfiles (`node:24-alpine`, `python:3.13-slim`), and is exercised in this spec only against a local or CI-hosted Docker stack, never a provisioned EC2 instance.
- A-04. Every numeric severity threshold, RPO/RTO value, alert threshold and retention period is deliberately left as an open decision; no default is invented anywhere in this spec's documents or scripts.
- A-05. The Production_Topology document is a proposal for Product Owner review, not an ADR by itself; it may be promoted to an ADR (e.g., superseding part of ADR-0001) after approval, which is itself an open decision.
- A-06. PL-013's database Verification_Tasks run against every schema that exists in `database/` at implementation time (`organization`, `donation`, `matching`, `reservation`, `fulfillment`, `notification`, `impact`, `ai`), and are written to be extended, not rewritten, when a later spec adds a schema.
- A-07. "Critical security rule" for the purpose of this spec's traceability table means every bullet under `security.md`'s "Authorization", "Internal calls", "No direct client-to-database access", "Location privacy (P0)", "Audit", "Storage and images", "Secrets" and "Data" headings, because these are the headings `security.md` itself marks as mandatory controls rather than deferred design items.

### Open decisions for Product Owner

Each item names the assumption used meanwhile and what stays blocked or report-only until it is decided. None of these values is set in this document.

- OD-01. Container_Scan tool choice and its failure-severity threshold. Assumption: report-only mode until decided (FR-033, SEC-001).
- OD-02. Dependency_Scan (`pnpm audit`, `pip-audit`) exception process owner and expiry policy for accepted-risk entries. Assumption: a file this spec creates records exceptions; no auto-expiry enforcement exists yet.
- OD-03. Backup frequency and retention period for the Production_Topology. Assumption: the Backup_Restore_Test proves the mechanism works; no schedule is set.
- OD-04. RPO and RTO targets for disaster recovery. Assumption: none set; the runbook documents procedure, not a time bound.
- OD-05. Approval of the Container_Scan tool as a new dependency (tool name proposed in `design.md`, pending approval).
- OD-06. Alert_Rule notification channel and paging mechanism. Assumption: conditions are catalogued; delivery mechanism is undecided.
- OD-07. Whether the Production_Topology includes a staging environment (ADR-0001 D11). Assumption: documented as a cost trade-off, not resolved here.
- OD-08. Numeric severity gate for the Container_Scan and for treating a `pnpm audit`/`pip-audit` finding as release-blocking versus exception-eligible.
- OD-09. Whether and when the Production_Topology proposal is promoted to a superseding ADR for ADR-0001.
- OD-10. Rollback decision authority: who may trigger a production rollback and whether it needs two-person approval, consistent with `security.md`'s "Administrators" no-impersonation rule but otherwise undecided here.
- OD-11. Retention and deletion policy for Container_Scan and Dependency_Scan reports, and for Backup_Restore_Test logs that might incidentally contain fixture data shapes.
- OD-12. Whether a Web Application Firewall or equivalent edge protection is added to the Production_Topology, and its cost.

### Acceptance criteria

- AC-001. WHEN the Threat_Model document is reviewed, THE document SHALL contain at least one threat per STRIDE category for each of the Gateway, every delivered Node service, the AI service, and the three client platforms, each with a stated mitigation or an open decision (FR-001 to FR-003).
- AC-002. WHEN the ADR-0002 disclosure flow is reviewed in the Threat_Model, THE document SHALL analyze it as a distinct trust-boundary crossing (FR-004).
- AC-003. WHEN the Verification_Task suite for `security.md`'s "Authorization" section is run, THE suite SHALL report pass, fail, or blocked-with-named-spec for every bullet, with no bullet silently omitted (FR-010).
- AC-004. WHEN a request to any delivered service's `/internal/v1` route is attempted through the Gateway, THE request SHALL be rejected with 404 for every such route (FR-011).
- AC-005. WHEN a request with no token, an expired token, or a wrong-role-claim token is sent to any delivered service's protected route, THE request SHALL be rejected, for every such service (FR-012).
- AC-006. WHEN the Electron and Capacitor bundles are scanned, THE scan SHALL find no Supabase service-role key or other server-only secret (FR-015).
- AC-007. WHEN PL-003's public-profile and marketplace-shaped payloads are inspected by the Verification_Task, THE payloads SHALL contain no exact address or exact coordinate (FR-020).
- AC-008. WHEN a response carrying Private_Location or Private_Contact data is inspected, THE response SHALL carry `Cache-Control: no-store` (FR-021).
- AC-009. WHEN a disclosure of private data occurs on a delivered route, THE owning service's `audit_event` table SHALL contain a corresponding row (FR-022).
- AC-010. WHEN a privacy test depends on the ADR-0002 `LocationAccessGrant` flow, THE Verification_Task set SHALL report it blocked with PL-007/PL-008 named, not failing or silently skipped (FR-023).
- AC-011. WHEN `pnpm audit --audit-level=high` or `pip-audit --strict` finds a high or critical vulnerability with no recorded exception, THE CI_Gate SHALL fail the build (FR-030, FR-035).
- AC-012. WHEN a Container_Scan job runs against a built Container_Image and the failure severity is configured, THE job SHALL fail the build on a finding at or above that severity and SHALL NOT publish the image (FR-031, FR-032).
- AC-013. WHEN the failure severity is not configured, THE Container_Scan job SHALL run and report without failing the build (FR-033).
- AC-014. WHEN the extended Secret_Scan is run against a deployment script containing a real-looking credential pattern, THE scan SHALL fail and SHALL report the file and line without the matched value (FR-034, FS-008).
- AC-015. WHEN any Runtime_Role attempts to `SELECT` from another service's schema, THE database SHALL reject it, for every schema pair across every delivered service (FR-040).
- AC-016. WHEN any Runtime_Role attempts `CREATE TABLE`, `ALTER TABLE` or `DROP TABLE` in its own schema, THE database SHALL reject it (FR-041).
- AC-017. WHEN any Migration_Role attempts to read or write another service's schema, THE database SHALL reject it (FR-042).
- AC-018. WHEN any Runtime_Role attempts `UPDATE` or `DELETE` on an Append_Only_Table, THE database SHALL reject it, for every such table across every delivered service (FR-043).
- AC-019. WHEN the Backup_Restore_Test is run, THE restored throwaway database SHALL contain the same row counts and a matching content sample as the source, and SHALL have the same per-service role privileges after the restore procedure (FR-050, FR-051).
- AC-020. WHEN the Disaster_Recovery_Runbook is reviewed, THE document SHALL cover compute loss, database loss, broker loss and secret compromise, each with a procedure and no invented RPO/RTO value (FR-060 to FR-062).
- AC-021. WHEN every delivered service's `/health`, `/ready` and `/metrics` endpoints are checked, THE review SHALL confirm their presence and correct critical/degraded classification for each service (FR-070).
- AC-022. WHEN the Alert_Rule catalog is reviewed, THE catalog SHALL list the four minimum conditions of FR-073 with no invented numeric threshold (FR-073, FR-074).
- AC-023. WHEN the Hackathon_Demo_Topology deployment script is run against a local or CI Docker host, THE script SHALL build every Container_Image, start the stack, run the bootstrap and migration steps, and report health for every service (FR-081).
- AC-024. WHEN the Production_Topology document is reviewed, THE document SHALL include an AWS ap-south-1 architecture proposal, a cost breakdown against the 15,000/20,000 INR targets labeled as unverified planning figures, and an explicit statement that nothing in it is provisioned (FR-082, FR-084).
- AC-025. WHEN every delivered service's Dockerfile is reviewed, THE review SHALL confirm a non-root `USER`, a `HEALTHCHECK`, and a minimal base image, and SHALL correct any Dockerfile found missing one (FR-085).
- AC-026. WHEN the Release_Readiness_Checklist script is run, THE script SHALL report a per-item pass/fail/not-applicable summary covering every CI_Gate named in `testing.md` and every Verification_Task category of this spec (FR-090, FR-091).
- AC-027. WHEN any mandatory suite (reservation concurrency, privacy, lifecycle) fails for a service that implements it, THE Release_Readiness_Checklist SHALL report overall not-ready regardless of other items (FR-092, FS-007).
- AC-028. WHEN the Rollback_Procedure is reviewed, THE document SHALL describe reverting every Container_Image to its previous tag and the Prisma-consistent approach to a migration rollback, without inventing an automatic down-migration mechanism (FR-093).
- AC-029. WHEN the Production_Config_Validator is run against a configuration missing a required key, THE validator SHALL exit non-zero and name the missing key without printing a value (FR-100, FS-004).
- AC-030. WHEN the Production_Config_Validator is run against a configuration containing a known placeholder value for a secret-shaped variable, THE validator SHALL exit non-zero and name the variable without echoing the matched value (FR-101, FS-005).
- AC-031. WHEN the Production_Config_Validator is run against a configuration with `NODE_ENV=development` or a wildcard CORS origin, THE validator SHALL report a finding for each (FR-102).
- AC-032. WHEN the Production_Config_Validator finds more than one issue in a single run, THE validator SHALL report all of them, not only the first (FR-103).
- AC-033. WHEN every critical rule named in `security.md`'s mandatory headings (A-07) is checked against this spec's traceability table, THE table SHALL map each rule to at least one Verification_Task, Release_Readiness_Checklist item, or a named open decision, with none omitted.
- AC-034. WHEN every privacy test named in `testing.md`'s "Privacy tests (mandatory)" section is checked against this spec's traceability table, THE table SHALL map each test to at least one Verification_Task or a named blocking spec, with none omitted.
- AC-035. WHEN PL-013 implementation completes, THE repository SHALL contain no provisioned cloud resource reference, no real secret, and no new domain business logic (`tech.md`, `security.md`, this document's scope statement).
