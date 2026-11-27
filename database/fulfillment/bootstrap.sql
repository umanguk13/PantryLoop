-- Bootstrap for the fulfillment service: schema fulfillment, roles fulfillment_rt (runtime, DML) and fulfillment_mig (migration, DDL).
-- Logic lives in ../_shared/service.sql. Run through tools/scripts/db/bootstrap.mjs.
\set svc fulfillment
\ir ../_shared/service.sql
