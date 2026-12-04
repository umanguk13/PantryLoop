import assert from "node:assert/strict";
import { test } from "node:test";
import {
  approximateCoordinates,
  InvalidLocationInputError,
} from "../../src/modules/donation/domain/location-approximation.ts";
import { checkPublicLabel } from "../../src/modules/donation/domain/public-label-guard.ts";
import {
  createTenantScope,
  InvalidTenantScopeError,
} from "../../src/modules/donation/domain/tenant-scope.ts";

const AHMEDABAD = { latitude: 23.0225, longitude: 72.5714 };

test("approximation: deterministic and identical for points in the same cell", () => {
  const a = approximateCoordinates(AHMEDABAD, 1000);
  const b = approximateCoordinates(AHMEDABAD, 1000);
  assert.deepEqual(a, b);
  const near = approximateCoordinates(
    {
      latitude: AHMEDABAD.latitude + 0.00001,
      longitude: AHMEDABAD.longitude + 0.00001,
    },
    1000,
  );
  assert.deepEqual(a, near);
});

test("approximation: output is within half a cell of the input and not the exact point", () => {
  const out = approximateCoordinates(AHMEDABAD, 1000);
  const latStepDeg = 1000 / 111_320;
  assert.ok(
    Math.abs(out.latitude - AHMEDABAD.latitude) <= latStepDeg / 2 + 1e-12,
  );
  assert.notDeepEqual(out, AHMEDABAD);
});

test("approximation: points more than one cell apart differ", () => {
  const far = approximateCoordinates(
    { latitude: 23.1225, longitude: 72.6714 },
    1000,
  );
  assert.notDeepEqual(far, approximateCoordinates(AHMEDABAD, 1000));
});

test("approximation: rejects non-positive and non-finite precision without clamping", () => {
  for (const p of [
    0,
    -5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
  ]) {
    assert.throws(
      () => approximateCoordinates(AHMEDABAD, p),
      (e: unknown) =>
        e instanceof InvalidLocationInputError &&
        e.code === "INVALID_PRECISION",
    );
  }
});

test("approximation: rejects out-of-range coordinates", () => {
  assert.throws(
    () => approximateCoordinates({ latitude: 91, longitude: 0 }, 500),
    (e: unknown) =>
      e instanceof InvalidLocationInputError &&
      e.code === "INVALID_COORDINATES",
  );
  assert.throws(
    () => approximateCoordinates({ latitude: 0, longitude: Number.NaN }, 500),
    InvalidLocationInputError,
  );
});

test("label guard: rejects a label containing the normalized address line or postal code", () => {
  const priv = { addressLine: "12, MG Road", postalCode: "380 015" };
  assert.equal(checkPublicLabel("Bakery at 12 mg  road", priv).ok, false);
  assert.equal(
    checkPublicLabel("Near 380015?", { ...priv, postalCode: "380015" }).ok,
    false,
  );
  assert.equal(
    checkPublicLabel("Shop, 380-015 area", { ...priv, postalCode: "380015" })
      .ok,
    false,
  );
});

test("label guard: accepts a locality label and ignores empty private values", () => {
  const priv = { addressLine: "12 MG Road", postalCode: "380015" };
  assert.equal(checkPublicLabel("Navrangpura", priv).ok, true);
  assert.equal(
    checkPublicLabel("Navrangpura", { addressLine: "", postalCode: " " }).ok,
    true,
  );
});

test("label guard: rejection carries the stable code", () => {
  const r = checkPublicLabel("380015", {
    addressLine: "x",
    postalCode: "380015",
  });
  assert.deepEqual(r, {
    ok: false,
    code: "PUBLIC_LABEL_CONTAINS_PRIVATE_DATA",
  });
});

test("tenant scope: created from non-blank ids, frozen", () => {
  const scope = createTenantScope({
    organizationId: "org-1",
    userId: "user-1",
  });
  assert.equal(scope.organizationId, "org-1");
  assert.equal(Object.isFrozen(scope), true);
});

test("tenant scope: rejects blank ids", () => {
  assert.throws(
    () => createTenantScope({ organizationId: " ", userId: "u" }),
    InvalidTenantScopeError,
  );
  assert.throws(
    () => createTenantScope({ organizationId: "o", userId: "" }),
    InvalidTenantScopeError,
  );
});
