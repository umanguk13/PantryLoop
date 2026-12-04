import assert from "node:assert/strict";
import { test } from "node:test";
import {
  InvalidApproximationInputError,
  approximateCoordinates,
} from "../../src/modules/organization/domain/location-approximation.ts";

function close(actual: number, expected: number, tol = 1e-3): void {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${actual} not within ${tol} of ${expected}`,
  );
}

test("known values: precision larger than half the globe collapses to one cell", () => {
  // latStep = 20_000_000 / 111_320 = 179.662; cell [-90, 89.662] has center -0.169.
  // lngStep clamps to 360, so the lng center is 0.
  for (const [lat, lng] of [
    [0, 0],
    [10, 20],
    [45.5, -73.6],
    [-30, 150],
  ] as const) {
    const r = approximateCoordinates({ lat, lng }, 20_000_000);
    close(r.lat, -0.1689);
    close(r.lng, 0);
  }
});

test("known values: 1 km grid maps both points of one cell to the same center", () => {
  const a = approximateCoordinates({ lat: 12.97161, lng: 77.59461 }, 1000);
  const b = approximateCoordinates({ lat: 12.97162, lng: 77.59462 }, 1000);
  assert.deepEqual(a, b);
  // The center is within one cell (about 0.009 degrees of latitude) of the exact point.
  close(a.lat, 12.97161, 1000 / 111_320);
});

test("result is deterministic and not the exact input for a typical point", () => {
  const exact = { lat: 51.50735, lng: -0.12776 };
  const first = approximateCoordinates(exact, 500);
  assert.deepEqual(approximateCoordinates(exact, 500), first);
  assert.notDeepEqual(first, exact);
});

test("larger precision never yields a finer result than smaller precision", () => {
  const exact = { lat: 40.7128, lng: -74.006 };
  const fine = approximateCoordinates(exact, 100);
  const coarse = approximateCoordinates(exact, 10_000);
  const errFine = Math.abs(fine.lat - exact.lat);
  const errCoarse = Math.abs(coarse.lat - exact.lat);
  assert.ok(errFine <= 100 / 111_320);
  assert.ok(errCoarse <= 10_000 / 111_320);
});

test("boundary coordinates stay within valid ranges", () => {
  for (const lat of [-90, 90]) {
    for (const lng of [-180, 180]) {
      const r = approximateCoordinates({ lat, lng }, 1000);
      assert.ok(r.lat >= -90 && r.lat <= 90);
      assert.ok(r.lng >= -180 && r.lng <= 180);
    }
  }
});

test("invalid precision throws and is never defaulted", () => {
  for (const p of [
    0,
    -1,
    Number.NaN,
    Infinity,
    -Infinity,
    "100" as unknown as number,
    undefined as unknown as number,
    null as unknown as number,
  ]) {
    assert.throws(
      () => approximateCoordinates({ lat: 1, lng: 1 }, p),
      InvalidApproximationInputError,
    );
  }
});

test("invalid coordinates throw", () => {
  for (const c of [
    { lat: 91, lng: 0 },
    { lat: -91, lng: 0 },
    { lat: 0, lng: 181 },
    { lat: 0, lng: -181 },
    { lat: Number.NaN, lng: 0 },
    { lat: 0, lng: Infinity },
  ]) {
    assert.throws(
      () => approximateCoordinates(c, 1000),
      InvalidApproximationInputError,
    );
  }
});
