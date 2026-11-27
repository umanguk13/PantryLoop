-- Bootstrap for the matching service: schema matching, roles matching_rt (runtime, DML) and matching_mig (migration, DDL).
-- Logic lives in ../_shared/service.sql. Run through tools/scripts/db/bootstrap.mjs.
\set svc matching
\ir ../_shared/service.sql
