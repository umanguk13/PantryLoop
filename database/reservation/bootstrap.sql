-- Bootstrap for the reservation service: schema reservation, roles reservation_rt (runtime, DML) and reservation_mig (migration, DDL).
-- Logic lives in ../_shared/service.sql. Run through tools/scripts/db/bootstrap.mjs.
\set svc reservation
\ir ../_shared/service.sql
