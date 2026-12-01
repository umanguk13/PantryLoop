import assert from "node:assert/strict";
import { test } from "node:test";
import { validateAllergenDeclaration } from "../../src/modules/donation/domain/allergen-rules.ts";
import { validateDates } from "../../src/modules/donation/domain/date-rules.ts";
import {
  changeCurrentQuantity,
  declareOriginalQuantity,
  validateQuantity,
} from "../../src/modules/donation/domain/quantity-rules.ts";

test("quantity: accepts positive finite with unit", () => {
  assert.equal(validateQuantity({ quantity: 2.5, unitCode: "KG" }).ok, true);
});

test("quantity: rejects zero, negative, non-finite, missing, blank unit", () => {
  for (const quantity of [
    0,
    -1,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    "3",
    undefined,
  ]) {
    assert.equal(validateQuantity({ quantity, unitCode: "KG" }).ok, false);
  }
  for (const unitCode of ["", "  ", undefined, null]) {
    assert.equal(validateQuantity({ quantity: 1, unitCode }).ok, false);
  }
});

test("quantity: original is set once and never changed", () => {
  const first = declareOriginalQuantity(
    { original: null, current: null },
    { quantity: 10, unitCode: "KG" },
  );
  assert.equal(first.historyEntry?.kind, "ORIGINAL_DECLARED");
  const again = declareOriginalQuantity(first.state, {
    quantity: 99,
    unitCode: "L",
  });
  assert.equal(again.historyEntry, null);
  assert.deepEqual(again.state.original, { quantity: 10, unitCode: "KG" });

  const edited = changeCurrentQuantity(first.state, {
    quantity: 4,
    unitCode: "KG",
  });
  assert.equal(edited.historyEntry?.kind, "CHANGED");
  assert.deepEqual(edited.state.original, { quantity: 10, unitCode: "KG" });
  assert.deepEqual(edited.historyEntry?.previous, {
    quantity: 10,
    unitCode: "KG",
  });
  assert.equal(
    changeCurrentQuantity(edited.state, { quantity: 4, unitCode: "KG" })
      .historyEntry,
    null,
  );
});

test("dates: ordering rules", () => {
  const now = new Date("2026-01-10T12:00:00Z");
  const d = (s: string) => new Date(s);
  assert.equal(
    validateDates({
      now,
      preparedAt: d("2026-01-10T08:00:00Z"),
      useByAt: d("2026-01-11T08:00:00Z"),
      collectionWindowStartAt: d("2026-01-10T13:00:00Z"),
      collectionDeadlineAt: d("2026-01-10T18:00:00Z"),
    }).ok,
    true,
  );
  const bad = validateDates({
    now,
    preparedAt: d("2026-01-11T00:00:00Z"),
    useByAt: d("2026-01-09T00:00:00Z"),
    collectionWindowStartAt: d("2026-01-12T00:00:00Z"),
    collectionDeadlineAt: d("2026-01-10T18:00:00Z"),
  });
  assert.equal(bad.ok, false);
  if (!bad.ok) {
    assert.deepEqual(bad.issues.map((i) => i.code).sort(), [
      "AFTER_USE_BY",
      "BEFORE_PREPARATION",
      "IN_FUTURE",
      "WINDOW_INVERTED",
    ]);
  }
  const afterUseBy = validateDates({
    now,
    useByAt: d("2026-01-10T10:00:00Z"),
    collectionDeadlineAt: d("2026-01-10T11:00:00Z"),
  });
  assert.equal(afterUseBy.ok, false);
  assert.equal(
    validateDates({
      now,
      preparedAt: now,
      collectionWindowStartAt: now,
      collectionDeadlineAt: now,
    }).ok,
    true,
  );
  assert.equal(validateDates({ now, preparedAt: new Date("x") }).ok, false);
});

test("allergen: mode and code list consistency", () => {
  assert.equal(
    validateAllergenDeclaration({ mode: "LISTED", codes: ["NUTS"] }).ok,
    true,
  );
  assert.equal(
    validateAllergenDeclaration({ mode: "NONE_DECLARED", codes: [] }).ok,
    true,
  );
  assert.equal(
    validateAllergenDeclaration({ mode: "UNKNOWN", codes: [] }).ok,
    true,
  );
  assert.equal(
    validateAllergenDeclaration({ mode: "LISTED", codes: [] }).ok,
    false,
  );
  assert.equal(
    validateAllergenDeclaration({ mode: "LISTED", codes: ["A", "A"] }).ok,
    false,
  );
  assert.equal(
    validateAllergenDeclaration({ mode: "NONE_DECLARED", codes: ["A"] }).ok,
    false,
  );
  assert.equal(
    validateAllergenDeclaration({ mode: "UNKNOWN", codes: ["A"] }).ok,
    false,
  );
  assert.equal(
    validateAllergenDeclaration({ mode: "MAYBE", codes: [] }).ok,
    false,
  );
});
