import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { findPrivateData } from "@pantryloop/contracts";
import type { PrismaClient } from "../../src/modules/reservation/infrastructure/prisma/generated/client.ts";
import {
  RT_URL,
  SKIP_REASON,
  connect,
  countRows,
  queryOne,
  type DbClient,
} from "./db.ts";
import {
  createPrisma,
  createUnitOfWork,
  donationReservedEvent,
} from "./harness.ts";

// PL-007 task 4.8. Outbox transactionality (EVT-001) and audit content (NFR-006, SEC-008) against the
// real PostGIS container. Audit and outbox rows are append-only for reservation_rt, so each test keys
// its rows by random IDs and leaves them in place.

class Rollback extends Error {}

describe("outbox and audit (real database)", { skip: SKIP_REASON }, () => {
  let prisma: PrismaClient;
  let pg: DbClient;

  before(async () => {
    prisma = createPrisma();
    pg = await connect(RT_URL as string);
  });
  after(async () => {
    await pg?.end();
    await prisma?.$disconnect();
  });

  const count = (sql: string, value: string): Promise<number> =>
    countRows(pg, sql, value);
  const outboxCount = (eventId: string) =>
    count(
      "SELECT count(*) AS n FROM reservation.outbox WHERE event_id = $1",
      eventId,
    );
  const auditCount = (resource: string) =>
    count(
      "SELECT count(*) AS n FROM reservation.audit_event WHERE resource = $1",
      resource,
    );

  test("event row and audit row exist after commit", async () => {
    const reservationId = randomUUID();
    const event = donationReservedEvent(
      reservationId,
      randomUUID(),
      randomUUID(),
    );
    await createUnitOfWork(prisma).run(async (ctx) => {
      await ctx.outbox.add(event);
      await ctx.audit.record({
        actor: "u1",
        action: "reservation.create",
        resource: `reservation:${reservationId}`,
        outcome: "SUCCESS",
      });
    });
    assert.equal(await outboxCount(event.eventId), 1);
    assert.equal(await auditCount(`reservation:${reservationId}`), 1);
    // The audit row also emitted AuditEventRecorded through the outbox in the same transaction.
    assert.equal(
      await countRows(
        pg,
        `SELECT count(*) AS n FROM reservation.outbox
       WHERE event_type = 'AuditEventRecorded' AND payload->'payload'->>'resource' = $1`,
        `reservation:${reservationId}`,
      ),
      1,
    );
    const stored = await queryOne<{ headers: unknown }>(
      pg,
      "SELECT headers FROM reservation.outbox WHERE event_id = $1",
      [event.eventId],
    );
    assert.ok(JSON.stringify(stored?.headers).includes(event.correlationId));
  });

  test("no event row and no audit row exist after rollback", async () => {
    const reservationId = randomUUID();
    const event = donationReservedEvent(
      reservationId,
      randomUUID(),
      randomUUID(),
    );
    await assert.rejects(
      createUnitOfWork(prisma).run(async (ctx) => {
        await ctx.outbox.add(event);
        await ctx.audit.record({
          actor: "u1",
          action: "reservation.create",
          resource: `reservation:${reservationId}`,
          outcome: "SUCCESS",
        });
        throw new Rollback("abort");
      }),
      Rollback,
    );
    assert.equal(await outboxCount(event.eventId), 0);
    assert.equal(await auditCount(`reservation:${reservationId}`), 0);
    assert.equal(
      await countRows(
        pg,
        `SELECT count(*) AS n FROM reservation.outbox
       WHERE payload->'payload'->>'resource' = $1`,
        `reservation:${reservationId}`,
      ),
      0,
    );
  });

  test("an invalid payload is rejected and nothing from that transaction is stored", async () => {
    const reservationId = randomUUID();
    const bad = donationReservedEvent(
      reservationId,
      randomUUID(),
      randomUUID(),
    );
    const broken = {
      ...bad,
      payload: { ...bad.payload, fulfillmentMode: "TELEPORT" },
    };
    await assert.rejects(
      createUnitOfWork(prisma).run(async (ctx) => {
        await ctx.audit.record({
          actor: "u1",
          action: "reservation.create",
          resource: `reservation:${reservationId}`,
          outcome: "SUCCESS",
        });
        await ctx.outbox.add(broken);
      }),
    );
    assert.equal(await outboxCount(bad.eventId), 0);
    assert.equal(await auditCount(`reservation:${reservationId}`), 0);
  });

  test("audit rows and their events carry no private data", async () => {
    const reservationId = randomUUID();
    const resource = `reservation:${reservationId}`;
    const address = "12 Gandhi Road, Ahmedabad 380001";
    const phone = "+91 98765 43210";
    const email = "contact.person@example.org";
    await createUnitOfWork(prisma).run((ctx) =>
      ctx.audit.record({
        actor: "u1",
        action: "reservation.cancel",
        resource,
        outcome: "SUCCESS",
        metadata: {
          reservationId,
          fromStatus: "RESERVED",
          toStatus: "CANCELLED",
          // None of these is on the allowlist for this action.
          address,
          pickupAddress: address,
          phone,
          email,
          contactPerson: "A. Person",
          reason: `Call ${phone} or write ${email}`,
          // Allowlisted key, but a value the private-data guard must not let through.
          cancelledBy: { nested: address },
        },
      }),
    );
    const { rows } = await pg.query(
      "SELECT actor, action, resource, outcome, metadata FROM reservation.audit_event WHERE resource = $1",
      [resource],
    );
    assert.equal(rows.length, 1);
    const row = rows[0] as { metadata: Record<string, unknown> };
    const metadata = row.metadata;
    assert.deepEqual(Object.keys(metadata).sort(), [
      "fromStatus",
      "reservationId",
      "toStatus",
    ]);
    assert.deepEqual(findPrivateData(metadata), []);

    const events = await pg.query(
      `SELECT payload FROM reservation.outbox
       WHERE event_type = 'AuditEventRecorded' AND payload->'payload'->>'resource' = $1`,
      [resource],
    );
    assert.equal(events.rows.length, 1);
    const eventPayload = (events.rows[0] as { payload: { payload: object } })
      .payload;
    assert.deepEqual(findPrivateData(eventPayload), []);
    for (const text of [JSON.stringify(row), JSON.stringify(eventPayload)]) {
      for (const secret of [address, phone, email, "A. Person"]) {
        assert.ok(!text.includes(secret), `private value leaked: ${secret}`);
      }
    }
    assert.ok(!("metadata" in eventPayload.payload));
  });
});
