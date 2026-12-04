-- LOCAL / DEMO ONLY. SYNTHETIC DATA. NEVER RUN AGAINST A PRODUCTION DATABASE.
-- PL-003 task 11.2, OD-07: the production Platform_Admin bootstrap is NOT decided and NOT
-- implemented. This file only gives a local or demo database one synthetic Platform_Admin.
-- Run through tools/scripts/db/seed-demo-platform-admin.mjs, which refuses to run in production.
-- $1 = synthetic demo user id (a fixed UUID owned by the script). Safe to rerun.
INSERT INTO organization.platform_role_assignment (user_id, role)
VALUES ($1, 'PLATFORM_ADMIN')
ON CONFLICT (user_id) DO NOTHING;
