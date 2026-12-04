import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateReservable } from "../src/modules/donation/domain/hold.ts";
import type { ReservableInput } from "../src/modules/donation/domain/hold.ts";
import {
  isInvalidTransition,
  nextListingStatus,
} from "../src/modules/donation/domain/listing-status.ts";

test("legal transitions follow the FR-067 table", () => {
  assert.equal(nextListingStatus("DRAFT", "PUBLISH", "AVAILABLE"), "PUBLISHED");
  assert.equal(nextListingStatus("DRAFT", "CANCEL", "AVAILABLE"), "CANCELLED");
  assert.equal(nextListingStatus("PUBLISHED", "PAUSE", "AVAILABLE"), "PAUSED");
  assert.equal(nextListingStatus("PAUSED", "RESUME", "AVAILABLE"), "PUBLISHED");
  assert.equal(
    nextListingStatus("PUBLISHED", "CANCEL", "RESERVED"),
    "CANCELLED",
  );
  assert.equal(nextListingStatus("PAUSED", "CANCEL", "AVAILABLE"), "CANCELLED");
  assert.equal(
    nextListingStatus("PUBLISHED", "EXPIRE", "AVAILABLE"),
    "EXPIRED",
  );
  assert.equal(nextListingStatus("PAUSED", "EXPIRE", "AVAILABLE"), "EXPIRED");
});

test("illegal transitions return a typed InvalidTransition without throwing", () => {
  const r = nextListingStatus("CANCELLED", "PUBLISH", "AVAILABLE");
  assert.ok(isInvalidTransition(r));
  assert.deepEqual(r, {
    kind: "InvalidTransition",
    from: "CANCELLED",
    to: "PUBLISHED",
  });
  assert.ok(
    isInvalidTransition(nextListingStatus("EXPIRED", "RESUME", "AVAILABLE")),
  );
  assert.ok(
    isInvalidTransition(nextListingStatus("DRAFT", "PAUSE", "AVAILABLE")),
  );
  assert.ok(
    isInvalidTransition(nextListingStatus("PUBLISHED", "PAUSE", "RESERVED")),
  );
  assert.ok(
    isInvalidTransition(nextListingStatus("PAUSED", "EXPIRE", "RESERVED")),
  );
  assert.ok(
    isInvalidTransition(nextListingStatus("PUBLISHED", "CANCEL", "COMPLETED")),
  );
});

const now = new Date("2026-01-01T10:00:00Z");
const ok: ReservableInput = {
  listingStatus: "PUBLISHED",
  availabilityStatus: "AVAILABLE",
  activeHolds: [],
  collectionDeadline: new Date("2026-01-01T12:00:00Z"),
  now,
  currentQuantity: 5,
};

test("evaluateReservable accepts a clean published available donation", () => {
  assert.deepEqual(evaluateReservable(ok), { reservable: true, reasons: [] });
});

test("evaluateReservable returns every failing reason", () => {
  const r = evaluateReservable({
    ...ok,
    listingStatus: "PAUSED",
    availabilityStatus: "RESERVED",
    activeHolds: ["FOOD_SAFETY_CONCERN"],
    collectionDeadline: now,
    currentQuantity: 0,
  });
  assert.equal(r.reservable, false);
  assert.deepEqual(r.reasons, [
    "LISTING_NOT_PUBLISHED",
    "NOT_AVAILABLE",
    "ACTIVE_HOLD",
    "DEADLINE_PASSED",
    "QUANTITY_NOT_POSITIVE",
  ]);
});
