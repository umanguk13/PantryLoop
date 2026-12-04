import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import {
  ACTIVE_RESERVATION_STATUSES,
  FULFILLMENT_MODES,
  RESERVATION_ACTIONS,
  RESERVATION_STATUSES,
  isInvalidTransition,
  nextReservationStatus,
  type FulfillmentMode,
  type ReservationAction,
  type ReservationStatus,
} from "../../src/modules/reservation/domain/reservation-status.ts";

type Mode = FulfillmentMode | undefined;
const MODES: readonly Mode[] = [...FULFILLMENT_MODES, undefined];
const CURRENTS: readonly (ReservationStatus | null)[] = [
  null,
  ...RESERVATION_STATUSES,
];

/** Expected outcome per (current, action, mode); anything absent is illegal. Mirrors the Lifecycle table. */
function expected(
  current: ReservationStatus | null,
  action: ReservationAction,
  mode: Mode,
): ReservationStatus | null {
  switch (action) {
    case "create":
      return current === null ? "RESERVED" : null; // (none) -> RESERVED
    case "acceptDeliveryMode":
      return current === "RESERVED" && mode === "DELIVERY_PARTNER"
        ? "ACCEPTED"
        : null;
    case "donorApprove":
      return current === "RESERVED" && mode === "NGO_SELF_PICKUP"
        ? "ACCEPTED"
        : null;
    case "donorDeny":
      return current === "RESERVED" && mode === "NGO_SELF_PICKUP"
        ? "CANCELLED"
        : null;
    case "rejectByDonation":
      return current === "RESERVED" ? "REJECTED" : null;
    case "cancel":
      return current === "RESERVED" || current === "ACCEPTED"
        ? "CANCELLED"
        : null;
    case "expire":
      return current === "RESERVED" || current === "ACCEPTED"
        ? "EXPIRED"
        : null;
    case "recordNoShow":
      return current === "ACCEPTED" ? "NO_SHOW" : null;
  }
}

test("Lifecycle table: each declared row is legal (FR-030, FR-040, FR-041, FR-050, FR-060)", () => {
  const rows: Array<
    [ReservationStatus | null, ReservationAction, Mode, ReservationStatus]
  > = [
    [null, "create", undefined, "RESERVED"],
    ["RESERVED", "acceptDeliveryMode", "DELIVERY_PARTNER", "ACCEPTED"],
    ["RESERVED", "donorApprove", "NGO_SELF_PICKUP", "ACCEPTED"],
    ["RESERVED", "rejectByDonation", "NGO_SELF_PICKUP", "REJECTED"],
    ["RESERVED", "rejectByDonation", "DELIVERY_PARTNER", "REJECTED"],
    ["RESERVED", "cancel", "NGO_SELF_PICKUP", "CANCELLED"],
    ["RESERVED", "cancel", "DELIVERY_PARTNER", "CANCELLED"],
    ["RESERVED", "donorDeny", "NGO_SELF_PICKUP", "CANCELLED"],
    ["RESERVED", "expire", "NGO_SELF_PICKUP", "EXPIRED"],
    ["RESERVED", "expire", "DELIVERY_PARTNER", "EXPIRED"],
    ["ACCEPTED", "cancel", "NGO_SELF_PICKUP", "CANCELLED"],
    ["ACCEPTED", "cancel", "DELIVERY_PARTNER", "CANCELLED"],
    ["ACCEPTED", "expire", "NGO_SELF_PICKUP", "EXPIRED"],
    ["ACCEPTED", "expire", "DELIVERY_PARTNER", "EXPIRED"],
    ["ACCEPTED", "recordNoShow", "NGO_SELF_PICKUP", "NO_SHOW"],
    ["ACCEPTED", "recordNoShow", "DELIVERY_PARTNER", "NO_SHOW"],
  ];
  for (const [from, action, mode, to] of rows) {
    assert.equal(
      nextReservationStatus(from, action, mode),
      to,
      `${from} ${action} ${mode}`,
    );
  }
});

test("every (status, action, mode) triple matches the Lifecycle table; the rest are InvalidTransition (AC-018)", () => {
  let legal = 0;
  let illegal = 0;
  for (const current of CURRENTS) {
    for (const action of RESERVATION_ACTIONS) {
      for (const mode of MODES) {
        const want = expected(current, action, mode);
        const got = nextReservationStatus(current, action, mode);
        if (want === null) {
          illegal++;
          assert.ok(
            isInvalidTransition(got),
            `${current} ${action} ${mode} should be invalid`,
          );
          assert.equal(got.kind, "INVALID_TRANSITION");
          assert.equal(got.code, "INVALID_STATE_TRANSITION");
          assert.equal(got.current, current);
          assert.equal(got.action, action);
          assert.equal(got.fulfillmentMode, mode);
        } else {
          legal++;
          assert.equal(got, want, `${current} ${action} ${mode}`);
        }
      }
    }
  }
  assert.equal(
    CURRENTS.length * RESERVATION_ACTIONS.length * MODES.length,
    legal + illegal,
  );
  assert.ok(legal > 0 && illegal > 0);
});

test("Property 8: generated lifecycle triples follow the declared transition table", () => {
  fc.assert(
    fc.property(
      fc.constantFrom(...CURRENTS),
      fc.constantFrom(...RESERVATION_ACTIONS),
      fc.constantFrom(...MODES),
      (current, action, mode) => {
        const want = expected(current, action, mode);
        const got = nextReservationStatus(current, action, mode);
        if (want === null) {
          assert.ok(isInvalidTransition(got));
          assert.equal(got.current, current);
          assert.equal(got.action, action);
          assert.equal(got.fulfillmentMode, mode);
        } else {
          assert.equal(got, want);
        }
      },
    ),
    { numRuns: 200 },
  );
});

test("terminal statuses accept no action (FR-042)", () => {
  for (const current of [
    "REJECTED",
    "EXPIRED",
    "CANCELLED",
    "NO_SHOW",
  ] as const) {
    for (const action of RESERVATION_ACTIONS) {
      for (const mode of MODES) {
        assert.ok(
          isInvalidTransition(nextReservationStatus(current, action, mode)),
        );
      }
    }
  }
});

test("cancel from a non-active status returns INVALID_STATE_TRANSITION (FR-042)", () => {
  for (const current of [
    "REJECTED",
    "EXPIRED",
    "CANCELLED",
    "NO_SHOW",
  ] as const) {
    const result = nextReservationStatus(current, "cancel", "NGO_SELF_PICKUP");
    assert.ok(isInvalidTransition(result));
    assert.equal(result.code, "INVALID_STATE_TRANSITION");
    assert.equal(result.reason, "ILLEGAL_FROM_STATUS");
  }
});

test("accept and donor approval are mode-gated with distinct reasons (FR-030, FR-031)", () => {
  const wrongDelivery = nextReservationStatus(
    "RESERVED",
    "acceptDeliveryMode",
    "NGO_SELF_PICKUP",
  );
  assert.ok(isInvalidTransition(wrongDelivery));
  assert.equal(wrongDelivery.reason, "MODE_MISMATCH");

  const wrongSelf = nextReservationStatus(
    "RESERVED",
    "donorApprove",
    "DELIVERY_PARTNER",
  );
  assert.ok(isInvalidTransition(wrongSelf));
  assert.equal(wrongSelf.reason, "MODE_MISMATCH");

  const missing = nextReservationStatus("RESERVED", "donorApprove");
  assert.ok(isInvalidTransition(missing));
  assert.equal(missing.reason, "MODE_REQUIRED");

  const badStatus = nextReservationStatus(
    "ACCEPTED",
    "acceptDeliveryMode",
    "DELIVERY_PARTNER",
  );
  assert.ok(isInvalidTransition(badStatus));
  assert.equal(badStatus.reason, "ILLEGAL_FROM_STATUS");
});

test("create requires no current status", () => {
  const result = nextReservationStatus("RESERVED", "create");
  assert.ok(isInvalidTransition(result));
  assert.equal(result.reason, "CREATE_REQUIRES_NO_CURRENT_STATUS");
});

test("unknown runtime action fails closed without throwing", () => {
  const result = nextReservationStatus(
    "RESERVED",
    "bogus" as unknown as ReservationAction,
  );
  assert.ok(isInvalidTransition(result));
});

test("Active_Status_Set is exactly RESERVED and ACCEPTED", () => {
  assert.deepEqual([...ACTIVE_RESERVATION_STATUSES], ["RESERVED", "ACCEPTED"]);
});
