// Task 2.7: property tests for the edit-lock and Listing_Status transition rules.
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import { canEditContentFields } from "../../src/modules/donation/domain/edit-lock.ts";
import {
  isInvalidTransition,
  nextListingStatus,
} from "../../src/modules/donation/domain/listing-status.ts";
import type {
  AvailabilityStatus,
  ListingAction,
  ListingStatus,
} from "../../src/modules/donation/domain/listing-status.ts";

const listingArb = fc.constantFrom<ListingStatus>(
  "DRAFT",
  "PUBLISHED",
  "PAUSED",
  "CANCELLED",
  "EXPIRED",
);
const availabilityArb = fc.constantFrom<AvailabilityStatus>(
  "AVAILABLE",
  "RESERVED",
  "COMPLETED",
);
const actionArb = fc.constantFrom<ListingAction>(
  "PUBLISH",
  "PAUSE",
  "RESUME",
  "CANCEL",
  "EXPIRE",
);

// Feature: pl-004-donation-management, Property 5: Content fields are locked in every non-editable state
// **Validates: Requirements FR-013, FR-014**
test("Property 5: content fields are locked in every non-editable state", () => {
  fc.assert(
    fc.property(listingArb, availabilityArb, (listing, availability) => {
      const decision = canEditContentFields(listing, availability);
      const terminal =
        listing === "CANCELLED" ||
        listing === "EXPIRED" ||
        availability === "COMPLETED";
      if (terminal) {
        assert.deepEqual(decision, {
          allowed: false,
          code: "DONATION_NOT_EDITABLE",
        });
      } else if (availability === "RESERVED") {
        assert.deepEqual(decision, {
          allowed: false,
          code: "EDIT_LOCKED_BY_RESERVATION",
        });
      } else {
        assert.deepEqual(decision, { allowed: true });
      }
    }),
    { numRuns: 200 },
  );
});

// Feature: pl-004-donation-management, Property 20: Listing_Status transitions are exactly the declared set
// **Validates: Requirements FR-067**
const DECLARED: ReadonlyArray<
  readonly [ListingStatus, ListingAction, AvailabilityStatus, ListingStatus]
> = [
  ...(["AVAILABLE", "RESERVED", "COMPLETED"] as const).map(
    (a) => ["DRAFT", "PUBLISH", a, "PUBLISHED"] as const,
  ),
  ["PAUSED", "RESUME", "AVAILABLE", "PUBLISHED"],
  ...(["DRAFT", "PUBLISHED", "PAUSED"] as const).flatMap((from) =>
    (["AVAILABLE", "RESERVED"] as const).map(
      (a) => [from, "CANCEL", a, "CANCELLED"] as const,
    ),
  ),
  ["PUBLISHED", "PAUSE", "AVAILABLE", "PAUSED"],
  ["PUBLISHED", "EXPIRE", "AVAILABLE", "EXPIRED"],
  ["PAUSED", "EXPIRE", "AVAILABLE", "EXPIRED"],
];

test("Property 20: Listing_Status transitions are exactly the declared set", () => {
  fc.assert(
    fc.property(
      listingArb,
      actionArb,
      availabilityArb,
      (from, action, avail) => {
        const result = nextListingStatus(from, action, avail);
        const row = DECLARED.find(
          ([f, act, av]) => f === from && act === action && av === avail,
        );
        if (row !== undefined) {
          assert.equal(result, row[3]);
        } else {
          assert.ok(isInvalidTransition(result));
        }
      },
    ),
    { numRuns: 300 },
  );
});
