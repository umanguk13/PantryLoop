import assert from "node:assert/strict";
import { test } from "node:test";
import { Decimal } from "../../src/modules/fulfillment/infrastructure/prisma/generated/internal/prismaNamespace.ts";
import {
  checkQuantityBound,
  requiresReconciliationReason,
} from "../../src/modules/fulfillment/domain/quantity-ledger.ts";
import { hashPayload } from "../../src/modules/fulfillment/domain/idempotency.ts";

test("decimal quantity bounds preserve thousandths without binary floating-point comparisons", () => {
  const bound = new Decimal("999999999.999");
  for (const value of ["0.001", "0.3", "999999999.999"])
    assert.equal(checkQuantityBound(new Decimal(value), bound), "OK");
  for (const value of ["0", "-0.001", "1000000000", "NaN", "Infinity"])
    assert.equal(
      checkQuantityBound(new Decimal(value), bound),
      "QUANTITY_OUT_OF_RANGE",
    );
  assert.equal(
    checkQuantityBound(new Decimal(1), new Decimal("NaN")),
    "QUANTITY_OUT_OF_RANGE",
  );
  assert.equal(
    requiresReconciliationReason(new Decimal("0.300"), new Decimal("0.3")),
    false,
  );
  assert.equal(
    requiresReconciliationReason(new Decimal("0.299"), new Decimal("0.3")),
    true,
  );
});

test("idempotency normalizes nested ordering, absent fields and Unicode without discarding differences", () => {
  assert.equal(
    hashPayload({
      reason: "caf\u00e9",
      nested: { a: 1, b: undefined },
      items: [undefined, 2],
    }),
    hashPayload({ items: [null, 2], nested: { a: 1 }, reason: "cafe\u0301" }),
  );
  assert.notEqual(
    hashPayload({ quantity: "1.001" }),
    hashPayload({ quantity: "1.002" }),
  );
  assert.notEqual(
    hashPayload({ step: "receipt", quantity: 1 }),
    hashPayload({ step: "handover", quantity: 1 }),
  );
  assert.notEqual(
    hashPayload(JSON.parse('{"__proto__":{"quantity":1}}')),
    hashPayload({}),
  );
});
