# ADR-0001: Hosting and environment baseline

Status: Proposed. The baseline below is Product Owner approved. The Supabase database choice is a preferred proposal that is valid only after the validation checklist passes.
Date: 2026-11-24
Nothing is provisioned by this ADR.

## Context

PantryLoop needs a hackathon-ready deployment for about nine containerized services (gateway, seven Node services, one Python service), PostgreSQL with PostGIS, Redis, RabbitMQ, a PWA and Supabase Auth/Storage. The blueprint asks for independently deployable containers, staging and production separation, backups with a tested restore, and no Kubernetes in Phase 1.

## Approved baseline

- Cloud: AWS, region ap-south-1 (Mumbai).
- Infrastructure target 15,000 INR per month. Planning ceiling 20,000 INR per month.
- Single EC2 instance with Docker Compose is acceptable for hackathon demonstration only.
- No Kubernetes. No cloud provisioning without explicit approval.
- Preferred initial database: Supabase PostgreSQL in Mumbai, subject to validation.

## Options

| Option        | Compute                                                | Database                                      | Fit                                                                                                                                                         |
| ------------- | ------------------------------------------------------ | --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A (preferred) | One EC2 instance, Docker Compose                       | Supabase PostgreSQL (Mumbai)                  | Lowest cost with managed database, Auth and Storage in one place. Single point of failure for compute. Weak staging isolation                               |
| B             | One EC2 instance, Docker Compose                       | Amazon RDS PostgreSQL (PostGIS) in ap-south-1 | Stays inside AWS. Higher cost. Separate vendor for Auth and Storage remains                                                                                 |
| C             | ECS Fargate, one task per service                      | RDS                                           | Best isolation and independent scaling. Nine always-on tasks plus load balancer and networking likely exceed the ceiling. Not recommended for the hackathon |
| D             | One EC2 instance running everything including Postgres | Postgres in a container                       | Cheapest. No managed backups, higher data-loss risk. Not recommended                                                                                        |

## Cost assumptions (planning allocation, not quotes)

No prices were verified for this ADR. The table is a spending cap per line so the target can be checked before provisioning. Exchange rate assumed about 85 INR per USD, to be verified.

| Line                                            | Planning cap per month (INR) | Notes                                                                    |
| ----------------------------------------------- | ---------------------------- | ------------------------------------------------------------------------ |
| EC2 compute for ~9 services, Redis, RabbitMQ    | 6,000                        | Size from measured memory use. Verify the on-demand price for ap-south-1 |
| Supabase database and Auth/Storage, one project | 2,500                        | Assumes a paid plan of roughly USD 25. Verify plan limits and backups    |
| EBS, S3, backups                                | 1,500                        |                                                                          |
| Data transfer and CloudFront for the PWA        | 1,000                        |                                                                          |
| Logs, monitoring, secrets                       | 1,000                        |                                                                          |
| Domain, TLS, misc                               | 500                          |                                                                          |
| Contingency                                     | 2,500                        | Brings the target to 15,000                                              |
| Optional staging project                        | up to 2,500                  | Uses ceiling headroom, up to 20,000 total                                |

Before any provisioning, replace this table with verified prices and get approval.

## Validation checklist for Supabase (task 18, gated)

1. PostGIS extension is available and the pinned version works with the Prisma raw SQL queries.
2. Custom per-service runtime and migration roles can be created with only the privileges in `design.md`.
3. Prisma works through the pooler for runtime and through a direct connection for migrations.
4. The Data API is disabled or service schemas are unexposed, and `anon` and `authenticated` have no privileges on them (no direct client-to-database access).
5. Automated backups and restore options on the chosen plan meet the blueprint's tested-restore requirement.
6. Mumbai region is available for the chosen plan.
   If any item fails, fall back to option B.

## Validation results (task 18, run 2026-11-25)

Scope: one Product Owner approved Supabase project (ref `mvowfcwinqdkgjbbyzjw`), checked with the `postgres` account from a developer machine. Credentials are kept only in the git-ignored `.env`. Every object created used the `plval_` prefix (four login roles, two service schemas, one PostGIS schema) and was dropped at the end. A final query returned 0 `plval%` roles, 0 `plval%` schemas and 0 PostGIS extensions. No existing data was touched, and the production bootstrap SQL was not run.

Server facts: PostgreSQL 17.12 (aarch64). `postgres` is not a superuser but has CREATEROLE and CREATEDB. `max_connections` = 60. TLS was active on the session. `public` had no tables before the test.

| #   | Item                 | Result                    | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| --- | -------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | PostGIS              | Pass, with a version note | `postgis` 3.3.7 is available, not installed by default. `postgres` installed it in a custom schema. `geography(Point,4326)`, a GiST index, `ST_DWithin` and `ST_Distance` worked as runtime and migration roles once they had USAGE on the extension schema. Local Compose uses `postgis/postgis:17-3.5` (PostGIS 3.5), so the PostGIS minor version differs from Supabase (3.3.7).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 2   | Per-service roles    | Pass                      | `postgres` created NOSUPERUSER/NOBYPASSRLS login roles. The migration role owned its schema and created tables, an index and an append-only trigger. It got `permission denied` on the other service's schema. The runtime role could run DML and spatial queries. It could not create, alter or drop tables, could not read the other schema, could not `SET ROLE anon`, and its UPDATE and DELETE on the audit table were rejected.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 3   | Prisma with pooler   | Partial                   | The project's dedicated PgBouncer on `db.<ref>.supabase.co:6543` (transaction mode) worked. `prisma migrate deploy` applied the donation-service baseline as the migration role with `pgbouncer=true`. `prisma migrate status` reported up to date for both roles. The runtime role inserted into the Prisma-created `outbox` and got `must be owner` on DROP. The direct port 5432 worked earlier in the run (as the migration role, `migrate status` there reported the baseline as not yet applied). It then stopped accepting TCP connections from this machine after failed password authentications, which matches Supabase's automatic network ban. Migrate deploy over the direct connection, which is the design for migrations, was therefore not completed. The shared Supavisor pooler (`aws-0`/`aws-1-ap-south-1.pooler.supabase.com`) answered `tenant/user ... not found`, so this project is not on the ap-south-1 shared pooler. See item 6. |
| 4   | Data API restriction | Partial                   | For a new custom schema, `anon`, `authenticated` and `service_role` had no USAGE and no table privileges. However, `public`, `storage`, `graphql` and `graphql_public` have default privileges that grant `anon` and `authenticated` full DML on future tables, and both roles have USAGE on `public`. The exposed-schemas list is not stored in the database (`pgrst.db_schemas` is unset and the `authenticator` role has no schema config), so it cannot be checked with SQL.                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 5   | Backups and restore  | Not verified              | `archive_mode=on` with a WAL-G `archive_command` and `wal_level=logical`, which shows WAL archiving is active. The plan tier, daily backup retention, PITR add-on and restore procedure are only visible in the dashboard. No restore was tested.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 6   | Mumbai region        | Not verified, at risk     | The region cannot be read with SQL. The ap-south-1 shared pooler does not know this project, which suggests the project is in another region. Not confirmed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

Findings that affect the design:

- Each runtime and migration role needs `USAGE` on the PostGIS extension schema. Bootstrap SQL for a hosted target must grant it.
- Transaction-mode PgBouncer keeps session state between clients. A temporary table created by one client was visible to a later client, and server connections cached the OID of a role that had been dropped and recreated (`invalid role OID`). Runtime code must not depend on session state (temp tables, `SET`, advisory locks held across statements). Prisma needs `pgbouncer=true` on 6543. Recreating roles under the same name requires restarting the pooler.
- With 60 connections shared by 8 database-owning services and Supabase's own services, each Prisma client needs a small `connection_limit`, sized in the owning spec.
- Never create PantryLoop tables in `public`. Before go-live, disable the Data API or remove all PantryLoop schemas from the exposed list, and revoke the default privileges for `anon` and `authenticated`.

Product Owner manual checks (dashboard):

1. Settings > General: confirm the region is ap-south-1 (Mumbai). If it is not, recreate the project in Mumbai or choose option B.
2. Settings > Database > Network Bans: remove the ban on the developer IP, then rerun task 18 items 3 (migrate deploy over 5432) and 5.
3. Settings > Database > Connection pooling: record the Supavisor host and confirm IPv4 access. The direct host resolved to IPv6 only (AAAA record, no A record).
4. API settings: disable the Data API, or confirm that no PantryLoop schema is exposed.
5. Plan and Backups: record the plan, backup retention and PITR availability and cost. Run one restore test into a scratch project.
6. Rotate the `postgres` database password, because it was shared in chat.

Outcome: option A is not yet accepted. Items 1 and 2 pass. Items 3 and 4 pass with conditions. Items 5 and 6 are open. The status stays Proposed until the manual checks are done.

## Decision

Adopt option A as the hackathon baseline, subject to the checklist. Keep option B as the fallback. Reject C and D for Phase 1.

## Consequences

- One host is a single point of failure and shares CPU and memory across all services. This is acceptable for a demonstration only.
- Production-grade operation needs a later ADR (separate hosts or Fargate, separate staging).
- Postgres major version must match between the local PostGIS image and the hosted database.
- Open decision D11: staging under the budget. Options: a second Supabase project on the same host, a CI-only staging, or none for the hackathon with a documented risk.
