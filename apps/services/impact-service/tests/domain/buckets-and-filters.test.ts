import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import { bucketByGeography } from "../../src/modules/impact/domain/geographic-bucket.ts";
import { bucketByTime } from "../../src/modules/impact/domain/time-bucket.ts";
import { partitionByFulfillmentMode } from "../../src/modules/impact/domain/fulfillment-mode-partition.ts";
import { matchesFilter } from "../../src/modules/impact/domain/report-filter.ts";
import type {
  FilterableRow,
  ReportFilter,
} from "../../src/modules/impact/domain/report-filter.ts";
import type { FulfillmentModeCode } from "../../src/modules/impact/domain/funnel-state.ts";

test("day buckets align to Asia/Kolkata midnight, not UTC midnight", () => {
  // 18:29:59.999Z is 23:59:59.999 IST of the same date; 18:30Z is next-day IST.
  assert.equal(
    bucketByTime("2026-11-30T18:29:59.999Z", "day", "Asia/Kolkata"),
    "2026-11-30",
  );
  assert.equal(
    bucketByTime("2026-11-30T18:30:00.000Z", "day", "Asia/Kolkata"),
    "2026-12-01",
  );
  assert.equal(
    bucketByTime("2026-12-31T18:30:00.000Z", "day", "Asia/Kolkata"),
    "2027-01-01",
  );
});

test("month buckets follow the Asia/Kolkata calendar boundary", () => {
  assert.equal(
    bucketByTime("2026-11-30T18:29:59.000Z", "month", "Asia/Kolkata"),
    "2026-11",
  );
  assert.equal(
    bucketByTime("2026-11-30T18:30:00.000Z", "month", "Asia/Kolkata"),
    "2026-12",
  );
});

test("week buckets are ISO weeks of the Asia/Kolkata local date", () => {
  // 2026-01-01 IST is a Thursday: ISO week 2026-W01.
  assert.equal(
    bucketByTime("2025-12-31T18:30:00.000Z", "week", "Asia/Kolkata"),
    "2026-W01",
  );
  // 2025-12-28 IST is a Sunday: still ISO week 2025-W52.
  assert.equal(
    bucketByTime("2025-12-27T18:30:00.000Z", "week", "Asia/Kolkata"),
    "2025-W52",
  );
  // Monday 2025-12-29 IST starts 2026-W01 (its Thursday is 2026-01-01).
  assert.equal(
    bucketByTime("2025-12-28T18:30:00.000Z", "week", "Asia/Kolkata"),
    "2026-W01",
  );
});

test("an invalid timestamp is rejected, not silently bucketed", () => {
  assert.throws(() => bucketByTime("not-a-date", "day", "Asia/Kolkata"));
});

test("geography buckets prefer locality, fall back to grid, then UNKNOWN", () => {
  assert.equal(
    bucketByGeography({ localityLabel: "Navrangpura", approxGridCell: "g1" }),
    "Navrangpura",
  );
  assert.equal(bucketByGeography({ approxGridCell: "g1" }), "g1");
  assert.equal(bucketByGeography({ localityLabel: "  " }), "UNKNOWN");
  assert.equal(bucketByGeography({}), "UNKNOWN");
});

// Feature: pl-010-impact-dashboards, Property 9: Time-bucket aggregation partitions
// events by their Asia/Kolkata-aligned bucket.
test("Property 9: every instant lands in exactly one bucket per granularity, day-consistent with month", () => {
  const instantArb = fc
    .integer({
      min: Date.parse("2024-01-01T00:00:00Z"),
      max: Date.parse("2028-12-31T23:59:59Z"),
    })
    .map((ms) => new Date(ms).toISOString());
  fc.assert(
    fc.property(instantArb, (instant) => {
      const day = bucketByTime(instant, "day", "Asia/Kolkata");
      const month = bucketByTime(instant, "month", "Asia/Kolkata");
      const week = bucketByTime(instant, "week", "Asia/Kolkata");
      assert.match(day, /^\d{4}-\d{2}-\d{2}$/);
      assert.match(month, /^\d{4}-\d{2}$/);
      assert.match(week, /^\d{4}-W\d{2}$/);
      // The day bucket always lies inside the month bucket.
      assert.ok(day.startsWith(month));
      // Determinism: the same instant always buckets identically.
      assert.equal(bucketByTime(instant, "day", "Asia/Kolkata"), day);
      // Instants one millisecond apart never move backwards across buckets.
      const next = new Date(Date.parse(instant) + 1).toISOString();
      assert.ok(bucketByTime(next, "day", "Asia/Kolkata") >= day);
    }),
  );
});

const modeArb = fc.option(
  fc.constantFrom<FulfillmentModeCode>("NGO_SELF_PICKUP", "DELIVERY_PARTNER"),
  { nil: undefined },
);

// Feature: pl-010-impact-dashboards, Property 10: Fulfillment-mode partition is
// exhaustive and non-overlapping.
test("Property 10: the mode partition is exhaustive and non-overlapping", () => {
  fc.assert(
    fc.property(
      fc.array(fc.record({ id: fc.nat(), fulfillmentMode: modeArb }), {
        maxLength: 20,
      }),
      (rows) => {
        const { selfPickup, deliveryPartner, unassigned } =
          partitionByFulfillmentMode(rows);
        assert.equal(
          selfPickup.length + deliveryPartner.length + unassigned.length,
          rows.length,
        );
        assert.ok(
          selfPickup.every((row) => row.fulfillmentMode === "NGO_SELF_PICKUP"),
        );
        assert.ok(
          deliveryPartner.every(
            (row) => row.fulfillmentMode === "DELIVERY_PARTNER",
          ),
        );
        assert.ok(unassigned.every((row) => row.fulfillmentMode === undefined));
      },
    ),
  );
});

const rowArb: fc.Arbitrary<FilterableRow> = fc.record(
  {
    occurredAtUtc: fc
      .integer({
        min: Date.parse("2026-01-01T00:00:00Z"),
        max: Date.parse("2026-12-31T23:59:59Z"),
      })
      .map((ms) => new Date(ms).toISOString()),
    organizationId: fc.constantFrom("org-1", "org-2"),
    geographyBucket: fc.option(fc.constantFrom("A", "B"), { nil: undefined }),
    fulfillmentMode: modeArb,
    categoryCode: fc.constantFrom("COOKED", "PACKAGED"),
  },
  { requiredKeys: [] },
);

// Feature: pl-010-impact-dashboards, Property 11: Combined filters return exactly the
// matching rows, with an omitted filter unrestricted.
test("Property 11: combined filters select exactly the conjunction of their dimensions", () => {
  const filterArb: fc.Arbitrary<ReportFilter> = fc.record(
    {
      organizationId: fc.constantFrom("org-1", "org-2"),
      geographyBucket: fc.constantFrom("A", "B", "UNKNOWN"),
      fulfillmentMode: fc.constantFrom<FulfillmentModeCode>(
        "NGO_SELF_PICKUP",
        "DELIVERY_PARTNER",
      ),
      categoryCode: fc.constantFrom("COOKED", "PACKAGED"),
    },
    { requiredKeys: [] },
  );
  fc.assert(
    fc.property(
      fc.array(rowArb, { maxLength: 25 }),
      filterArb,
      (rows, filter) => {
        const selected = rows.filter((row) => matchesFilter(row, filter));
        for (const row of rows) {
          const expected =
            (filter.organizationId === undefined ||
              row.organizationId === filter.organizationId) &&
            (filter.geographyBucket === undefined ||
              (row.geographyBucket ?? "UNKNOWN") === filter.geographyBucket) &&
            (filter.fulfillmentMode === undefined ||
              row.fulfillmentMode === filter.fulfillmentMode) &&
            (filter.categoryCode === undefined ||
              row.categoryCode === filter.categoryCode);
          assert.equal(selected.includes(row), expected);
        }
        // The empty filter is unrestricted.
        assert.equal(
          rows.filter((row) => matchesFilter(row, {})).length,
          rows.length,
        );
      },
    ),
  );
});

test("the time-range filter is inclusive and rejects undated rows", () => {
  const filter: ReportFilter = {
    timeRange: {
      fromUtc: "2026-06-01T00:00:00.000Z",
      toUtc: "2026-06-30T23:59:59.999Z",
    },
  };
  assert.equal(
    matchesFilter({ occurredAtUtc: "2026-06-01T00:00:00.000Z" }, filter),
    true,
  );
  assert.equal(
    matchesFilter({ occurredAtUtc: "2026-06-30T23:59:59.999Z" }, filter),
    true,
  );
  assert.equal(
    matchesFilter({ occurredAtUtc: "2026-07-01T00:00:00.000Z" }, filter),
    false,
  );
  assert.equal(matchesFilter({}, filter), false);
});
