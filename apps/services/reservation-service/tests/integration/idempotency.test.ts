import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PrismaIdempotencyStore } from "../../src/modules/reservation/infrastructure/idempotency/idempotency-store.ts";
import { PLATFORM_ADMIN_BYPASS } from "../../src/modules/reservation/infrastructure/prisma/access.ts";
import type { PrismaClient } from "../../src/modules/reservation/infrastructure/prisma/generated/client.ts";
import {
  RT_URL,
  SKIP_REASON,
  connect,
  countRows,
  type DbClient,
} from "./db.ts";
import { createPrisma, createUnitOfWork } from "./harness.ts";

// PL-007 task 4.8. A replayed idempotency key creates no second row (FR-009, FR-010, NFR-006) against
// the real PostGIS container. The flow mirrors the reserve use case: check, write, save, all in one
// transaction.

describe("idempotency (real database)", { skip: SKIP_REASON }, () => {
  let prisma: PrismaClient;
  let pg: DbClient;
  const userId = `user-${randomUUID()}`;

  before(async () => {
    prisma = createPrisma();
    pg = await connect(RT_URL as string);
  });
  after(async () => {
    await pg?.end();
    await prisma?.$disconnect();
  });

  /** One simulated `POST /reservations`. Returns the stored or replayed response. */
  async function reserve(key: string, donationId: string, ngoOrgId: string) {
    const payload = { donationId, fulfillmentMode: "NGO_SELF_PICKUP" };
    return createUnitOfWork(prisma).run(async (ctx) => {
      const store = new PrismaIdempotencyStore(ctx.tx);
      const check = await store.check(userId, key, payload);
      if (check.kind === "replay") return { replayed: true, ...check.response };
      const row = await ctx.repositories.reservations.insert(
        PLATFORM_ADMIN_BYPASS,
        {
          donationId,
          donorOrganizationId: randomUUID(),
          ngoOrganizationId: ngoOrgId,
          fulfillmentMode: "NGO_SELF_PICKUP",
          collectionDeadline: new Date(Date.now() + 86_400_000),
          donationAggregateVersion: 1,
          createdBy: userId,
        },
      );
      const body = { id: row.id };
      await store.save(userId, key, check.payloadHash, 201, body);
      return { replayed: false, status: 201, body };
    });
  }

  const reservationRows = (donationId: string) =>
    countRows(
      pg,
      "SELECT count(*) AS n FROM reservation.reservation WHERE donation_id = $1",
      donationId,
    );
  const keyRows = (key: string) =>
    countRows(
      pg,
      "SELECT count(*) AS n FROM reservation.idempotency_record WHERE user_id = $1 AND key = $2",
      userId,
      key,
    );

  test("a replayed key returns the stored response and creates no second row", async () => {
    const donationId = randomUUID();
    const key = randomUUID();
    const ngo = randomUUID();
    const first = await reserve(key, donationId, ngo);
    const second = await reserve(key, donationId, ngo);
    assert.equal(first.replayed, false);
    assert.equal(second.replayed, true);
    assert.deepEqual(second.body, first.body);
    assert.equal(second.status, 201);
    assert.equal(await reservationRows(donationId), 1);
    assert.equal(await keyRows(key), 1);
  });

  test("the same key with a different payload fails and creates no row", async () => {
    const donationId = randomUUID();
    const otherDonation = randomUUID();
    const key = randomUUID();
    const ngo = randomUUID();
    await reserve(key, donationId, ngo);
    await assert.rejects(
      reserve(key, otherDonation, ngo),
      (e: { code?: string }) => e.code === "IDEMPOTENCY_KEY_REUSED",
    );
    assert.equal(await reservationRows(otherDonation), 0);
    assert.equal(await keyRows(key), 1);
  });

  test("a failed transaction stores no idempotency record, so the retry proceeds", async () => {
    const donationId = randomUUID();
    const key = randomUUID();
    await assert.rejects(
      createUnitOfWork(prisma).run(async (ctx) => {
        const store = new PrismaIdempotencyStore(ctx.tx);
        const check = await store.check(userId, key, { donationId });
        await store.save(userId, key, check.payloadHash, 201, {});
        throw new Error("abort");
      }),
      /abort/,
    );
    assert.equal(await keyRows(key), 0);
    const retry = await reserve(key, donationId, randomUUID());
    assert.equal(retry.replayed, false);
  });

  test("the repository insert reports 0 for an existing (userId, key)", async () => {
    const key = randomUUID();
    const record = {
      key,
      userId,
      payloadHash: "a".repeat(64),
      responseStatus: 201,
      responseBody: { ok: true },
    };
    const [first, second] = await createUnitOfWork(prisma).run(async (ctx) => [
      await ctx.repositories.idempotency.insert(record),
      await ctx.repositories.idempotency.insert(record),
    ]);
    assert.equal(first, 1);
    assert.equal(second, 0);
    assert.equal(await keyRows(key), 1);
  });

  test("a key is scoped to its user", async () => {
    const key = randomUUID();
    await reserve(key, randomUUID(), randomUUID());
    const other = await createUnitOfWork(prisma).run((ctx) =>
      ctx.repositories.idempotency.find(`other-${randomUUID()}`, key),
    );
    assert.equal(other, null);
  });
});
