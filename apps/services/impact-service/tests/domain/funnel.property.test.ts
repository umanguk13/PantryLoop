// Feature: pl-010-impact-dashboards. Optional domain property tests (tasks 2.3, 2.5,
// 2.7, 2.8, 2.9) over the pure funnel state machine. 100+ iterations each.
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import { applyFunnelEvent } from "../../src/modules/impact/domain/funnel-state.ts";
import type {
  DonationFunnelState,
  FulfillmentModeCode,
  FunnelEvent,
  FunnelResult,
  Quantity,
} from "../../src/modules/impact/domain/funnel-state.ts";

const amountArb = fc
  .integer({ min: 1, max: 99999 })
  .map(
    (value) =>
      `${Math.floor(value / 100)}.${String(value % 100).padStart(2, "0")}`,
  );
const quantityArb: fc.Arbitrary<Quantity> = amountArb.map((amount) => ({
  amount,
  unitCode: "KG",
}));
const modeArb = fc.constantFrom<FulfillmentModeCode>(
  "NGO_SELF_PICKUP",
  "DELIVERY_PARTNER",
);

const publish = (quantity: Quantity): FunnelEvent => ({
  type: "DonationPublished",
  eventId: "pub",
  aggregateVersion: 1,
  payload: {
    donationId: "d-1",
    donorOrganizationId: "donor-1",
    quantity,
  },
});

const fold = (
  events: readonly FunnelEvent[],
): {
  state: DonationFunnelState | undefined;
  signals: string[];
} => {
  let state: DonationFunnelState | undefined;
  const signals: string[] = [];
  for (const event of events) {
    const result: FunnelResult = applyFunnelEvent(state, event);
    if (result === "STALE_IGNORED") continue;
    state = result.next;
    if (result.auditSignal !== undefined) signals.push(result.auditSignal);
  }
  return { state, signals };
};

test("Property 2: Tracked quantities remain separate and independently correct through the funnel", () => {
  fc.assert(
    fc.property(
      quantityArb,
      quantityArb,
      quantityArb,
      quantityArb,
      modeArb,
      (listed, picked, delivered, received, mode) => {
        const { state } = fold([
          publish(listed),
          {
            type: "DonationReserved",
            eventId: "r",
            aggregateVersion: 1,
            payload: { ngoOrganizationId: "ngo-1", fulfillmentMode: mode },
          },
          {
            type: "FulfillmentPickedUp",
            eventId: "p",
            aggregateVersion: 1,
            payload: { quantity: picked },
          },
          {
            type: "FulfillmentDelivered",
            eventId: "dl",
            aggregateVersion: 1,
            payload: { quantity: delivered },
          },
          {
            type: "RecipientReceiptConfirmed",
            eventId: "rc",
            aggregateVersion: 1,
            payload: { quantity: received },
          },
        ]);
        assert.ok(state);
        assert.deepEqual(state.listedQuantity, listed);
        assert.deepEqual(state.reservedQuantity, listed);
        if (mode === "NGO_SELF_PICKUP") {
          assert.deepEqual(state.handedOverQuantity, picked);
          assert.equal(state.partnerCollectedQuantity, undefined);
        } else {
          assert.deepEqual(state.partnerCollectedQuantity, picked);
          assert.equal(state.handedOverQuantity, undefined);
        }
        assert.deepEqual(state.deliveredQuantity, delivered);
        assert.deepEqual(state.recipientConfirmedQuantity, received);
        assert.equal(state.verifiedCompletedQuantity, undefined);
        assert.equal(state.completionOutcome, "PENDING");
      },
    ),
  );
});

test("Property 3: Completion after confirmed receipt sets verified impact; completion before it does not", () => {
  fc.assert(
    fc.property(
      quantityArb,
      quantityArb,
      fc.boolean(),
      (listed, received, confirmFirst) => {
        const completion: FunnelEvent = {
          type: "DonationCompleted",
          eventId: "c",
          aggregateVersion: 1,
          payload: {},
        };
        const receipt: FunnelEvent = {
          type: "RecipientReceiptConfirmed",
          eventId: "rc",
          aggregateVersion: 1,
          payload: { quantity: received },
        };
        const events = confirmFirst
          ? [publish(listed), receipt, completion]
          : [publish(listed), completion];
        const { state, signals } = fold(events);
        assert.ok(state);
        if (confirmFirst) {
          assert.deepEqual(state.verifiedCompletedQuantity, received);
          assert.equal(state.completionOutcome, "COMPLETED");
          assert.deepEqual(signals, []);
        } else {
          assert.equal(state.verifiedCompletedQuantity, undefined);
          assert.equal(state.completionOutcome, "UNRECONCILED");
          assert.deepEqual(signals, ["UNRECONCILED_COMPLETION"]);
        }
      },
    ),
  );
});

test("Property 4: Discrepancy adjustment round-trips through history, in either event order", () => {
  fc.assert(
    fc.property(
      quantityArb,
      quantityArb,
      quantityArb,
      fc.boolean(),
      (listed, received, corrected, discrepancyFirst) => {
        const receipt: FunnelEvent = {
          type: "RecipientReceiptConfirmed",
          eventId: "rc",
          aggregateVersion: 1,
          payload: { quantity: received },
        };
        const completion: FunnelEvent = {
          type: "DonationCompleted",
          eventId: "c",
          aggregateVersion: 1,
          payload: {},
        };
        const discrepancy: FunnelEvent = {
          type: "QuantityDiscrepancyReported",
          eventId: "q",
          aggregateVersion: 1,
          payload: { correctedQuantity: corrected, reasonCode: "SPOILAGE" },
        };
        const events = discrepancyFirst
          ? [publish(listed), receipt, discrepancy, completion]
          : [publish(listed), receipt, completion, discrepancy];
        const { state, signals } = fold(events);
        assert.ok(state);
        assert.deepEqual(state.verifiedCompletedQuantity, corrected);
        assert.equal(state.completionOutcome, "COMPLETED");
        assert.deepEqual(
          signals.filter((signal) => signal === "DISCREPANCY_ADJUSTMENT")
            .length,
          1,
        );
      },
    ),
  );
});

test("Property 5: A donation that never completes contributes nothing to completed counts or impact", () => {
  const nonCompleting = fc.array(
    fc.oneof(
      quantityArb.map((quantity): FunnelEvent => ({
        type: "RecipientReceiptConfirmed",
        eventId: `rc-${quantity.amount}`,
        aggregateVersion: 1,
        payload: { quantity },
      })),
      fc.constantFrom<FunnelEvent>(
        {
          type: "ReservationCancelled",
          eventId: "end-1",
          aggregateVersion: 1,
          payload: {},
        },
        {
          type: "DonationExpired",
          eventId: "end-2",
          aggregateVersion: 1,
          payload: {},
        },
      ),
    ),
    { maxLength: 6 },
  );
  fc.assert(
    fc.property(quantityArb, nonCompleting, (listed, rest) => {
      const { state } = fold([publish(listed), ...rest]);
      assert.ok(state);
      assert.equal(state.verifiedCompletedQuantity, undefined);
      assert.notEqual(state.completionOutcome, "COMPLETED");
    }),
  );
});

test("Property 6: Stale or out-of-order events never overwrite newer state", () => {
  const stages: readonly FunnelEvent["type"][] = [
    "FulfillmentPickedUp",
    "FulfillmentDelivered",
    "RecipientReceiptConfirmed",
  ];
  fc.assert(
    fc.property(
      quantityArb,
      modeArb,
      fc.array(
        fc.record({
          stage: fc.constantFrom(...stages),
          version: fc.integer({ min: 1, max: 9 }),
          quantity: quantityArb,
        }),
        { minLength: 1, maxLength: 12 },
      ),
      (listed, mode, entries) => {
        const toEvent = (entry: (typeof entries)[number]): FunnelEvent =>
          entry.stage === "FulfillmentPickedUp"
            ? {
                type: "FulfillmentPickedUp",
                eventId: `p-${entry.version}-${entry.quantity.amount}`,
                aggregateVersion: entry.version,
                payload: { quantity: entry.quantity, fulfillmentMode: mode },
              }
            : entry.stage === "FulfillmentDelivered"
              ? {
                  type: "FulfillmentDelivered",
                  eventId: `d-${entry.version}-${entry.quantity.amount}`,
                  aggregateVersion: entry.version,
                  payload: { quantity: entry.quantity },
                }
              : {
                  type: "RecipientReceiptConfirmed",
                  eventId: `r-${entry.version}-${entry.quantity.amount}`,
                  aggregateVersion: entry.version,
                  payload: { quantity: entry.quantity },
                };
        const shuffled = fold([publish(listed), ...entries.map(toEvent)]);
        // The canonical outcome: per type, the first-seen entry of the highest
        // version wins; later equal-or-lower versions are ignored.
        const expectFor = (
          stage: FunnelEvent["type"],
        ): Quantity | undefined => {
          let best: { version: number; quantity: Quantity } | undefined;
          for (const entry of entries) {
            if (entry.stage !== stage) continue;
            if (best === undefined || entry.version > best.version) {
              best = { version: entry.version, quantity: entry.quantity };
            }
          }
          return best?.quantity;
        };
        assert.ok(shuffled.state);
        const picked = expectFor("FulfillmentPickedUp");
        assert.deepEqual(
          mode === "NGO_SELF_PICKUP"
            ? shuffled.state.handedOverQuantity
            : shuffled.state.partnerCollectedQuantity,
          picked,
        );
        assert.deepEqual(
          shuffled.state.deliveredQuantity,
          expectFor("FulfillmentDelivered"),
        );
        assert.deepEqual(
          shuffled.state.recipientConfirmedQuantity,
          expectFor("RecipientReceiptConfirmed"),
        );
        assert.deepEqual(shuffled.state.listedQuantity, listed);
      },
    ),
  );
});
