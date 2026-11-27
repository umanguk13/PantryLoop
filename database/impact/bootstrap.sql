-- Bootstrap for the impact service: schema impact, roles impact_rt (runtime, DML) and impact_mig (migration, DDL).
-- Logic lives in ../_shared/service.sql. Run through tools/scripts/db/bootstrap.mjs.
\set svc impact
\ir ../_shared/service.sql
