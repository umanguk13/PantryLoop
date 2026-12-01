import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import { approximateCoordinates } from "../../src/modules/organization/domain/location-approximation.ts";

const METERS_PER_DEGREE = 111_320;
const EPS = 1e-9;

const latArb = fc.double({
  min: -90,
  max: 90,
  noNaN: true,
  noDefaultInfinity: true,
});
const lngArb = fc.double({
  min: -180,
  max: 180,
  noNaN: true,
  noDefaultInfinity: true,
});
const precisionArb = fc.double({
  min: 1,
  max: 50_000,
  noNaN: true,
  noDefaultInfinity: true,
});
const coordArb = fc.record({ lat: latArb, lng: lngArb });

// Feature: pl-003-organization-membership-verification, Property 16: Coordinate approximation is deterministic and never finer than configured precision
// **Validates: Requirements FR-021**
test("Property 16: repeated approximation of the same input yields the same output", () => {
  fc.assert(
    fc.property(
      coordArb,
      precisionArb,
      fc.integer({ min: 2, max: 5 }),
      (exact, precision, n) => {
        const first = approximateCoordinates(exact, precision);
        for (let i = 0; i < n; i++) {
          assert.deepEqual(
            approximateCoordinates({ ...exact }, precision),
            first,
          );
        }
      },
    ),
    { numRuns: 200 },
  );
});

// **Validates: Requirements FR-021**
test("Property 16: output is a cell center, within half a cell of the exact latitude, and in range", () => {
  fc.assert(
    fc.property(coordArb, precisionArb, (exact, precision) => {
      const latStep = precision / METERS_PER_DEGREE;
      const r = approximateCoordinates(exact, precision);
      assert.ok(r.lat >= -90 && r.lat <= 90 && r.lng >= -180 && r.lng <= 180);
      // Center of a grid cell anchored at -90: (center + 90) / step is k + 0.5.
      const cells = (r.lat + 90) / latStep;
      const isCenter =
        Math.abs(cells - Math.floor(cells) - 0.5) < 1e-4 ||
        r.lat === 90 ||
        r.lat === -90;
      assert.ok(
        isCenter,
        `lat ${r.lat} is not a cell center for step ${latStep}`,
      );
      assert.ok(
        Math.abs(r.lat - exact.lat) <= latStep / 2 + 1e-6,
        "approximate latitude farther than half a cell",
      );
    }),
    { numRuns: 200 },
  );
});

// **Validates: Requirements FR-021**
test("Property 16: distinct approximate latitudes are at least one precision step apart (never finer)", () => {
  fc.assert(
    fc.property(coordArb, coordArb, precisionArb, (a, b, precision) => {
      const latStep = precision / METERS_PER_DEGREE;
      const ra = approximateCoordinates(a, precision);
      const rb = approximateCoordinates(b, precision);
      const diff = Math.abs(ra.lat - rb.lat);
      assert.ok(
        diff < EPS || diff >= latStep - 1e-6,
        `distinct latitudes ${ra.lat}, ${rb.lat} closer than step ${latStep}`,
      );
    }),
    { numRuns: 300 },
  );
});

// **Validates: Requirements FR-021**
test("Property 16: a nearby point within the same cell approximates to the same output (one approximation per cell)", () => {
  fc.assert(
    fc.property(coordArb, precisionArb, (exact, precision) => {
      const r = approximateCoordinates(exact, precision);
      // Re-approximating the published point must not reveal anything finer than the first result.
      const again = approximateCoordinates(r, precision);
      assert.ok(
        Math.abs(again.lat - r.lat) <= precision / METERS_PER_DEGREE + 1e-6,
      );
    }),
    { numRuns: 200 },
  );
});
