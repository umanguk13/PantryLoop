-- Bootstrap for the notification service: schema notification, roles notification_rt (runtime, DML) and notification_mig (migration, DDL).
-- Logic lives in ../_shared/service.sql. Run through tools/scripts/db/bootstrap.mjs.
\set svc notification
\ir ../_shared/service.sql
