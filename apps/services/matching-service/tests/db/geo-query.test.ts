// PL-006 task 3.4, FR-012, FR-016: the marketplace PostGIS query against the real local container.
// Rows are isolated by a per-run category code, so other data in the table never changes the result.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, test } from "node:test";
import type { DonationProjectionRecord } from "../../src/modules/matching/infrastructure/prisma/donation-projection.repository.ts";
import type { MarketplaceSearchFilters } from "../../src/modules/matching/infrastructure/prisma/geo-query.ts";
import { createHarness, type Harness } from "../helpers/runtime.ts";

const ASOF = new Date("2030-01-01T00:00:00.000Z");
const CENTER = { lat: 23.0, lng: 72.5 };
/** Meters per degree of latitude (rough). Used only to place fixtures, assertions use PostGIS distances. */
const DEG = 111_195;

const hours = (n: number): string =>
  new Date(ASOF.getTime() + n * 3_600_000).toISOString();

let h: Harness;
let category = "";

function record(
  overrides: Partial<DonationProjectionRecord> & { donationId: string },
): DonationProjectionRecord {
  return {
    aggregateVersion: 1,
    sourceEventAt: hours(-1),
    listingStatus: "PUBLISHED",
    categoryCode: category,
    quantity: 10,
    unit: "test-unit",
    collectionDeadline: hours(10),
    pickupWindow: { from: hours(1), to: hours(10) },
    handlingStorageTags: [],
    approxLat: CENTER.lat,
    approxLng: CENTER.lng,
    approxPrecisionMeters: 500,
    ...overrides,
  };
}

async function save(rows: readonly DonationProjectionRecord[]): Promise<void> {
  await h.uow.run(async (ctx) => {
    for (const row of rows) {
      const result =
        await ctx.repositories.donationProjections.upsertIfNewer(row);
      assert.equal(result.applied, true);
    }
  });
}

async function search(
  filters: Omit<
    MarketplaceSearchFilters,
    "asOf" | "limit" | "categoryCodes"
  > & {
    limit?: number;
    categoryCodes?: readonly string[];
  },
): Promise<string[]> {
  const page = await h.uow.run((ctx) =>
    ctx.repositories.donationProjections.searchMarketplace({
      asOf: ASOF,
      limit: 100,
      categoryCodes: [category],
      ...filters,
    }),
  );
  return page.items.map((item) => item.donationId);
}

/** Geodesic distance in meters between the center and a stored projection, computed by PostGIS. */
async function distanceFromCenter(donationId: string): Promise<number> {
  const result = await h.mig.query(
    `SELECT public.ST_Distance(approx_location, public.ST_SetSRID(public.ST_MakePoint($2, $3), 4326)::public.geography) AS d
       FROM matching.donation_projection WHERE donation_id = $1`,
    [donationId, CENTER.lng, CENTER.lat],
  );
  return Number(result.rows[0]?.["d"]);
}

before(async () => {
  h = await createHarness();
});

// A fresh category per test keeps rows of one test out of the results of another.
beforeEach(() => {
  category = `it-geo-${randomUUID()}`;
});

after(async () => {
  await h.cleanup();
});

describe("ST_DWithin radius filter", () => {
  test("returns exactly the points inside or at the radius (to one micrometer)", async () => {
    const near = h.newDonationId();
    const mid = h.newDonationId();
    const far = h.newDonationId();
    await save([
      record({ donationId: near, approxLat: CENTER.lat + 1000 / DEG }),
      record({ donationId: mid, approxLat: CENTER.lat + 2000 / DEG }),
      record({
        donationId: far,
        approxLng:
          CENTER.lng + 5000 / (DEG * Math.cos((CENTER.lat * Math.PI) / 180)),
      }),
    ]);
    const dNear = await distanceFromCenter(near);
    const dMid = await distanceFromCenter(mid);
    const dFar = await distanceFromCenter(far);
    assert.ok(dNear < dMid && dMid < dFar, "fixtures are ordered by distance");
    const within = (radiusMeters: number): Promise<string[]> =>
      search({ geo: { center: CENTER, radiusMeters } });
    // Inside both: far is outside.
    assert.deepEqual(new Set(await within(dMid + 1)), new Set([near, mid]));
    // At the radius of `mid`: ST_DWithin is inclusive. PostGIS compares geography distances with a floating-point
    // tolerance, so a radius equal to the computed distance to the last bit can still exclude the point.
    // A radius one micrometer larger includes it, which is the precision this test pins.
    assert.deepEqual(new Set(await within(dMid + 1e-6)), new Set([near, mid]));
    // Just inside the distance of `mid`: it drops out.
    assert.deepEqual(await within(dMid - 0.001), [near]);
    // Radius below every point: nothing.
    assert.deepEqual(await within(dNear - 1), []);
    // Large radius: all three.
    assert.deepEqual(
      new Set(await within(dFar + 1)),
      new Set([near, mid, far]),
    );
  });

  test("the stored approx_location always equals the approximate coordinates", async () => {
    const id = h.newDonationId();
    await save([
      record({ donationId: id, approxLat: 23.25, approxLng: 72.75 }),
    ]);
    const result = await h.mig.query(
      `SELECT public.ST_Y(approx_location::public.geometry) AS lat, public.ST_X(approx_location::public.geometry) AS lng
         FROM matching.donation_projection WHERE donation_id = $1`,
      [id],
    );
    assert.equal(Number(result.rows[0]?.["lat"]), 23.25);
    assert.equal(Number(result.rows[0]?.["lng"]), 72.75);
  });
});

describe("marketplace filters (AND semantics, FR-010 to FR-016)", () => {
  test("only reservable rows are returned: PUBLISHED and not past the deadline", async () => {
    const ok = h.newDonationId();
    const paused = h.newDonationId();
    const reserved = h.newDonationId();
    const expired = h.newDonationId();
    const atDeadline = h.newDonationId();
    await save([
      record({ donationId: ok }),
      record({ donationId: paused, listingStatus: "PAUSED" }),
      record({ donationId: reserved, listingStatus: "RESERVED" }),
      record({
        donationId: expired,
        collectionDeadline: hours(-1),
        pickupWindow: { from: hours(-3), to: hours(-1) },
      }),
      // The deadline must be strictly after "now".
      record({
        donationId: atDeadline,
        collectionDeadline: ASOF.toISOString(),
        pickupWindow: { from: hours(-3), to: ASOF.toISOString() },
      }),
    ]);
    assert.deepEqual(await search({}), [ok]);
  });

  test("category, quantity, handling tags and pickup window combine with AND", async () => {
    const a = h.newDonationId();
    const b = h.newDonationId();
    const c = h.newDonationId();
    await save([
      record({
        donationId: a,
        quantity: 5,
        handlingStorageTags: ["t-cold", "t-veg"],
        pickupWindow: { from: hours(1), to: hours(3) },
        collectionDeadline: hours(3),
      }),
      record({
        donationId: b,
        quantity: 50,
        handlingStorageTags: ["t-cold"],
        pickupWindow: { from: hours(5), to: hours(8) },
        collectionDeadline: hours(8),
      }),
      record({
        donationId: c,
        quantity: 20,
        handlingStorageTags: [],
        pickupWindow: { from: hours(2), to: hours(9) },
        collectionDeadline: hours(9),
      }),
    ]);
    const all = new Set([a, b, c]);
    const only = async (
      filters: Parameters<typeof search>[0],
    ): Promise<Set<string>> =>
      new Set((await search(filters)).filter((id) => all.has(id)));
    assert.deepEqual(
      await only({ categoryCodes: ["no-such-category"] }),
      new Set(),
    );
    assert.deepEqual(await only({ quantity: { min: 10 } }), new Set([b, c]));
    assert.deepEqual(await only({ quantity: { max: 20 } }), new Set([a, c]));
    assert.deepEqual(
      await only({ quantity: { min: 20, max: 20 } }),
      new Set([c]),
    );
    assert.deepEqual(
      await only({ requiredHandlingStorageTags: ["t-cold"] }),
      new Set([a, b]),
    );
    assert.deepEqual(
      await only({ requiredHandlingStorageTags: ["t-cold", "t-veg"] }),
      new Set([a]),
    );
    // Window 4h..6h overlaps b (5h..8h) and c (2h..9h) but not a (ends at 3h).
    assert.deepEqual(
      await only({
        pickupWindow: { from: new Date(hours(4)), to: new Date(hours(6)) },
      }),
      new Set([b, c]),
    );
    // Every filter at once.
    assert.deepEqual(
      await only({
        quantity: { min: 10 },
        requiredHandlingStorageTags: ["t-cold"],
        pickupWindow: { from: new Date(hours(4)), to: new Date(hours(6)) },
      }),
      new Set([b]),
    );
  });

  test("withinOwnServiceAreas matches radius and polygon areas of the caller NGO only", async () => {
    const inRadius = h.newDonationId();
    const inPolygon = h.newDonationId();
    const outside = h.newDonationId();
    await save([
      record({ donationId: inRadius, approxLat: 10.0, approxLng: 10.0 }),
      record({ donationId: inPolygon, approxLat: 20.5, approxLng: 30.5 }),
      record({ donationId: outside, approxLat: 40.0, approxLng: 40.0 }),
    ]);
    const ngo = h.newOrganizationId();
    const otherNgo = h.newOrganizationId();
    const baseNgo = {
      aggregateVersion: 1,
      sourceEventAt: hours(-1),
      organizationType: "NGO" as const,
      verificationStatus: "VERIFIED" as const,
      capabilityCodes: [],
    };
    await h.uow.run(async (ctx) => {
      await ctx.repositories.ngoProjections.upsertIfNewer({
        ...baseNgo,
        organizationId: ngo,
        serviceAreas: [
          {
            kind: "RADIUS",
            centerLat: 10.0,
            centerLng: 10.001,
            radiusMeters: 500,
          },
          {
            kind: "POLYGON",
            vertices: [
              { lat: 20, lng: 30 },
              { lat: 20, lng: 31 },
              { lat: 21, lng: 31 },
              { lat: 21, lng: 30 },
            ],
          },
        ],
      });
      await ctx.repositories.ngoProjections.upsertIfNewer({
        ...baseNgo,
        organizationId: otherNgo,
        serviceAreas: [
          {
            kind: "RADIUS",
            centerLat: 40.0,
            centerLng: 40.0,
            radiusMeters: 500,
          },
        ],
      });
    });
    assert.deepEqual(
      new Set(await search({ geo: { withinOwnServiceAreasOf: ngo } })),
      new Set([inRadius, inPolygon]),
    );
    assert.deepEqual(
      await search({ geo: { withinOwnServiceAreasOf: otherNgo } }),
      [outside],
    );
    // An NGO with no projection has no service area: nothing matches.
    assert.deepEqual(
      await search({ geo: { withinOwnServiceAreasOf: randomUUID() } }),
      [],
    );
  });

  test("keyset pagination returns every row once, ordered by deadline then id", async () => {
    const ids = [1, 2, 3, 4, 5].map(() => h.newDonationId());
    // Two rows share a deadline so the id tie-break is exercised.
    await save(
      ids.map((donationId, index) =>
        record({
          donationId,
          collectionDeadline: hours(20 + Math.floor(index / 2)),
          pickupWindow: {
            from: hours(1),
            to: hours(20 + Math.floor(index / 2)),
          },
          quantity: 777,
        }),
      ),
    );
    const seen: string[] = [];
    let after: { collectionDeadline: Date; donationId: string } | undefined;
    for (let guard = 0; guard < 10; guard += 1) {
      const page = await h.uow.run((ctx) =>
        ctx.repositories.donationProjections.searchMarketplace({
          asOf: ASOF,
          limit: 2,
          categoryCodes: [category],
          quantity: { min: 777, max: 777 },
          ...(after === undefined ? {} : { after }),
        }),
      );
      seen.push(...page.items.map((item) => item.donationId));
      if (page.next === null) break;
      after = page.next;
    }
    assert.equal(new Set(seen).size, 5);
    assert.deepEqual(new Set(seen), new Set(ids));
    const rows = await h.mig.query(
      `SELECT donation_id::text AS id FROM matching.donation_projection
        WHERE donation_id = ANY($1::uuid[]) ORDER BY collection_deadline, donation_id`,
      [ids],
    );
    assert.deepEqual(
      seen,
      rows.rows.map((row) => row["id"]),
    );
  });
});
