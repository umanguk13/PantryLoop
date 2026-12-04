#!/usr/bin/env node
// Migration validation (PL-000 task 16, used by CI in task 20). Starts a throwaway PostGIS container,
// runs the real bootstrap SQL, applies every service's Prisma migrations as its migration role, then
// checks the baseline objects and privileges. The container and all passwords exist only for this run.
//
// Checks per service:
//   1. `prisma migrate deploy` succeeds (and a second run is a no-op).
//   2. outbox, inbox, audit_event exist in the service schema and `prisma migrate diff` finds no drift
//      between the migrated database and schema.prisma.
//   3. <svc>_rt can INSERT and SELECT audit_event and write outbox/inbox, but cannot UPDATE, DELETE or
//      run DDL on audit_event (quick sanity check; the formal tests are task 17).
//
// Usage: node tools/scripts/db/validate-migrations.mjs [--keep]
//   --keep leaves the container running (it is printed) for debugging.
// Needs: Docker, the pinned Prisma CLI (pnpm install). Does not read .env.
import { nodeServices, runPrisma } from "./common.mjs";
import { startThrowawayPostgres } from "./throwaway-postgres.mjs";

const keep = process.argv.includes("--keep");

const EXPECTED_TABLES = {
  organization:
    "_prisma_migrations,account_status,audit_event,capability_version,consent_record,idempotency_record,inbox,invitation,location,location_private,location_public,membership,membership_history,organization,outbox,platform_role_assignment,private_contact,private_profile,public_profile,service_area,status_history,storefront_designation,verification_case,verification_document",
  // PL-004 donation domain (migration 20261126000000_donation_domain).
  donation:
    "_prisma_migrations,audit_event,donation,donation_hold,donation_idempotency_record,donation_image,donation_location_private,donation_location_public,donation_quantity_history,donation_revision,donation_status_history,donor_declaration,field_provenance,inbox,outbox",
  // PL-006 matching domain (migrations 20261126000000_matching_domain, 20261127000000_projection_rebuild_state).
  matching:
    "_prisma_migrations,audit_event,donation_projection,inbox,ngo_projection,ngo_projection_service_area,outbox,policy_version,projection_rebuild_state",
  // PL-007 reservation domain (migration 20261126000000_reservation_domain).
  reservation:
    "_prisma_migrations,audit_event,consent_record,donation_projection_checkpoint,idempotency_record,inbox,no_show_record,outbox,reservation,status_history",
  fulfillment:
    "_prisma_migrations,assignment,audit_event,consent_record,delivery_task,evidence_item,fulfillment,fulfillment_status_history,idempotency_record,inbox,incident,location_access_grant,otp,outbox,pickup_authorization,quantity_adjustment,source_event_checkpoint",
  // PL-009 notification domain (migration 20261203000000_notification_domain).
  notification:
    "_prisma_migrations,audit_event,delivery_attempt,inbox,notification,outbox,preference,template",
  // PL-010 impact domain (migration 20261203120000_impact_dashboards).
  impact:
    "_prisma_migrations,audit_event,dashboard_aggregate_daily,donation_impact_state,estimation_assumption,inbox,outbox,quantity_discrepancy_adjustment",
};

const failures = [];
const check = (ok, message) => {
  console.log(`${ok ? "PASS" : "FAIL"} ${message}`);
  if (!ok) failures.push(message);
};

let db;

async function main() {
  const services = nodeServices();
  db = startThrowawayPostgres({ prefix: "pantryloop-migval" });
  const { passwords, admin, psql } = db;
  for (const service of services) {
    const migUrl = db.migrationUrl(service);
    console.log(`\n== ${service}`);
    check(
      runPrisma(service, ["migrate", "deploy"], migUrl) === 0,
      `${service}: migrate deploy`,
    );
    check(
      runPrisma(service, ["migrate", "deploy"], migUrl) === 0,
      `${service}: migrate deploy is repeatable`,
    );
    check(
      runPrisma(
        service,
        [
          "migrate",
          "diff",
          "--from-config-datasource",
          "--to-schema",
          "prisma/schema.prisma",
          "--exit-code",
        ],
        migUrl,
      ) === 0,
      `${service}: database matches schema.prisma (no drift)`,
    );

    const tables = admin(
      `SELECT string_agg(table_name, ',' ORDER BY table_name) FROM information_schema.tables WHERE table_schema='${service}'`,
    ).out;
    // Services with domain tables list their full expected set (PL-003 adds the organization domain).
    const expectedTables =
      EXPECTED_TABLES[service] ?? "_prisma_migrations,audit_event,inbox,outbox";
    check(
      tables === expectedTables,
      `${service}: tables in schema ${service} = ${tables}`,
    );

    const rtPassword = passwords[`${service.toUpperCase()}_RT_PASSWORD`];
    const rt = (sql) =>
      psql({ user: `${service}_rt`, password: rtPassword, sql });
    const eventId = "00000000-0000-4000-8000-000000000001";
    check(
      rt(
        `INSERT INTO ${service}.audit_event (actor, action, resource, outcome) VALUES ('system','migration.check','validation','SUCCESS')`,
      ).status === 0,
      `${service}_rt can INSERT audit_event`,
    );
    check(
      rt(`SELECT count(*) FROM ${service}.audit_event`).out === "1",
      `${service}_rt can SELECT audit_event`,
    );
    check(
      rt(`UPDATE ${service}.audit_event SET outcome='X'`).status !== 0,
      `${service}_rt cannot UPDATE audit_event`,
    );
    check(
      rt(`DELETE FROM ${service}.audit_event`).status !== 0,
      `${service}_rt cannot DELETE audit_event`,
    );
    check(
      rt(`TRUNCATE ${service}.audit_event`).status !== 0,
      `${service}_rt cannot TRUNCATE audit_event`,
    );
    check(
      rt(
        `INSERT INTO ${service}.outbox (event_id, event_type, payload) VALUES ('${eventId}','Check','{}'); UPDATE ${service}.outbox SET published_at = now(); DELETE FROM ${service}.outbox`,
      ).status === 0,
      `${service}_rt has DML on outbox`,
    );
    check(
      rt(
        `INSERT INTO ${service}.inbox (event_id, consumer) VALUES ('${eventId}','c1'); DELETE FROM ${service}.inbox`,
      ).status === 0,
      `${service}_rt has DML on inbox`,
    );
    check(
      rt(
        `INSERT INTO ${service}.inbox (event_id, consumer) VALUES ('${eventId}','c1'),('${eventId}','c1')`,
      ).status !== 0,
      `inbox rejects a duplicate (event_id, consumer)`,
    );
    check(
      rt(`CREATE TABLE ${service}.should_fail (id int)`).status !== 0,
      `${service}_rt cannot run DDL`,
    );
  }
}

try {
  await main();
} catch (error) {
  failures.push(error instanceof Error ? error.message : String(error));
  console.error(failures.at(-1));
} finally {
  db?.cleanup({ keep });
}

if (failures.length > 0) {
  console.error(`\nMigration validation FAILED (${failures.length}):`);
  for (const f of failures) console.error(`- ${f}`);
  process.exit(1);
}
console.log("\nMigration validation passed.");
