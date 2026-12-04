import assert from "node:assert/strict";
import { test } from "node:test";
import { fixture } from "../support/fixture.ts";
import { skipDatabase } from "../integration/db.ts";
import { consumeFulfillmentEvent } from "../../src/modules/fulfillment/application/consume-events.ts";

test(
  "concurrent accepted deliveries and logically duplicate events create one fulfillment, task, and history",
  { skip: skipDatabase },
  async () => {
    const f = await fixture("DELIVERY_PARTNER");
    try {
      const event = f.accepted();
      await Promise.all(
        [event, event, f.accepted()].map((e) =>
          consumeFulfillmentEvent(f.service, e),
        ),
      );
      const rows = await f.prisma.fulfillment.findMany({
        where: { reservationId: f.ids.reservation },
        include: { deliveryTask: true, statusHistory: true },
      });
      assert.equal(rows.length, 1);
      assert.ok(rows[0]?.deliveryTask);
      assert.equal(rows[0]?.statusHistory.length, 1);
      assert.equal(
        await f.prisma.outbox.count({
          where: {
            eventType: "DeliveryTaskCreated",
            payload: { path: ["aggregateId"], equals: rows[0]?.id },
          },
        }),
        1,
      );
    } finally {
      await f.cleanup();
    }
  },
);
