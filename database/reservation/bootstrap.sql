-- Bootstrap for the reservation service: schema reservation, roles reservation_rt (runtime, DML) and reservation_mig (migration, DDL).
-- Logic lives in ../_shared/service.sql. Run through tools/scripts/db/bootstrap.mjs.
\set svc reservation
\ir ../_shared/service.sql

-- Append-only tables (SEC-007, SEC-008, DO-002). Registered with the same event-trigger mechanism as
-- reservation.audit_event: reservation_rt gets SELECT and INSERT only, applied in the same DDL command that
-- creates or regrants the table. The tables are created by the Prisma migration, not here.
-- reservation and no_show_record are deliberately not listed: reservation_rt keeps ordinary DML on them
-- (reservation status changes in place; the no_show_record appeal sub-state is intentionally mutable).
INSERT INTO pl_admin.append_only_table (schema_name, table_name) VALUES
  ('reservation', 'status_history'),
  ('reservation', 'consent_record')
ON CONFLICT DO NOTHING;
