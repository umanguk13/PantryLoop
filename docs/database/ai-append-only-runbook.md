# AI service append-only tables (runbook note)

Applies to `ai.ai_analysis_record` and `ai.analysis_confirmation` (PL-005 task 8.1, SEC-008).

## Why a separate step

`pl_admin.enforce_audit_append_only()` (see `database/_shared/00-admin.sql`) selects tables by the name `audit_event` and `_prisma_migrations` only. It does not cover the two AI tables, so the event trigger does not protect them. `database/README.md` says "Task 16 migrations need no extra step". That holds for `audit_event`, not for these tables.

## What the migration does

`services/ai-intelligence-service/migrations/0001_ai_analysis_record.sql`, run by `ai_mig` (the table owner), revokes all privileges on both tables from `PUBLIC` and `ai_rt`, then grants `ai_rt` SELECT and INSERT only. `ai_mig` can do this without admin rights because it owns the tables.

## Residual risk and follow-up

A later `GRANT` by `ai_mig` can reopen UPDATE or DELETE, because the event trigger does not undo it for these tables. Options, to be decided by the Product Owner under change control since they touch shared bootstrap SQL:

1. Extend `pl_admin.enforce_audit_append_only()` to also match `ai.ai_analysis_record` and `ai.analysis_confirmation`. This is the preferred option. It then covers the event trigger, `pnpm db:bootstrap` and the manual step on hosts without event triggers.
2. Keep the migration-level REVOKE only, and cover it with the database tests (`ai_rt` UPDATE/DELETE must fail, task 8.x).

Until option 1 is done, on hosts that forbid event triggers nothing extra is needed for these tables beyond running the migration as `ai_mig`. For `ai.audit_event`, if one is added, run as admin after each migration:

```
SELECT pl_admin.enforce_audit_append_only();
```

## Apply locally

```
docker compose up -d --wait
pnpm db:bootstrap
# as ai_mig, with search_path or schema-qualified names (the file is schema-qualified):
psql "postgresql://ai_mig:<AI_MIG_PASSWORD>@localhost:5432/pantryloop" -f services/ai-intelligence-service/migrations/0001_ai_analysis_record.sql
```
