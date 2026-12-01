import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AppError } from "@pantryloop/backend-common";
import fc from "fast-check";
import {
  buildAuditMetadata,
  PrismaAuditWriter,
  type AuditDb,
} from "../src/modules/organization/infrastructure/audit/audit-writer.ts";
import {
  hashPayload,
  PrismaIdempotencyStore,
  type IdempotencyDb,
  type IdempotencyRecordRow,
} from "../src/modules/organization/infrastructure/idempotency/idempotency-store.ts";
import {
  PrismaOutboxWriter,
  type OutboxDb,
} from "../src/modules/organization/infrastructure/outbox/outbox-writer.ts";
import { buildOrganizationVerified } from "../src/messaging/events.ts";

const ORG = "11111111-1111-4111-8111-111111111111";
const ctx = {
  eventId: "55555555-5555-4555-8555-555555555555",
  occurredAt: "2025-01-01T10:00:00.000Z",
  correlationId: "corr-123",
  causationId: null,
};

type OutboxData = Parameters<OutboxDb["outbox"]["create"]>[0]["data"];
const fakeOutboxDb = (): { db: OutboxDb; rows: OutboxData[] } => {
  const rows: OutboxData[] = [];
  return {
    rows,
    db: {
      outbox: {
        create: async ({ data }) => {
          rows.push(data);
        },
      },
    },
  };
};

describe("idempotency store", () => {
  const fakeDb = (): {
    db: IdempotencyDb;
    rows: Map<string, IdempotencyRecordRow>;
  } => {
    const rows = new Map<string, IdempotencyRecordRow>();
    return {
      rows,
      db: {
        idempotencyRecord: {
          findUnique: async ({ where }) =>
            rows.get(`${where.userId_key.userId}|${where.userId_key.key}`) ??
            null,
          create: async ({ data }) => {
            rows.set(`${data.userId}|${data.key}`, {
              payloadHash: data.payloadHash,
              responseStatus: data.responseStatus,
              responseBody: data.responseBody,
            });
          },
        },
      },
    };
  };

  it("hashes independent of key order and undefined members", () => {
    assert.equal(
      hashPayload({ a: 1, b: { c: 2, d: 3 } }),
      hashPayload({ b: { d: 3, c: 2 }, a: 1, e: undefined }),
    );
    assert.notEqual(hashPayload({ a: 1 }), hashPayload({ a: 2 }));
    assert.match(hashPayload({}), /^[0-9a-f]{64}$/);
  });

  it("replays the stored response for the same user, key and payload", async () => {
    const store = new PrismaIdempotencyStore(fakeDb().db);
    const first = await store.check("u1", "k1", { name: "x" });
    assert.equal(first.kind, "new");
    await store.save("u1", "k1", first.payloadHash, 201, { id: "o1" });
    const again = await store.check("u1", "k1", { name: "x" });
    assert.deepEqual(again.kind === "replay" && again.response, {
      status: 201,
      body: { id: "o1" },
    });
  });

  it("rejects the same key with a different payload as IDEMPOTENCY_KEY_REUSED", async () => {
    const store = new PrismaIdempotencyStore(fakeDb().db);
    const first = await store.check("u1", "k1", { name: "x" });
    await store.save("u1", "k1", first.payloadHash, 201, {});
    await assert.rejects(
      store.check("u1", "k1", { name: "y" }),
      (e: unknown) =>
        e instanceof AppError &&
        e.code === "IDEMPOTENCY_KEY_REUSED" &&
        e.status === 422,
    );
  });

  it("scopes keys by user and rejects a blank key", async () => {
    const store = new PrismaIdempotencyStore(fakeDb().db);
    const a = await store.check("u1", "k1", { n: 1 });
    await store.save("u1", "k1", a.payloadHash, 201, {});
    assert.equal((await store.check("u2", "k1", { n: 2 })).kind, "new");
    await assert.rejects(
      store.check("u1", "  ", {}),
      (e: unknown) =>
        e instanceof AppError && e.code === "IDEMPOTENCY_KEY_REQUIRED",
    );
  });

  it("property: equal payloads hash equal regardless of key insertion order", () => {
    fc.assert(
      fc.property(
        fc.dictionary(fc.string({ minLength: 1 }), fc.integer()),
        (obj) => {
          const reversed = Object.fromEntries(Object.entries(obj).reverse());
          assert.equal(hashPayload(obj), hashPayload(reversed));
        },
      ),
    );
  });
});

describe("outbox writer", () => {
  it("validates, then inserts the full envelope with correlation headers", async () => {
    const { db, rows } = fakeOutboxDb();
    await new PrismaOutboxWriter(db).add(
      buildOrganizationVerified(ctx, {
        organizationId: ORG,
        aggregateVersion: 3,
      }),
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.eventType, "OrganizationVerified");
    assert.deepEqual(rows[0]?.headers, { correlationId: "corr-123" });
    assert.equal(
      (rows[0]?.payload as { aggregateId: string }).aggregateId,
      ORG,
    );
  });

  it("stamps the request correlation ID when the event has none", async () => {
    const { db, rows } = fakeOutboxDb();
    const event = {
      ...buildOrganizationVerified(ctx, {
        organizationId: ORG,
        aggregateVersion: 1,
      }),
      correlationId: "",
    };
    await new PrismaOutboxWriter(db, { correlationId: "req-9" }).add(event);
    assert.deepEqual(rows[0]?.headers, { correlationId: "req-9" });
  });

  it("rejects a payload that violates its schema, without inserting", async () => {
    const { db, rows } = fakeOutboxDb();
    const bad = buildOrganizationVerified(ctx, {
      organizationId: ORG,
      aggregateVersion: 3,
    });
    const invalid = {
      ...bad,
      payload: { organizationId: "not-a-uuid", aggregateVersion: 0, extra: 1 },
    };
    await assert.rejects(
      new PrismaOutboxWriter(db).add(invalid),
      (e: unknown) => e instanceof AppError,
    );
    assert.equal(rows.length, 0);
  });

  it("rejects an event carrying private data", async () => {
    const { db, rows } = fakeOutboxDb();
    const event = buildOrganizationVerified(ctx, {
      organizationId: ORG,
      aggregateVersion: 3,
    });
    const leaky = {
      ...event,
      payload: { ...event.payload, contactEmail: "a@b.co" },
    };
    await assert.rejects(
      new PrismaOutboxWriter(db).add(leaky),
      (e: unknown) => e instanceof AppError,
    );
    assert.equal(rows.length, 0);
  });
});

describe("audit writer", () => {
  it("builds metadata from the per-action allowlist only", () => {
    const meta = buildAuditMetadata("organization.suspend", {
      organizationId: ORG,
      previousStatus: "VERIFIED",
      reason: "free text from the request",
      contactEmail: "a@b.co",
      nested: { a: 1 },
    });
    assert.deepEqual(meta, { organizationId: ORG, previousStatus: "VERIFIED" });
    assert.deepEqual(
      buildAuditMetadata("unknown.action", { organizationId: ORG }),
      {},
    );
  });

  it("drops allowlisted values that look like e-mail or phone, and oversize strings", () => {
    const meta = buildAuditMetadata("invitation.create", {
      invitationId: "a@b.co",
      role: "x".repeat(201),
      organizationId: "+49 170 1234567",
    });
    assert.deepEqual(meta, {});
  });

  it("writes the audit row and emits AuditEventRecorded without metadata", async () => {
    const rows: Array<Parameters<AuditDb["auditEvent"]["create"]>[0]["data"]> =
      [];
    const { db: outboxDb, rows: outboxRows } = fakeOutboxDb();
    let n = 0;
    const writer = new PrismaAuditWriter(
      { auditEvent: { create: async ({ data }) => void rows.push(data) } },
      new PrismaOutboxWriter(outboxDb),
      {
        now: () => new Date("2025-01-01T10:00:00.000Z"),
        newId: () => `00000000-0000-4000-8000-00000000000${(n += 1)}`,
      },
    );
    await writer.record({
      actor: "user-1",
      action: "organization.suspend",
      resource: ORG,
      outcome: "SUCCESS",
      correlationId: "corr-1",
      metadata: { previousStatus: "PENDING", reason: "secret" },
    });
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0]?.metadata, { previousStatus: "PENDING" });
    assert.equal(outboxRows.length, 1);
    assert.equal(outboxRows[0]?.eventType, "AuditEventRecorded");
    const envelope = outboxRows[0]?.payload as {
      correlationId: string;
      payload: Record<string, unknown>;
    };
    assert.equal(envelope.correlationId, "corr-1");
    assert.equal("metadata" in envelope.payload, false);
  });
});
