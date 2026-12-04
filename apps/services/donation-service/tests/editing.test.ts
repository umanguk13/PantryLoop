// PL-004 task 7.5: edit body-schema cases that the 7.2 tests do not cover. No database.
// Validates: AC-006, AC-010, FR-010, FR-012, FR-021, FR-023, FR-031.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ZodError } from "zod";
import { parseEditDonationBody } from "../src/modules/donation/presentation/schemas/donation.schema.ts";

test("AC-010, FR-023: edit quantities must be finite, positive and typed as numbers", () => {
  for (const quantity of [
    0,
    -3,
    Number.POSITIVE_INFINITY,
    Number.NaN,
    "5",
    null,
  ]) {
    assert.throws(
      () => parseEditDonationBody({ expectedVersion: 1, quantity }),
      ZodError,
      String(quantity),
    );
  }
  assert.throws(
    () => parseEditDonationBody({ expectedVersion: 1, unitCode: "  " }),
    ZodError,
  );
});

test("AC-006, FR-011: expectedVersion must be a positive integer", () => {
  for (const expectedVersion of [0, -1, 1.5, "1", null, Number.NaN]) {
    assert.throws(
      () => parseEditDonationBody({ expectedVersion }),
      ZodError,
      String(expectedVersion),
    );
  }
});

test("FR-021: an edited description keeps its Unicode content unchanged", () => {
  const description = "  ગુજરાતી दाल 🍲 ";
  const parsed = parseEditDonationBody({ expectedVersion: 2, description });
  assert.equal(parsed.fields.description, description);
});

test("FR-031: only editable content fields may be named as AI-accepted, and a client cannot set provenance or status", () => {
  for (const extra of [
    { aiSuggestedFieldCodes: ["fieldProvenance"] },
    { aiSuggestedFieldCodes: ["expectedVersion"] },
    { fieldProvenance: { foodName: "AI_SUGGESTED" } },
    { availabilityStatus: "AVAILABLE" },
    { originalQuantity: 99 },
    { originalUnitCode: "kg" },
    { currentQuantity: 5 },
  ]) {
    assert.throws(
      () => parseEditDonationBody({ expectedVersion: 1, ...extra }),
      ZodError,
      JSON.stringify(extra),
    );
  }
});

test("FR-010: a body with only expectedVersion parses to no changed fields", () => {
  const parsed = parseEditDonationBody({ expectedVersion: 4 });
  assert.equal(parsed.expectedVersion, 4);
  assert.deepEqual(parsed.fields, {});
});
