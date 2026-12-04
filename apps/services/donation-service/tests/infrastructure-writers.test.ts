import assert from "node:assert/strict";
import { test } from "node:test";
import { AppError } from "@pantryloop/backend-common";
import { findPrivateData } from "@pantryloop/contracts";
import type { EventEnvelope } from "@pantryloop/contracts";
import fc from "fast-check";
import {
  AUDIT_METADATA_ALLOWLIST,
  AuditWriter,
  UnknownAuditActionError,
  buildAuditMetadata,
} from "../src/modules/donation/infrastructure/audit/audit-writer.ts";
import {
  IdempotencyStore,
  hashPayload,
} from "../src/modules/donation/infrastructure/idempotency/idempotency-store.ts";
import {
  OutboxWriter,
  createPayloadSchemaRegistry,
} from "../src/modules/donation/infrastructure/outbox/outbox-writer.ts";
import type {
  OutboxWriterPort,
  SqlTransaction,
} from "../src/modules/donation/infrastructure/prisma/unit-of-work.ts";

const ORG = "11111111-1111-4111-8111-111111111111";
const DONATION = "22222222-2222-4222-8222-222222222222";
const EVENT_ID = "33333333-3333-4333-8333-333333333333";

interface Call {
  sql: string;
  values: unknown[];
}

/** Records statements. `respond` picks the rows returned for a statement. */
class FakeTx implements SqlTransaction {
  readonly calls: Call[] = [];
  respond: (call: Call) => unknown[] = () => [];
  async $queryRaw<T = unknown>(
    query: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<T> {
    const call = { sql: query.join("?"), values };
    this.calls.push(call);
    return this.respond(call) as T;
  }
}

const event = (overrides: Partial<EventEnvelope> = {}): EventEnvelope => ({
  eventId: EVENT_ID,
  eventType: "DonationPaused",
  schemaVersion: 1,
  occurredAt: "2026-11-26T10:00:00.000Z",
  correlationId: "corr-1",
  causationId: null,
  producer: "donation-service",
  aggregateId: DONATION,
  payload: { donationId: DONATION, aggregateVersion: 2 },
  ...overrides,
});

// ---- Idempotency store ----

test("hashPayload ignores key order and undefined members, detects a changed field", () => {
  const a = { name: "Rice", nested: { x: 1, y: [1, 2] }, skip: undefined };
  const b = { nested: { y: [1, 2], x: 1 }, name: "Rice" };
  assert.equal(hashPayload(a), hashPayload(b));
  assert.match(hashPayload(a), /^[0-9a-f]{64}$/);
  assert.notEqual(hashPayload(a), hashPayload({ ...b, name: "Dal" }));
  assert.notEqual(hashPayload({ list: [1, 2] }), hashPayload({ list: [2, 1] }));
});

test("hashPayload is stable under key shuffling (property)", () => {
  fc.assert(
    fc.property(
      fc.dictionary(fc.string({ maxLength: 6 }), fc.jsonValue(), {
        maxKeys: 6,
      }),
      (record) => {
        const reversed = Object.fromEntries(Object.entries(record).reverse());
        assert.equal(hashPayload(record), hashPayload(reversed));
      },
    ),
  );
});

const identity = { donorOrganizationId: ORG, userId: "user-1", key: "key-1" };

test("lookup returns MISS for a new key and takes the advisory lock first", async () => {
  const tx = new FakeTx();
  const result = await new IdempotencyStore(tx).lookup(identity, { a: 1 });
  assert.deepEqual(result, { outcome: "MISS" });
  assert.match(tx.calls[0]?.sql ?? "", /pg_advisory_xact_lock/);
  assert.deepEqual(tx.calls[1]?.values, [ORG, "key-1"]);
});

test("lookup replays the stored response for an identical payload (FR-003)", async () => {
  const tx = new FakeTx();
  tx.respond = (call) =>
    call.sql.includes('SELECT "user_id"')
      ? [
          {
            user_id: "user-1",
            payload_hash: hashPayload({ a: 1, b: 2 }),
            response_status: 201,
            response_body: { id: DONATION },
          },
        ]
      : [];
  const result = await new IdempotencyStore(tx).lookup(identity, {
    b: 2,
    a: 1,
  });
  assert.deepEqual(result, {
    outcome: "REPLAY",
    response: { status: 201, body: { id: DONATION } },
  });
});

test("lookup rejects a changed payload or another user with IDEMPOTENCY_KEY_REUSED 422 (FR-004)", async () => {
  const tx = new FakeTx();
  tx.respond = (call) =>
    call.sql.includes('SELECT "user_id"')
      ? [
          {
            user_id: "user-1",
            payload_hash: hashPayload({ a: 1 }),
            response_status: 201,
            response_body: {},
          },
        ]
      : [];
  const store = new IdempotencyStore(tx);
  for (const attempt of [
    store.lookup(identity, { a: 2 }),
    store.lookup({ ...identity, userId: "user-2" }, { a: 1 }),
  ]) {
    await assert.rejects(attempt, (error: unknown) => {
      assert.ok(error instanceof AppError);
      assert.equal(error.status, 422);
      assert.equal(error.code, "IDEMPOTENCY_KEY_REUSED");
      return true;
    });
  }
});

test("execute runs work once, saves, and skips work on replay", async () => {
  const tx = new FakeTx();
  let stored: Call | undefined;
  tx.respond = (call) => {
    if (call.sql.includes("INSERT INTO")) {
      stored = call;
      return [{ key: "key-1" }];
    }
    return [];
  };
  let runs = 0;
  const first = await new IdempotencyStore(tx).execute(
    identity,
    { a: 1 },
    async () => {
      runs += 1;
      return { status: 201, body: { id: DONATION } };
    },
  );
  assert.equal(first.replayed, false);
  assert.equal(runs, 1);
  assert.ok(stored);
  assert.match(
    stored.sql,
    /ON CONFLICT \("donor_organization_id", "key"\) DO NOTHING/,
  );
  assert.equal(stored.values[3], hashPayload({ a: 1 }));

  tx.respond = () => [
    {
      user_id: "user-1",
      payload_hash: hashPayload({ a: 1 }),
      response_status: 201,
      response_body: { id: DONATION },
    },
  ];
  const second = await new IdempotencyStore(tx).execute(
    identity,
    { a: 1 },
    async () => {
      runs += 1;
      return { status: 201, body: {} };
    },
  );
  assert.equal(second.replayed, true);
  assert.equal(runs, 1);
});

// ---- Outbox writer ----

test("outbox writer inserts the stamped envelope and correlationId header (EVT-001, EVT-006)", async () => {
  const tx = new FakeTx();
  await new OutboxWriter(tx).add(event());
  const call = tx.calls[0];
  assert.ok(call);
  assert.match(call.sql, /INSERT INTO "donation"."outbox"/);
  assert.equal(call.values[0], EVENT_ID);
  assert.equal(call.values[1], "DonationPaused");
  assert.equal(
    (JSON.parse(call.values[2] as string) as EventEnvelope).correlationId,
    "corr-1",
  );
  assert.deepEqual(JSON.parse(call.values[3] as string), {
    correlationId: "corr-1",
  });
});

test("outbox writer stamps the ambient correlation ID when the event has none", async () => {
  const tx = new FakeTx();
  await new OutboxWriter(tx, { correlationId: () => "ambient-9" }).add(
    event({ correlationId: "" }),
  );
  const call = tx.calls[0];
  assert.ok(call);
  assert.equal(
    (JSON.parse(call.values[2] as string) as EventEnvelope).correlationId,
    "ambient-9",
  );
  assert.deepEqual(JSON.parse(call.values[3] as string), {
    correlationId: "ambient-9",
  });
});

test("outbox writer validates the payload against a registered schema before insert (EVT-004)", async () => {
  const tx = new FakeTx();
  const schemas = createPayloadSchemaRegistry({
    "DonationPaused@1": (payload) =>
      typeof (payload as { reservable?: unknown }).reservable === "boolean"
        ? { valid: true }
        : { valid: false, errors: ["/reservable is required"] },
  });
  const writer = new OutboxWriter(tx, { schemas });
  await assert.rejects(writer.add(event()), (error: unknown) => {
    assert.ok(error instanceof AppError);
    assert.equal(error.code, "EVENT_PAYLOAD_INVALID");
    return true;
  });
  assert.equal(tx.calls.length, 0);
  await writer.add(
    event({ payload: { donationId: DONATION, reservable: true } }),
  );
  assert.equal(tx.calls.length, 1);
});

test("outbox writer skips payload schema when none exists but still blocks private data", async () => {
  const tx = new FakeTx();
  const writer = new OutboxWriter(tx);
  await writer.add(event({ eventType: "SomethingNew" }));
  assert.equal(tx.calls.length, 1);
  await assert.rejects(
    writer.add(event({ payload: { exactAddress: "1 Road" } })),
    (error: unknown) =>
      error instanceof AppError && error.code === "EVENT_INVALID",
  );
  assert.equal(tx.calls.length, 1);
});

// ---- Audit writer ----

test("buildAuditMetadata keeps only allowlisted scalar keys and drops private data", () => {
  const metadata = buildAuditMetadata("DONATION_CANCELLED", {
    donationId: DONATION,
    reasonCode: "DONOR_REQUEST",
    exactAddress: "12 Some Road",
    pickupInstructions: "ring twice",
    nested: { a: 1 },
  });
  assert.deepEqual(metadata, {
    donationId: DONATION,
    reasonCode: "DONOR_REQUEST",
  });
  // Allowlisted key with a value that looks like contact data is dropped.
  assert.deepEqual(
    buildAuditMetadata("DONATION_CANCELLED", { reasonCode: "a@b.example" }),
    {},
  );
  // Allowlisted for another action only.
  assert.deepEqual(
    buildAuditMetadata("DONATION_CREATED", { reasonCode: "X" }),
    {},
  );
  assert.throws(
    () => buildAuditMetadata("NOT_AN_ACTION", {}),
    UnknownAuditActionError,
  );
});

test("no allowlisted metadata key is a forbidden private-data key name", () => {
  for (const keys of Object.values(AUDIT_METADATA_ALLOWLIST)) {
    for (const key of keys) {
      assert.deepEqual(findPrivateData({ [key]: "x" }), [], key);
    }
  }
});

test("audit writer inserts the row and emits AuditEventRecorded without metadata (FR-120, FR-123)", async () => {
  const tx = new FakeTx();
  const added: EventEnvelope[] = [];
  const outbox: OutboxWriterPort = {
    add: async (e) => {
      added.push(e);
    },
  };
  const ids = ["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", EVENT_ID];
  const writer = new AuditWriter(tx, outbox, {
    now: () => new Date("2026-11-26T10:00:00.000Z"),
    newId: () => ids.shift() ?? EVENT_ID,
    correlationId: () => "ambient-1",
  });
  await writer.record({
    actor: "user-1",
    action: "ACCESS_DENIED",
    resource: `donation:${DONATION}`,
    outcome: "DENIED",
    metadata: {
      resourceType: "DONATION",
      reasonCode: "CROSS_TENANT",
      phone: "+911234567890",
    },
  });
  const call = tx.calls[0];
  assert.ok(call);
  assert.match(call.sql, /INSERT INTO "donation"."audit_event"/);
  assert.equal(call.values[6], "ambient-1");
  assert.deepEqual(JSON.parse(call.values[7] as string), {
    resourceType: "DONATION",
    reasonCode: "CROSS_TENANT",
  });
  assert.equal(added.length, 1);
  const emitted = added[0];
  assert.ok(emitted);
  assert.equal(emitted.eventType, "AuditEventRecorded");
  assert.equal(emitted.correlationId, "ambient-1");
  assert.equal(emitted.aggregateId, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
  assert.deepEqual(Object.keys(emitted.payload).sort(), [
    "action",
    "actor",
    "correlationId",
    "occurredAt",
    "outcome",
    "resource",
  ]);
});

test("audit writer end to end with the outbox writer produces a valid outbox row", async () => {
  const tx = new FakeTx();
  const outbox = new OutboxWriter(tx);
  await new AuditWriter(tx, outbox).record({
    actor: "user-1",
    action: "DONATION_CREATED",
    resource: `donation:${DONATION}`,
    outcome: "SUCCESS",
    correlationId: "req-7",
    metadata: { donationId: DONATION },
  });
  assert.equal(tx.calls.length, 2);
  assert.match(tx.calls[1]?.sql ?? "", /"donation"."outbox"/);
  assert.deepEqual(JSON.parse(tx.calls[1]?.values[3] as string), {
    correlationId: "req-7",
  });
});
