-- Bootstrap for the donation service: schema donation, roles donation_rt (runtime, DML) and donation_mig (migration, DDL).
-- Logic lives in ../_shared/service.sql. Run through tools/scripts/db/bootstrap.mjs.
\set svc donation
\ir ../_shared/service.sql
