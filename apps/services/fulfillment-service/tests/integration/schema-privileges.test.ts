import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import {
  connect,
  expectSqlState,
  insertFulfillment,
  migrationUrl,
  runtimeUrl,
  skipDatabase,
  withTransaction,
} from "./db.ts";

test(
  "runtime cannot rewrite append-only facts, create tables, or cross schema boundaries",
  { skip: skipDatabase },
  async () => {
    assert.ok(runtimeUrl);
    await withTransaction(runtimeUrl, async (db) => {
      const id = await insertFulfillment(db);
      await db.query(
        "INSERT INTO audit_event (actor,action,resource,outcome) VALUES ('test','CREATE',$1,'SUCCESS')",
        [id],
      );
      await db.query(
        "INSERT INTO fulfillment_status_history (fulfillment_id,to_status,actor) VALUES ($1,'CREATED','test')",
        [id],
      );
      await db.query(
        "INSERT INTO consent_record (fulfillment_id,user_id,kind,purpose,policy_version) VALUES ($1,$2,'DONOR_APPROVAL_REFERENCE','SELF_PICKUP_ADDRESS','test')",
        [id, randomUUID()],
      );
      await db.query(
        "INSERT INTO quantity_adjustment (fulfillment_id,before_value,after_value,reason,actor_user_id) VALUES ($1,1,1,'synthetic test',$2)",
        [id, randomUUID()],
      );
      for (const table of [
        "audit_event",
        "fulfillment_status_history",
        "consent_record",
        "quantity_adjustment",
      ]) {
        await db.query(`SELECT * FROM ${table} LIMIT 1`);
        await expectSqlState(db, "42501", `UPDATE ${table} SET id = id`);
        await expectSqlState(db, "42501", `DELETE FROM ${table}`);
      }
      await expectSqlState(
        db,
        "42501",
        "CREATE TABLE fulfillment.pl008_forbidden_ddl (id int)",
      );
      await expectSqlState(
        db,
        "42501",
        "SELECT * FROM organization.organization LIMIT 1",
      );
      await expectSqlState(
        db,
        "42501",
        "SELECT * FROM fulfillment._prisma_migrations",
      );
    });
  },
);

test(
  "incident opening facts are immutable but resolution fields remain writable",
  { skip: skipDatabase },
  async () => {
    assert.ok(runtimeUrl);
    await withTransaction(runtimeUrl, async (db) => {
      const fulfillment = await insertFulfillment(db);
      const incident = randomUUID();
      await db.query(
        "INSERT INTO incident (id,fulfillment_id,type,reason,opened_by_user_id) VALUES ($1,$2,'OTHER','synthetic test',$3)",
        [incident, fulfillment, randomUUID()],
      );
      await expectSqlState(
        db,
        "42501",
        "UPDATE incident SET reason='rewritten' WHERE id=$1",
        [incident],
      );
      await expectSqlState(db, "42501", "DELETE FROM incident WHERE id=$1", [
        incident,
      ]);
      await db.query(
        "UPDATE incident SET resolved_by_user_id=$2,resolved_at=now(),outcome='RESUME',resolution_reason='synthetic resolution' WHERE id=$1",
        [incident, randomUUID()],
      );
      const result = await db.query(
        "SELECT reason,outcome FROM incident WHERE id=$1",
        [incident],
      );
      assert.deepEqual(result.rows[0], {
        reason: "synthetic test",
        outcome: "RESUME",
      });
    });
  },
);

test(
  "migration role has no access to another service's schema",
  { skip: skipDatabase },
  async () => {
    assert.ok(migrationUrl);
    await withTransaction(migrationUrl, async (db) => {
      await expectSqlState(
        db,
        "42501",
        "SELECT * FROM organization.organization LIMIT 1",
      );
      await expectSqlState(
        db,
        "42501",
        "CREATE TABLE organization.pl008_forbidden_ddl (id int)",
      );
    });
  },
);

test(
  "database enforces quantity bounds, mode-specific statuses and recipient-only completion",
  { skip: skipDatabase },
  async () => {
    assert.ok(runtimeUrl);
    await withTransaction(runtimeUrl, async (db) => {
      const id = await insertFulfillment(db);
      for (const assignment of [
        "reserved_quantity=0",
        "handed_over_quantity=11",
        "partner_collected_quantity=1",
        "status='TASK_OPEN'",
        "status='COMPLETED',donation_completed_emitted_at=now()",
      ]) {
        await expectSqlState(
          db,
          "23514",
          `UPDATE fulfillment SET ${assignment} WHERE id=$1`,
          [id],
        );
      }
      await db.query(
        `UPDATE fulfillment SET status='COMPLETED',handed_over_quantity=10,
      recipient_received_quantity=9,verified_completed_quantity=9,donation_completed_emitted_at=now() WHERE id=$1`,
        [id],
      );
      await expectSqlState(
        db,
        "23514",
        "UPDATE fulfillment SET is_held=true WHERE id=$1",
        [id],
      );
    });
  },
);

test(
  "grant cannot borrow another fulfillment's consent",
  { skip: skipDatabase },
  async () => {
    assert.ok(runtimeUrl);
    await withTransaction(runtimeUrl, async (db) => {
      const first = await insertFulfillment(db);
      const second = await insertFulfillment(db);
      const consent = randomUUID();
      await db.query(
        "INSERT INTO consent_record (id,fulfillment_id,user_id,kind,purpose,policy_version) VALUES ($1,$2,$3,'DONOR_APPROVAL_REFERENCE','SELF_PICKUP_ADDRESS','test')",
        [consent, first, randomUUID()],
      );
      const grantSql = `INSERT INTO location_access_grant (fulfillment_id,purpose,organization_id,authorized_user_id,consent_record_id,expires_at)
      VALUES ($1,'SELF_PICKUP_ADDRESS',$2,$3,$4,now()+interval '1 minute')`;
      await expectSqlState(db, "23503", grantSql, [
        second,
        randomUUID(),
        randomUUID(),
        consent,
      ]);
      await db.query(grantSql, [first, randomUUID(), randomUUID(), consent]);
    });
  },
);

test(
  "database uniqueness rejects racing assignments and duplicate completion events",
  { skip: skipDatabase },
  async () => {
    assert.ok(runtimeUrl);
    assert.ok(migrationUrl);
    const owner = await connect(migrationUrl);
    const a = await connect(runtimeUrl);
    const b = await connect(runtimeUrl);
    let fulfillment: string | undefined;
    try {
      fulfillment = await insertFulfillment(owner, true);
      const task = randomUUID();
      await owner.query(
        "INSERT INTO delivery_task(id,fulfillment_id) VALUES ($1,$2)",
        [task, fulfillment],
      );
      const results = await Promise.allSettled(
        [a, b].map((db) =>
          db.query(
            "INSERT INTO assignment(delivery_task_id,partner_org_id,operator_user_id,assignment_mode) VALUES ($1,$2,$3,'ADMIN_ASSIGNED')",
            [task, randomUUID(), randomUUID()],
          ),
        ),
      );
      assert.equal(
        results.filter((result) => result.status === "fulfilled").length,
        1,
      );
      const rejected = results.find((result) => result.status === "rejected");
      assert.ok(rejected && rejected.status === "rejected");
      assert.equal(rejected.reason.code, "23505");
      const payload = JSON.stringify({
        payload: { fulfillmentId: fulfillment, completionId: fulfillment },
      });
      const completions = await Promise.allSettled(
        [a, b].map((db) =>
          db.query(
            "INSERT INTO outbox(event_type,payload) VALUES ('DonationCompleted',$1::jsonb)",
            [payload],
          ),
        ),
      );
      assert.equal(
        completions.filter((result) => result.status === "fulfilled").length,
        1,
      );
      const duplicate = completions.find(
        (result) => result.status === "rejected",
      );
      assert.ok(duplicate && duplicate.status === "rejected");
      assert.equal(duplicate.reason.code, "23505");
    } finally {
      if (fulfillment) {
        await owner.query(
          "DELETE FROM outbox WHERE event_type='DonationCompleted' AND payload->'payload'->>'fulfillmentId'=$1",
          [fulfillment],
        );
        await owner.query(
          "DELETE FROM assignment WHERE delivery_task_id IN (SELECT id FROM delivery_task WHERE fulfillment_id=$1)",
          [fulfillment],
        );
        await owner.query("DELETE FROM delivery_task WHERE fulfillment_id=$1", [
          fulfillment,
        ]);
        await owner.query("DELETE FROM fulfillment WHERE id=$1", [fulfillment]);
      }
      await Promise.all([a.end(), b.end(), owner.end()]);
    }
  },
);
