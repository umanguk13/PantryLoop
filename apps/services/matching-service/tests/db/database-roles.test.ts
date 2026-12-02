// PL-006 task 3.4, SEC-006, SEC-007: database roles against the real local Compose PostgreSQL container.
// Every denial is a real statement that must fail with SQLSTATE 42501 (no catalog inspection).
// Run: COMPOSE_PROJECT_NAME=pantryloop-n1 docker compose up -d postgres (bootstrap and migrations applied), then
//   node --test tests/db/database-roles.test.ts   (from apps/services/matching-service)
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import {
  INSUFFICIENT_PRIVILEGE,
  connectAs,
  sqlstateOf,
  type PgClient,
} from "../helpers/db.ts";

const RESTRICT_VIOLATION = "23001";
const UNIQUE_VIOLATION = "23505";
const CHECK_VIOLATION = "23514";

const OTHER_SCHEMA_STATEMENTS = [
  "SELECT * FROM donation.audit_event",
  "SELECT * FROM donation.outbox",
  "SELECT * FROM organization.audit_event",
  "SELECT * FROM organization.outbox",
  "INSERT INTO organization.outbox (event_type, payload) VALUES ('t', '{}')",
  "DELETE FROM donation.inbox",
];

const insertPolicy = (extra = ""): string =>
  `INSERT INTO matching.policy_version (eligibility_parameters, scoring_weights, tie_breakers, reason_code_catalog, created_by_user_id${extra === "" ? "" : ", is_active, activated_at"})
   VALUES ('{}', '{}', '[]', '{}', 'it-matching:roles'${extra})`;

let rt: PgClient;
let mig: PgClient;

before(async () => {
  rt = await connectAs("matching_rt");
  mig = await connectAs("matching_mig");
});

after(async () => {
  await Promise.allSettled([rt?.end(), mig?.end()]);
});

describe("matching_rt (runtime role)", () => {
  test("can run DML on its own tables (positive control)", async () => {
    const donationId = "00000000-0000-4000-8000-0000000000e1";
    for (const sql of [
      `INSERT INTO matching.donation_projection (donation_id, aggregate_version, source_event_at, listing_status, category_code, quantity, unit, collection_deadline, pickup_window_from, pickup_window_to, approx_lat, approx_lng, approx_precision_meters, updated_at)
       VALUES ('${donationId}', 1, now(), 'PUBLISHED', 'it-roles', 1, 'u', now(), now(), now(), 23, 72.5, 100, now())`,
      "INSERT INTO matching.inbox (event_id, consumer) VALUES ('00000000-0000-4000-8000-0000000000e2', 'it-roles')",
      "INSERT INTO matching.outbox (event_type, payload) VALUES ('t', '{}')",
      insertPolicy(),
    ]) {
      assert.equal(await sqlstateOf(rt, sql), null, sql);
    }
  });

  test("cannot run DDL", async () => {
    for (const sql of [
      "CREATE TABLE matching.rt_made (id int)",
      "ALTER TABLE matching.donation_projection ADD COLUMN rt_x int",
      "DROP TABLE matching.donation_projection",
      "TRUNCATE matching.donation_projection",
      "TRUNCATE matching.policy_version",
      "CREATE INDEX rt_idx ON matching.donation_projection (unit)",
      "CREATE SCHEMA rt_schema",
      "CREATE TABLE public.rt_made (id int)",
    ]) {
      assert.equal(await sqlstateOf(rt, sql), INSUFFICIENT_PRIVILEGE, sql);
    }
  });

  test("cannot read or write another service's schema", async () => {
    for (const sql of OTHER_SCHEMA_STATEMENTS) {
      assert.equal(await sqlstateOf(rt, sql), INSUFFICIENT_PRIVILEGE, sql);
    }
  });

  test("cannot read Prisma's migration history", async () => {
    assert.equal(
      await sqlstateOf(rt, "SELECT * FROM matching._prisma_migrations"),
      INSUFFICIENT_PRIVILEGE,
    );
  });

  test("audit_event is append-only: INSERT and SELECT work, UPDATE and DELETE are denied", async () => {
    await rt.query("BEGIN");
    try {
      await rt.query(
        "INSERT INTO matching.audit_event (actor, action, resource, outcome) VALUES ('a', 'b', 'it-matching:roles', 'd')",
      );
      const selected = await rt.query(
        "SELECT count(*)::int AS n FROM matching.audit_event",
      );
      assert.ok(Number(selected.rows[0]?.["n"]) >= 1, "SELECT sees the row");
      for (const sql of [
        "UPDATE matching.audit_event SET outcome = 'x'",
        "DELETE FROM matching.audit_event",
        "TRUNCATE matching.audit_event",
      ]) {
        await rt.query("SAVEPOINT s");
        await assert.rejects(
          rt.query(sql),
          (e: { code?: string }) => e.code === INSUFFICIENT_PRIVILEGE,
          sql,
        );
        await rt.query("ROLLBACK TO SAVEPOINT s");
      }
    } finally {
      await rt.query("ROLLBACK");
    }
  });

  test("policy_version content is immutable and rows cannot be deleted (FR-050, FR-056)", async () => {
    await rt.query("BEGIN");
    try {
      await rt.query(insertPolicy());
      for (const sql of [
        "UPDATE matching.policy_version SET scoring_weights = '{\"x\": 1}' WHERE created_by_user_id = 'it-matching:roles'",
        "UPDATE matching.policy_version SET created_by_user_id = 'it-matching:other' WHERE created_by_user_id = 'it-matching:roles'",
        "DELETE FROM matching.policy_version WHERE created_by_user_id = 'it-matching:roles'",
      ]) {
        await rt.query("SAVEPOINT s");
        await assert.rejects(
          rt.query(sql),
          (e: { code?: string }) => e.code === RESTRICT_VIOLATION,
          sql,
        );
        await rt.query("ROLLBACK TO SAVEPOINT s");
      }
    } finally {
      await rt.query("ROLLBACK");
    }
  });

  test("at most one policy_version row can be active (FR-051)", async () => {
    await rt.query("BEGIN");
    try {
      const active = insertPolicy(", true, now()");
      let failure: string | undefined;
      try {
        await rt.query(active);
        await rt.query(active);
      } catch (error) {
        failure = (error as { code?: string }).code;
      }
      assert.equal(failure, UNIQUE_VIOLATION);
    } finally {
      await rt.query("ROLLBACK");
    }
  });

  test("value domains are enforced by CHECK constraints", async () => {
    const donationBase = (status: string, lat: number): string =>
      `INSERT INTO matching.donation_projection (donation_id, aggregate_version, source_event_at, listing_status, category_code, quantity, unit, collection_deadline, pickup_window_from, pickup_window_to, approx_lat, approx_lng, approx_precision_meters, updated_at)
       VALUES ('00000000-0000-4000-8000-0000000000e3', 1, now(), '${status}', 'c', 1, 'u', now(), now(), now(), ${String(lat)}, 72.5, 100, now())`;
    assert.equal(
      await sqlstateOf(rt, donationBase("UNKNOWN", 23)),
      CHECK_VIOLATION,
    );
    assert.equal(
      await sqlstateOf(rt, donationBase("PUBLISHED", 91)),
      CHECK_VIOLATION,
    );
    assert.equal(
      await sqlstateOf(
        rt,
        "INSERT INTO matching.ngo_projection (organization_id, aggregate_version, source_event_at, verification_status, updated_at) VALUES ('00000000-0000-4000-8000-0000000000e4', 1, now(), 'MAYBE', now())",
      ),
      CHECK_VIOLATION,
    );
  });
});

describe("matching_mig (migration role)", () => {
  test("cannot read or write another service's schema", async () => {
    for (const sql of [
      ...OTHER_SCHEMA_STATEMENTS,
      "CREATE TABLE organization.mig_made (id int)",
      "CREATE TABLE donation.mig_made (id int)",
    ]) {
      assert.equal(await sqlstateOf(mig, sql), INSUFFICIENT_PRIVILEGE, sql);
    }
  });

  test("can read its own schema (positive control)", async () => {
    for (const table of [
      "donation_projection",
      "ngo_projection",
      "ngo_projection_service_area",
      "policy_version",
      "audit_event",
    ]) {
      assert.equal(
        await sqlstateOf(mig, `SELECT * FROM matching.${table}`),
        null,
      );
    }
  });
});
