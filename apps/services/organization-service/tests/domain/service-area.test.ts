import assert from "node:assert/strict";
import { test } from "node:test";
import {
  isSelfIntersecting,
  validateServiceArea,
  validateServiceAreaCount,
} from "../../src/modules/organization/domain/service-area.ts";
import type {
  GeoPoint,
  ServiceAreaGeometry,
  ServiceAreaLimits,
} from "../../src/modules/organization/domain/service-area.ts";
import {
  InvalidTenantScopeError,
  createTenantScope,
} from "../../src/modules/organization/domain/tenant-scope.ts";

const LIMITS: ServiceAreaLimits = {
  maxRadiusMeters: 5000,
  maxVertices: 6,
  maxAreasPerOrganization: 3,
};
const p = (lng: number, lat: number): GeoPoint => ({ lat, lng });
const poly = (...v: GeoPoint[]): ServiceAreaGeometry => ({
  kind: "POLYGON",
  vertices: v,
});
const violation = (
  g: ServiceAreaGeometry,
  l: ServiceAreaLimits = LIMITS,
): string | undefined => {
  const r = validateServiceArea(g, l);
  return r.valid ? undefined : r.violation;
};
const center = { lat: 10, lng: 10 };

// ---- radius ----
test("radius: within bounds is valid, including exactly the maximum", () => {
  assert.equal(
    violation({ kind: "RADIUS", center, radiusMeters: 1 }),
    undefined,
  );
  assert.equal(
    violation({ kind: "RADIUS", center, radiusMeters: 5000 }),
    undefined,
  );
});

test("radius: above maximum, zero, negative, NaN and Infinity are rejected", () => {
  assert.equal(
    violation({ kind: "RADIUS", center, radiusMeters: 5000.01 }),
    "RADIUS_EXCEEDS_LIMIT",
  );
  for (const r of [0, -5, Number.NaN]) {
    assert.equal(
      violation({ kind: "RADIUS", center, radiusMeters: r }),
      "INVALID_RADIUS",
    );
  }
  assert.equal(
    violation({ kind: "RADIUS", center, radiusMeters: Infinity }),
    "INVALID_RADIUS",
  );
});

test("radius: invalid center is rejected", () => {
  for (const c of [
    { lat: 91, lng: 0 },
    { lat: 0, lng: 181 },
    { lat: Number.NaN, lng: 0 },
  ]) {
    assert.equal(
      violation({ kind: "RADIUS", center: c, radiusMeters: 10 }),
      "INVALID_CENTER",
    );
  }
});

// ---- polygon ----
const square = [p(0, 0), p(4, 0), p(4, 4), p(0, 4)];

test("polygon: simple square is valid, with or without a closing vertex", () => {
  assert.equal(violation(poly(...square)), undefined);
  assert.equal(violation(poly(...square, p(0, 0))), undefined);
});

test("polygon: bow-tie (crossing edges) is self-intersecting", () => {
  const bowTie = [p(0, 0), p(4, 4), p(4, 0), p(0, 4)];
  assert.equal(isSelfIntersecting(bowTie), true);
  // A perfectly symmetric bow-tie has signed area 0, so validation reports ZERO_AREA first.
  assert.equal(violation(poly(...bowTie)), "ZERO_AREA");
  // An asymmetric crossing shape has non-zero signed area and reports SELF_INTERSECTING.
  const skewed = [p(0, 0), p(6, 4), p(6, 0), p(0, 2)];
  assert.equal(isSelfIntersecting(skewed), true);
  assert.equal(violation(poly(...skewed)), "SELF_INTERSECTING");
});

test("polygon: non-adjacent edges that touch are rejected", () => {
  // The last vertex lies on edge 0-1 without being a repeated vertex.
  const touching = [p(0, 0), p(4, 0), p(4, 4), p(2, 4), p(2, 0)];
  assert.equal(violation(poly(...touching)), "SELF_INTERSECTING");
});

test("polygon: concave but simple shape is valid", () => {
  const concave = [p(0, 0), p(6, 0), p(6, 6), p(3, 2), p(0, 6)];
  assert.equal(isSelfIntersecting(concave), false);
  assert.equal(violation(poly(...concave)), undefined);
});

test("polygon: vertex count bounds", () => {
  assert.equal(violation(poly(p(0, 0), p(1, 1))), "TOO_FEW_VERTICES");
  assert.equal(violation(poly()), "TOO_FEW_VERTICES");
  const six = [p(0, 0), p(2, -1), p(4, 0), p(4, 3), p(2, 4), p(0, 3)];
  assert.equal(violation(poly(...six)), undefined);
  assert.equal(violation(poly(...six, p(-1, 1.5))), "TOO_MANY_VERTICES");
});

test("polygon: duplicate vertex, zero area and invalid vertex", () => {
  assert.equal(
    violation(poly(p(0, 0), p(4, 0), p(4, 4), p(0, 0 + 0), p(4, 4))),
    "DUPLICATE_VERTEX",
  );
  assert.equal(violation(poly(p(0, 0), p(1, 1), p(2, 2))), "ZERO_AREA");
  assert.equal(violation(poly(p(0, 0), p(4, 0), p(4, 95))), "INVALID_VERTEX");
  assert.equal(
    violation(poly(p(0, 0), p(4, 0), p(Number.NaN, 3))),
    "INVALID_VERTEX",
  );
});

test("unknown kind and invalid limits", () => {
  assert.equal(
    violation({ kind: "CIRCLE" } as unknown as ServiceAreaGeometry),
    "UNKNOWN_KIND",
  );
  assert.equal(
    violation(poly(...square), { ...LIMITS, maxVertices: 2 }),
    "INVALID_LIMITS",
  );
  assert.equal(
    violation(poly(...square), { ...LIMITS, maxRadiusMeters: 0 }),
    "INVALID_LIMITS",
  );
  assert.equal(
    violation(poly(...square), { ...LIMITS, maxAreasPerOrganization: 0 }),
    "INVALID_LIMITS",
  );
});

// ---- area count ----
test("area count: adding is allowed up to the limit and rejected beyond it", () => {
  assert.deepEqual(validateServiceAreaCount(0, LIMITS), { valid: true });
  assert.deepEqual(validateServiceAreaCount(2, LIMITS), { valid: true });
  assert.deepEqual(validateServiceAreaCount(3, LIMITS), {
    valid: false,
    violation: "AREA_COUNT_EXCEEDS_LIMIT",
  });
  assert.deepEqual(validateServiceAreaCount(-1, LIMITS), {
    valid: false,
    violation: "AREA_COUNT_EXCEEDS_LIMIT",
  });
  assert.deepEqual(validateServiceAreaCount(0, { ...LIMITS, maxVertices: 1 }), {
    valid: false,
    violation: "INVALID_LIMITS",
  });
});

// ---- tenant scope ----
test("tenant scope: created frozen with its fields; empty fields throw", () => {
  const s = createTenantScope({
    organizationId: "o1",
    callerUserId: "u1",
    callerRole: "NGO_ADMIN",
  });
  assert.equal(s.organizationId, "o1");
  assert.equal(s.callerUserId, "u1");
  assert.equal(s.callerRole, "NGO_ADMIN");
  assert.ok(Object.isFrozen(s));
  assert.throws(
    () =>
      createTenantScope({
        organizationId: " ",
        callerUserId: "u",
        callerRole: "NGO_ADMIN",
      }),
    InvalidTenantScopeError,
  );
  assert.throws(
    () =>
      createTenantScope({
        organizationId: "o",
        callerUserId: "",
        callerRole: "NGO_ADMIN",
      }),
    InvalidTenantScopeError,
  );
});
