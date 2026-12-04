/**
 * Property tests for location helpers (task 2.9).
 *
 * Property 12: Coordinate approximation is deterministic and never finer than configured precision.
 * Property 13: The public-label guard rejects every label that leaks the private address.
 * Property 14: Out-of-range or non-finite coordinates are always rejected.
 *
 * **Validates: Requirements FR-041, FR-043, FR-047**
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import {
  approximateCoordinates,
  InvalidLocationInputError,
} from "../../src/modules/donation/domain/location-approximation.ts";
import { checkPublicLabel } from "../../src/modules/donation/domain/public-label-guard.ts";

const RUNS = { numRuns: 300 };
const METERS_PER_DEGREE = 111_320;

const latArb = fc.double({
  min: -90,
  max: 90,
  noNaN: true,
  noDefaultInfinity: true,
});
const lonArb = fc.double({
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

test("Property 12: approximation is deterministic and never finer than the precision", () => {
  fc.assert(
    fc.property(
      latArb,
      lonArb,
      latArb,
      precisionArb,
      (latitude, longitude, otherLat, precision) => {
        const exact = { latitude, longitude };
        const first = approximateCoordinates(exact, precision);
        // Deterministic: repeated application to the same input gives the same output.
        assert.deepEqual(approximateCoordinates(exact, precision), first);
        assert.deepEqual(
          approximateCoordinates({ ...exact }, precision),
          first,
        );

        const latStep = precision / METERS_PER_DEGREE;
        // The output is the center of the containing cell: within half a cell of the input.
        assert.ok(Math.abs(first.latitude - latitude) <= latStep / 2 + 1e-9);

        // Never finer than the precision: two distinct output latitudes are at least one cell apart.
        const other = approximateCoordinates(
          { latitude: otherLat, longitude },
          precision,
        );
        if (other.latitude !== first.latitude) {
          assert.ok(
            Math.abs(other.latitude - first.latitude) >= latStep * (1 - 1e-6),
          );
        }
      },
    ),
    RUNS,
  );
});

test("Property 13: a label containing the address line or postal code is rejected, others pass", () => {
  const wordArb = fc.stringMatching(/^[a-z]{3,8}$/);
  const addressArb = fc
    .array(wordArb, { minLength: 1, maxLength: 4 })
    .map((w) => w.join(" "));
  const postalArb = fc.stringMatching(/^[1-9][0-9]{5}$/);
  // Locality words are drawn from a pool that cannot overlap generated addresses or postal codes.
  const localityArb = fc
    .array(fc.constantFrom("NAVRANGPURA", "BOPAL", "SATELLITE", "VASTRAPUR"), {
      maxLength: 3,
    })
    .map((w) => w.join(" "));

  fc.assert(
    fc.property(
      addressArb,
      postalArb,
      localityArb,
      localityArb,
      fc.boolean(),
      fc.boolean(),
      (addressLine, postalCode, prefix, suffix, upper, withComma) => {
        const priv = { addressLine, postalCode };
        const fragmentA = upper ? addressLine.toUpperCase() : addressLine;
        const sep = withComma ? ", " : " ";
        const leakAddress = `${prefix}${sep}${fragmentA}${sep}${suffix}`;
        const leakPostal = `${prefix}${sep}${postalCode.slice(0, 3)} ${postalCode.slice(3)}${sep}${suffix}`;
        assert.deepEqual(checkPublicLabel(leakAddress, priv), {
          ok: false,
          code: "PUBLIC_LABEL_CONTAINS_PRIVATE_DATA",
        });
        assert.deepEqual(checkPublicLabel(leakPostal, priv), {
          ok: false,
          code: "PUBLIC_LABEL_CONTAINS_PRIVATE_DATA",
        });
        assert.equal(checkPublicLabel(`${prefix} ${suffix}`, priv).ok, true);
      },
    ),
    RUNS,
  );
});

test("Property 14: out-of-range or non-finite coordinates are always rejected", () => {
  const badLatArb = fc.oneof(
    fc.double({
      min: 90.000001,
      max: 1e6,
      noNaN: true,
      noDefaultInfinity: true,
    }),
    fc.double({
      min: -1e6,
      max: -90.000001,
      noNaN: true,
      noDefaultInfinity: true,
    }),
    fc.constantFrom(
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ),
  );
  const badLonArb = fc.oneof(
    fc.double({
      min: 180.000001,
      max: 1e6,
      noNaN: true,
      noDefaultInfinity: true,
    }),
    fc.double({
      min: -1e6,
      max: -180.000001,
      noNaN: true,
      noDefaultInfinity: true,
    }),
    fc.constantFrom(
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ),
  );
  const rejects = (latitude: number, longitude: number, precision: number) => {
    assert.throws(
      () => approximateCoordinates({ latitude, longitude }, precision),
      (e: unknown) =>
        e instanceof InvalidLocationInputError &&
        e.code === "INVALID_COORDINATES",
    );
  };

  fc.assert(
    fc.property(
      badLatArb,
      badLonArb,
      latArb,
      lonArb,
      precisionArb,
      (badLat, badLon, lat, lon, p) => {
        rejects(badLat, lon, p);
        rejects(lat, badLon, p);
        rejects(badLat, badLon, p);
      },
    ),
    RUNS,
  );
});
