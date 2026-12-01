// Task 2.6: exhaustive domain matrices that extend the basic tests of tasks 2.1 to 2.5.
import assert from "node:assert/strict";
import { test } from "node:test";
import { validateAllergenDeclaration } from "../../src/modules/donation/domain/allergen-rules.ts";
import { validateDates } from "../../src/modules/donation/domain/date-rules.ts";
import { evaluateReservable } from "../../src/modules/donation/domain/hold.ts";
import type {
  HoldKind,
  ReservableInput,
} from "../../src/modules/donation/domain/hold.ts";
import {
  isInvalidTransition,
  nextListingStatus,
} from "../../src/modules/donation/domain/listing-status.ts";
import type {
  AvailabilityStatus,
  ListingAction,
  ListingStatus,
} from "../../src/modules/donation/domain/listing-status.ts";
import {
  approximateCoordinates,
  InvalidLocationInputError,
} from "../../src/modules/donation/domain/location-approximation.ts";
import {
  MISSING_FIELD_CODES,
  checkPublicationCompleteness,
} from "../../src/modules/donation/domain/publication-completeness.ts";
import type { DonationDraftView } from "../../src/modules/donation/domain/publication-completeness.ts";
import { checkPublicLabel } from "../../src/modules/donation/domain/public-label-guard.ts";
import { decideReservation } from "../../src/modules/donation/domain/reservation-saga.ts";
import type { SagaDonationState } from "../../src/modules/donation/domain/reservation-saga.ts";
import { validateQuantity } from "../../src/modules/donation/domain/quantity-rules.ts";

const LISTING: ListingStatus[] = [
  "DRAFT",
  "PUBLISHED",
  "PAUSED",
  "CANCELLED",
  "EXPIRED",
];
const ACTIONS: ListingAction[] = [
  "PUBLISH",
  "PAUSE",
  "RESUME",
  "CANCEL",
  "EXPIRE",
];
const AVAIL: AvailabilityStatus[] = ["AVAILABLE", "RESERVED", "COMPLETED"];

// ---- FR-067: every (status, action, availability) combination ----------------------------
// Legal rows of the table, with the availability values each row permits.
const TABLE: ReadonlyArray<{
  from: ListingStatus;
  action: ListingAction;
  to: ListingStatus;
  availability: AvailabilityStatus[];
}> = [
  { from: "DRAFT", action: "PUBLISH", to: "PUBLISHED", availability: AVAIL },
  {
    from: "DRAFT",
    action: "CANCEL",
    to: "CANCELLED",
    availability: ["AVAILABLE", "RESERVED"],
  },
  {
    from: "PUBLISHED",
    action: "PAUSE",
    to: "PAUSED",
    availability: ["AVAILABLE"],
  },
  // Resume needs AVAILABLE: COMPLETED is terminal (FR-082) and a RESERVED donation is not re-published.
  {
    from: "PAUSED",
    action: "RESUME",
    to: "PUBLISHED",
    availability: ["AVAILABLE"],
  },
  {
    from: "PUBLISHED",
    action: "CANCEL",
    to: "CANCELLED",
    availability: ["AVAILABLE", "RESERVED"],
  },
  {
    from: "PAUSED",
    action: "CANCEL",
    to: "CANCELLED",
    availability: ["AVAILABLE", "RESERVED"],
  },
  {
    from: "PUBLISHED",
    action: "EXPIRE",
    to: "EXPIRED",
    availability: ["AVAILABLE"],
  },
  {
    from: "PAUSED",
    action: "EXPIRE",
    to: "EXPIRED",
    availability: ["AVAILABLE"],
  },
];

test("listing status: all 75 (status, action, availability) combinations match the FR-067 table", () => {
  let legal = 0;
  for (const from of LISTING) {
    for (const action of ACTIONS) {
      for (const availability of AVAIL) {
        const row = TABLE.find((r) => r.from === from && r.action === action);
        const result = nextListingStatus(from, action, availability);
        if (row !== undefined && row.availability.includes(availability)) {
          assert.equal(result, row.to, `${from} ${action} ${availability}`);
          legal += 1;
        } else {
          assert.ok(
            isInvalidTransition(result),
            `${from} ${action} ${availability} must be invalid`,
          );
        }
      }
    }
  }
  assert.equal(legal, 3 + 2 + 1 + 1 + 2 + 2 + 1 + 1);
});

test("listing status: CANCELLED and EXPIRED are terminal for every action", () => {
  for (const from of ["CANCELLED", "EXPIRED"] as const) {
    for (const action of ACTIONS) {
      for (const availability of AVAIL) {
        assert.ok(
          isInvalidTransition(nextListingStatus(from, action, availability)),
        );
      }
    }
  }
});

test("listing status: an invalid transition reports the attempted target", () => {
  assert.deepEqual(nextListingStatus("PUBLISHED", "RESUME", "AVAILABLE"), {
    kind: "InvalidTransition",
    from: "PUBLISHED",
    to: "PUBLISHED",
  });
  assert.deepEqual(nextListingStatus("DRAFT", "EXPIRE", "AVAILABLE"), {
    kind: "InvalidTransition",
    from: "DRAFT",
    to: "EXPIRED",
  });
});

// ---- evaluateReservable: Hold x deadline x quantity combinations -------------------------
const now = new Date("2026-01-01T10:00:00Z");
const clean: ReservableInput = {
  listingStatus: "PUBLISHED",
  availabilityStatus: "AVAILABLE",
  activeHolds: [],
  collectionDeadline: new Date("2026-01-01T12:00:00Z"),
  now,
  currentQuantity: 5,
};
const HOLD_SETS: HoldKind[][] = [
  [],
  ["ORGANIZATION_SUSPENDED"],
  ["FOOD_SAFETY_CONCERN"],
  ["ADMIN_MODERATION"],
  ["ORGANIZATION_SUSPENDED", "FOOD_SAFETY_CONCERN", "ADMIN_MODERATION"],
];
const DEADLINES: ReadonlyArray<[string, Date, boolean]> = [
  ["one millisecond before now", new Date(now.getTime() - 1), false],
  ["equal to now", new Date(now.getTime()), false],
  ["one millisecond after now", new Date(now.getTime() + 1), true],
];
const QUANTITIES: ReadonlyArray<[number, boolean]> = [
  [-1, false],
  [0, false],
  [Number.MIN_VALUE, true],
  [5, true],
  [Number.NaN, false],
];

test("evaluateReservable: every Hold set x deadline x quantity combination", () => {
  for (const holds of HOLD_SETS) {
    for (const [label, deadline, deadlineOk] of DEADLINES) {
      for (const [quantity, quantityOk] of QUANTITIES) {
        const r = evaluateReservable({
          ...clean,
          activeHolds: holds,
          collectionDeadline: deadline,
          currentQuantity: quantity,
        });
        const expected: string[] = [];
        if (holds.length > 0) expected.push("ACTIVE_HOLD");
        if (!deadlineOk) expected.push("DEADLINE_PASSED");
        if (!quantityOk) expected.push("QUANTITY_NOT_POSITIVE");
        const context = `holds=${holds.join("+")} deadline ${label} quantity=${quantity}`;
        assert.deepEqual(r.reasons, expected, context);
        assert.equal(r.reservable, expected.length === 0, context);
      }
    }
  }
});

test("evaluateReservable: every listing x availability pair", () => {
  for (const listingStatus of LISTING) {
    for (const availabilityStatus of AVAIL) {
      const r = evaluateReservable({
        ...clean,
        listingStatus,
        availabilityStatus,
      });
      const expected: string[] = [];
      if (listingStatus !== "PUBLISHED") expected.push("LISTING_NOT_PUBLISHED");
      if (availabilityStatus !== "AVAILABLE") expected.push("NOT_AVAILABLE");
      assert.deepEqual(
        r.reasons,
        expected,
        `${listingStatus} ${availabilityStatus}`,
      );
    }
  }
});

test("evaluateReservable: a Hold does not require a particular listing status and never mutates input", () => {
  const holds: HoldKind[] = ["ADMIN_MODERATION"];
  const input = { ...clean, activeHolds: holds };
  evaluateReservable(input);
  assert.deepEqual(holds, ["ADMIN_MODERATION"]);
  assert.equal(input.listingStatus, "PUBLISHED");
});

// ---- publication completeness: every single case and the all-missing case ---------------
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

test("completeness: every missing, blank, null, undefined and invalid variant of each field", () => {
  // Loosely typed so that explicit `undefined` values (absent fields at runtime) can be exercised.
  const cases: Array<[Record<string, unknown>, string]> = [
    [{ foodName: undefined }, "FOOD_NAME"],
    [{ foodName: null }, "FOOD_NAME"],
    [{ foodName: "" }, "FOOD_NAME"],
    [{ category: undefined }, "CATEGORY"],
    [{ category: null }, "CATEGORY"],
    [{ category: "" }, "CATEGORY"],
    [{ category: "cooked_meals" }, "CATEGORY"],
    [{ quantity: undefined }, "QUANTITY"],
    [{ quantity: null }, "QUANTITY"],
    [{ quantity: -3 }, "QUANTITY"],
    [{ quantity: Number.POSITIVE_INFINITY }, "QUANTITY"],
    [{ unit: undefined }, "UNIT"],
    [{ unit: "" }, "UNIT"],
    [{ unit: "  " }, "UNIT"],
    [{ collectionDeadline: undefined }, "COLLECTION_DEADLINE"],
    [{ collectionDeadline: new Date("invalid") }, "COLLECTION_DEADLINE"],
    [
      { collectionDeadline: new Date(now.getTime() - 1) },
      "COLLECTION_DEADLINE",
    ],
  ];
  for (const [patch, code] of cases) {
    assert.deepEqual(
      checkPublicationCompleteness(
        { ...full, ...patch } as unknown as DonationDraftView,
        catalog,
        now,
      ),
      { complete: false, missingFieldCodes: [code] },
      JSON.stringify(patch),
    );
  }
});

test("completeness: deadline one millisecond after now is accepted, smallest positive quantity too", () => {
  assert.deepEqual(
    checkPublicationCompleteness(
      {
        ...full,
        collectionDeadline: new Date(now.getTime() + 1),
        quantity: Number.MIN_VALUE,
      },
      catalog,
      now,
    ),
    { complete: true },
  );
});

test("completeness: an empty draft reports all seven codes in the fixed order", () => {
  const result = checkPublicationCompleteness(
    { hasPickupLocation: false, donorConfirmed: false },
    catalog,
    now,
  );
  assert.deepEqual(result, {
    complete: false,
    missingFieldCodes: [...MISSING_FIELD_CODES],
  });
});

test("completeness: the result never contains field values", () => {
  const r = checkPublicationCompleteness(
    { ...full, foodName: "SECRET-NAME", quantity: -1 },
    catalog,
    now,
  );
  assert.equal(JSON.stringify(r).includes("SECRET-NAME"), false);
});

// ---- quantity / date / allergen boundaries ----------------------------------------------
test("quantity boundaries: smallest positive and largest finite pass, edges fail", () => {
  for (const quantity of [Number.MIN_VALUE, 0.0001, Number.MAX_VALUE]) {
    assert.equal(
      validateQuantity({ quantity, unitCode: "KG" }).ok,
      true,
      String(quantity),
    );
  }
  assert.equal(validateQuantity({ quantity: -0, unitCode: "KG" }).ok, false);
  assert.deepEqual(
    validateQuantity({ quantity: Number.NEGATIVE_INFINITY, unitCode: "KG" }),
    {
      ok: false,
      issues: [{ field: "quantity", code: "NOT_FINITE" }],
    },
  );
  assert.deepEqual(validateQuantity({ quantity: 0, unitCode: "KG" }), {
    ok: false,
    issues: [{ field: "quantity", code: "NOT_POSITIVE" }],
  });
  assert.deepEqual(validateQuantity({ quantity: null, unitCode: "KG" }), {
    ok: false,
    issues: [{ field: "quantity", code: "REQUIRED" }],
  });
});

test("quantity: both fields invalid reports both issues, valid result echoes the values", () => {
  assert.deepEqual(validateQuantity({ quantity: "1", unitCode: " " }), {
    ok: false,
    issues: [
      { field: "quantity", code: "REQUIRED" },
      { field: "unitCode", code: "REQUIRED" },
    ],
  });
  assert.deepEqual(validateQuantity({ quantity: 2, unitCode: "KG" }), {
    ok: true,
    quantity: 2,
    unitCode: "KG",
  });
});

test("dates: equality boundaries are accepted, one millisecond beyond is rejected", () => {
  const t = new Date("2026-01-10T12:00:00Z");
  const plus = (ms: number) => new Date(t.getTime() + ms);
  // prepared == now, useBy == prepared, deadline == useBy, start == deadline
  assert.equal(
    validateDates({
      now: t,
      preparedAt: t,
      useByAt: t,
      collectionWindowStartAt: t,
      collectionDeadlineAt: t,
    }).ok,
    true,
  );
  assert.deepEqual(validateDates({ now: t, preparedAt: plus(1) }), {
    ok: false,
    issues: [{ field: "preparedAt", code: "IN_FUTURE" }],
  });
  assert.deepEqual(
    validateDates({ now: t, preparedAt: t, useByAt: plus(-1) }),
    {
      ok: false,
      issues: [{ field: "useByAt", code: "BEFORE_PREPARATION" }],
    },
  );
  assert.deepEqual(
    validateDates({ now: t, useByAt: t, collectionDeadlineAt: plus(1) }),
    {
      ok: false,
      issues: [{ field: "collectionDeadlineAt", code: "AFTER_USE_BY" }],
    },
  );
  assert.deepEqual(
    validateDates({
      now: t,
      collectionWindowStartAt: plus(1),
      collectionDeadlineAt: t,
    }),
    {
      ok: false,
      issues: [{ field: "collectionWindowStartAt", code: "WINDOW_INVERTED" }],
    },
  );
});

test("dates: absent and null values are skipped, an invalid Date is reported once per field", () => {
  const t = new Date("2026-01-10T12:00:00Z");
  assert.deepEqual(validateDates({ now: t }), { ok: true });
  assert.deepEqual(validateDates({ now: t, preparedAt: null, useByAt: null }), {
    ok: true,
  });
  assert.deepEqual(
    validateDates({
      now: t,
      useByAt: new Date("x"),
      collectionDeadlineAt: new Date("y"),
    }),
    {
      ok: false,
      issues: [
        { field: "useByAt", code: "INVALID_DATE" },
        { field: "collectionDeadlineAt", code: "INVALID_DATE" },
      ],
    },
  );
});

test("allergen: precise issue codes for each invalid declaration", () => {
  const issue = (r: ReturnType<typeof validateAllergenDeclaration>) =>
    r.ok ? null : r.issues;
  assert.deepEqual(
    issue(validateAllergenDeclaration({ mode: "LISTED", codes: [] })),
    [{ field: "allergenCodes", code: "EMPTY_LIST" }],
  );
  assert.deepEqual(
    issue(validateAllergenDeclaration({ mode: "LISTED", codes: ["A", "A"] })),
    [{ field: "allergenCodes", code: "DUPLICATE_CODES" }],
  );
  assert.deepEqual(
    issue(validateAllergenDeclaration({ mode: "LISTED", codes: ["A", " "] })),
    [{ field: "allergenCodes", code: "INVALID_CODE" }],
  );
  assert.deepEqual(
    issue(validateAllergenDeclaration({ mode: "LISTED", codes: [1] })),
    [{ field: "allergenCodes", code: "INVALID_CODE" }],
  );
  for (const mode of ["NONE_DECLARED", "UNKNOWN"]) {
    assert.deepEqual(
      issue(validateAllergenDeclaration({ mode, codes: ["A"] })),
      [{ field: "allergenCodes", code: "UNEXPECTED_CODES" }],
    );
  }
  for (const mode of ["listed", "", null, undefined, 3]) {
    assert.deepEqual(issue(validateAllergenDeclaration({ mode, codes: [] })), [
      { field: "allergenMode", code: "INVALID_MODE" },
    ]);
  }
  assert.deepEqual(
    validateAllergenDeclaration({ mode: "LISTED", codes: ["A", "B"] }),
    {
      ok: true,
      mode: "LISTED",
      codes: ["A", "B"],
    },
  );
});

// ---- approximation: known values and invalid precision ----------------------------------
const METERS_PER_DEGREE = 111_320;

test("approximation: known-value pairs at the equator with a one degree cell", () => {
  const lonStep = 1 / Math.cos((1 * Math.PI) / 180);
  const positive = approximateCoordinates(
    { latitude: 0.2, longitude: 0.2 },
    METERS_PER_DEGREE,
  );
  assert.ok(Math.abs(positive.latitude - 0.5) < 1e-9);
  assert.ok(Math.abs(positive.longitude - lonStep / 2) < 1e-9);
  const negative = approximateCoordinates(
    { latitude: -0.2, longitude: -0.2 },
    METERS_PER_DEGREE,
  );
  assert.ok(Math.abs(negative.latitude + 0.5) < 1e-9);
  assert.ok(Math.abs(negative.longitude + lonStep / 2) < 1e-9);
});

test("approximation: known value for a 1000 m cell at Ahmedabad", () => {
  const out = approximateCoordinates(
    { latitude: 23.0225, longitude: 72.5714 },
    1000,
  );
  const latStep = 1000 / METERS_PER_DEGREE;
  const latIndex = Math.floor(23.0225 / latStep);
  assert.ok(Math.abs(out.latitude - (latIndex + 0.5) * latStep) < 1e-9);
  // Cell center is within one cell (in degrees) of the exact point, and not the exact point.
  assert.ok(Math.abs(out.latitude - 23.0225) <= latStep / 2 + 1e-9);
  assert.ok(Math.abs(out.longitude - 72.5714) < 0.02);
});

test("approximation: poles and the antimeridian stay within WGS84 range", () => {
  const north = approximateCoordinates(
    { latitude: 90, longitude: 0 },
    METERS_PER_DEGREE,
  );
  assert.ok(
    north.latitude <= 90 && north.longitude <= 180 && north.longitude >= -180,
  );
  const corner = approximateCoordinates(
    { latitude: -90, longitude: -180 },
    1000,
  );
  assert.ok(corner.latitude >= -90 && corner.longitude >= -180);
  const east = approximateCoordinates({ latitude: 0, longitude: 180 }, 1000);
  assert.ok(east.longitude <= 180);
});

test("approximation: every invalid precision throws INVALID_PRECISION, including the boundary", () => {
  for (const p of [
    0,
    -0,
    -Number.MIN_VALUE,
    -1,
    Number.NaN,
    Infinity,
    -Infinity,
  ]) {
    assert.throws(
      () => approximateCoordinates({ latitude: 1, longitude: 1 }, p),
      (e: unknown) =>
        e instanceof InvalidLocationInputError &&
        e.code === "INVALID_PRECISION",
      String(p),
    );
  }
  for (const p of ["100", null, undefined]) {
    assert.throws(
      () =>
        approximateCoordinates(
          { latitude: 1, longitude: 1 },
          p as unknown as number,
        ),
      (e: unknown) =>
        e instanceof InvalidLocationInputError &&
        e.code === "INVALID_PRECISION",
    );
  }
  assert.doesNotThrow(() =>
    approximateCoordinates(
      { latitude: 1, longitude: 1 },
      Number.MIN_VALUE * 1e300,
    ),
  );
});

test("approximation: invalid precision is reported before invalid coordinates", () => {
  assert.throws(
    () => approximateCoordinates({ latitude: 999, longitude: 999 }, 0),
    (e: unknown) =>
      e instanceof InvalidLocationInputError && e.code === "INVALID_PRECISION",
  );
});

test("approximation: coordinate range edges are accepted, just beyond is rejected", () => {
  assert.doesNotThrow(() =>
    approximateCoordinates({ latitude: 90, longitude: 180 }, 1000),
  );
  assert.doesNotThrow(() =>
    approximateCoordinates({ latitude: -90, longitude: -180 }, 1000),
  );
  for (const exact of [
    { latitude: 90.000001, longitude: 0 },
    { latitude: -90.000001, longitude: 0 },
    { latitude: 0, longitude: 180.000001 },
    { latitude: 0, longitude: -180.000001 },
    { latitude: Number.POSITIVE_INFINITY, longitude: 0 },
  ]) {
    assert.throws(
      () => approximateCoordinates(exact, 1000),
      (e: unknown) =>
        e instanceof InvalidLocationInputError &&
        e.code === "INVALID_COORDINATES",
    );
  }
});

// ---- public label guard: containing and not containing the address ----------------------
const priv = { addressLine: "12, MG Road", postalCode: "380015" };

test("label guard: containing the address in different forms is rejected", () => {
  const leaking = [
    "12 MG Road",
    "Bakery at (12) MG Road!",
    "BAKERY AT 12 MG ROAD NEAR PARK",
    "Café 12 mg road",
    "Ahmedabad 380015",
    "Ahmedabad 380 015",
    "Ahmedabad 380-015",
  ];
  for (const label of leaking) {
    assert.deepEqual(
      checkPublicLabel(label, priv),
      { ok: false, code: "PUBLIC_LABEL_CONTAINS_PRIVATE_DATA" },
      label,
    );
  }
});

test("label guard: not containing the address is accepted", () => {
  const safe = [
    "Navrangpura",
    "Near MG Road",
    "12 Main Street",
    "Ahmedabad 38001",
    "Ahmedabad 380016",
    "112 MG Roadside",
    "",
  ];
  for (const label of safe) {
    assert.deepEqual(checkPublicLabel(label, priv), { ok: true }, label);
  }
});

test("label guard: accent-insensitive match on the address line", () => {
  assert.equal(checkPublicLabel("Éclair 12 Mg Road", priv).ok, false);
  assert.equal(
    checkPublicLabel("Near Çafé Road", {
      addressLine: "Cafe Road",
      postalCode: "1",
    }).ok,
    false,
  );
});

// ---- saga: all four reservable / version combinations -----------------------------------
const sagaNow = new Date("2026-01-01T10:00:00Z");
const sagaBase: SagaDonationState = {
  version: 3,
  listingStatus: "PUBLISHED",
  availabilityStatus: "AVAILABLE",
  activeHolds: [],
  collectionDeadline: new Date("2026-01-01T12:00:00Z"),
  currentQuantity: 5,
};
const sagaEvent = {
  donationId: "d1",
  reservationId: "r1",
  validatedDonationVersion: 3,
};

test("saga: the four reservable x version-match combinations", () => {
  const combos: Array<[boolean, boolean, unknown]> = [
    [true, true, { outcome: "ACCEPTED" }],
    [true, false, { outcome: "REJECTED", reasonCode: "VERSION_MISMATCH" }],
    [false, true, { outcome: "REJECTED", reasonCode: "LISTING_NOT_PUBLISHED" }],
    [
      false,
      false,
      { outcome: "REJECTED", reasonCode: "LISTING_NOT_PUBLISHED" },
    ],
  ];
  for (const [reservable, versionMatches, expected] of combos) {
    const donation: SagaDonationState = {
      ...sagaBase,
      listingStatus: reservable ? "PUBLISHED" : "PAUSED",
      version: versionMatches ? 3 : 4,
    };
    assert.deepEqual(
      decideReservation(donation, sagaEvent, sagaNow),
      expected,
      `reservable=${reservable} versionMatches=${versionMatches}`,
    );
  }
});

test("saga: a lower stored version is also a mismatch, and an event version of 0 is compared strictly", () => {
  assert.deepEqual(
    decideReservation({ ...sagaBase, version: 2 }, sagaEvent, sagaNow),
    {
      outcome: "REJECTED",
      reasonCode: "VERSION_MISMATCH",
    },
  );
  assert.deepEqual(
    decideReservation(
      { ...sagaBase, version: 0 },
      { ...sagaEvent, validatedDonationVersion: 0 },
      sagaNow,
    ),
    { outcome: "ACCEPTED" },
  );
});

test("saga: reports the first reservability reason in the fixed order", () => {
  const result = decideReservation(
    {
      ...sagaBase,
      availabilityStatus: "RESERVED",
      activeHolds: ["ADMIN_MODERATION"],
      currentQuantity: 0,
    },
    sagaEvent,
    sagaNow,
  );
  assert.deepEqual(result, {
    outcome: "REJECTED",
    reasonCode: "NOT_AVAILABLE",
  });
  assert.deepEqual(
    decideReservation({ ...sagaBase, currentQuantity: 0 }, sagaEvent, sagaNow),
    { outcome: "REJECTED", reasonCode: "QUANTITY_NOT_POSITIVE" },
  );
});
