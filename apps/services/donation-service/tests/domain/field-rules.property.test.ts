/**
 * Property tests for field validators (task 2.8).
 *
 * Property 8: Quantity acceptance is exactly positive-finite-with-unit.
 * Property 10: Allergen declaration mode and code list are always consistent.
 * Property 11: Declared dates are always chronologically consistent.
 *
 * **Validates: Requirements FR-023, FR-027, FR-028, FR-030**
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import { validateAllergenDeclaration } from "../../src/modules/donation/domain/allergen-rules.ts";
import { validateDates } from "../../src/modules/donation/domain/date-rules.ts";
import { validateQuantity } from "../../src/modules/donation/domain/quantity-rules.ts";

const RUNS = { numRuns: 300 };

test("Property 8: quantity accepted iff finite, > 0 and unit non-blank", () => {
  const quantityArb = fc.oneof(
    fc.double({ noNaN: false }),
    fc.constantFrom(
      0,
      -0,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ),
    fc.double({ min: 1e-9, max: 1e9, noNaN: true }),
    fc.string(),
    fc.constant(undefined),
    fc.constant(null),
  );
  const unitArb = fc.oneof(
    fc.string(),
    fc.constantFrom("", " ", "\t\n"),
    fc.constantFrom("KG", "L", "PIECE"),
    fc.constant(undefined),
    fc.constant(null),
    fc.integer(),
  );
  fc.assert(
    fc.property(quantityArb, unitArb, (quantity, unitCode) => {
      const expected =
        typeof quantity === "number" &&
        Number.isFinite(quantity) &&
        quantity > 0 &&
        typeof unitCode === "string" &&
        unitCode.trim().length > 0;
      assert.equal(validateQuantity({ quantity, unitCode }).ok, expected);
    }),
    RUNS,
  );
});

test("Property 10: allergen write accepted iff mode and code list are consistent", () => {
  const modeArb = fc.oneof(
    fc.constantFrom("LISTED", "NONE_DECLARED", "UNKNOWN"),
    fc.string(),
    fc.constant(undefined),
  );
  const codesArb = fc.oneof(
    fc.uniqueArray(fc.constantFrom("MILK", "NUTS", "GLUTEN", "SOY", "EGG"), {
      maxLength: 5,
    }),
    fc.array(fc.constantFrom("MILK", "NUTS", " ", ""), { maxLength: 4 }),
  );
  fc.assert(
    fc.property(modeArb, codesArb, (mode, codes) => {
      const distinctNonBlank =
        codes.length > 0 &&
        codes.every((c) => c.trim().length > 0) &&
        new Set(codes).size === codes.length;
      const expected =
        (mode === "LISTED" && distinctNonBlank) ||
        ((mode === "NONE_DECLARED" || mode === "UNKNOWN") &&
          codes.length === 0);
      assert.equal(validateAllergenDeclaration({ mode, codes }).ok, expected);
    }),
    RUNS,
  );
});

test("Property 11: dates accepted iff chronologically consistent, violations name the field", () => {
  const NOW = 1_000_000;
  const tsArb = fc.option(fc.integer({ min: NOW - 1000, max: NOW + 1000 }), {
    nil: undefined,
  });
  fc.assert(
    fc.property(tsArb, tsArb, tsArb, tsArb, (p, u, s, d) => {
      // Absent values omit the key, because exactOptionalPropertyTypes forbids an explicit undefined.
      const result = validateDates({
        ...(p === undefined ? {} : { preparedAt: new Date(p) }),
        ...(u === undefined ? {} : { useByAt: new Date(u) }),
        ...(s === undefined ? {} : { collectionWindowStartAt: new Date(s) }),
        ...(d === undefined ? {} : { collectionDeadlineAt: new Date(d) }),
        now: new Date(NOW),
      });

      const expectedFields = new Set<string>();
      if (p !== undefined && p > NOW) expectedFields.add("preparedAt");
      if (p !== undefined && u !== undefined && u < p)
        expectedFields.add("useByAt");
      if (u !== undefined && d !== undefined && d > u)
        expectedFields.add("collectionDeadlineAt");
      if (s !== undefined && d !== undefined && s > d)
        expectedFields.add("collectionWindowStartAt");

      assert.equal(result.ok, expectedFields.size === 0);
      if (!result.ok) {
        assert.deepEqual(
          new Set(result.issues.map((i) => i.field)),
          expectedFields,
        );
      }
    }),
    RUNS,
  );
});
