-- Bootstrap for the matching service: schema matching, roles matching_rt (runtime, DML) and matching_mig (migration, DDL).
-- Logic lives in ../_shared/service.sql. Run through tools/scripts/db/bootstrap.mjs.
\set svc matching
\ir ../_shared/service.sql
-- Append-only tables (SEC-007, DO-002): only matching.audit_event, which the shared event trigger
-- (pl_admin.enforce_audit_append_only) already trims to SELECT and INSERT for matching_rt, so nothing is
-- registered in pl_admin.append_only_table. The PL-006 tables (donation_projection, ngo_projection,
-- ngo_projection_service_area, policy_version) are mutable for matching_rt: projections are rewritten by newer
-- events and policy_version activation flips is_active. policy_version content is immutable through a trigger
-- in the migration, not through grants. Inbox and outbox are baseline tables with full DML for matching_rt.
