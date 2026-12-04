import assert from "node:assert/strict";
import { test } from "node:test";
import { applyFunnelEvent } from "../../src/modules/impact/domain/funnel-state.ts";
import type {
  DonationFunnelState,
  FunnelEvent,
  Quantity,
} from "../../src/modules/impact/domain/funnel-state.ts";

const q = (amount: string): Quantity => ({ amount, unitCode: "KG" });

const published: FunnelEvent = {
  type: "DonationPublished",
  eventId: "e-1",
  aggregateVersion: 1,
  payload: {
    donationId: "d-1",
    donorOrganizationId: "donor-1",
    quantity: q("10"),
    categoryCode: "COOKED",
    localityLabel: "Navrangpura",
    occurredAtUtc: "2026-11-30T10:00:00.000Z",
  },
};

const apply = (
  state: DonationFunnelState | undefined,
  event: FunnelEvent,
): DonationFunnelState => {
  const result = applyFunnelEvent(state, event);
  assert.notEqual(result, "STALE_IGNORED");
  if (result === "STALE_IGNORED") throw new Error("unreachable");
  return result.next;
};

test("the funnel keeps all six quantities separate through a self-pickup journey", () => {
  let state = apply(undefined, published);
  assert.deepEqual(state.listedQuantity, q("10"));
  assert.equal(state.completionOutcome, "PENDING");
  state = apply(state, {
    type: "DonationReserved",
    eventId: "e-2",
    aggregateVersion: 1,
    payload: { ngoOrganizationId: "ngo-1", fulfillmentMode: "NGO_SELF_PICKUP" },
  });
  assert.deepEqual(state.reservedQuantity, q("10"));
  assert.equal(state.ngoOrganizationId, "ngo-1");
  state = apply(state, {
    type: "FulfillmentPickedUp",
    eventId: "e-3",
    aggregateVersion: 1,
    payload: { quantity: q("9.5") },
  });
  assert.deepEqual(state.handedOverQuantity, q("9.5"));
  assert.equal(state.partnerCollectedQuantity, undefined);
  state = apply(state, {
    type: "RecipientReceiptConfirmed",
    eventId: "e-4",
    aggregateVersion: 1,
    payload: { quantity: q("9") },
  });
  assert.deepEqual(state.recipientConfirmedQuantity, q("9"));
  // Receipt alone is not verified completion.
  assert.equal(state.verifiedCompletedQuantity, undefined);
  state = apply(state, {
    type: "DonationCompleted",
    eventId: "e-5",
    aggregateVersion: 1,
    payload: { verifiedQuantity: q("9") },
  });
  assert.deepEqual(state.verifiedCompletedQuantity, q("9"));
  assert.equal(state.completionOutcome, "COMPLETED");
  assert.deepEqual(state.listedQuantity, q("10"));
  assert.deepEqual(state.handedOverQuantity, q("9.5"));
});

test("a delivery-partner pickup writes partner-collected, and delivery is not impact", () => {
  let state = apply(undefined, published);
  state = apply(state, {
    type: "DonationReserved",
    eventId: "e-2",
    aggregateVersion: 1,
    payload: {
      ngoOrganizationId: "ngo-1",
      fulfillmentMode: "DELIVERY_PARTNER",
    },
  });
  state = apply(state, {
    type: "FulfillmentPickedUp",
    eventId: "e-3",
    aggregateVersion: 1,
    payload: { quantity: q("10"), deliveryOrganizationId: "delivery-1" },
  });
  assert.deepEqual(state.partnerCollectedQuantity, q("10"));
  assert.equal(state.handedOverQuantity, undefined);
  assert.equal(state.deliveryOrganizationId, "delivery-1");
  state = apply(state, {
    type: "FulfillmentDelivered",
    eventId: "e-4",
    aggregateVersion: 2,
    payload: { quantity: q("10") },
  });
  assert.deepEqual(state.deliveredQuantity, q("10"));
  assert.equal(state.recipientConfirmedQuantity, undefined);
  assert.equal(state.verifiedCompletedQuantity, undefined);
});

test("completion without any confirmed receipt is unreconciled, never impact", () => {
  let state = apply(undefined, published);
  const result = applyFunnelEvent(state, {
    type: "DonationCompleted",
    eventId: "e-2",
    aggregateVersion: 1,
    payload: {},
  });
  assert.notEqual(result, "STALE_IGNORED");
  if (result === "STALE_IGNORED") return;
  state = result.next;
  assert.equal(result.auditSignal, "UNRECONCILED_COMPLETION");
  assert.equal(state.completionOutcome, "UNRECONCILED");
  assert.equal(state.verifiedCompletedQuantity, undefined);
});

test("a discrepancy after completion adjusts with an audit signal and history", () => {
  let state = apply(undefined, published);
  state = apply(state, {
    type: "RecipientReceiptConfirmed",
    eventId: "e-2",
    aggregateVersion: 1,
    payload: { quantity: q("9") },
  });
  state = apply(state, {
    type: "DonationCompleted",
    eventId: "e-3",
    aggregateVersion: 1,
    payload: {},
  });
  assert.deepEqual(state.verifiedCompletedQuantity, q("9"));
  const result = applyFunnelEvent(state, {
    type: "QuantityDiscrepancyReported",
    eventId: "e-4",
    aggregateVersion: 1,
    payload: { correctedQuantity: q("8"), reasonCode: "SPOILAGE" },
  });
  assert.notEqual(result, "STALE_IGNORED");
  if (result === "STALE_IGNORED") return;
  assert.equal(result.auditSignal, "DISCREPANCY_ADJUSTMENT");
  assert.deepEqual(result.previousVerifiedQuantity, q("9"));
  assert.equal(result.discrepancyReasonCode, "SPOILAGE");
  assert.deepEqual(result.next.verifiedCompletedQuantity, q("8"));
});

test("a discrepancy before completion is stored and applied at completion", () => {
  let state = apply(undefined, published);
  state = apply(state, {
    type: "QuantityDiscrepancyReported",
    eventId: "e-2",
    aggregateVersion: 1,
    payload: { correctedQuantity: q("7"), reasonCode: "PARTIAL_LOSS" },
  });
  assert.deepEqual(state.pendingDiscrepancy, {
    correctedQuantity: q("7"),
    reasonCode: "PARTIAL_LOSS",
  });
  const result = applyFunnelEvent(state, {
    type: "DonationCompleted",
    eventId: "e-3",
    aggregateVersion: 1,
    payload: { verifiedQuantity: q("9") },
  });
  assert.notEqual(result, "STALE_IGNORED");
  if (result === "STALE_IGNORED") return;
  assert.equal(result.auditSignal, "DISCREPANCY_ADJUSTMENT");
  assert.deepEqual(result.next.verifiedCompletedQuantity, q("7"));
  assert.equal(result.next.pendingDiscrepancy, undefined);
  assert.equal(result.next.completionOutcome, "COMPLETED");
});

test("non-completion endings exclude the donation unless it already completed", () => {
  let state = apply(undefined, published);
  const ended = apply(state, {
    type: "ReservationExpired",
    eventId: "e-2",
    aggregateVersion: 1,
    payload: {},
  });
  assert.equal(ended.completionOutcome, "ENDED_WITHOUT_COMPLETION");
  assert.equal(ended.verifiedCompletedQuantity, undefined);
  // A completed donation is never demoted by a later ending event.
  state = apply(state, {
    type: "RecipientReceiptConfirmed",
    eventId: "e-3",
    aggregateVersion: 1,
    payload: { quantity: q("9") },
  });
  state = apply(state, {
    type: "DonationCompleted",
    eventId: "e-4",
    aggregateVersion: 1,
    payload: {},
  });
  const after = apply(state, {
    type: "DonationCancelled",
    eventId: "e-5",
    aggregateVersion: 2,
    payload: {},
  });
  assert.equal(after.completionOutcome, "COMPLETED");
});

test("stale or out-of-order events never overwrite newer state", () => {
  let state = apply(undefined, published);
  state = apply(state, {
    type: "RecipientReceiptConfirmed",
    eventId: "e-2",
    aggregateVersion: 5,
    payload: { quantity: q("9") },
  });
  assert.equal(
    applyFunnelEvent(state, {
      type: "RecipientReceiptConfirmed",
      eventId: "e-3",
      aggregateVersion: 4,
      payload: { quantity: q("1") },
    }),
    "STALE_IGNORED",
  );
  assert.equal(
    applyFunnelEvent(state, {
      type: "RecipientReceiptConfirmed",
      eventId: "e-2b",
      aggregateVersion: 5,
      payload: { quantity: q("2") },
    }),
    "STALE_IGNORED",
  );
  // Any event before DonationPublished is out-of-order, not an error.
  assert.equal(
    applyFunnelEvent(undefined, {
      type: "DonationReserved",
      eventId: "e-0",
      aggregateVersion: 1,
      payload: {
        ngoOrganizationId: "ngo-1",
        fulfillmentMode: "NGO_SELF_PICKUP",
      },
    }),
    "STALE_IGNORED",
  );
});

test("a pickup without any known fulfillment mode is ignored, not misrouted", () => {
  const state = apply(undefined, published);
  assert.equal(
    applyFunnelEvent(state, {
      type: "FulfillmentPickedUp",
      eventId: "e-2",
      aggregateVersion: 1,
      payload: { quantity: q("5") },
    }),
    "STALE_IGNORED",
  );
});
