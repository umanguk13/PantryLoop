// PL-006 task 4.5 (FR-005, EVT-003, NFR-006): the idempotent inbox against the real PostGIS container.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { MATCHING_INBOX_CONSUMER } from "../../src/modules/matching/infrastructure/inbox/inbox-checker.ts";
import type { DonationProjectionRecord } from "../../src/modules/matching/infrastructure/prisma/donation-projection.repository.ts";
import { createHarness, type Harness } from "../helpers/runtime.ts";

let h: Harness;

before(async () => {
  h = await createHarness();
});

after(async () => {
  await h.cleanup();
});

const projection = (
  donationId: string,
  aggregateVersion: number,
): DonationProjectionRecord => ({
  donationId,
  aggregateVersion,
  sourceEventAt: "2030-01-01T00:00:00.000Z",
  listingStatus: "PUBLISHED",
  categoryCode: "it-inbox",
  quantity: 3,
  unit: "test-unit",
  collectionDeadline: "2030-01-02T00:00:00.000Z",
  pickupWindow: {
    from: "2030-01-01T06:00:00.000Z",
    to: "2030-01-02T00:00:00.000Z",
  },
  handlingStorageTags: [],
  approxLat: 23,
  approxLng: 72.5,
  approxPrecisionMeters: 500,
});

const inboxCount = async (eventId: string): Promise<number> => {
  const result = await h.mig.query(
    "SELECT count(*)::int AS n FROM matching.inbox WHERE event_id = $1",
    [eventId],
  );
  return Number(result.rows[0]?.["n"]);
};

/** The consumer pattern the event consumers follow: claim, then apply the projection in the same transaction. */
const consume = (eventId: string, incoming: DonationProjectionRecord) =>
  h.uow.run(async (ctx) => {
    if (!(await ctx.inbox.claim(eventId, MATCHING_INBOX_CONSUMER))) {
      return "duplicate" as const;
    }
    const result =
      await ctx.repositories.donationProjections.upsertIfNewer(incoming);
    return result.applied ? ("applied" as const) : ("stale" as const);
  });

describe("inbox (FR-005)", () => {
  test("claim records the event once and reports replays", async () => {
    const eventId = h.newEventId();
    const first = await h.uow.run(async (ctx) => ({
      before: await ctx.inbox.hasProcessed(eventId, MATCHING_INBOX_CONSUMER),
      claimed: await ctx.inbox.claim(eventId, MATCHING_INBOX_CONSUMER),
      after: await ctx.inbox.hasProcessed(eventId, MATCHING_INBOX_CONSUMER),
    }));
    assert.deepEqual(first, { before: false, claimed: true, after: true });
    const replay = await h.uow.run((ctx) =>
      ctx.inbox.claim(eventId, MATCHING_INBOX_CONSUMER),
    );
    assert.equal(replay, false);
    assert.equal(await inboxCount(eventId), 1, "no duplicate inbox row");
  });

  test("the same event for a different consumer is a separate record", async () => {
    const eventId = h.newEventId();
    assert.equal(
      await h.uow.run((ctx) => ctx.inbox.claim(eventId, "consumer-a")),
      true,
    );
    assert.equal(
      await h.uow.run((ctx) => ctx.inbox.claim(eventId, "consumer-b")),
      true,
    );
    assert.equal(
      await h.uow.run((ctx) => ctx.inbox.claim(eventId, "consumer-a")),
      false,
    );
    assert.equal(await inboxCount(eventId), 2);
  });

  test("re-processing the same event leaves the projection unchanged (Property 6)", async () => {
    const eventId = h.newEventId();
    const donationId = h.newDonationId();
    assert.equal(await consume(eventId, projection(donationId, 1)), "applied");
    const stored = await h.mig.query(
      "SELECT row_to_json(t)::text AS j FROM (SELECT * FROM matching.donation_projection WHERE donation_id = $1) t",
      [donationId],
    );
    // A replay of the same event id carries an effect that would change the row if it were applied.
    assert.equal(
      await consume(eventId, { ...projection(donationId, 2), quantity: 99 }),
      "duplicate",
    );
    const after = await h.mig.query(
      "SELECT row_to_json(t)::text AS j FROM (SELECT * FROM matching.donation_projection WHERE donation_id = $1) t",
      [donationId],
    );
    assert.equal(after.rows[0]?.["j"], stored.rows[0]?.["j"]);
    assert.equal(await inboxCount(eventId), 1);
  });

  test("a stale event is still recorded, so its redelivery is recognized too (design: projection merge)", async () => {
    const donationId = h.newDonationId();
    assert.equal(
      await consume(h.newEventId(), projection(donationId, 5)),
      "applied",
    );
    const staleEvent = h.newEventId();
    assert.equal(await consume(staleEvent, projection(donationId, 2)), "stale");
    assert.equal(await inboxCount(staleEvent), 1);
    assert.equal(
      await consume(staleEvent, projection(donationId, 2)),
      "duplicate",
    );
  });

  test("a failure after the claim rolls the inbox row back, so the redelivery is processed", async () => {
    const eventId = h.newEventId();
    await assert.rejects(
      h.uow.run(async (ctx) => {
        await ctx.inbox.claim(eventId, MATCHING_INBOX_CONSUMER);
        throw new Error("simulated handler failure");
      }),
      /simulated handler failure/,
    );
    assert.equal(await inboxCount(eventId), 0);
    assert.equal(
      await consume(eventId, projection(h.newDonationId(), 1)),
      "applied",
    );
  });

  test("two simultaneous deliveries of one event apply it exactly once", async () => {
    const eventId = h.newEventId();
    const donationId = h.newDonationId();
    const outcomes = await Promise.all(
      [1, 2, 3].map(() => consume(eventId, projection(donationId, 1))),
    );
    assert.equal(outcomes.filter((o) => o === "applied").length, 1);
    assert.equal(outcomes.filter((o) => o === "duplicate").length, 2);
    assert.equal(await inboxCount(eventId), 1);
  });
});
