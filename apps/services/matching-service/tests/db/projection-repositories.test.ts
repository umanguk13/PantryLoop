// PL-006 task 4.5 (FR-003, FR-004, PRV-001, PRV-002): projection repositories against the real PostGIS container.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import type { DonationProjectionRecord } from "../../src/modules/matching/infrastructure/prisma/donation-projection.repository.ts";
import {
  InvalidServiceAreaError,
  type NgoProjectionRecord,
} from "../../src/modules/matching/infrastructure/prisma/ngo-projection.repository.ts";
import { pointInPolygon } from "../../src/modules/matching/domain/geo.ts";
import { createHarness, type Harness } from "../helpers/runtime.ts";

const T0 = "2030-01-01T00:00:00.000Z";

let h: Harness;

before(async () => {
  h = await createHarness();
});

after(async () => {
  await h.cleanup();
});

function donation(
  donationId: string,
  overrides: Partial<DonationProjectionRecord> = {},
): DonationProjectionRecord {
  return {
    donationId,
    aggregateVersion: 1,
    sourceEventAt: T0,
    listingStatus: "PUBLISHED",
    categoryCode: "it-cat",
    quantity: 10,
    unit: "test-unit",
    collectionDeadline: "2030-01-02T00:00:00.000Z",
    pickupWindow: {
      from: "2030-01-01T06:00:00.000Z",
      to: "2030-01-02T00:00:00.000Z",
    },
    handlingStorageTags: ["t-cold"],
    approxLat: 23.0,
    approxLng: 72.5,
    approxPrecisionMeters: 500,
    ...overrides,
  };
}

function ngo(
  organizationId: string,
  overrides: Partial<NgoProjectionRecord> = {},
): NgoProjectionRecord {
  return {
    organizationId,
    aggregateVersion: 1,
    sourceEventAt: T0,
    organizationType: "NGO",
    verificationStatus: "VERIFIED",
    serviceAreas: [],
    capabilityCodes: ["cap-a"],
    ...overrides,
  };
}

const storedRow = async (donationId: string): Promise<string> => {
  const result = await h.mig.query(
    `SELECT row_to_json(t)::text AS j FROM (SELECT * FROM matching.donation_projection WHERE donation_id = $1) t`,
    [donationId],
  );
  return String(result.rows[0]?.["j"]);
};

describe("DonationProjectionRepository.upsertIfNewer (FR-003)", () => {
  test("creates a row, then applies a newer version", async () => {
    const id = h.newDonationId();
    const first = await h.uow.run((ctx) =>
      ctx.repositories.donationProjections.upsertIfNewer(donation(id)),
    );
    assert.equal(first.applied, true);
    const second = await h.uow.run((ctx) =>
      ctx.repositories.donationProjections.upsertIfNewer(
        donation(id, {
          aggregateVersion: 2,
          listingStatus: "PAUSED",
          quantity: 7,
        }),
      ),
    );
    assert.equal(second.applied, true);
    const stored = await h.uow.run((ctx) =>
      ctx.repositories.donationProjections.findById(id),
    );
    assert.equal(stored?.aggregateVersion, 2);
    assert.equal(stored?.listingStatus, "PAUSED");
    assert.equal(stored?.quantity, 7);
  });

  test("an older or equal version leaves the stored row unchanged", async () => {
    const id = h.newDonationId();
    await h.uow.run((ctx) =>
      ctx.repositories.donationProjections.upsertIfNewer(
        donation(id, { aggregateVersion: 5, quantity: 50 }),
      ),
    );
    const before = await storedRow(id);
    for (const version of [4, 5, 1, 0]) {
      const result = await h.uow.run((ctx) =>
        ctx.repositories.donationProjections.upsertIfNewer(
          donation(id, {
            aggregateVersion: version,
            listingStatus: "CANCELLED",
            quantity: 1,
          }),
        ),
      );
      assert.equal(result.applied, false, `version ${String(version)}`);
    }
    assert.equal(await storedRow(id), before, "row is byte-identical");
  });

  test("the ON CONFLICT guard in the SQL refuses an older version on its own", async () => {
    // The statement the repository issues, run directly against a row that already holds a newer version.
    const id = h.newDonationId();
    await h.uow.run((ctx) =>
      ctx.repositories.donationProjections.upsertIfNewer(donation(id)),
    );
    await h.mig.query(
      "UPDATE matching.donation_projection SET aggregate_version = 9 WHERE donation_id = $1",
      [id],
    );
    const result = await h.mig.query(
      `INSERT INTO matching.donation_projection AS dp (donation_id, aggregate_version, source_event_at, listing_status, category_code, quantity, unit, collection_deadline, pickup_window_from, pickup_window_to, approx_lat, approx_lng, approx_precision_meters, updated_at)
       VALUES ($1, 3, now(), 'CANCELLED', 'x', 1, 'u', now(), now(), now(), 1, 1, 1, now())
       ON CONFLICT (donation_id) DO UPDATE SET aggregate_version = EXCLUDED.aggregate_version
       WHERE dp.aggregate_version < EXCLUDED.aggregate_version RETURNING donation_id`,
      [id],
    );
    assert.equal(result.rowCount, 0);
  });

  test("two racing transactions with different versions leave the higher version, whatever the order", async () => {
    for (const lowFirst of [true, false]) {
      const id = h.newDonationId();
      const low = h.uow.run((ctx) =>
        ctx.repositories.donationProjections.upsertIfNewer(
          donation(id, { aggregateVersion: 2, listingStatus: "PAUSED" }),
        ),
      );
      const high = h.uow.run((ctx) =>
        ctx.repositories.donationProjections.upsertIfNewer(
          donation(id, { aggregateVersion: 3, listingStatus: "CANCELLED" }),
        ),
      );
      await Promise.all(lowFirst ? [low, high] : [high, low]);
      const stored = await h.uow.run((ctx) =>
        ctx.repositories.donationProjections.findById(id),
      );
      assert.equal(stored?.aggregateVersion, 3);
      assert.equal(stored?.listingStatus, "CANCELLED");
    }
  });

  test("findById returns undefined for an unknown donation", async () => {
    const stored = await h.uow.run((ctx) =>
      ctx.repositories.donationProjections.findById(h.newDonationId()),
    );
    assert.equal(stored, undefined);
  });

  test("the table holds approximate public data only (no address, exact coordinate or contact column)", async () => {
    const result = await h.mig.query(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'matching' AND table_name IN ('donation_projection', 'ngo_projection', 'ngo_projection_service_area')`,
    );
    const forbidden = /address|phone|email|contact|exact|street|door|pincode/i;
    for (const row of result.rows) {
      assert.ok(
        !forbidden.test(String(row["column_name"])),
        `unexpected column ${String(row["column_name"])}`,
      );
    }
  });
});

describe("NgoProjectionRepository.upsertIfNewer (FR-004)", () => {
  test("creates the row with its service areas and reads them back", async () => {
    const id = h.newOrganizationId();
    const square = [
      { lat: 20, lng: 30 },
      { lat: 20, lng: 31 },
      { lat: 21, lng: 31 },
      { lat: 21, lng: 30 },
    ];
    const result = await h.uow.run((ctx) =>
      ctx.repositories.ngoProjections.upsertIfNewer(
        ngo(id, {
          capabilitySetVersion: 4,
          capacityValue: 120,
          capacityUnit: "test-unit",
          readinessFlag: true,
          serviceAreas: [
            {
              kind: "RADIUS",
              centerLat: 23,
              centerLng: 72.5,
              radiusMeters: 3000,
            },
            { kind: "POLYGON", vertices: square },
          ],
        }),
      ),
    );
    assert.equal(result.applied, true);
    const stored = await h.uow.run((ctx) =>
      ctx.repositories.ngoProjections.findById(id),
    );
    assert.equal(stored?.verificationStatus, "VERIFIED");
    assert.equal(stored?.capabilitySetVersion, 4);
    assert.equal(stored?.capacityValue, 120);
    assert.equal(stored?.readinessFlag, true);
    assert.deepEqual(stored?.capabilityCodes, ["cap-a"]);
    assert.equal(stored?.serviceAreas.length, 2);
    const radius = stored?.serviceAreas.find((a) => a.kind === "RADIUS");
    assert.deepEqual(radius, {
      kind: "RADIUS",
      centerLat: 23,
      centerLng: 72.5,
      radiusMeters: 3000,
    });
    const polygon = stored?.serviceAreas.find((a) => a.kind === "POLYGON");
    assert.ok(polygon?.kind === "POLYGON");
    assert.equal(
      polygon.vertices.length,
      4,
      "the closing vertex is not returned",
    );
    assert.ok(pointInPolygon({ lat: 20.5, lng: 30.5 }, polygon.vertices));
    assert.ok(!pointInPolygon({ lat: 22, lng: 30.5 }, polygon.vertices));
  });

  test("optional fields stay absent when not supplied", async () => {
    const id = h.newOrganizationId();
    await h.uow.run((ctx) =>
      ctx.repositories.ngoProjections.upsertIfNewer(ngo(id)),
    );
    const stored = await h.uow.run((ctx) =>
      ctx.repositories.ngoProjections.findById(id),
    );
    assert.equal(Object.hasOwn(stored ?? {}, "capacityValue"), false);
    assert.equal(Object.hasOwn(stored ?? {}, "readinessFlag"), false);
    assert.deepEqual(stored?.serviceAreas, []);
  });

  test("an older or equal version changes neither the row nor its service areas", async () => {
    const id = h.newOrganizationId();
    const area = {
      kind: "RADIUS" as const,
      centerLat: 23,
      centerLng: 72.5,
      radiusMeters: 1000,
    };
    await h.uow.run((ctx) =>
      ctx.repositories.ngoProjections.upsertIfNewer(
        ngo(id, { aggregateVersion: 3, serviceAreas: [area] }),
      ),
    );
    for (const version of [3, 2, 0]) {
      const result = await h.uow.run((ctx) =>
        ctx.repositories.ngoProjections.upsertIfNewer(
          ngo(id, {
            aggregateVersion: version,
            verificationStatus: "SUSPENDED",
            serviceAreas: [],
          }),
        ),
      );
      assert.equal(result.applied, false, `version ${String(version)}`);
    }
    const stored = await h.uow.run((ctx) =>
      ctx.repositories.ngoProjections.findById(id),
    );
    assert.equal(stored?.verificationStatus, "VERIFIED");
    assert.equal(stored?.aggregateVersion, 3);
    assert.deepEqual(stored?.serviceAreas, [area]);
  });

  test("a newer version replaces the service areas", async () => {
    const id = h.newOrganizationId();
    const radius = (r: number) => ({
      kind: "RADIUS" as const,
      centerLat: 23,
      centerLng: 72.5,
      radiusMeters: r,
    });
    await h.uow.run((ctx) =>
      ctx.repositories.ngoProjections.upsertIfNewer(
        ngo(id, { serviceAreas: [radius(1000), radius(2000)] }),
      ),
    );
    await h.uow.run((ctx) =>
      ctx.repositories.ngoProjections.upsertIfNewer(
        ngo(id, { aggregateVersion: 2, serviceAreas: [radius(500)] }),
      ),
    );
    const stored = await h.uow.run((ctx) =>
      ctx.repositories.ngoProjections.findById(id),
    );
    assert.deepEqual(stored?.serviceAreas, [radius(500)]);
  });

  test("polygon containment does not depend on ring orientation", async () => {
    const ccw = [
      { lat: 20, lng: 30 },
      { lat: 20, lng: 31 },
      { lat: 21, lng: 31 },
      { lat: 21, lng: 30 },
    ];
    const cw = [...ccw].reverse();
    for (const [name, vertices] of [
      ["ccw", ccw],
      ["cw", cw],
    ] as const) {
      const id = h.newOrganizationId();
      await h.uow.run((ctx) =>
        ctx.repositories.ngoProjections.upsertIfNewer(
          ngo(id, { serviceAreas: [{ kind: "POLYGON", vertices }] }),
        ),
      );
      const result = await h.mig.query(
        `SELECT public.ST_Covers(polygon, public.ST_SetSRID(public.ST_MakePoint(30.5, 20.5), 4326)::public.geography) AS inside,
                public.ST_Covers(polygon, public.ST_SetSRID(public.ST_MakePoint(10, 10), 4326)::public.geography) AS outside
           FROM matching.ngo_projection_service_area WHERE organization_id = $1`,
        [id],
      );
      assert.equal(result.rows[0]?.["inside"], true, name);
      assert.equal(result.rows[0]?.["outside"], false, name);
    }
  });

  test("an invalid service area is rejected before anything is written", async () => {
    const id = h.newOrganizationId();
    for (const bad of [
      {
        kind: "RADIUS" as const,
        centerLat: 95,
        centerLng: 0,
        radiusMeters: 10,
      },
      { kind: "RADIUS" as const, centerLat: 1, centerLng: 1, radiusMeters: 0 },
      {
        kind: "POLYGON" as const,
        vertices: [
          { lat: 1, lng: 1 },
          { lat: 2, lng: 2 },
        ],
      },
      {
        kind: "POLYGON" as const,
        vertices: [
          { lat: 1, lng: 1 },
          { lat: 2, lng: 2 },
          { lat: Number.NaN, lng: 3 },
        ],
      },
    ]) {
      await assert.rejects(
        h.uow.run((ctx) =>
          ctx.repositories.ngoProjections.upsertIfNewer(
            ngo(id, { serviceAreas: [bad] }),
          ),
        ),
        InvalidServiceAreaError,
      );
    }
    const stored = await h.uow.run((ctx) =>
      ctx.repositories.ngoProjections.findById(id),
    );
    assert.equal(stored, undefined);
  });

  test("a failure after the row write rolls the whole upsert back", async () => {
    const id = h.newOrganizationId();
    await assert.rejects(
      h.uow.run(async (ctx) => {
        await ctx.repositories.ngoProjections.upsertIfNewer(ngo(id));
        throw new Error("simulated failure after the projection write");
      }),
      /simulated failure/,
    );
    const stored = await h.uow.run((ctx) =>
      ctx.repositories.ngoProjections.findById(id),
    );
    assert.equal(stored, undefined);
  });

  test("listVerified returns VERIFIED NGOs in id order with keyset pagination", async () => {
    const ids = [
      h.newOrganizationId(),
      h.newOrganizationId(),
      h.newOrganizationId(),
    ];
    await h.uow.run(async (ctx) => {
      await ctx.repositories.ngoProjections.upsertIfNewer(
        ngo(ids[0] as string),
      );
      await ctx.repositories.ngoProjections.upsertIfNewer(
        ngo(ids[1] as string, { verificationStatus: "SUSPENDED" }),
      );
      await ctx.repositories.ngoProjections.upsertIfNewer(
        ngo(ids[2] as string),
      );
    });
    const sorted = [ids[0] as string, ids[2] as string].sort();
    const collected: string[] = [];
    let after: string | undefined;
    for (let guard = 0; guard < 1000; guard += 1) {
      const page = await h.uow.run((ctx) =>
        ctx.repositories.ngoProjections.listVerified({
          limit: 50,
          ...(after === undefined ? {} : { afterOrganizationId: after }),
        }),
      );
      collected.push(...page.map((row) => row.organizationId));
      if (page.length < 50) break;
      after = page[page.length - 1]?.organizationId;
    }
    const mine = collected.filter((id) => ids.includes(id));
    assert.deepEqual(mine, sorted);
    assert.deepEqual(
      collected,
      [...collected].sort(),
      "ordered by organization id",
    );
  });
});
