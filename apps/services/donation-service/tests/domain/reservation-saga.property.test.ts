// Task 2.10: property test for the reservation saga decision.
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import { HOLD_KINDS } from "../../src/modules/donation/domain/hold.ts";
import type { HoldKind } from "../../src/modules/donation/domain/hold.ts";
import { decideReservation } from "../../src/modules/donation/domain/reservation-saga.ts";
import type { SagaDonationState } from "../../src/modules/donation/domain/reservation-saga.ts";
import type {
  AvailabilityStatus,
  ListingStatus,
} from "../../src/modules/donation/domain/listing-status.ts";

const T0 = Date.UTC(2026, 0, 1);
const stateArb = fc.record({
  version: fc.integer({ min: 0, max: 5 }),
  listingStatus: fc.constantFrom<ListingStatus>(
    "DRAFT",
    "PUBLISHED",
    "PAUSED",
    "CANCELLED",
    "EXPIRED",
  ),
  availabilityStatus: fc.constantFrom<AvailabilityStatus>(
    "AVAILABLE",
    "RESERVED",
    "COMPLETED",
  ),
  activeHolds: fc.subarray<HoldKind>([...HOLD_KINDS]),
  deadlineOffsetMs: fc.integer({ min: -1000, max: 1000 }),
  currentQuantity: fc.oneof(
    fc.integer({ min: -2, max: 3 }),
    fc.constantFrom(0.5, Number.NaN),
  ),
  eventVersion: fc.integer({ min: 0, max: 5 }),
});

// Feature: pl-004-donation-management, Property 23: The reservation saga decision is exactly reservable-and-version-matched
// **Validates: Requirements FR-080**
test("Property 23: ACCEPTED if and only if reservable and version matches", () => {
  fc.assert(
    fc.property(stateArb, (s) => {
      const now = new Date(T0);
      const donation: SagaDonationState = {
        version: s.version,
        listingStatus: s.listingStatus,
        availabilityStatus: s.availabilityStatus,
        activeHolds: s.activeHolds,
        collectionDeadline: new Date(T0 + s.deadlineOffsetMs),
        currentQuantity: s.currentQuantity,
      };
      const event = {
        donationId: "d",
        reservationId: "r",
        validatedDonationVersion: s.eventVersion,
      };
      const reservable =
        s.listingStatus === "PUBLISHED" &&
        s.availabilityStatus === "AVAILABLE" &&
        s.activeHolds.length === 0 &&
        s.deadlineOffsetMs > 0 &&
        s.currentQuantity > 0;
      const versionMatches = s.version === s.eventVersion;

      const result = decideReservation(donation, event, now);
      if (reservable && versionMatches) {
        assert.deepEqual(result, { outcome: "ACCEPTED" });
      } else {
        assert.equal(result.outcome, "REJECTED");
        if (result.outcome === "REJECTED") {
          assert.ok(result.reasonCode.length > 0);
          if (reservable) assert.equal(result.reasonCode, "VERSION_MISMATCH");
          else assert.notEqual(result.reasonCode, "VERSION_MISMATCH");
        }
      }
    }),
    { numRuns: 500 },
  );
});
