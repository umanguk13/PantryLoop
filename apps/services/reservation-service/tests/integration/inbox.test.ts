import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  DONATION_PROJECTION_CONSUMER,
  consumeDonationProjection,
} from "../../src/modules/reservation/application/consume-donation-projection.ts";
import {
  DONATION_REJECTED_CONSUMER,
  consumeDonationRejected,
} from "../../src/modules/reservation/application/consume-donation-rejected.ts";
import { PLATFORM_ADMIN_BYPASS } from "../../src/modules/reservation/infrastructure/prisma/access.ts";
import type { PrismaClient } from "../../src/modules/reservation/infrastructure/prisma/generated/client.ts";
import {
  RT_URL,
  SKIP_REASON,
  connect,
  countRows,
  queryOne,
  type DbClient,
} from "./db.ts";
import { createPrisma, createUnitOfWork, donationEvent } from "./harness.ts";

// PL-007 task 4.8. Inbox idempotence and stale-projection handling against the real PostGIS container
// (FR-022, FR-023, EVT-004). Event IDs and donation IDs are random, so rows from other runs never collide.

describe("inbox consumers (real database)", { skip: SKIP_REASON }, () => {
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

  const n = (sql: string, ...values: unknown[]): Promise<number> =>
    countRows(pg, sql, ...values);

  async function newReservation(): Promise<string> {
    return createUnitOfWork(prisma).run(async (ctx) => {
      const row = await ctx.repositories.reservations.insert(
        PLATFORM_ADMIN_BYPASS,
        {
          donationId: randomUUID(),
          donorOrganizationId: randomUUID(),
          ngoOrganizationId: randomUUID(),
          fulfillmentMode: "DELIVERY_PARTNER",
          collectionDeadline: new Date(Date.now() + 86_400_000),
          donationAggregateVersion: 1,
          createdBy: "test-user",
        },
      );
      return row.id;
    });
  }

  const rejectedEvent = (reservationId: string, eventId = randomUUID()) => ({
    ...donationEvent("ReservationRejectedByDonation", randomUUID(), 1, eventId),
    payload: { reservationId, reason: "DONATION_UNAVAILABLE" },
  });

  test("a replayed ReservationRejectedByDonation eventId creates no second effect", async () => {
    const reservationId = await newReservation();
    const event = rejectedEvent(reservationId);
    const uow = createUnitOfWork(prisma);

    assert.equal(await consumeDonationRejected(uow, event), "APPLIED");
    assert.equal(await consumeDonationRejected(uow, event), "DUPLICATE");
    assert.equal(await consumeDonationRejected(uow, event), "DUPLICATE");

    const status = await queryOne<{ status: string; version: number }>(
      pg,
      "SELECT status, version FROM reservation.reservation WHERE id = $1",
      [reservationId],
    );
    assert.equal(status?.status, "REJECTED");
    assert.equal(status?.version, 2);
    assert.equal(
      await n(
        "SELECT count(*) AS n FROM reservation.status_history WHERE reservation_id = $1",
        reservationId,
      ),
      1,
    );
    assert.equal(
      await n(
        "SELECT count(*) AS n FROM reservation.audit_event WHERE resource = $1",
        `reservation:${reservationId}`,
      ),
      1,
    );
    assert.equal(
      await n(
        "SELECT count(*) AS n FROM reservation.inbox WHERE event_id = $1 AND consumer = $2",
        event.eventId,
        DONATION_REJECTED_CONSUMER,
      ),
      1,
    );
  });

  test("a rejection for a reservation no longer RESERVED has no effect", async () => {
    const reservationId = await newReservation();
    await createUnitOfWork(prisma).run((ctx) =>
      ctx.repositories.reservations.accept(
        PLATFORM_ADMIN_BYPASS,
        reservationId,
      ),
    );
    const outcome = await consumeDonationRejected(
      createUnitOfWork(prisma),
      rejectedEvent(reservationId),
    );
    assert.equal(outcome, "NO_EFFECT");
    const row = await queryOne<{ status: string }>(
      pg,
      "SELECT status FROM reservation.reservation WHERE id = $1",
      [reservationId],
    );
    assert.equal(row?.status, "ACCEPTED");
    assert.equal(
      await n(
        "SELECT count(*) AS n FROM reservation.status_history WHERE reservation_id = $1",
        reservationId,
      ),
      0,
    );
  });

  test("a stale aggregateVersion projection event is discarded", async () => {
    const donationId = randomUUID();
    const uow = createUnitOfWork(prisma);
    const checkpoint = async () =>
      (
        await queryOne<{ aggregate_version: number }>(
          pg,
          "SELECT aggregate_version FROM reservation.donation_projection_checkpoint WHERE donation_id = $1",
          [donationId],
        )
      )?.aggregate_version;

    assert.equal(
      await consumeDonationProjection(
        uow,
        donationEvent("DonationUpdated", donationId, 5),
      ),
      "APPLIED",
    );
    assert.equal(await checkpoint(), 5);

    // Older and equal versions arrive later, with new event ids: discarded, checkpoint unchanged.
    assert.equal(
      await consumeDonationProjection(
        uow,
        donationEvent("DonationUpdated", donationId, 3),
      ),
      "STALE",
    );
    assert.equal(
      await consumeDonationProjection(
        uow,
        donationEvent("DonationCancelled", donationId, 5),
      ),
      "STALE",
    );
    assert.equal(await checkpoint(), 5);

    // A newer version still applies.
    assert.equal(
      await consumeDonationProjection(
        uow,
        donationEvent("DonationExpired", donationId, 6),
      ),
      "APPLIED",
    );
    assert.equal(await checkpoint(), 6);
  });

  test("a replayed projection eventId is a duplicate and a stale event is still recorded in the inbox", async () => {
    const donationId = randomUUID();
    const uow = createUnitOfWork(prisma);
    const fresh = donationEvent("DonationUpdated", donationId, 2);
    const stale = donationEvent("DonationUpdated", donationId, 1);

    assert.equal(await consumeDonationProjection(uow, fresh), "APPLIED");
    assert.equal(await consumeDonationProjection(uow, fresh), "DUPLICATE");
    assert.equal(await consumeDonationProjection(uow, stale), "STALE");
    assert.equal(await consumeDonationProjection(uow, stale), "DUPLICATE");

    for (const event of [fresh, stale]) {
      assert.equal(
        await n(
          "SELECT count(*) AS n FROM reservation.inbox WHERE event_id = $1 AND consumer = $2",
          event.eventId,
          DONATION_PROJECTION_CONSUMER,
        ),
        1,
      );
    }
  });

  test("the inbox row rolls back with a failed effect, so a retry still applies it", async () => {
    const donationId = randomUUID();
    const event = donationEvent("DonationUpdated", donationId, 4);
    await assert.rejects(
      createUnitOfWork(prisma).run(async (ctx) => {
        await ctx.repositories.inbox.tryRecord(
          event.eventId,
          DONATION_PROJECTION_CONSUMER,
        );
        throw new Error("effect failed");
      }),
      /effect failed/,
    );
    assert.equal(
      await n(
        "SELECT count(*) AS n FROM reservation.inbox WHERE event_id = $1",
        event.eventId,
      ),
      0,
    );
    assert.equal(
      await consumeDonationProjection(createUnitOfWork(prisma), event),
      "APPLIED",
    );
  });
});
