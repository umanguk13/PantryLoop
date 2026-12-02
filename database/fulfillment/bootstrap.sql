-- Bootstrap for the fulfillment service: schema fulfillment, roles fulfillment_rt (runtime, DML) and fulfillment_mig (migration, DDL).
-- Logic lives in ../_shared/service.sql. Run through tools/scripts/db/bootstrap.mjs.
\set svc fulfillment
\ir ../_shared/service.sql

INSERT INTO pl_admin.append_only_table (schema_name, table_name) VALUES
  ('fulfillment', 'fulfillment_status_history'),
  ('fulfillment', 'consent_record'),
  ('fulfillment', 'quantity_adjustment')
ON CONFLICT DO NOTHING;

DO $$
BEGIN
  IF to_regclass('fulfillment.incident') IS NOT NULL THEN
    REVOKE UPDATE, DELETE ON fulfillment.incident FROM fulfillment_rt;
    GRANT UPDATE (resolved_by_user_id, resolved_at, outcome, resolution_reason)
      ON fulfillment.incident TO fulfillment_rt;
  END IF;
END
$$;
