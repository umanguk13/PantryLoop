-- PantryLoop database bootstrap, step 3 of 3: apply the audit append-only rule to any audit_event
-- table that already exists (reruns, hosts without event triggers). Run as the database admin. Idempotent.
\set ON_ERROR_STOP on
SELECT pl_admin.enforce_audit_append_only() AS audit_tables_enforced;
