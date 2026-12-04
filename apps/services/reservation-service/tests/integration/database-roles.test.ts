import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  MIG_URL,
  RT_URL,
  SKIP_REASON,
  connect,
  expectDenied,
  type DbClient,
} from "./db.ts";

// PL-007 task 3.4. Covers SEC-007 and SEC-008 (AC-002). Every denial is a real statement that must fail with
// SQLSTATE 42501 (insufficient_privilege). Privilege checks run before row lookup, so no fixture rows are
// needed and nothing is written to the database.

const APPEND_ONLY = [
  "audit_event",
  "status_history",
  "consent_record",
] as const;
const UPDATE_TARGET: Record<(typeof APPEND_ONLY)[number], string> = {
  audit_event: "outcome = 'x'",
  status_history: "reason = 'x'",
  consent_record: "purpose = 'x'",
};
const OTHER_SCHEMAS = [
  "organization",
  "donation",
  "matching",
  "fulfillment",
  "notification",
  "impact",
] as const;

describe("reservation database roles", { skip: SKIP_REASON }, () => {
  let rt: DbClient;
  let mig: DbClient;

  before(async () => {
    rt = await connect(RT_URL as string);
    mig = await connect(MIG_URL as string);
  });
  after(async () => {
    await rt?.end();
    await mig?.end();
  });

  test("reservation_rt connects as the runtime role and is not privileged", async () => {
    const r = await rt.query(
      "SELECT current_user AS u, rolsuper, rolcreaterole, rolcreatedb FROM pg_roles WHERE rolname = current_user",
    );
    assert.equal(r.rows[0]?.["u"], "reservation_rt");
    assert.equal(r.rows[0]?.["rolsuper"], false);
    assert.equal(r.rows[0]?.["rolcreaterole"], false);
    assert.equal(r.rows[0]?.["rolcreatedb"], false);
  });

  describe("reservation_rt cannot run DDL", () => {
    const ddl = [
      "CREATE TABLE reservation.rt_ddl_probe (id int)",
      "CREATE TABLE public.rt_ddl_probe (id int)",
      "CREATE SCHEMA rt_ddl_probe",
      "ALTER TABLE reservation.reservation ADD COLUMN rt_ddl_probe int",
      "DROP TABLE reservation.reservation",
      "TRUNCATE reservation.reservation",
      "CREATE INDEX rt_ddl_probe_idx ON reservation.reservation (donation_id)",
    ];
    for (const sql of ddl) {
      test(sql, async () => expectDenied(rt, sql));
    }
  });

  describe("reservation_rt cannot read other services' schemas", () => {
    for (const schema of OTHER_SCHEMAS) {
      test(`${schema}.outbox`, async () =>
        expectDenied(rt, `SELECT 1 FROM ${schema}.outbox LIMIT 1`));
    }
  });

  describe("reservation_rt cannot UPDATE or DELETE append-only tables", () => {
    for (const table of APPEND_ONLY) {
      test(`UPDATE reservation.${table}`, async () =>
        expectDenied(
          rt,
          `UPDATE reservation.${table} SET ${UPDATE_TARGET[table]} WHERE false`,
        ));
      test(`DELETE FROM reservation.${table}`, async () =>
        expectDenied(rt, `DELETE FROM reservation.${table} WHERE false`));
    }
  });

  describe("reservation_rt keeps SELECT on append-only tables and DML on mutable ones", () => {
    for (const table of APPEND_ONLY) {
      test(`SELECT reservation.${table}`, async () => {
        await rt.query(`SELECT 1 FROM reservation.${table} LIMIT 1`);
      });
    }
    test("UPDATE and DELETE on reservation.no_show_record are allowed", async () => {
      await rt.query(
        "UPDATE reservation.no_show_record SET appeal_status = 'PENDING' WHERE false",
      );
      await rt.query("DELETE FROM reservation.no_show_record WHERE false");
    });
    test("UPDATE and DELETE on reservation.reservation are allowed", async () => {
      await rt.query(
        "UPDATE reservation.reservation SET version = version WHERE false",
      );
      await rt.query("DELETE FROM reservation.reservation WHERE false");
    });
  });

  describe("reservation_mig cannot read other services' schemas", () => {
    test("connects as the migration role", async () => {
      const r = await mig.query("SELECT current_user AS u");
      assert.equal(r.rows[0]?.["u"], "reservation_mig");
    });
    for (const schema of OTHER_SCHEMAS) {
      test(`${schema}.outbox`, async () =>
        expectDenied(mig, `SELECT 1 FROM ${schema}.outbox LIMIT 1`));
    }
  });
});
