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

// PL-003 task 3.4. Covers SEC-009 and SEC-010 (AC-030). Every denial is a real statement that must fail with
// SQLSTATE 42501 (insufficient_privilege). Privilege checks run before row lookup, so no fixture rows are
// needed and nothing is written to the database.

const APPEND_ONLY = [
  "audit_event",
  "status_history",
  "membership_history",
  "consent_record",
  "capability_version",
] as const;
const OTHER_SCHEMAS = [
  "donation",
  "matching",
  "reservation",
  "fulfillment",
  "notification",
  "impact",
] as const;

describe("organization database roles", { skip: SKIP_REASON }, () => {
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

  test("organization_rt connects as the runtime role and is not privileged", async () => {
    const r = await rt.query(
      "SELECT current_user AS u, rolsuper, rolcreaterole, rolcreatedb FROM pg_roles WHERE rolname = current_user",
    );
    assert.equal(r.rows[0]?.["u"], "organization_rt");
    assert.equal(r.rows[0]?.["rolsuper"], false);
    assert.equal(r.rows[0]?.["rolcreaterole"], false);
    assert.equal(r.rows[0]?.["rolcreatedb"], false);
  });

  describe("organization_rt cannot run DDL", () => {
    const ddl = [
      "CREATE TABLE organization.rt_ddl_probe (id int)",
      "CREATE TABLE public.rt_ddl_probe (id int)",
      "CREATE SCHEMA rt_ddl_probe",
      "ALTER TABLE organization.organization ADD COLUMN rt_ddl_probe int",
      "DROP TABLE organization.membership",
      "TRUNCATE organization.membership",
      "CREATE INDEX rt_ddl_probe_idx ON organization.membership (user_id)",
    ];
    for (const sql of ddl) {
      test(sql, async () => expectDenied(rt, sql));
    }
  });

  describe("organization_rt cannot read other services' schemas", () => {
    for (const schema of OTHER_SCHEMAS) {
      test(`${schema}.outbox`, async () =>
        expectDenied(rt, `SELECT 1 FROM ${schema}.outbox LIMIT 1`));
    }
  });

  describe("organization_rt cannot UPDATE or DELETE append-only tables", () => {
    for (const table of APPEND_ONLY) {
      test(`UPDATE organization.${table}`, async () => {
        // Empty SET target is irrelevant: privilege is checked on the table, per column list.
        const column =
          table === "audit_event"
            ? "outcome"
            : table === "capability_version"
              ? "version"
              : table === "consent_record"
                ? "action"
                : table === "membership_history"
                  ? "action"
                  : "reason";
        const value = table === "capability_version" ? "1" : "'x'";
        await expectDenied(
          rt,
          `UPDATE organization.${table} SET ${column} = ${value} WHERE false`,
        );
      });
      test(`DELETE FROM organization.${table}`, async () =>
        expectDenied(rt, `DELETE FROM organization.${table} WHERE false`));
    }
  });

  describe("organization_rt keeps SELECT on append-only tables", () => {
    for (const table of APPEND_ONLY) {
      test(`SELECT organization.${table}`, async () => {
        await rt.query(`SELECT 1 FROM organization.${table} LIMIT 1`);
      });
    }
  });

  describe("organization_mig cannot read other services' schemas", () => {
    test("connects as the migration role", async () => {
      const r = await mig.query("SELECT current_user AS u");
      assert.equal(r.rows[0]?.["u"], "organization_mig");
    });
    for (const schema of OTHER_SCHEMAS) {
      test(`${schema}.outbox`, async () =>
        expectDenied(mig, `SELECT 1 FROM ${schema}.outbox LIMIT 1`));
    }
  });
});
