-- Bootstrap for the impact service: schema impact, roles impact_rt (runtime, DML) and impact_mig (migration, DDL).
-- Logic lives in ../_shared/service.sql. Run through tools/scripts/db/bootstrap.mjs.
\set svc impact
\ir ../_shared/service.sql

-- PL-010: the discrepancy-adjustment history is append-only for the runtime role
-- (SELECT and INSERT only), like audit_event.
INSERT INTO pl_admin.append_only_table (schema_name, table_name) VALUES
  ('impact', 'quantity_discrepancy_adjustment')
ON CONFLICT DO NOTHING;
