import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import fc from "fast-check";
import { findPrivateData, type EventEnvelope } from "@pantryloop/contracts";
import type { FulfillmentTx } from "../../src/modules/fulfillment/infrastructure/prisma/client.ts";
import {
  buildFulfillmentEvent,
  type FulfillmentEventType,
} from "../../src/messaging/events.ts";
import { PrismaOutboxWriter } from "../../src/modules/fulfillment/infrastructure/outbox/outbox-writer.ts";
import { PrismaAuditWriter } from "../../src/modules/fulfillment/infrastructure/audit/audit-writer.ts";
import { PrismaIdempotencyStore } from "../../src/modules/fulfillment/infrastructure/idempotency/idempotency-store.ts";

const id = "9ee7e15d-8665-4e27-a9c1-a74fa60b13ed";
const time = new Date("2026-01-01T00:00:00.000Z");
const base = { fulfillmentId: id, aggregateVersion: 1 };
const fixtures: Record<FulfillmentEventType, Record<string, unknown>> = {
  DeliveryTaskCreated: {
    ...base,
    taskId: id,
    donationId: id,
    occurredAt: time.toISOString(),
  },
  DeliveryTaskAssigned: {
    ...base,
    taskId: id,
    partnerOrgId: id,
    operatorUserId: id,
    assignmentMode: "ADMIN_ASSIGNED",
  },
  DeliveryTaskReassigned: {
    ...base,
    taskId: id,
    previousOperatorUserId: id,
    newOperatorUserId: null,
    reasonCode: "REMOVED",
  },
  FulfillmentPickedUp: {
    ...base,
    custodyKind: "DONOR_HANDOVER",
    quantity: "1.250",
    unitCode: "kg",
  },
  FulfillmentDelivered: { ...base, quantity: "1", unitCode: "kg" },
  RecipientReceiptConfirmed: {
    ...base,
    reservationId: id,
    recipientReceivedQuantity: "1",
    unitCode: "kg",
  },
  DonationCompleted: {
    ...base,
    completionId: id,
    donationId: id,
    reservationId: id,
    verifiedQuantity: "1",
    unitCode: "kg",
  },
  QuantityDiscrepancyReported: {
    ...base,
    stage: "HANDOVER",
    previousQuantity: "2",
    declaredQuantity: "1",
    unitCode: "kg",
  },
  VerifiedQuantityCorrected: {
    ...base,
    beforeValue: "2",
    afterValue: "1",
    unitCode: "kg",
  },
  IncidentOpened: { ...base, incidentId: id, type: "DAMAGED" },
  IncidentResolved: { ...base, incidentId: id, outcome: "RESOLVED" },
  PickupDetailsRevoked: {
    ...base,
    grantId: id,
    purpose: "SELF_PICKUP_ADDRESS",
    reasonCode: "CANCELLED",
  },
  AuditEventRecorded: {
    actor: id,
    action: "fulfillment.created",
    resource: id,
    outcome: "SUCCESS",
    occurredAt: time.toISOString(),
    correlationId: "corr",
  },
};

test("all produced schemas enforce required fields, types and privacy", () => {
  for (const [type, payload] of Object.entries(fixtures) as [
    FulfillmentEventType,
    Record<string, unknown>,
  ][]) {
    const event = buildFulfillmentEvent(type, id, payload, "corr", null, time);
    assert.deepEqual(findPrivateData(event.payload), []);
    assert.throws(() =>
      buildFulfillmentEvent(
        type,
        id,
        { ...payload, address: "private" },
        "corr",
      ),
    );
    const first = Object.keys(payload)[0];
    assert.ok(first);
    const missing = { ...payload };
    delete missing[first];
    assert.throws(() => buildFulfillmentEvent(type, id, missing, "corr"));
    assert.throws(() =>
      buildFulfillmentEvent(type, id, { ...payload, [first]: false }, "corr"),
    );
  }
});

test("property: arbitrary extra private fields cannot enter emitted payloads", () => {
  fc.assert(
    fc.property(fc.string(), (secret) => {
      for (const [type, payload] of Object.entries(fixtures) as [
        FulfillmentEventType,
        Record<string, unknown>,
      ][]) {
        assert.throws(() =>
          buildFulfillmentEvent(
            type,
            id,
            { ...payload, contact: secret },
            "corr",
          ),
        );
      }
    }),
    { numRuns: 100 },
  );
});

test("outbox validates and audit writes sanitized row and corresponding event on same transaction", async () => {
  const audits: { metadata: unknown }[] = [],
    events: {
      eventType: string;
      payload: EventEnvelope;
      headers: Record<string, string>;
    }[] = [];
  const tx = {
    auditEvent: {
      create: async ({ data }: { data: { metadata: unknown } }) => {
        audits.push(data);
      },
    },
    outbox: {
      create: async ({
        data,
      }: {
        data: {
          eventType: string;
          payload: EventEnvelope;
          headers: Record<string, string>;
        };
      }) => {
        events.push(data);
      },
    },
  } as unknown as FulfillmentTx;
  await new PrismaAuditWriter(tx).record({
    actor: id,
    action: "fulfillment.created",
    resource: id,
    outcome: "SUCCESS",
    correlationId: "corr",
    metadata: { reason: "secret", otp: "123456" },
  });
  assert.ok(audits[0]);
  assert.ok(events[0]);
  assert.deepEqual(audits[0].metadata, {});
  assert.equal(events[0].eventType, "AuditEventRecorded");
  assert.equal(events[0].payload.correlationId, "corr");
  assert.equal(events[0].headers["correlationId"], "corr");
  const auditEvent = events[0].payload;
  await assert.rejects(() =>
    new PrismaOutboxWriter(tx).add({
      ...auditEvent,
      payload: { address: "secret" },
    }),
  );
  assert.equal(events.length, 1);
});

test("disclosure audit retains only typed, allowlisted metadata and never emits it", async () => {
  const audits: { metadata: unknown }[] = [];
  const events: { payload: EventEnvelope }[] = [];
  const tx = {
    auditEvent: {
      create: async ({ data }: { data: { metadata: unknown } }) => {
        audits.push(data);
      },
    },
    outbox: {
      create: async ({ data }: { data: { payload: EventEnvelope } }) => {
        events.push(data);
      },
    },
  } as unknown as FulfillmentTx;
  const writer = new PrismaAuditWriter(tx);
  const entry = {
    actor: id,
    action: "fulfillment.disclosure",
    resource: id,
    outcome: "DENIED",
    correlationId: "corr",
    metadata: {
      grantId: null,
      purpose: "SELF_PICKUP_ADDRESS",
      reasonCode: "ACCESS_GRANT_INVALID",
      deniedAttemptCount: 2,
      address: "private",
      otp: "123456",
      reason: "private",
    },
  };
  await writer.record(entry);
  assert.deepEqual(audits[0]?.metadata, {
    grantId: null,
    purpose: "SELF_PICKUP_ADDRESS",
    reasonCode: "ACCESS_GRANT_INVALID",
    deniedAttemptCount: 2,
  });
  assert.equal(
    Object.hasOwn(events[0]?.payload.payload ?? {}, "metadata"),
    false,
  );
  await writer.record({
    ...entry,
    outcome: "DISCLOSED",
    metadata: { ...entry.metadata, grantId: id },
  });
  assert.deepEqual(audits[1]?.metadata, {
    grantId: id,
    purpose: "SELF_PICKUP_ADDRESS",
  });
  await writer.record({
    ...entry,
    metadata: {
      grantId: "private",
      purpose: "private",
      reasonCode: "private",
      deniedAttemptCount: -1,
    },
  });
  assert.deepEqual(audits[2]?.metadata, {});
  await writer.record({
    ...entry,
    metadata: { grantId: null, reasonCode: "NOT_FOUND", deniedAttemptCount: 1 },
  });
  assert.deepEqual(audits[3]?.metadata, {
    grantId: null,
    reasonCode: "NOT_FOUND",
    deniedAttemptCount: 1,
  });
});

test("idempotency normalizes payloads, replays, rejects reuse and sensitive bodies", async () => {
  let saved: { responseBody: unknown } | undefined;
  const tx = {
    idempotencyRecord: {
      findUnique: async () => saved ?? null,
      create: async ({ data }: { data: { responseBody: unknown } }) => {
        saved = data;
      },
    },
  } as unknown as FulfillmentTx;
  const store = new PrismaIdempotencyStore(tx);
  const check = await store.check(id, "key", { b: 2, a: 1 });
  assert.equal(check.kind, "new");
  await store.save(id, "key", check.payloadHash, 201, {
    fulfillmentId: randomUUID(),
  });
  const replay = await store.check(id, "key", { a: 1, b: 2 });
  assert.equal(replay.kind, "replay");
  assert.ok(saved);
  if (replay.kind === "replay")
    assert.deepEqual(replay.response, {
      status: 201,
      body: saved.responseBody,
    });
  await assert.rejects(() => store.check(id, "key", { a: 2 }), /already used/);
  await store.save(id, "otp", check.payloadHash, 200, {
    otpId: id,
    purpose: "PICKUP",
  });
  for (const body of [
    { otp: "123456" },
    { code: "123456" },
    { nested: { signedUrl: "secret" } },
    { latitude: 12 },
    { x: "https://example.com" },
    { harmless: "123456" },
    { status: "123456" },
  ]) {
    await assert.rejects(() =>
      store.save(id, "key", check.payloadHash, 200, body),
    );
  }
});
