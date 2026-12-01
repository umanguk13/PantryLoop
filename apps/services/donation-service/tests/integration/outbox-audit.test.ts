// PL-004 task 4.8: transactional outbox and audit writer against the real local Compose PostgreSQL.
// Validates: AC-028, EVT-001, EVT-008, NFR-006, SEC-004.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { findPrivateData } from "@pantryloop/contracts";
import { AUDIT_METADATA_ALLOWLIST } from "../../src/modules/donation/infrastructure/audit/audit-writer.ts";
import {
  createHarness,
  TEST_RESOURCE_PREFIX,
  testEvent,
  type Harness,
} from "./runtime.ts";

let h: Harness;
before(async () => {
  h = await createHarness();
});
after(async () => {
  await h?.cleanup();
});

const outboxCount = async (eventId: string): Promise<number> =>
  Number(
    (
      await h.mig.query(
        `SELECT count(*)::int AS n FROM donation.outbox WHERE event_id = $1`,
        [eventId],
      )
    ).rows[0]?.["n"],
  );

class Boom extends Error {}

describe("outbox (EVT-001)", () => {
  test("event row exists after commit", async () => {
    const eventId = h.newEventId();
    await h.uow.run(({ outbox }) => outbox.add(testEvent(eventId)));
    assert.equal(await outboxCount(eventId), 1);
    const row = (
      await h.mig.query(
        `SELECT event_type, payload, headers, published_at FROM donation.outbox WHERE event_id = $1`,
        [eventId],
      )
    ).rows[0];
    assert.equal(row?.["event_type"], "DonationPaused");
    assert.equal(row?.["published_at"], null);
    const headers = row?.["headers"] as Record<string, string>;
    assert.equal(
      Object.values(headers).length,
      1,
      "correlation header stamped",
    );
  });

  test("no event row after rollback", async () => {
    const eventId = h.newEventId();
    await assert.rejects(
      h.uow.run(async ({ outbox }) => {
        await outbox.add(testEvent(eventId));
        throw new Boom("fail after insert");
      }),
      Boom,
    );
    assert.equal(await outboxCount(eventId), 0);
  });

  test("an event with private data is rejected and nothing is written", async () => {
    const eventId = h.newEventId();
    await assert.rejects(
      h.uow.run(({ outbox }) =>
        outbox.add(
          testEvent(eventId, {
            payload: {
              exactAddress: "12 Synthetic Road",
              phone: "+91 98765 43210",
            },
          }),
        ),
      ),
    );
    assert.equal(await outboxCount(eventId), 0);
  });
});

describe("audit writer (AC-028, EVT-008)", () => {
  test("audit row and AuditEventRecorded commit together and roll back together", async () => {
    const resource = `${TEST_RESOURCE_PREFIX}${randomUUID()}`;
    const entry = {
      actor: "it-user",
      action: "DONATION_CREATED",
      resource,
      outcome: "SUCCESS",
    };
    const count = async (): Promise<{ audit: number; outbox: number }> => ({
      audit: Number(
        (
          await h.mig.query(
            `SELECT count(*)::int AS n FROM donation.audit_event WHERE resource = $1`,
            [resource],
          )
        ).rows[0]?.["n"],
      ),
      outbox: Number(
        (
          await h.mig.query(
            `SELECT count(*)::int AS n FROM donation.outbox o JOIN donation.audit_event a ON o.payload->>'aggregateId' = a.id::text WHERE a.resource = $1`,
            [resource],
          )
        ).rows[0]?.["n"],
      ),
    });

    await assert.rejects(
      h.uow.run(async ({ audit }) => {
        await audit.record(entry);
        throw new Boom("rollback");
      }),
      Boom,
    );
    assert.deepEqual(await count(), { audit: 0, outbox: 0 });

    await h.uow.run(({ audit }) => audit.record(entry));
    assert.deepEqual(await count(), { audit: 1, outbox: 1 });
  });

  test("audit rows and their events carry no private data", async () => {
    const resource = `${TEST_RESOURCE_PREFIX}${randomUUID()}`;
    const donationId = randomUUID();
    const secrets = [
      "12 Synthetic Road Ahmedabad",
      "+91 98765 43210",
      "someone@example.org",
      "23.0225",
      "Ring the bell twice",
    ];
    await h.uow.run(({ audit }) =>
      audit.record({
        actor: "it-user",
        action: "DONATION_CANCELLED",
        resource,
        outcome: "SUCCESS",
        metadata: {
          donationId,
          reasonCode: "CHANGED_PLANS",
          // not allowlisted for this action, so dropped
          exactAddress: secrets[0],
          contactPhone: secrets[1],
          contactEmail: secrets[2],
          exactLat: secrets[3],
          pickupInstructions: secrets[4],
          nested: { exactAddress: secrets[0] },
        },
      }),
    );

    const audit = (
      await h.mig.query(
        `SELECT id::text AS id, metadata FROM donation.audit_event WHERE resource = $1`,
        [resource],
      )
    ).rows[0];
    assert.ok(audit);
    const metadata = audit["metadata"] as Record<string, unknown>;
    assert.deepEqual(Object.keys(metadata).sort(), [
      "donationId",
      "reasonCode",
    ]);
    for (const key of Object.keys(metadata)) {
      assert.ok(
        (
          AUDIT_METADATA_ALLOWLIST.DONATION_CANCELLED as readonly string[]
        ).includes(key),
      );
    }
    const event = (
      await h.mig.query(
        `SELECT payload FROM donation.outbox WHERE payload->>'aggregateId' = $1`,
        [audit["id"]],
      )
    ).rows[0];
    assert.ok(event);
    const stored = JSON.stringify([metadata, event["payload"]]);
    for (const secret of secrets)
      assert.ok(!stored.includes(secret), `stored data leaks: ${secret}`);
    assert.deepEqual(findPrivateData(metadata), []);
    assert.deepEqual(findPrivateData(event["payload"]), []);
  });

  test("an allowlisted key whose value is a phone number or email is dropped", async () => {
    const resource = `${TEST_RESOURCE_PREFIX}${randomUUID()}`;
    await h.uow.run(({ audit }) =>
      audit.record({
        actor: "it-user",
        action: "DONATION_CANCELLED",
        resource,
        outcome: "SUCCESS",
        metadata: {
          reasonCode: "+91 98765 43210",
          donationId: "someone@example.org",
        },
      }),
    );
    const row = (
      await h.mig.query(
        `SELECT metadata FROM donation.audit_event WHERE resource = $1`,
        [resource],
      )
    ).rows[0];
    assert.deepEqual(row?.["metadata"], {});
  });
});
