import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import {
  canonicalize,
  hashPayload,
} from "../../src/modules/reservation/domain/idempotency.ts";

const base = {
  donationId: "d-1",
  fulfillmentMode: "NGO_SELF_PICKUP",
  note: "café",
};

test("hash is a 64-char lowercase hex SHA-256", () => {
  assert.match(hashPayload(base), /^[0-9a-f]{64}$/);
});

test("equal payloads hash equal regardless of key order, undefined members and Unicode composition (FR-009)", () => {
  const reordered = {
    note: "café",
    fulfillmentMode: "NGO_SELF_PICKUP",
    donationId: "d-1",
  };
  const withUndefined = { ...base, extra: undefined };
  const decomposed = { ...base, note: "cafe\u0301" };
  const h = hashPayload(base);
  assert.equal(hashPayload(reordered), h);
  assert.equal(hashPayload(withUndefined), h);
  assert.equal(hashPayload(decomposed), h);
});

test("nested objects are normalized recursively", () => {
  assert.equal(
    hashPayload({ a: { x: 1, y: 2 } }),
    hashPayload({ a: { y: 2, x: 1 } }),
  );
});

test("Property 1: object key ordering does not change the idempotency digest", () => {
  fc.assert(
    fc.property(
      fc
        .array(fc.jsonValue(), { maxLength: 12 })
        .map((values) =>
          values.map((value, index) => [`k${index}`, value] as const),
        ),
      (entries) => {
        const payload = Object.fromEntries(entries);
        const reordered = Object.fromEntries([...entries].reverse());
        assert.equal(hashPayload(payload), hashPayload(reordered));
      },
    ),
    { numRuns: 200 },
  );
});

test("different payloads hash differently (FR-010)", () => {
  const h = hashPayload(base);
  assert.notEqual(hashPayload({ ...base, donationId: "d-2" }), h);
  assert.notEqual(
    hashPayload({ ...base, fulfillmentMode: "DELIVERY_PARTNER" }),
    h,
  );
  assert.notEqual(hashPayload({ ...base, note: null }), h);
  assert.notEqual(hashPayload({ ...base, note: "" }), h);
});

test("array order and value types matter", () => {
  assert.notEqual(hashPayload({ a: [1, 2] }), hashPayload({ a: [2, 1] }));
  assert.notEqual(hashPayload({ a: 1 }), hashPayload({ a: "1" }));
});

test("canonicalize sorts keys and drops undefined", () => {
  assert.equal(
    canonicalize({ b: 1, a: undefined, c: [undefined] }),
    '{"b":1,"c":[null]}',
  );
  assert.equal(canonicalize(undefined), "null");
});
