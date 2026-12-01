import assert from "node:assert/strict";
import { test } from "node:test";
import { canEditContentFields } from "../../src/modules/donation/domain/edit-lock.ts";
import type {
  AvailabilityStatus,
  ListingStatus,
} from "../../src/modules/donation/domain/edit-lock.ts";
import { checkPublicationCompleteness } from "../../src/modules/donation/domain/publication-completeness.ts";
import type { DonationDraftView } from "../../src/modules/donation/domain/publication-completeness.ts";

const listing: ListingStatus[] = [
  "DRAFT",
  "PUBLISHED",
  "PAUSED",
  "CANCELLED",
  "EXPIRED",
];
const availability: AvailabilityStatus[] = [
  "AVAILABLE",
  "RESERVED",
  "COMPLETED",
];

test("canEditContentFields covers every state pair", () => {
  for (const l of listing) {
    for (const a of availability) {
      const r = canEditContentFields(l, a);
      if (l === "CANCELLED" || l === "EXPIRED" || a === "COMPLETED") {
        assert.deepEqual(r, { allowed: false, code: "DONATION_NOT_EDITABLE" });
      } else if (a === "RESERVED") {
        assert.deepEqual(r, {
          allowed: false,
          code: "EDIT_LOCKED_BY_RESERVATION",
        });
      } else {
        assert.deepEqual(r, { allowed: true });
      }
    }
  }
});

const now = new Date("2026-01-01T10:00:00Z");
const catalog: ReadonlySet<string> = new Set(["COOKED_MEALS"]);
const full: DonationDraftView = {
  foodName: "Dal",
  category: "COOKED_MEALS",
  quantity: 5,
  unit: "kg",
  hasPickupLocation: true,
  collectionDeadline: new Date("2026-01-01T12:00:00Z"),
  donorConfirmed: true,
};

test("complete donation passes", () => {
  assert.deepEqual(checkPublicationCompleteness(full, catalog, now), {
    complete: true,
  });
});

test("each single missing or invalid field is named", () => {
  const cases: [Partial<DonationDraftView>, string][] = [
    [{ foodName: " " }, "FOOD_NAME"],
    [{ category: "OTHER" }, "CATEGORY"],
    [{ quantity: 0 }, "QUANTITY"],
    [{ quantity: Number.NaN }, "QUANTITY"],
    [{ unit: null }, "UNIT"],
    [{ hasPickupLocation: false }, "PICKUP_LOCATION"],
    [{ collectionDeadline: now }, "COLLECTION_DEADLINE"],
    [{ collectionDeadline: null }, "COLLECTION_DEADLINE"],
    [{ donorConfirmed: false }, "DONOR_CONFIRMATION"],
  ];
  for (const [patch, code] of cases) {
    assert.deepEqual(
      checkPublicationCompleteness({ ...full, ...patch }, catalog, now),
      {
        complete: false,
        missingFieldCodes: [code],
      },
    );
  }
});

test("unconfigured catalog makes the category missing", () => {
  assert.deepEqual(checkPublicationCompleteness(full, undefined, now), {
    complete: false,
    missingFieldCodes: ["CATEGORY"],
  });
});
