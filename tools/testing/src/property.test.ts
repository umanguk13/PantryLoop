import { describe, expect, it } from "vitest";
import {
  assertProperty,
  fc,
  MIN_PROPERTY_RUNS,
  propertyParameters,
} from "./property.ts";

describe("fast-check helper", () => {
  it("raises low iteration counts to the minimum", () => {
    expect(propertyParameters({ numRuns: 5 }).numRuns).toBe(MIN_PROPERTY_RUNS);
    expect(propertyParameters().numRuns).toBe(MIN_PROPERTY_RUNS);
  });

  it("keeps higher iteration counts", () => {
    expect(propertyParameters({ numRuns: 250 }).numRuns).toBe(250);
  });

  it("runs a property at least 100 times even when 1 is requested", () => {
    let runs = 0;
    assertProperty(
      fc.property(fc.integer(), () => {
        runs += 1;
      }),
      { numRuns: 1 },
    );
    expect(runs).toBeGreaterThanOrEqual(100);
  });
});
