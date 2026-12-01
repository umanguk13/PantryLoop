-- PantryLoop database bootstrap, step 1 of 3: cluster-wide admin setup.
-- Run as the database admin (superuser). Idempotent. Contains no passwords.
-- Run through tools/scripts/db/bootstrap.mjs, never by hand in production.
\set ON_ERROR_STOP on

-- PostGIS is installed once, in schema public. Service roles get USAGE on public (see service.sql)
-- so they can use geometry types and functions. They cannot create objects in public.
CREATE EXTENSION IF NOT EXISTS postgis;

-- Lock down defaults: nobody gets anything through PUBLIC.
REVOKE ALL ON SCHEMA public FROM PUBLIC;
SELECT format('REVOKE ALL ON DATABASE %I FROM PUBLIC', current_database()) \gexec

-- Supabase-style client roles, if present, get nothing (no client access to data).
SELECT format('REVOKE ALL ON SCHEMA public FROM %I', rolname) FROM pg_roles WHERE rolname IN ('anon', 'authenticated') \gexec
SELECT format('REVOKE ALL ON DATABASE %I FROM %I', current_database(), rolname) FROM pg_roles WHERE rolname IN ('anon', 'authenticated') \gexec

-- Admin-only schema holding the audit append-only enforcement.
CREATE SCHEMA IF NOT EXISTS pl_admin;
REVOKE ALL ON SCHEMA pl_admin FROM PUBLIC;

-- Registry of extra append-only tables per service (besides audit_event, which every service has).
-- Rows are added by database/<svc>/bootstrap.sql. Same rule as audit_event: <svc>_rt gets SELECT, INSERT only.
CREATE TABLE IF NOT EXISTS pl_admin.append_only_table (
  schema_name text NOT NULL,
  table_name  text NOT NULL,
  PRIMARY KEY (schema_name, table_name)
);
REVOKE ALL ON TABLE pl_admin.append_only_table FROM PUBLIC;

-- Makes every <svc>.audit_event table, and every table registered above, append-only for <svc>_rt: SELECT and INSERT only.
-- Makes every <svc>.audit_event table append-only for <svc>_rt: SELECT and INSERT only.
-- Services with more append-only tables list them in the (schema, table) set in the first loop below (organization: status_history,
-- membership_history, consent_record, capability_version, per PL-003 SEC-010). The rule is identical.
-- Applies to schemas owned by <svc>_mig where the role <svc>_rt exists.
-- SECURITY DEFINER, so it runs with admin rights even when the migration role triggers it.
-- Callable by the admin as a manual step on hosts that forbid event triggers (see database/README.md).
CREATE OR REPLACE FUNCTION pl_admin.enforce_audit_append_only(p_schema text DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  r record;
  cnt integer := 0;
BEGIN
  FOR r IN
    SELECT ns.nspname AS schema_name, c.relname AS table_name
    FROM pg_class c
    JOIN pg_namespace ns ON ns.oid = c.relnamespace
    JOIN pg_roles owner_role ON owner_role.oid = ns.nspowner
    WHERE (c.relname = 'audit_event'
           OR EXISTS (SELECT 1 FROM pl_admin.append_only_table a WHERE a.schema_name = ns.nspname AND a.table_name = c.relname))
    WHERE (
        c.relname = 'audit_event'
        OR (ns.nspname, c.relname) IN (
          ('organization', 'status_history'),
          ('organization', 'membership_history'),
          ('organization', 'consent_record'),
          ('organization', 'capability_version')
        )
      )
      AND c.relkind IN ('r', 'p')
      AND owner_role.rolname = ns.nspname || '_mig'
      AND EXISTS (SELECT 1 FROM pg_roles rt WHERE rt.rolname = ns.nspname || '_rt')
      AND (p_schema IS NULL OR ns.nspname = p_schema)
  LOOP
    -- PUBLIC too: a migration that runs GRANT ... TO PUBLIC must not reopen update or delete for the runtime role.
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM PUBLIC', r.schema_name, r.table_name);
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM %I', r.schema_name, r.table_name, r.schema_name || '_rt');
    EXECUTE format('GRANT SELECT, INSERT ON TABLE %I.%I TO %I', r.schema_name, r.table_name, r.schema_name || '_rt');
    cnt := cnt + 1;
  END LOOP;

  -- Prisma's migration history is the migration role's business. The runtime role gets no access at all,
  -- so a compromised service cannot rewrite or hide applied migrations (task 17).
  FOR r IN
    SELECT ns.nspname AS schema_name, c.relname AS table_name
    FROM pg_class c
    JOIN pg_namespace ns ON ns.oid = c.relnamespace
    JOIN pg_roles owner_role ON owner_role.oid = ns.nspowner
    WHERE c.relname = '_prisma_migrations'
      AND c.relkind IN ('r', 'p')
      AND owner_role.rolname = ns.nspname || '_mig'
      AND EXISTS (SELECT 1 FROM pg_roles rt WHERE rt.rolname = ns.nspname || '_rt')
      AND (p_schema IS NULL OR ns.nspname = p_schema)
  LOOP
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM %I', r.schema_name, r.table_name, r.schema_name || '_rt');
  END LOOP;
  RETURN cnt;
END
$fn$;
REVOKE ALL ON FUNCTION pl_admin.enforce_audit_append_only(text) FROM PUBLIC;

-- Event trigger: re-applies the audit rule right after any table or grant change, so a table
-- created by <svc>_mig never leaves a window where <svc>_rt can update or delete audit rows.
CREATE OR REPLACE FUNCTION pl_admin.on_ddl_enforce_audit()
RETURNS event_trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  -- Guard: the GRANT/REVOKE issued by the enforcement function must not re-enter it.
  IF current_setting('pl_admin.enforcing', true) = 'on' THEN
    RETURN;
  END IF;
  PERFORM set_config('pl_admin.enforcing', 'on', true);
  PERFORM pl_admin.enforce_audit_append_only();
  PERFORM set_config('pl_admin.enforcing', 'off', true);
END
$fn$;
REVOKE ALL ON FUNCTION pl_admin.on_ddl_enforce_audit() FROM PUBLIC;

DROP EVENT TRIGGER IF EXISTS pl_enforce_audit_append_only;
CREATE EVENT TRIGGER pl_enforce_audit_append_only ON ddl_command_end
  WHEN TAG IN ('CREATE TABLE', 'ALTER TABLE', 'GRANT', 'REVOKE')
  EXECUTE FUNCTION pl_admin.on_ddl_enforce_audit();
