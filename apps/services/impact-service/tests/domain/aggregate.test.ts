// Domain aggregation helper tests (shared fold path of FR-025; rollup deltas of 5.8).
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import {
  addDecimals,
  countOutcomes,
  foldStatesByUnit,
  rollupDeltasForTransition,
  subtractDecimals,
} from "../../src/modules/impact/domain/aggregate.ts";
import { applyFunnelEvent } from "../../src/modules/impact/domain/funnel-state.ts";
import type { DonationFunnelState } from "../../src/modules/impact/domain/funnel-state.ts";

const base: DonationFunnelState = {
  donationId: "d-1",
  donorOrganizationId: "donor-1",
  completionOutcome: "PENDING",
  lastAppliedVersions: {},
};

test("decimal addition and subtraction are exact", () => {
  assert.equal(addDecimals("0.1", "0.2"), "0.3");
  assert.equal(addDecimals("10", "2.55"), "12.55");
  assert.equal(subtractDecimals("10", "2.5"), "7.5");
  assert.equal(subtractDecimals("2.5", "10"), "-7.5");
  assert.equal(subtractDecimals("1", "1"), "0");
  assert.throws(() => addDecimals("1e3", "1"));
});

test("folding keeps units separate and sums each stage independently", () => {
  const totals = foldStatesByUnit([
    { ...base, listedQuantity: { amount: "10", unitCode: "KG" } },
    {
      ...base,
      donationId: "d-2",
      listedQuantity: { amount: "2.5", unitCode: "KG" },
      verifiedCompletedQuantity: { amount: "2", unitCode: "KG" },
    },
    {
      ...base,
      donationId: "d-3",
      listedQuantity: { amount: "7", unitCode: "LITRE" },
    },
  ]);
  assert.deepEqual(
    totals.map((entry) => [
      entry.unitCode,
      entry.listed,
      entry.verifiedCompleted,
    ]),
    [
      ["KG", "12.5", "2"],
      ["LITRE", "7", "0"],
    ],
  );
  assert.deepEqual(countOutcomes([base, base]).PENDING, 2);
});

test("rollup deltas reflect exactly the transition difference", () => {
  const before: DonationFunnelState = {
    ...base,
    listedQuantity: { amount: "10", unitCode: "KG" },
    recipientConfirmedQuantity: { amount: "9", unitCode: "KG" },
  };
  const result = applyFunnelEvent(before, {
    type: "DonationCompleted",
    eventId: "e-1",
    aggregateVersion: 1,
    payload: { verifiedQuantity: { amount: "9", unitCode: "KG" } },
  });
  assert.notEqual(result, "STALE_IGNORED");
  if (result === "STALE_IGNORED") return;
  const { deltas, completedDelta } = rollupDeltasForTransition(
    before,
    result.next,
  );
  assert.deepEqual(deltas, [
    { unitCode: "KG", stage: "verifiedCompleted", delta: "9" },
  ]);
  assert.equal(completedDelta, 1);
  // First-ever state: every present quantity is a positive delta.
  const first = rollupDeltasForTransition(undefined, before);
  assert.deepEqual(
    first.deltas.map((delta) => [delta.stage, delta.delta]),
    [
      ["listed", "10"],
      ["recipientConfirmed", "9"],
    ],
  );
  assert.equal(first.completedDelta, 0);
  // A replacement value yields the signed difference, not a re-add.
  const replaced = rollupDeltasForTransition(before, {
    ...before,
    recipientConfirmedQuantity: { amount: "7", unitCode: "KG" },
  });
  assert.deepEqual(replaced.deltas, [
    { unitCode: "KG", stage: "recipientConfirmed", delta: "-2" },
  ]);
});

test("decimal addition is commutative and associative over generated inputs", () => {
  const decimalArb = fc
    .integer({ min: 0, max: 999999 })
    .map(
      (value) =>
        `${Math.floor(value / 100)}.${String(value % 100).padStart(2, "0")}`,
    );
  fc.assert(
    fc.property(decimalArb, decimalArb, decimalArb, (a, b, c) => {
      assert.equal(addDecimals(a, b), addDecimals(b, a));
      assert.equal(
        addDecimals(addDecimals(a, b), c),
        addDecimals(a, addDecimals(b, c)),
      );
      assert.equal(subtractDecimals(addDecimals(a, b), b), addDecimals(a, "0"));
    }),
  );
});
