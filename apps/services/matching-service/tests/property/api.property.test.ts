// Feature: pl-006-marketplace-matching, Property 8: Marketplace filters are a strict conjunction
// Feature: pl-006-marketplace-matching, Property 9: Geographic filtering matches exactly within the radius
// Feature: pl-006-marketplace-matching, Property 12: Recommendations contain only eligible entries
// Feature: pl-006-marketplace-matching, Property 13: Unconfigured policy state fails every dependent request closed
//
// Task 10.6. Properties 8, 9 and 12 run against the real PostGIS container through the real routers, with a
// pool of generated projection rows. Expected results come from independent oracles (plain JavaScript filters,
// PostGIS distances, the pure domain functions), not from the code under test. All values are TEST-ONLY.
//
// **Validates: Requirements FR-012, FR-016, FR-040, FR-041, FR-054**
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import fc from "fast-check";
import { evaluateEligibility } from "../../src/modules/matching/domain/eligibility.ts";
import { haversineMeters } from "../../src/modules/matching/domain/geo.ts";
import {
  rankMatches,
  scoreMatch,
} from "../../src/modules/matching/domain/scoring.ts";
import type { DonationProjectionRecord } from "../../src/modules/matching/infrastructure/prisma/donation-projection.repository.ts";
import type { NgoProjectionRecord } from "../../src/modules/matching/infrastructure/prisma/ngo-projection.repository.ts";
import {
  CAP_COLD,
  CAT_A,
  CAT_B,
  CENTER,
  MATCHING_INTERNAL_SCOPES,
  NOW,
  RUN,
  TAG_COLD,
  UNIT,
  asPolicy,
  bodyOf,
  createApiHarness,
  errorCodeOf,
  hours,
  newUserId,
  testPolicyInput,
  type ApiHarness,
  type Json,
} from "../helpers/api-harness.ts";

const NUM_RUNS = 100;
const MARKET = "/api/v1/marketplace";

let api: ApiHarness;
let headers: Record<string, string>;
let adminHeaders: Record<string, string>;
let baseOrg: NgoProjectionRecord;

before(async () => {
  api = await createApiHarness({
    catalog: {
      listDefaultLimit: 100,
      listMaxLimit: 1000,
      geoSearchMaxRadiusMeters: 100_000,
    },
  });
  await api.policies.seedActive();
  baseOrg = await api.seedNgo();
  headers = await api.asNgoMember(newUserId(), baseOrg.organizationId);
  adminHeaders = await api.asPlatformAdmin(newUserId());
});

after(async () => {
  await api.close();
});

async function withoutActivePolicy(work: () => Promise<void>): Promise<void> {
  const saved = api.policies.rows.splice(0);
  try {
    await work();
  } finally {
    api.policies.rows.push(...saved);
  }
}

describe("Properties 8 and 9: marketplace filters", () => {
  // Pool of projection rows. Category codes are per-run, and every query below names them, so rows of other
  // test files in the shared table never enter a result.
  const categories = [0, 1, 2].map(
    (index) => `it-prop-cat-${String(index)}-${RUN}`,
  );
  const tagNames = [0, 1, 2].map(
    (index) => `it-prop-tag-${String(index)}-${RUN}`,
  );
  const rowArb = fc.record({
    cat: fc.integer({ min: 0, max: 2 }),
    quantity: fc.integer({ min: 1, max: 100 }),
    tags: fc.subarray([0, 1, 2]),
    dLat: fc.double({ min: -0.2, max: 0.2, noNaN: true }),
    dLng: fc.double({ min: -0.2, max: 0.2, noNaN: true }),
    from: fc.integer({ min: 1, max: 30 }),
    length: fc.integer({ min: 1, max: 30 }),
    extra: fc.integer({ min: 0, max: 10 }),
    status: fc.constantFrom(
      "PUBLISHED",
      "PUBLISHED",
      "PUBLISHED",
      "CANCELLED",
      "PAUSED",
    ),
  });
  const pool: DonationProjectionRecord[] = [];
  const poolDistance = new Map<string, number>();

  before(async () => {
    const generated = fc.sample(rowArb, { numRuns: 60 });
    for (const row of generated) {
      pool.push(
        await api.seedDonation({
          categoryCode: categories[row.cat] as string,
          quantity: row.quantity,
          handlingStorageTags: row.tags.map((tag) => tagNames[tag] as string),
          approxLat: CENTER.lat + row.dLat,
          approxLng: CENTER.lng + row.dLng,
          pickupWindow: {
            from: hours(row.from),
            to: hours(row.from + row.length),
          },
          collectionDeadline: hours(row.from + row.length + row.extra),
          listingStatus: row.status,
        }),
      );
    }
    // Geodesic distance from the center, computed by PostGIS itself (the reference for Property 9).
    const result = await api.h.mig.query(
      `SELECT donation_id::text AS id,
              public.ST_Distance(approx_location, public.ST_SetSRID(public.ST_MakePoint($2, $3), 4326)::public.geography) AS d
         FROM matching.donation_projection WHERE donation_id = ANY($1::uuid[])`,
      [pool.map((row) => row.donationId), CENTER.lng, CENTER.lat],
    );
    for (const row of result.rows) {
      poolDistance.set(String(row["id"]), Number(row["d"]));
    }
    assert.equal(poolDistance.size, pool.length);
  });

  const idsFor = async (query: URLSearchParams): Promise<Set<string>> => {
    query.set("limit", "1000");
    const response = await api.request("GET", `${MARKET}?${query.toString()}`, {
      headers,
    });
    assert.equal(response.status, 200, response.text);
    return new Set(
      (bodyOf(response)["items"] as Json[]).map(
        (item) => item["donationId"] as string,
      ),
    );
  };

  const filterArb = fc.record({
    cats: fc.option(fc.subarray([0, 1, 2], { minLength: 1 }), {
      nil: undefined,
    }),
    geo: fc.option(
      fc.record({
        dLat: fc.double({ min: -0.2, max: 0.2, noNaN: true }),
        dLng: fc.double({ min: -0.2, max: 0.2, noNaN: true }),
        radius: fc.integer({ min: 500, max: 40_000 }),
      }),
      { nil: undefined },
    ),
    window: fc.option(
      fc.record({
        from: fc.integer({ min: 0, max: 60 }),
        length: fc.integer({ min: 0, max: 30 }),
      }),
      { nil: undefined },
    ),
    min: fc.option(fc.integer({ min: 0, max: 100 }), { nil: undefined }),
    max: fc.option(fc.integer({ min: 0, max: 100 }), { nil: undefined }),
    tags: fc.option(fc.subarray([0, 1, 2], { minLength: 1 }), {
      nil: undefined,
    }),
  });

  test("Property 8: every returned row satisfies every supplied filter, and no row that fails one is returned", async () => {
    let nonEmpty = 0;
    let withGeo = 0;
    await fc.assert(
      fc.asyncProperty(filterArb, async (filter) => {
        const min =
          filter.min !== undefined && filter.max !== undefined
            ? Math.min(filter.min, filter.max)
            : filter.min;
        const max =
          filter.min !== undefined && filter.max !== undefined
            ? Math.max(filter.min, filter.max)
            : filter.max;
        const center =
          filter.geo === undefined
            ? undefined
            : {
                lat: CENTER.lat + filter.geo.dLat,
                lng: CENTER.lng + filter.geo.dLng,
              };
        // The oracle uses spherical distance and PostGIS the spheroid. Skip radii within 1% of a row distance.
        if (center !== undefined && filter.geo !== undefined) {
          const radius = filter.geo.radius;
          fc.pre(
            pool.every(
              (row) =>
                Math.abs(
                  haversineMeters(center, {
                    lat: row.approxLat,
                    lng: row.approxLng,
                  }) - radius,
                ) >
                radius * 0.01 + 1,
            ),
          );
        }
        const query = new URLSearchParams();
        const wantedCategories = (filter.cats ?? [0, 1, 2]).map(
          (index) => categories[index] as string,
        );
        query.set("categoryCodes", wantedCategories.join(","));
        if (center !== undefined && filter.geo !== undefined) {
          query.set("centerLat", center.lat.toFixed(6));
          query.set("centerLng", center.lng.toFixed(6));
          query.set("radiusMeters", String(filter.geo.radius));
        }
        if (filter.window !== undefined) {
          query.set("pickupFrom", hours(filter.window.from));
          query.set(
            "pickupTo",
            hours(filter.window.from + filter.window.length),
          );
        }
        if (min !== undefined) query.set("minQuantity", String(min));
        if (max !== undefined) query.set("maxQuantity", String(max));
        const wantedTags = (filter.tags ?? []).map(
          (index) => tagNames[index] as string,
        );
        if (wantedTags.length > 0) {
          query.set("requiredHandlingStorageTags", wantedTags.join(","));
        }

        const expected = new Set(
          pool
            .filter((row) => {
              if (row.listingStatus !== "PUBLISHED") return false;
              if (!wantedCategories.includes(row.categoryCode)) return false;
              if (center !== undefined && filter.geo !== undefined) {
                const distance = haversineMeters(center, {
                  lat: row.approxLat,
                  lng: row.approxLng,
                });
                if (distance > filter.geo.radius) return false;
              }
              if (filter.window !== undefined) {
                const from = NOW.getTime() + filter.window.from * 3_600_000;
                const to = from + filter.window.length * 3_600_000;
                const usableEnd = Math.min(
                  Date.parse(row.pickupWindow.to),
                  Date.parse(row.collectionDeadline),
                );
                if (!(
                  Date.parse(row.pickupWindow.from) <= to && usableEnd >= from
                )) {
                  return false;
                }
              }
              if (min !== undefined && row.quantity < min) return false;
              if (max !== undefined && row.quantity > max) return false;
              return wantedTags.every((tag) =>
                row.handlingStorageTags.includes(tag),
              );
            })
            .map((row) => row.donationId),
        );
        const actual = await idsFor(query);
        assert.deepEqual([...actual].sort(), [...expected].sort());
        if (expected.size > 0) nonEmpty += 1;
        if (filter.geo !== undefined) withGeo += 1;
      }),
      { numRuns: NUM_RUNS },
    );
    // The property is not vacuous: filters that return rows, and geographic filters, were exercised.
    assert.ok(nonEmpty >= 3, `only ${String(nonEmpty)} non-empty results`);
    assert.ok(withGeo >= 10, `only ${String(withGeo)} geographic filters`);
  });

  test("Property 9: a row is in a radius result exactly when its PostGIS distance is within the radius, boundary included", async () => {
    const allCategories = categories.join(",");
    const run = async (radius: number): Promise<Set<string>> =>
      idsFor(
        new URLSearchParams({
          categoryCodes: allCategories,
          centerLat: String(CENTER.lat),
          centerLng: String(CENTER.lng),
          radiusMeters: radius.toFixed(6),
        }),
      );
    const published = pool.filter((row) => row.listingStatus === "PUBLISHED");
    assert.ok(published.length > 0, "the pool has reservable rows");
    // Rows placed exactly at the radius: a radius one micrometer above the distance includes the row,
    // a radius one millimeter below excludes it.
    for (const row of published.slice(0, 8)) {
      const distance = poolDistance.get(row.donationId) as number;
      if (distance + 1e-6 <= 100_000) {
        assert.ok(
          (await run(distance + 1e-6)).has(row.donationId),
          "at the radius",
        );
      }
      if (distance - 0.001 > 0) {
        assert.ok(
          !(await run(distance - 0.001)).has(row.donationId),
          "just inside the radius",
        );
      }
    }
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 100, max: 40_000 }),
        async (radius) => {
          const found = await run(radius);
          for (const row of published) {
            const distance = poolDistance.get(row.donationId) as number;
            if (Math.abs(distance - radius) <= 0.001) continue;
            assert.equal(found.has(row.donationId), distance < radius);
          }
          for (const row of pool.filter(
            (candidate) => candidate.listingStatus !== "PUBLISHED",
          )) {
            assert.ok(
              !found.has(row.donationId),
              "a non-reservable row is never returned",
            );
          }
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});

describe("Property 12: recommendations contain only eligible entries", () => {
  const donations: DonationProjectionRecord[] = [];
  const ngos: {
    record: NgoProjectionRecord;
    headers: Record<string, string>;
  }[] = [];

  before(async () => {
    const donationArb = fc.record({
      category: fc.constantFrom(CAT_A, CAT_B, `${CAT_A}-other`),
      quantity: fc.integer({ min: 1, max: 40 }),
      tags: fc.subarray([TAG_COLD, `${TAG_COLD}-unmapped`]),
      dLat: fc.double({ min: -0.08, max: 0.08, noNaN: true }),
      dLng: fc.double({ min: -0.08, max: 0.08, noNaN: true }),
      deadline: fc.double({ min: 0.5, max: 30, noNaN: true }),
    });
    // Three donations that the suite NGO can take, so the properties always meet eligible pairs.
    for (const [quantity, deadline] of [
      [5, 10],
      [10, 12],
      [15, 14],
    ] as const) {
      donations.push(
        await api.seedDonation({
          categoryCode: CAT_A,
          quantity,
          handlingStorageTags: [TAG_COLD],
          pickupWindow: { from: hours(0), to: hours(deadline) },
          collectionDeadline: hours(deadline),
        }),
      );
    }
    for (const row of fc.sample(donationArb, { numRuns: 25 })) {
      donations.push(
        await api.seedDonation({
          categoryCode: row.category,
          quantity: row.quantity,
          handlingStorageTags: row.tags,
          approxLat: CENTER.lat + row.dLat,
          approxLng: CENTER.lng + row.dLng,
          pickupWindow: { from: hours(0), to: hours(row.deadline) },
          collectionDeadline: hours(row.deadline),
        }),
      );
    }
    const ngoArb = fc.record({
      capacity: fc.integer({ min: 5, max: 40 }),
      unit: fc.constantFrom(UNIT, UNIT, UNIT, `${UNIT}-other`),
      ready: fc.boolean(),
      capable: fc.boolean(),
      dLat: fc.double({ min: -0.05, max: 0.05, noNaN: true }),
      dLng: fc.double({ min: -0.05, max: 0.05, noNaN: true }),
      radius: fc.integer({ min: 1000, max: 9000 }),
    });
    // The NGO of the suite is also a verified candidate for every donation, so the oracle includes it.
    ngos.push({ record: baseOrg, headers });
    for (const row of fc.sample(ngoArb, { numRuns: 6 })) {
      const record = await api.seedNgo({
        capacityValue: row.capacity,
        capacityUnit: row.unit,
        readinessFlag: row.ready,
        capabilityCodes: row.capable ? [CAP_COLD] : [],
        serviceAreas: [
          {
            kind: "RADIUS",
            centerLat: CENTER.lat + row.dLat,
            centerLng: CENTER.lng + row.dLng,
            radiusMeters: row.radius,
          },
        ],
      });
      ngos.push({
        record,
        headers: await api.asNgoMember(newUserId(), record.organizationId),
      });
    }
  });

  const policy = (): ReturnType<typeof asPolicy> => {
    const stored = api.policies.rows.find((row) => row.isActive);
    assert.ok(stored);
    return asPolicy(stored);
  };

  test("for an NGO: the items are exactly the ELIGIBLE donations, each scored in 0 to 100 with an explanation, in rank order", async () => {
    let nonEmpty = 0;
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: ngos.length - 1 }),
        async (index) => {
          const ngo = ngos[index] as (typeof ngos)[number];
          const response = await api.request(
            "GET",
            "/api/v1/matches/for-ngo?limit=1000",
            {
              headers: ngo.headers,
            },
          );
          assert.equal(response.status, 200, response.text);
          const body = bodyOf(response);
          assert.equal(body["isReservation"], false);
          const eligible = donations.filter(
            (donation) =>
              evaluateEligibility(donation, ngo.record, policy(), NOW)
                .status === "ELIGIBLE",
          );
          const expected = rankMatches(
            eligible.map((donation) => ({
              organizationId: donation.donationId,
              score: scoreMatch(donation, ngo.record, policy(), NOW),
            })),
            policy(),
          ).map((entry) => entry.organizationId);
          const items = body["items"] as Json[];
          assert.deepEqual(
            items.map((item) => (item["listing"] as Json)["donationId"]),
            expected,
          );
          if (items.length > 0) nonEmpty += 1;
          for (const item of items) {
            const score = item["score"] as Json;
            assert.ok(Number.isInteger(score["score"]));
            assert.ok(
              (score["score"] as number) >= 0 &&
                (score["score"] as number) <= 100,
            );
            assert.ok((score["explanation"] as unknown[]).length > 0);
          }
        },
      ),
      { numRuns: NUM_RUNS },
    );
    assert.ok(nonEmpty >= 1, "no run met an eligible donation");
  });

  test("for a donation: the items are exactly the ELIGIBLE NGOs, in rank order", async () => {
    let nonEmpty = 0;
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: donations.length - 1 }),
        async (index) => {
          const donation = donations[index] as DonationProjectionRecord;
          const response = await api.request(
            "GET",
            `/api/v1/matches/for-donation/${donation.donationId}?limit=1000`,
            { headers: adminHeaders },
          );
          assert.equal(response.status, 200, response.text);
          const eligible = ngos.filter(
            ({ record }) =>
              evaluateEligibility(donation, record, policy(), NOW).status ===
              "ELIGIBLE",
          );
          const expected = rankMatches(
            eligible.map(({ record }) => ({
              organizationId: record.organizationId,
              score: scoreMatch(donation, record, policy(), NOW),
            })),
            policy(),
          ).map((entry) => entry.organizationId);
          const items = bodyOf(response)["items"] as Json[];
          assert.deepEqual(
            items.map((item) => item["organizationId"]),
            expected,
          );
          if (items.length > 0) nonEmpty += 1;
          for (const item of items) {
            const score = item["score"] as Json;
            assert.ok(
              (score["score"] as number) >= 0 &&
                (score["score"] as number) <= 100,
            );
            assert.ok((score["explanation"] as unknown[]).length > 0);
          }
        },
      ),
      { numRuns: NUM_RUNS },
    );
    assert.ok(nonEmpty >= 1, "no run met an eligible NGO");
  });
});

describe("Property 13: an unconfigured policy fails every dependent request closed", () => {
  const requestArb = fc.oneof(
    fc.record({
      kind: fc.constant("marketplace" as const),
      radius: fc.option(fc.integer({ min: 1, max: 90_000 }), {
        nil: undefined,
      }),
      limit: fc.option(fc.integer({ min: 1, max: 500 }), { nil: undefined }),
    }),
    fc.record({ kind: fc.constant("detail" as const) }),
    fc.record({ kind: fc.constant("forNgo" as const) }),
    fc.record({ kind: fc.constant("forDonation" as const) }),
    fc.record({
      kind: fc.constant("evaluate" as const),
      includeScore: fc.boolean(),
      quantity: fc.integer({ min: 1, max: 50 }),
    }),
    fc.record({ kind: fc.constant("active" as const) }),
  );

  test("whatever the endpoint and its valid parameters, with no active version the answer is 503 POLICY_NOT_CONFIGURED and carries no result", async () => {
    const serviceToken = api.serviceToken([
      MATCHING_INTERNAL_SCOPES.evaluate,
      MATCHING_INTERNAL_SCOPES.readPolicy,
    ]);
    await fc.assert(
      fc.asyncProperty(
        requestArb,
        fc.integer({ min: 0, max: 3 }),
        async (request, inactiveVersions) => {
          await withoutActivePolicy(async () => {
            // Versions that exist but are not active leave the state unconfigured too.
            for (let count = 0; count < inactiveVersions; count += 1) {
              await api.policies.create({
                ...testPolicyInput(),
                createdByUserId: "seed",
              });
            }
            try {
              let response;
              switch (request.kind) {
                case "marketplace": {
                  const query = new URLSearchParams();
                  if (request.radius !== undefined) {
                    query.set("centerLat", String(CENTER.lat));
                    query.set("centerLng", String(CENTER.lng));
                    query.set("radiusMeters", String(request.radius));
                  }
                  if (request.limit !== undefined)
                    query.set("limit", String(request.limit));
                  response = await api.request(
                    "GET",
                    `${MARKET}?${query.toString()}`,
                    { headers },
                  );
                  break;
                }
                case "detail":
                  response = await api.request(
                    "GET",
                    `${MARKET}/${randomUUID()}`,
                    { headers },
                  );
                  break;
                case "forNgo":
                  response = await api.request(
                    "GET",
                    "/api/v1/matches/for-ngo",
                    { headers },
                  );
                  break;
                case "forDonation":
                  response = await api.request(
                    "GET",
                    `/api/v1/matches/for-donation/${randomUUID()}`,
                    { headers: adminHeaders },
                  );
                  break;
                case "evaluate":
                  response = await api.request(
                    "POST",
                    "/internal/v1/eligibility/evaluate",
                    {
                      token: serviceToken,
                      body: {
                        donation: {
                          donationId: randomUUID(),
                          aggregateVersion: 1,
                          listingStatus: "PUBLISHED",
                          categoryCode: CAT_A,
                          quantity: request.quantity,
                          unit: UNIT,
                          collectionDeadline: hours(10),
                          pickupWindow: { from: hours(1), to: hours(10) },
                          handlingStorageTags: [TAG_COLD],
                          approxLat: CENTER.lat,
                          approxLng: CENTER.lng,
                          approxPrecisionMeters: 500,
                        },
                        organization: {
                          organizationId: randomUUID(),
                          aggregateVersion: 1,
                          organizationType: "NGO",
                          verificationStatus: "VERIFIED",
                          serviceAreas: [],
                          capabilityCodes: [CAP_COLD],
                        },
                        includeScore: request.includeScore,
                      },
                    },
                  );
                  break;
                case "active":
                  response = await api.request(
                    "GET",
                    "/internal/v1/match-policies/active",
                    {
                      token: serviceToken,
                    },
                  );
                  break;
              }
              assert.equal(
                response.status,
                503,
                `${request.kind}: ${response.text}`,
              );
              assert.equal(errorCodeOf(response), "POLICY_NOT_CONFIGURED");
              for (const key of [
                "score",
                "result",
                "items",
                "listing",
                "eligibility",
              ]) {
                assert.ok(!(key in bodyOf(response)), `${key} present`);
              }
            } finally {
              api.policies.rows.splice(0);
            }
          });
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
