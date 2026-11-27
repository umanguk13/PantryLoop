-- Bootstrap for the organization service: schema organization, roles organization_rt (runtime, DML) and organization_mig (migration, DDL).
-- Logic lives in ../_shared/service.sql. Run through tools/scripts/db/bootstrap.mjs.
\set svc organization
\ir ../_shared/service.sql
