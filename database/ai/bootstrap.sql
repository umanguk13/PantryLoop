-- Bootstrap for the ai service: schema ai, roles ai_rt (runtime, DML) and ai_mig (migration, DDL).
-- Logic lives in ../_shared/service.sql. Run through tools/scripts/db/bootstrap.mjs.
\set svc ai
\ir ../_shared/service.sql
