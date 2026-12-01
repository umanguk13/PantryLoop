import assert from "node:assert/strict";
import { test } from "node:test";
import { decideReservation } from "../../src/modules/donation/domain/reservation-saga.ts";
import type { SagaDonationState } from "../../src/modules/donation/domain/reservation-saga.ts";

const now = new Date("2026-01-01T10:00:00Z");
const base: SagaDonationState = {
  version: 3,
  listingStatus: "PUBLISHED",
  availabilityStatus: "AVAILABLE",
  activeHolds: [],
  collectionDeadline: new Date("2026-01-01T12:00:00Z"),
  currentQuantity: 5,
};
const event = {
  donationId: "d1",
  reservationId: "r1",
  validatedDonationVersion: 3,
};

test("reservable and version matches is ACCEPTED", () => {
  assert.deepEqual(decideReservation(base, event, now), {
    outcome: "ACCEPTED",
  });
});

test("reservable but stale version is REJECTED VERSION_MISMATCH", () => {
  assert.deepEqual(decideReservation({ ...base, version: 4 }, event, now), {
    outcome: "REJECTED",
    reasonCode: "VERSION_MISMATCH",
  });
});

test("not reservable with matching version is REJECTED with the reservability reason", () => {
  assert.deepEqual(
    decideReservation(
      { ...base, activeHolds: ["ADMIN_MODERATION"] },
      event,
      now,
    ),
    {
      outcome: "REJECTED",
      reasonCode: "ACTIVE_HOLD",
    },
  );
  assert.deepEqual(
    decideReservation({ ...base, availabilityStatus: "RESERVED" }, event, now),
    {
      outcome: "REJECTED",
      reasonCode: "NOT_AVAILABLE",
    },
  );
});

test("not reservable and stale version is REJECTED (never ACCEPTED)", () => {
  const result = decideReservation(
    { ...base, version: 9, listingStatus: "PAUSED" },
    event,
    now,
  );
  assert.equal(result.outcome, "REJECTED");
});

test("deadline reached is REJECTED DEADLINE_PASSED", () => {
  assert.deepEqual(decideReservation(base, event, base.collectionDeadline), {
    outcome: "REJECTED",
    reasonCode: "DEADLINE_PASSED",
  });
});
