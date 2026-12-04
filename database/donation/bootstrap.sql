-- Bootstrap for the donation service: schema donation, roles donation_rt (runtime, DML) and donation_mig (migration, DDL).
-- Logic lives in ../_shared/service.sql. Run through tools/scripts/db/bootstrap.mjs.
\set svc donation
\ir ../_shared/service.sql

-- Append-only history tables (SEC-008, SEC-009, DO-002). Registered with the same event-trigger mechanism as
-- donation.audit_event: donation_rt gets SELECT and INSERT only, applied in the same DDL command that creates
-- or regrants the table. The tables are created by the Prisma migration, not here.
INSERT INTO pl_admin.append_only_table (schema_name, table_name) VALUES
  ('donation', 'donation_status_history'),
  ('donation', 'donation_quantity_history'),
  ('donation', 'donation_revision'),
  ('donation', 'donor_declaration')
ON CONFLICT DO NOTHING;
