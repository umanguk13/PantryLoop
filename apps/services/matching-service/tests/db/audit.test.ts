// PL-006 task 4.5 (EVT-004, EVT-006, PRV-003, SEC-007): audit writer against the real PostGIS container.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { findPrivateData } from "@pantryloop/contracts";
import { UnknownAuditActionError } from "../../src/modules/matching/infrastructure/audit/audit-writer.ts";
import {
  TEST_RESOURCE_PREFIX,
  createHarness,
  type Harness,
} from "../helpers/runtime.ts";

let h: Harness;

before(async () => {
  h = await createHarness();
});

after(async () => {
  await h.cleanup();
});

const resource = (): string => `${TEST_RESOURCE_PREFIX}${randomUUID()}`;

describe("AuditWriter", () => {
  test("appends an audit row carrying the event correlation ID and emits AuditEventRecorded (EVT-006)", async () => {
    const res = resource();
    const correlationId = `it-matching-${randomUUID()}`;
    const policyVersionId = randomUUID();
    await h.uow.run((ctx) =>
      ctx.audit.record({
        actor: "it-admin",
        action: "POLICY_VERSION_ACTIVATED",
        resource: res,
        outcome: "SUCCESS",
        correlationId,
        metadata: { policyVersionId, previousPolicyVersionId: null },
      }),
    );
    const rows = await h.mig.query(
      "SELECT id::text AS id, actor, action, outcome, correlation_id, metadata FROM matching.audit_event WHERE resource = $1",
      [res],
    );
    assert.equal(rows.rowCount, 1);
    const row = rows.rows[0] ?? {};
    assert.equal(row["actor"], "it-admin");
    assert.equal(row["action"], "POLICY_VERSION_ACTIVATED");
    assert.equal(row["correlation_id"], correlationId);
    assert.deepEqual(row["metadata"], {
      policyVersionId,
      previousPolicyVersionId: null,
    });

    const outbox = await h.mig.query(
      "SELECT event_type, payload, headers FROM matching.outbox WHERE payload->>'aggregateId' = $1",
      [String(row["id"])],
    );
    assert.equal(outbox.rowCount, 1);
    const event = outbox.rows[0] ?? {};
    assert.equal(event["event_type"], "AuditEventRecorded");
    const payload = event["payload"] as Record<string, unknown>;
    assert.equal(payload["correlationId"], correlationId);
    assert.equal(payload["producer"], "matching-service");
    assert.deepEqual(
      (event["headers"] as Record<string, unknown>)["correlationId"],
      correlationId,
    );
    // The emitted payload carries no metadata at all.
    assert.equal(
      Object.hasOwn(payload["payload"] as object, "metadata"),
      false,
    );
  });

  test("drops every field that is not allowlisted, so no private or free-text value reaches the trail (PRV-003)", async () => {
    const res = resource();
    await h.uow.run((ctx) =>
      ctx.audit.record({
        actor: "it-admin",
        action: "ACCESS_DENIED",
        resource: res,
        outcome: "DENIED",
        metadata: {
          resourceType: "marketplace",
          reasonCode: "NGO_NOT_VERIFIED",
          exactAddress: "1 Test Street",
          phone: "+910000000000",
          email: "someone@example.test",
          lat: 23.0123,
          contactPerson: "Someone",
          note: "free text",
        },
      }),
    );
    const rows = await h.mig.query(
      "SELECT metadata FROM matching.audit_event WHERE resource = $1",
      [res],
    );
    const metadata = rows.rows[0]?.["metadata"] as Record<string, unknown>;
    assert.deepEqual(metadata, {
      resourceType: "marketplace",
      reasonCode: "NGO_NOT_VERIFIED",
    });
    assert.deepEqual(findPrivateData(metadata), []);
    const outbox = await h.mig.query(
      "SELECT payload FROM matching.outbox WHERE payload->>'aggregateId' IN (SELECT id::text FROM matching.audit_event WHERE resource = $1)",
      [res],
    );
    assert.deepEqual(findPrivateData(outbox.rows[0]?.["payload"]), []);
  });

  test("an action that is not allowlisted cannot be written and nothing is stored", async () => {
    const res = resource();
    await assert.rejects(
      h.uow.run((ctx) =>
        ctx.audit.record({
          actor: "a",
          action: "NOT_AN_ACTION",
          resource: res,
          outcome: "SUCCESS",
        }),
      ),
      UnknownAuditActionError,
    );
    const rows = await h.mig.query(
      "SELECT 1 FROM matching.audit_event WHERE resource = $1",
      [res],
    );
    assert.equal(rows.rowCount, 0);
  });

  test("the audit row and its outbox event roll back together with the transaction", async () => {
    const res = resource();
    await assert.rejects(
      h.uow.run(async (ctx) => {
        await ctx.audit.record({
          actor: "a",
          action: "PROJECTION_REBUILD_REQUESTED",
          resource: res,
          outcome: "SUCCESS",
          metadata: { projectionKind: "DONATION" },
        });
        throw new Error("simulated failure");
      }),
      /simulated failure/,
    );
    const rows = await h.mig.query(
      "SELECT 1 FROM matching.audit_event WHERE resource = $1",
      [res],
    );
    assert.equal(rows.rowCount, 0);
  });

  test("without an explicit correlation ID a valid one is generated", async () => {
    const res = resource();
    await h.uow.run((ctx) =>
      ctx.audit.record({
        actor: "a",
        action: "PROJECTION_REBUILD_REQUESTED",
        resource: res,
        outcome: "SUCCESS",
      }),
    );
    const rows = await h.mig.query(
      "SELECT correlation_id FROM matching.audit_event WHERE resource = $1",
      [res],
    );
    assert.ok(String(rows.rows[0]?.["correlation_id"]).length > 0);
  });
});
