// PL-004 task 3.4, AC-031: database roles against the real local Compose PostgreSQL container.
// Every denial is a real statement that must fail with SQLSTATE 42501 (no catalog inspection).
// Run: COMPOSE_PROJECT_NAME=pantryloop-n1 docker compose up -d postgres (migrations applied), then
//   node --test tests/integration/database-roles.test.ts   (from apps/services/donation-service)
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import {
  INSUFFICIENT_PRIVILEGE,
  connectAs,
  insertDonationSql,
  sqlstateOf,
  type PgClient,
} from "./db.ts";

const APPEND_ONLY = [
  "donation_status_history",
  "donation_quantity_history",
  "donation_revision",
  "donor_declaration",
  "audit_event",
] as const;

/** One valid INSERT per append-only table, so a denial can only be about privileges. */
const donationId = "00000000-0000-4000-8000-0000000000d1";
const INSERT_ROW: Record<(typeof APPEND_ONLY)[number], string> = {
  donation_status_history: `INSERT INTO donation.donation_status_history (donation_id, actor_user_id) VALUES ('${donationId}', 'u')`,
  donation_quantity_history: `INSERT INTO donation.donation_quantity_history (donation_id, kind, new_quantity, new_unit_code, actor_user_id, donation_version) VALUES ('${donationId}', 'CHANGED', 1, 'kg', 'u', 1)`,
  donation_revision: `INSERT INTO donation.donation_revision (donation_id, changed_field_codes, actor_user_id, donation_version) VALUES ('${donationId}', ARRAY['x'], 'u', 1)`,
  donor_declaration: `INSERT INTO donation.donor_declaration (donation_id, user_id, declaration_policy_version, donation_version) VALUES ('${donationId}', 'u', 'v1', 1)`,
  audit_event: `INSERT INTO donation.audit_event (actor, action, resource, outcome) VALUES ('a', 'b', 'c', 'd')`,
};
const UPDATE_ROW: Record<(typeof APPEND_ONLY)[number], string> = {
  donation_status_history: `UPDATE donation.donation_status_history SET reason_code = 'x'`,
  donation_quantity_history: `UPDATE donation.donation_quantity_history SET new_quantity = 2`,
  donation_revision: `UPDATE donation.donation_revision SET actor_user_id = 'x'`,
  donor_declaration: `UPDATE donation.donor_declaration SET user_id = 'x'`,
  audit_event: `UPDATE donation.audit_event SET outcome = 'x'`,
};

let rt: PgClient;
let mig: PgClient;

before(async () => {
  rt = await connectAs("donation_rt");
  mig = await connectAs("donation_mig");
});
after(async () => {
  await Promise.allSettled([rt?.end(), mig?.end()]);
});

describe("donation_rt (runtime role)", () => {
  test("can run DML on a mutable table (positive control)", async () => {
    assert.equal(await sqlstateOf(rt, insertDonationSql(donationId)), null);
  });

  test("cannot run DDL", async () => {
    for (const sql of [
      "CREATE TABLE donation.rt_made (id int)",
      "ALTER TABLE donation.donation ADD COLUMN rt_x int",
      "DROP TABLE donation.donation",
      "TRUNCATE donation.donation",
      "CREATE INDEX rt_idx ON donation.donation (food_name)",
      "CREATE SCHEMA rt_schema",
      "CREATE TABLE public.rt_made (id int)",
    ]) {
      assert.equal(await sqlstateOf(rt, sql), INSUFFICIENT_PRIVILEGE, sql);
    }
  });

  test("cannot read or write another service's schema", async () => {
    for (const sql of [
      "SELECT * FROM organization.audit_event",
      "SELECT * FROM organization.outbox",
      "INSERT INTO organization.outbox (event_type, payload) VALUES ('t', '{}')",
      "DELETE FROM organization.inbox",
    ]) {
      assert.equal(await sqlstateOf(rt, sql), INSUFFICIENT_PRIVILEGE, sql);
    }
  });

  for (const table of APPEND_ONLY) {
    test(`${table} is append-only: INSERT and SELECT work, UPDATE and DELETE are denied`, async () => {
      await rt.query("BEGIN");
      try {
        await rt.query(insertDonationSql(donationId));
        await rt.query(INSERT_ROW[table]); // INSERT is allowed
        const selected = await rt.query(
          `SELECT count(*)::int AS n FROM donation.${table}`,
        );
        assert.ok(Number(selected.rows[0]?.["n"]) >= 1, "SELECT sees the row");
        for (const sql of [
          UPDATE_ROW[table],
          `DELETE FROM donation.${table}`,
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
  }
});

describe("donation_mig (migration role)", () => {
  test("cannot read or write another service's schema", async () => {
    for (const sql of [
      "SELECT * FROM organization.audit_event",
      "SELECT * FROM organization.outbox",
      "INSERT INTO organization.outbox (event_type, payload) VALUES ('t', '{}')",
      "CREATE TABLE organization.mig_made (id int)",
    ]) {
      assert.equal(await sqlstateOf(mig, sql), INSUFFICIENT_PRIVILEGE, sql);
    }
  });

  test("can read its own schema (positive control)", async () => {
    assert.equal(
      await sqlstateOf(mig, "SELECT * FROM donation.donation"),
      null,
    );
  });
});
