-- PantryLoop database bootstrap, step 2 of 3: one service. Included by database/<svc>/bootstrap.sql,
-- which sets the psql variable `svc` first. Run as the database admin. Idempotent.
-- Passwords are read from the environment of the psql process: <SVC>_RT_PASSWORD and <SVC>_MIG_PASSWORD.
-- Passwords never appear in any SQL file.
\set ON_ERROR_STOP on

\if :{?svc}
\else
  \echo 'svc variable is not set'
  SELECT 1/0;
\endif

SELECT :'svc' || '_rt' AS rt,
       :'svc' || '_mig' AS mig,
       upper(:'svc') || '_RT_PASSWORD' AS rt_env,
       upper(:'svc') || '_MIG_PASSWORD' AS mig_env \gset

\getenv rt_pw :rt_env
\getenv mig_pw :mig_env

\if :{?rt_pw}
\else
  \echo 'Missing environment variable for the runtime role password (<SVC>_RT_PASSWORD)'
  SELECT 1/0;
\endif
\if :{?mig_pw}
\else
  \echo 'Missing environment variable for the migration role password (<SVC>_MIG_PASSWORD)'
  SELECT 1/0;
\endif
SELECT (length(:'rt_pw') >= 8 AND length(:'mig_pw') >= 8) AS pw_ok \gset
\if :pw_ok
\else
  \echo 'Role passwords must be at least 8 characters'
  SELECT 1/0;
\endif

-- Roles. Create if missing, then always (re)apply attributes and password, so reruns rotate passwords.
-- NOINHERIT, no superuser, no DDL on the cluster, no role creation, no RLS bypass.
SELECT format('CREATE ROLE %I', :'rt') WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'rt') \gexec
SELECT format('CREATE ROLE %I', :'mig') WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'mig') \gexec
SELECT format('ALTER ROLE %I WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD %L', :'rt', :'rt_pw') \gexec
SELECT format('ALTER ROLE %I WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD %L', :'mig', :'mig_pw') \gexec

-- Schema owned by the migration role. The owner has DDL on it. Nobody else has anything by default.
CREATE SCHEMA IF NOT EXISTS :"svc" AUTHORIZATION :"mig";
ALTER SCHEMA :"svc" OWNER TO :"mig";
REVOKE ALL ON SCHEMA :"svc" FROM PUBLIC;
SELECT format('REVOKE ALL ON SCHEMA %I FROM %I', :'svc', rolname) FROM pg_roles WHERE rolname IN ('anon', 'authenticated') \gexec
GRANT USAGE ON SCHEMA :"svc" TO :"rt";

-- Database and public schema access (PostGIS types and functions live in public). No CREATE anywhere but own schema.
SELECT format('GRANT CONNECT ON DATABASE %I TO %I, %I', current_database(), :'rt', :'mig') \gexec
SELECT format('REVOKE CREATE, TEMPORARY ON DATABASE %I FROM %I, %I', current_database(), :'rt', :'mig') \gexec
GRANT USAGE ON SCHEMA public TO :"rt", :"mig";

-- Default search path: own schema first, then public for PostGIS.
ALTER ROLE :"rt" SET search_path = :"svc", public;
ALTER ROLE :"mig" SET search_path = :"svc", public;

-- Objects created by the migration role in its schema become usable by the runtime role (DML only).
-- Tables: SELECT, INSERT, UPDATE, DELETE. No TRUNCATE, REFERENCES or TRIGGER. Sequences: USAGE, SELECT.
ALTER DEFAULT PRIVILEGES FOR ROLE :"mig" IN SCHEMA :"svc" GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO :"rt";
ALTER DEFAULT PRIVILEGES FOR ROLE :"mig" IN SCHEMA :"svc" GRANT USAGE, SELECT ON SEQUENCES TO :"rt";
ALTER DEFAULT PRIVILEGES FOR ROLE :"mig" IN SCHEMA :"svc" GRANT EXECUTE ON FUNCTIONS TO :"rt";
-- New functions are not executable by PUBLIC (PostgreSQL grants this by default).
ALTER DEFAULT PRIVILEGES FOR ROLE :"mig" REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

-- Audit append-only: the default grant above gives the runtime role UPDATE and DELETE on every table,
-- including <svc>.audit_event. The event trigger from 00-admin.sql (pl_admin.enforce_audit_append_only)
-- narrows audit_event to SELECT and INSERT as part of the same DDL command that creates the table.
-- The same function does this for the extra append-only tables listed there (organization: status_history,
-- membership_history, consent_record, capability_version).
