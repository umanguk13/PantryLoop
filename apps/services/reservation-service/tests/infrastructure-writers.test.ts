import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { EventEnvelope } from "@pantryloop/contracts";
import auditSchema from "@pantryloop/contracts/events/AuditEventRecorded.v1.schema.json" with { type: "json" };
import {
  PrismaAuditWriter,
  buildAuditMetadata,
  type AuditEventBuilder,
} from "../src/modules/reservation/infrastructure/audit/audit-writer.ts";
import {
  PrismaIdempotencyStore,
  type IdempotencyDb,
  type IdempotencyRecordRow,
} from "../src/modules/reservation/infrastructure/idempotency/idempotency-store.ts";
import {
  PrismaOutboxWriter,
  compilePayloadValidators,
} from "../src/modules/reservation/infrastructure/outbox/outbox-writer.ts";

const validators = compilePayloadValidators({
  AuditEventRecorded: auditSchema,
});

const buildAuditEvent: AuditEventBuilder = (ctx, payload) => ({
  eventId: ctx.eventId,
  eventType: "AuditEventRecorded",
  schemaVersion: 1,
  occurredAt: ctx.occurredAt,
  correlationId: ctx.correlationId,
  causationId: ctx.causationId,
  producer: "reservation-service",
  aggregateId: payload.resource,
  payload: { ...payload },
});

function fakeOutboxDb() {
  const rows: { eventId: string; headers: object; payload: object }[] = [];
  return {
    rows,
    db: {
      outbox: {
        create: (args: {
          data: { eventId: string; headers: object; payload: object };
        }) => {
          rows.push(args.data);
          return Promise.resolve(undefined);
        },
      },
    } as never,
  };
}

const UUID = "11111111-1111-4111-8111-111111111111";
const UUID2 = "22222222-2222-4222-8222-222222222222";

describe("idempotency store", () => {
  function fakeDb() {
    const rows = new Map<string, IdempotencyRecordRow>();
    const db: IdempotencyDb = {
      idempotencyRecord: {
        findUnique: ({ where }) =>
          Promise.resolve(
            rows.get(`${where.key_userId.userId}|${where.key_userId.key}`) ??
              null,
          ),
        create: ({ data }) => {
          rows.set(`${data.userId}|${data.key}`, {
            payloadHash: data.payloadHash,
            responseStatus: data.responseStatus,
            responseBody: data.responseBody,
          });
          return Promise.resolve(undefined);
        },
      },
    };
    return { db, rows };
  }

  it("replays an identical payload regardless of key order", async () => {
    const store = new PrismaIdempotencyStore(fakeDb().db);
    const first = await store.check("u1", "k1", { a: 1, b: "x" });
    assert.equal(first.kind, "new");
    await store.save("u1", "k1", first.payloadHash, 201, { id: UUID });
    const second = await store.check("u1", "k1", { b: "x", a: 1 });
    assert.equal(second.kind, "replay");
    if (second.kind === "replay") {
      assert.equal(second.response.status, 201);
      assert.deepEqual(second.response.body, { id: UUID });
    }
  });

  it("rejects key reuse with a different payload", async () => {
    const store = new PrismaIdempotencyStore(fakeDb().db);
    const first = await store.check("u1", "k1", { a: 1 });
    await store.save("u1", "k1", first.payloadHash, 201, {});
    await assert.rejects(
      () => store.check("u1", "k1", { a: 2 }),
      (e: { code?: string; status?: number }) =>
        e.code === "IDEMPOTENCY_KEY_REUSED",
    );
  });

  it("scopes keys by user and rejects an empty key", async () => {
    const store = new PrismaIdempotencyStore(fakeDb().db);
    const first = await store.check("u1", "k1", { a: 1 });
    await store.save("u1", "k1", first.payloadHash, 201, {});
    assert.equal((await store.check("u2", "k1", { a: 2 })).kind, "new");
    await assert.rejects(
      () => store.check("u1", " ", {}),
      (e: { code?: string }) => e.code === "IDEMPOTENCY_KEY_REQUIRED",
    );
  });
});

describe("outbox writer", () => {
  const event = (overrides: Partial<EventEnvelope> = {}): EventEnvelope => ({
    eventId: UUID,
    eventType: "AuditEventRecorded",
    schemaVersion: 1,
    occurredAt: "2026-01-01T00:00:00.000Z",
    correlationId: "corr-1",
    causationId: null,
    producer: "reservation-service",
    aggregateId: "res-1",
    payload: {
      actor: "u1",
      action: "reservation.create",
      resource: "reservation:res-1",
      outcome: "SUCCESS",
      occurredAt: "2026-01-01T00:00:00.000Z",
      correlationId: "corr-1",
    },
    ...overrides,
  });

  it("inserts a valid event with correlation headers", async () => {
    const { db, rows } = fakeOutboxDb();
    await new PrismaOutboxWriter(db, { validators }).add(event());
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.eventId, UUID);
    assert.equal(
      (rows[0]?.headers as Record<string, string>)["correlationId"],
      "corr-1",
    );
  });

  it("stamps the request correlation ID when the event has none", async () => {
    const { db, rows } = fakeOutboxDb();
    await new PrismaOutboxWriter(db, {
      validators,
      correlationId: "req-9",
    }).add(event({ correlationId: "" }));
    const stored = rows[0]?.payload as EventEnvelope;
    assert.equal(stored.correlationId, "req-9");
  });

  it("rejects an invalid payload and an unknown event type without inserting", async () => {
    const { db, rows } = fakeOutboxDb();
    const writer = new PrismaOutboxWriter(db, { validators });
    await assert.rejects(
      () => writer.add(event({ payload: { actor: "u1" } })),
      (e: { code?: string }) => e.code === "EVENT_PAYLOAD_INVALID",
    );
    await assert.rejects(
      () => writer.add(event({ eventType: "Unknown" })),
      (e: { code?: string }) => e.code === "EVENT_PAYLOAD_INVALID",
    );
    assert.equal(rows.length, 0);
  });
});

describe("audit writer", () => {
  it("builds metadata from the allowlist and drops free text and private data", () => {
    const metadata = buildAuditMetadata("reservation.cancel", {
      reservationId: UUID,
      cancelledBy: "NGO",
      reason: "free text reason",
      contactEmail: "a@b.example",
      toStatus: { nested: true },
    });
    assert.deepEqual(metadata, { reservationId: UUID, cancelledBy: "NGO" });
    assert.deepEqual(buildAuditMetadata("unknown.action", { x: 1 }), {});
  });

  it("writes the row and emits AuditEventRecorded without metadata", async () => {
    const auditRows: { metadata: object; correlationId: string }[] = [];
    const events: EventEnvelope[] = [];
    const writer = new PrismaAuditWriter(
      {
        auditEvent: {
          create: (args: {
            data: { metadata: object; correlationId: string };
          }) => {
            auditRows.push(args.data);
            return Promise.resolve(undefined);
          },
        },
      } as never,
      {
        add: (e) => {
          events.push(e);
          return Promise.resolve();
        },
      },
      { buildAuditEvent, newId: () => UUID2 },
    );
    await writer.record({
      actor: "u1",
      action: "reservation.create",
      resource: "reservation:res-1",
      outcome: "SUCCESS",
      correlationId: "corr-7",
      metadata: { reservationId: UUID, fulfillmentMode: "NGO_SELF_PICKUP" },
    });
    assert.equal(auditRows.length, 1);
    assert.deepEqual(auditRows[0]?.metadata, {
      reservationId: UUID,
      fulfillmentMode: "NGO_SELF_PICKUP",
    });
    assert.equal(events.length, 1);
    assert.equal(events[0]?.eventType, "AuditEventRecorded");
    assert.equal(events[0]?.correlationId, "corr-7");
    assert.equal("metadata" in (events[0]?.payload ?? {}), false);
  });
});
