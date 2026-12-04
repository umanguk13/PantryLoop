import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import {
  computeEstimate,
  multiplyDecimals,
} from "../../src/modules/impact/domain/estimate.ts";
import type { EstimationAssumption } from "../../src/modules/impact/domain/estimate.ts";

const assumption: EstimationAssumption = {
  id: "a-1",
  version: 2,
  estimateType: "MEALS_EQUIVALENT",
  factor: "2.5",
  sourceCitation: "PO-approved citation",
  effectiveFrom: "2026-01-01T00:00:00.000Z",
};

test("decimal multiplication is exact for decimal strings", () => {
  assert.equal(multiplyDecimals("10", "2.5"), "25");
  assert.equal(multiplyDecimals("9.5", "0.5"), "4.75");
  assert.equal(multiplyDecimals("0.1", "0.2"), "0.02");
  assert.equal(multiplyDecimals("12.340", "1"), "12.34");
  assert.equal(multiplyDecimals("3", "0"), "0");
  assert.throws(() => multiplyDecimals("1e3", "2"));
});

test("an estimate exists only with an assumption and is always labelled", () => {
  assert.equal(
    computeEstimate({ amount: "10", unitCode: "KG" }, undefined),
    undefined,
  );
  assert.deepEqual(
    computeEstimate({ amount: "10", unitCode: "KG" }, assumption),
    {
      value: "25",
      estimateType: "MEALS_EQUIVALENT",
      assumptionId: "a-1",
      assumptionVersion: 2,
      isEstimate: true,
    },
  );
});

// Feature: pl-010-impact-dashboards, Property 13: An Estimate is present if and only
// if an Estimation_Assumption is configured, and is always labelled.
test("Property 13: estimate presence mirrors assumption presence, always labelled", () => {
  const amountArb = fc
    .integer({ min: 0, max: 999999 })
    .map(
      (value) =>
        `${Math.floor(value / 1000)}.${String(value % 1000).padStart(3, "0")}`,
    );
  const assumptionArb = fc.option(
    fc.record({
      id: fc.constantFrom("a-1", "a-2"),
      version: fc.integer({ min: 1, max: 9 }),
      estimateType: fc.constantFrom("MEALS_EQUIVALENT", "CO2_AVOIDED_KG"),
      factor: amountArb,
      sourceCitation: fc.constant("cited"),
      effectiveFrom: fc.constant("2026-01-01T00:00:00.000Z"),
    }),
    { nil: undefined },
  );
  fc.assert(
    fc.property(amountArb, assumptionArb, (amount, maybeAssumption) => {
      const estimate = computeEstimate(
        { amount, unitCode: "KG" },
        maybeAssumption,
      );
      if (maybeAssumption === undefined) {
        assert.equal(estimate, undefined);
        return;
      }
      assert.ok(estimate);
      assert.equal(estimate.isEstimate, true);
      assert.equal(estimate.assumptionId, maybeAssumption.id);
      assert.equal(estimate.assumptionVersion, maybeAssumption.version);
      assert.equal(estimate.estimateType, maybeAssumption.estimateType);
      assert.equal(
        estimate.value,
        multiplyDecimals(amount, maybeAssumption.factor),
      );
    }),
  );
});
