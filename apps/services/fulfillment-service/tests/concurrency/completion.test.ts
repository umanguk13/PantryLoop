import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { fixture } from "../support/fixture.ts";
import { skipDatabase } from "../integration/db.ts";

test(
  "racing receipt replays commit receipt and DonationCompleted exactly once",
  { skip: skipDatabase },
  async () => {
    const f = await fixture();
    try {
      const row = await f.selfPickup();
      await f.command(f.actors.donor, row.id, "handover", { quantity: "10" });
      const key = randomUUID();
      const results = await Promise.all(
        [1, 2].map(() =>
          f.command(f.actors.ngo, row.id, "receipt", { quantity: "10" }, key),
        ),
      );
      assert.deepEqual(results[0], results[1]);
      assert.equal(results[0]?.["status"], "COMPLETED");
      assert.equal(
        await f.prisma.outbox.count({
          where: {
            eventType: "DonationCompleted",
            payload: { path: ["aggregateId"], equals: row.id },
          },
        }),
        1,
      );
      assert.equal(
        await f.prisma.fulfillmentStatusHistory.count({
          where: { fulfillmentId: row.id, toStatus: "COMPLETED" },
        }),
        1,
      );
    } finally {
      await f.cleanup();
    }
  },
);
