# Database bootstrap

Bootstrap SQL only: roles, schemas, grants, extensions. Prisma schema and migrations live in each service's `prisma/` folder (task 16).

## Layout

- `_shared/00-admin.sql`: PostGIS (in `public`), lockdown of PUBLIC, `pl_admin` schema with audit enforcement function and event trigger.
- `_shared/service.sql`: template for one service. Reads `<SVC>_RT_PASSWORD` and `<SVC>_MIG_PASSWORD` from the psql process environment.
- `<service>/bootstrap.sql`: sets `svc` and includes the template. Services: organization, donation, matching, reservation, fulfillment, notification, impact, ai.
- `_shared/99-finalize.sql`: re-applies the audit rule to existing `audit_event` tables.

## Run

```
docker compose up -d --wait
pnpm db:bootstrap        # node tools/scripts/db/bootstrap.mjs, reads .env, safe to rerun
```

The script runs psql inside the Compose container as the admin. It is not an init-dir script because those run only on a fresh volume. Rerunning rotates role passwords to the current env values. A missing or short (<8) password fails the run.

## Model

| Item                  | Rule                                                                                                                                                                  |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Schema `<svc>`        | owned by `<svc>_mig`; PUBLIC has no access                                                                                                                            |
| `<svc>_rt`            | LOGIN, USAGE on own schema, DML on tables created by `<svc>_mig` there (default privileges), USAGE+SELECT on sequences, EXECUTE on functions. No DDL, no other schema |
| `<svc>_mig`           | LOGIN, owns its schema (DDL there only). No access to other schemas                                                                                                   |
| Both roles            | NOINHERIT, no superuser/createdb/createrole/replication/bypassrls, no CREATE on database or `public`, USAGE on `public` for PostGIS                                   |
| `public` and database | PUBLIC loses all privileges; `anon` and `authenticated` are revoked if they exist                                                                                     |
| PostGIS               | created once in `public` by the admin                                                                                                                                 |

## Audit append-only

Default privileges give `<svc>_rt` UPDATE and DELETE on every new table. `pl_admin.enforce_audit_append_only()` (SECURITY DEFINER, admin-owned) then revokes everything on `<svc>.audit_event` from `<svc>_rt` and grants SELECT, INSERT only. An event trigger (`CREATE TABLE`, `ALTER TABLE`, `GRANT`, `REVOKE`) calls it right after any such command, so there is no window and a later `GRANT` by the migration role is undone. Task 16 migrations need no extra step.

Other append-only tables are registered in `pl_admin.append_only_table` (schema, table) by the service's `bootstrap.sql` and get the same treatment. Donation registers `donation_status_history`, `donation_quantity_history`, `donation_revision` and `donor_declaration`.
The same function applies the same SELECT and INSERT only rule to the other append-only tables of the organization service: `organization.status_history`, `membership_history`, `consent_record` and `capability_version` (PL-003 SEC-010). To add a table for another service, extend the `(schema, table)` list in the first loop of `pl_admin.enforce_audit_append_only`.

The same function revokes all privileges on `<svc>._prisma_migrations` from `<svc>_rt`. The runtime role has no need to read or write migration history, and without this it would hold DML there through the default privileges. The migration role owns the table and is unaffected.

Tests: `pnpm test:db` (task 17) starts a throwaway PostGIS container and logs in as every role over TCP. It needs Docker and fails if Docker is missing, unless `PANTRYLOOP_DB_TESTS_SKIP_WITHOUT_DOCKER=1` is set.

Hosts that forbid event triggers (possibly Supabase, see task 18): after each migration run `SELECT pl_admin.enforce_audit_append_only();` as admin. `pnpm db:bootstrap` does this too.

## Notes for task 16

- The migration role cannot `CREATE SCHEMA` (no database CREATE); the schema already exists, so do not let Prisma try to create it.
- Connect with `search_path` for the service schema (`?schema=<svc>` in the Prisma URL).

## Demo role users (local/demo only)

The development API Gateway seeds one confirmed Supabase Auth login and matching organization assignment per role at startup, but only when `PANTRYLOOP_ALLOW_DEMO_SEED=1`. Set `DEMO_SUPABASE_URL` and `SUPABASE_URL` to the same dedicated non-production Supabase project, provide its anon key as `SUPABASE_ANON_KEY`, and set the service-role key only as `DEMO_SUPABASE_SERVICE_ROLE_KEY`. The script also requires `ORGANIZATION_MIGRATION_DATABASE_URL` for the local database. The database guard only permits loopback hosts, production environments are refused, and no demo service-role key is used by the Gateway or frontend.

```powershell
$env:PANTRYLOOP_ALLOW_DEMO_SEED = "1"
pnpm nx serve api-gateway
```

The script generates unique high-entropy passwords and stores them in `.demo-credentials.local.json`, which is git-ignored. Keep that file private; it is the local login list. The seven emails use the `@pantryloop.test` domain: donor admin/staff, NGO admin/staff, delivery admin/operator and Platform_Admin. Seeding is idempotent and reuses the saved passwords. To rotate/reset the demo credentials, stop the app, remove that local credentials file, and restart with the explicit opt-in; existing demo accounts will receive new generated passwords. Never use real or production accounts in the demo namespace.

The standalone `node tools/scripts/db/seed-demo-users.mjs` command performs the same local-only seed without starting the Gateway. The legacy `seed-demo-platform-admin.mjs` script remains available when only the synthetic Platform_Admin database assignment is needed.
