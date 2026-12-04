// PL-006 task 10.5, marketplace area: AC-001 to AC-004, AC-009, AC-015, FS-001 to FS-005, FS-009, FS-012.
// Real PostGIS container and real routers. See tests/helpers/api-harness.ts for what is faked and why.
// All policy values are TEST-ONLY.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { findPrivateData } from "@pantryloop/contracts";
import type { DonationProjectionRecord } from "../src/modules/matching/infrastructure/prisma/donation-projection.repository.ts";
import type { NgoProjectionRecord } from "../src/modules/matching/infrastructure/prisma/ngo-projection.repository.ts";
import {
  CAT_A,
  CAT_B,
  CENTER,
  METERS_PER_DEGREE_LAT,
  TAG_COLD,
  bodyOf,
  createApiHarness,
  errorCodeOf,
  hours,
  newUserId,
  testPolicyInput,
  type ApiHarness,
  type ApiResponse,
  type Json,
} from "./helpers/api-harness.ts";

const MARKET = "/api/v1/marketplace";
const LISTING_KEYS = [
  "approxLocation",
  "categoryCode",
  "collectionDeadline",
  "donationId",
  "handlingStorageTags",
  "pickupWindow",
  "quantity",
  "unit",
];

let api: ApiHarness;
let orgA: NgoProjectionRecord;
let orgB: NgoProjectionRecord;
let headersA: Record<string, string>;
let headersB: Record<string, string>;
const userA = newUserId();
const userB = newUserId();

/** Every donation this file seeds, split by whether the marketplace may show it. */
const reservable = new Set<string>();
const hidden = new Set<string>();

async function seed(
  overrides: Partial<DonationProjectionRecord> = {},
  isReservable = true,
): Promise<DonationProjectionRecord> {
  const row = await api.seedDonation(overrides);
  (isReservable ? reservable : hidden).add(row.donationId);
  return row;
}

const itemsOf = (response: ApiResponse): Json[] =>
  (bodyOf(response)["items"] as Json[]) ?? [];
const idsOf = (response: ApiResponse): string[] =>
  itemsOf(response).map((item) => item["donationId"] as string);

/** Runs `work` with no policy configured, then restores the rows. */
async function withoutPolicy(work: () => Promise<void>): Promise<void> {
  const saved = api.policies.rows.splice(0);
  try {
    await work();
  } finally {
    api.policies.rows.push(...saved);
  }
}

before(async () => {
  api = await createApiHarness();
  await api.policies.seedActive();
  orgA = await api.seedNgo();
  // Org B serves an area about 200 km away, so it is ineligible for donations near the center.
  orgB = await api.seedNgo({
    serviceAreas: [
      {
        kind: "RADIUS",
        centerLat: CENTER.lat + 2,
        centerLng: CENTER.lng,
        radiusMeters: 5000,
      },
    ],
  });
  headersA = await api.asNgoMember(userA, orgA.organizationId);
  headersB = await api.asNgoMember(userB, orgB.organizationId);
});

after(async () => {
  await api.close();
});

describe("GET /api/v1/marketplace: listing (AC-001, AC-015)", () => {
  test("returns reservable listings only, with the public shape and no private field", async () => {
    const open = await seed();
    await seed({ listingStatus: "CANCELLED" }, false);
    await seed({ listingStatus: "PAUSED" }, false);
    await seed({ listingStatus: "RESERVED" }, false);
    await seed({ listingStatus: "COMPLETED" }, false);
    await seed({ listingStatus: "DRAFT" }, false);
    // Deadline before the API clock: no longer reservable.
    await seed(
      {
        collectionDeadline: hours(-2),
        pickupWindow: { from: hours(-5), to: hours(-2) },
      },
      false,
    );
    const response = await api.request("GET", `${MARKET}?limit=100`, {
      headers: headersA,
    });
    assert.equal(response.status, 200);
    // Other test files share the table and may list rows of their own, so judge only the rows seeded here.
    const ids = idsOf(response);
    assert.ok(ids.includes(open.donationId));
    for (const id of hidden) assert.ok(!ids.includes(id), "hidden row listed");
    for (const item of itemsOf(response)) {
      assert.deepEqual(Object.keys(item).sort(), LISTING_KEYS);
      assert.deepEqual(Object.keys(item["approxLocation"] as Json).sort(), [
        "lat",
        "lng",
      ]);
    }
    assert.equal(
      response.headers.get("cache-control"),
      "no-store",
      "caller-specific reads are not cached",
    );
  });

  test("no response carries an exact address, exact coordinates, contact or other internal field (PRV-001)", async () => {
    await seed();
    const list = await api.request("GET", `${MARKET}?limit=100`, {
      headers: headersA,
    });
    assert.deepEqual(findPrivateData(list.json), []);
    for (const forbidden of [
      "address",
      "phone",
      "email",
      "contact",
      "precision",
      "aggregateVersion",
      "sourceEventAt",
      "listingStatus",
    ]) {
      assert.ok(
        !list.text.toLowerCase().includes(forbidden.toLowerCase()),
        `${forbidden} appears in the marketplace body`,
      );
    }
    const own = await seed();
    const detail = await api.request("GET", `${MARKET}/${own.donationId}`, {
      headers: headersA,
    });
    assert.equal(detail.status, 200);
    assert.deepEqual(findPrivateData(detail.json), []);
    assert.ok(!detail.text.includes("sourceEventAt"));
  });
});

describe("GET /api/v1/marketplace: who may call it (AC-002, FS-001, FS-003, FS-012)", () => {
  test("a missing, malformed or wrong-role token is 401 UNAUTHENTICATED", async () => {
    for (const headers of [
      {},
      { authorization: "Bearer not-a-jwt" },
      { authorization: "Basic abc" },
    ]) {
      const response = await api.request("GET", MARKET, { headers });
      assert.equal(response.status, 401);
      assert.equal(errorCodeOf(response), "UNAUTHENTICATED");
    }
  });

  test("a PENDING, REJECTED or SUSPENDED NGO is 403 NGO_NOT_VERIFIED", async () => {
    for (const status of ["PENDING", "REJECTED", "SUSPENDED"] as const) {
      const org = await api.seedNgo({ verificationStatus: status });
      const user = newUserId();
      api.organization.setMembership(user, org.organizationId, {
        organizationStatus: status,
      });
      const headers = {
        authorization: `Bearer ${await api.userToken(user)}`,
        "x-active-organization-id": org.organizationId,
      };
      const list = await api.request("GET", MARKET, { headers });
      assert.equal(list.status, 403, status);
      assert.equal(errorCodeOf(list), "NGO_NOT_VERIFIED");
      const detail = await api.request("GET", `${MARKET}/${randomUUID()}`, {
        headers,
      });
      assert.equal(errorCodeOf(detail), "NGO_NOT_VERIFIED");
    }
  });

  test("the projection and the live snapshot must both say VERIFIED (FR-018)", async () => {
    // Live says SUSPENDED, the projection has not caught up: still blocked.
    const behind = await api.seedNgo({ verificationStatus: "VERIFIED" });
    const user = newUserId();
    api.organization.setMembership(user, behind.organizationId, {
      organizationStatus: "SUSPENDED",
    });
    const headers = {
      authorization: `Bearer ${await api.userToken(user)}`,
      "x-active-organization-id": behind.organizationId,
    };
    assert.equal(
      errorCodeOf(await api.request("GET", MARKET, { headers })),
      "NGO_NOT_VERIFIED",
    );
    // Live says VERIFIED but the projection row is PENDING: blocked until the event arrives.
    const ahead = await api.seedNgo({ verificationStatus: "PENDING" });
    const user2 = newUserId();
    api.organization.setMembership(user2, ahead.organizationId, {
      organizationStatus: "VERIFIED",
    });
    assert.equal(
      errorCodeOf(
        await api.request("GET", MARKET, {
          headers: {
            authorization: `Bearer ${await api.userToken(user2)}`,
            "x-active-organization-id": ahead.organizationId,
          },
        }),
      ),
      "NGO_NOT_VERIFIED",
    );
  });

  test("an NGO with no projection row yet, or a non-NGO membership, is 403 NGO_NOT_VERIFIED", async () => {
    const user = newUserId();
    const orgWithoutRow = randomUUID();
    api.organization.setMembership(user, orgWithoutRow);
    const noRow = await api.request("GET", MARKET, {
      headers: {
        authorization: `Bearer ${await api.userToken(user)}`,
        "x-active-organization-id": orgWithoutRow,
      },
    });
    assert.equal(errorCodeOf(noRow), "NGO_NOT_VERIFIED");
    const donorOrg = await api.seedNgo();
    const donor = newUserId();
    api.organization.setMembership(donor, donorOrg.organizationId, {
      organizationType: "DONOR",
      role: "DONOR_ADMIN",
    });
    const asDonor = await api.request("GET", MARKET, {
      headers: {
        authorization: `Bearer ${await api.userToken(donor)}`,
        "x-active-organization-id": donorOrg.organizationId,
      },
    });
    assert.equal(errorCodeOf(asDonor), "NGO_NOT_VERIFIED");
  });

  test("IDOR: a member of NGO B cannot act as NGO A by sending A's organization id", async () => {
    const asA = await api.request("GET", MARKET, {
      headers: {
        authorization: headersB["authorization"] as string,
        "x-active-organization-id": orgA.organizationId,
      },
    });
    assert.equal(asA.status, 403);
    assert.equal(errorCodeOf(asA), "NGO_NOT_VERIFIED");
    const detail = await api.request("GET", `${MARKET}/${randomUUID()}`, {
      headers: {
        authorization: headersB["authorization"] as string,
        "x-active-organization-id": orgA.organizationId,
      },
    });
    assert.equal(errorCodeOf(detail), "NGO_NOT_VERIFIED");
  });

  test("a missing or oversized active-organization header is 403 FORBIDDEN", async () => {
    const token = `Bearer ${await api.userToken(userA)}`;
    const missing = await api.request("GET", MARKET, {
      headers: { authorization: token },
    });
    assert.equal(errorCodeOf(missing), "FORBIDDEN");
    const huge = await api.request("GET", MARKET, {
      headers: {
        authorization: token,
        "x-active-organization-id": "x".repeat(500),
      },
    });
    assert.equal(errorCodeOf(huge), "FORBIDDEN");
  });

  test("a removed member and a disabled account lose access on the next call", async () => {
    const org = await api.seedNgo();
    const user = newUserId();
    const headers = await api.asNgoMember(user, org.organizationId);
    assert.equal((await api.request("GET", MARKET, { headers })).status, 200);
    api.organization.setAccountStatus(user, "DISABLED");
    assert.equal(
      errorCodeOf(await api.request("GET", MARKET, { headers })),
      "NGO_NOT_VERIFIED",
    );
    api.organization.setAccountStatus(user, "ACTIVE");
    assert.equal((await api.request("GET", MARKET, { headers })).status, 200);
    api.organization.removeMembership(user, org.organizationId);
    assert.equal(
      errorCodeOf(await api.request("GET", MARKET, { headers })),
      "NGO_NOT_VERIFIED",
    );
  });

  test("Organization_Service unavailable fails closed with 503 UPSTREAM_UNAVAILABLE", async () => {
    api.organization.setUnavailable(true);
    try {
      const response = await api.request("GET", MARKET, { headers: headersA });
      assert.equal(response.status, 503);
      assert.equal(errorCodeOf(response), "UPSTREAM_UNAVAILABLE");
    } finally {
      api.organization.setUnavailable(false);
    }
  });
});

describe("GET /api/v1/marketplace: filters (AC-003, AC-004)", () => {
  const offsetLat = (meters: number): number =>
    CENTER.lat + meters / METERS_PER_DEGREE_LAT;

  test("every supplied filter is ANDed, and dropping any one filter admits its violator", async () => {
    const category = `it-api-and-${randomUUID()}`;
    const tags = ["it-and-cold", "it-and-hot"];
    const match = await seed({
      categoryCode: category,
      quantity: 10,
      handlingStorageTags: tags,
    });
    const wrongCategory = await seed({
      categoryCode: `${category}-other`,
      handlingStorageTags: tags,
    });
    const tooMuch = await seed({
      categoryCode: category,
      quantity: 100,
      handlingStorageTags: tags,
    });
    const missingTag = await seed({
      categoryCode: category,
      handlingStorageTags: [tags[0] as string],
    });
    const tooFar = await seed({
      categoryCode: category,
      handlingStorageTags: tags,
      approxLat: offsetLat(5000),
    });
    const wrongWindow = await seed({
      categoryCode: category,
      handlingStorageTags: tags,
      collectionDeadline: hours(40),
      pickupWindow: { from: hours(30), to: hours(40) },
    });
    const base = {
      categoryCodes: `${category}`,
      centerLat: String(CENTER.lat),
      centerLng: String(CENTER.lng),
      radiusMeters: "2000",
      pickupFrom: hours(2),
      pickupTo: hours(5),
      minQuantity: "5",
      maxQuantity: "20",
      requiredHandlingStorageTags: tags.join(","),
      limit: "100",
    };
    const run = async (omit: readonly string[]): Promise<string[]> => {
      const query = new URLSearchParams(
        Object.entries(base).filter(([key]) => !omit.includes(key)),
      );
      const response = await api.request(
        "GET",
        `${MARKET}?${query.toString()}`,
        {
          headers: headersA,
        },
      );
      assert.equal(response.status, 200, response.text);
      return idsOf(response);
    };
    assert.deepEqual(await run([]), [match.donationId]);
    assert.ok(
      (await run(["categoryCodes"])).includes(wrongCategory.donationId),
    );
    assert.ok((await run(["maxQuantity"])).includes(tooMuch.donationId));
    assert.ok(
      (await run(["requiredHandlingStorageTags"])).includes(
        missingTag.donationId,
      ),
    );
    assert.ok(
      (await run(["centerLat", "centerLng", "radiusMeters"])).includes(
        tooFar.donationId,
      ),
    );
    assert.ok(
      (await run(["pickupFrom", "pickupTo"])).includes(wrongWindow.donationId),
    );
    // Repeated keys and comma lists both work for list filters.
    const repeated = await api.request(
      "GET",
      `${MARKET}?categoryCodes=${category}&categoryCodes=${category}-other&limit=100`,
      { headers: headersA },
    );
    assert.deepEqual(
      new Set(idsOf(repeated)),
      new Set([
        match.donationId,
        wrongCategory.donationId,
        tooMuch.donationId,
        missingTag.donationId,
        tooFar.donationId,
        wrongWindow.donationId,
      ]),
    );
  });

  test("the geographic filter includes a point at the radius and excludes one just inside it (AC-004)", async () => {
    const category = `it-api-geo-${randomUUID()}`;
    const target = await seed({
      categoryCode: category,
      approxLat: offsetLat(1500),
    });
    const distance = Number(
      (
        await api.h.mig.query(
          `SELECT public.ST_Distance(approx_location, public.ST_SetSRID(public.ST_MakePoint($2, $3), 4326)::public.geography) AS d
             FROM matching.donation_projection WHERE donation_id = $1`,
          [target.donationId, CENTER.lng, CENTER.lat],
        )
      ).rows[0]?.["d"],
    );
    const within = async (radius: number): Promise<string[]> =>
      idsOf(
        await api.request(
          "GET",
          `${MARKET}?categoryCodes=${category}&centerLat=${String(CENTER.lat)}&centerLng=${String(CENTER.lng)}&radiusMeters=${radius.toFixed(6)}`,
          { headers: headersA },
        ),
      );
    assert.deepEqual(await within(distance + 0.000001), [target.donationId]);
    assert.deepEqual(await within(distance - 0.001), []);
  });

  test("withinMyServiceAreas uses the caller's own mirrored areas, radius and polygon", async () => {
    const category = `it-api-areas-${randomUUID()}`;
    const inside = await seed({ categoryCode: category });
    const outside = await seed({
      categoryCode: category,
      approxLat: offsetLat(40_000),
    });
    const ask = async (headers: Record<string, string>): Promise<string[]> =>
      idsOf(
        await api.request(
          "GET",
          `${MARKET}?categoryCodes=${category}&withinMyServiceAreas=true`,
          { headers },
        ),
      );
    // Org A serves a 5 km radius around the center.
    assert.deepEqual(await ask(headersA), [inside.donationId]);
    // Org B serves an area far away: neither donation is in it.
    assert.deepEqual(await ask(headersB), []);
    // A polygon area around the outside donation.
    const polygonOrg = await api.seedNgo({
      serviceAreas: [
        {
          kind: "POLYGON",
          vertices: [
            { lat: offsetLat(38_000), lng: CENTER.lng - 0.05 },
            { lat: offsetLat(38_000), lng: CENTER.lng + 0.05 },
            { lat: offsetLat(42_000), lng: CENTER.lng + 0.05 },
            { lat: offsetLat(42_000), lng: CENTER.lng - 0.05 },
          ],
        },
      ],
    });
    const polygonUser = newUserId();
    const polygonHeaders = await api.asNgoMember(
      polygonUser,
      polygonOrg.organizationId,
    );
    assert.deepEqual(await ask(polygonHeaders), [outside.donationId]);
  });

  test("the radius ceiling is enforced, and an unset ceiling fails only the radius query", async () => {
    const tooLarge = await api.request(
      "GET",
      `${MARKET}?centerLat=23&centerLng=72.5&radiusMeters=60000`,
      { headers: headersA },
    );
    assert.equal(tooLarge.status, 400);
    assert.equal(errorCodeOf(tooLarge), "VALIDATION_FAILED");

    const unset = await createApiHarness({
      catalog: { listDefaultLimit: 20, listMaxLimit: 100 },
    });
    try {
      await unset.policies.seedActive();
      const org = await unset.seedNgo();
      const headers = await unset.asNgoMember(newUserId(), org.organizationId);
      const radius = await unset.request(
        "GET",
        `${MARKET}?centerLat=23&centerLng=72.5&radiusMeters=1000`,
        { headers },
      );
      assert.equal(radius.status, 503);
      assert.equal(errorCodeOf(radius), "POLICY_NOT_CONFIGURED");
      const plain = await unset.request("GET", MARKET, { headers });
      assert.equal(plain.status, 200, "a query without a radius still works");
    } finally {
      await unset.close();
    }
  });
});

describe("GET /api/v1/marketplace: pagination and validation (FS-005)", () => {
  test("cursor pagination walks every row once in deadline order", async () => {
    const category = `it-api-page-${randomUUID()}`;
    const rows: DonationProjectionRecord[] = [];
    for (const offset of [15, 11, 14, 12, 13]) {
      rows.push(
        await seed({
          categoryCode: category,
          collectionDeadline: hours(offset),
          pickupWindow: { from: hours(1), to: hours(offset) },
        }),
      );
    }
    const expected = [...rows]
      .sort((a, b) => a.collectionDeadline.localeCompare(b.collectionDeadline))
      .map((row) => row.donationId);
    const collected: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const query: URLSearchParams = new URLSearchParams({
        categoryCodes: category,
        limit: "2",
      });
      if (cursor !== null) query.set("cursor", cursor);
      const response = await api.request(
        "GET",
        `${MARKET}?${query.toString()}`,
        {
          headers: headersA,
        },
      );
      assert.equal(response.status, 200);
      collected.push(...idsOf(response));
      cursor = bodyOf(response)["nextCursor"] as string | null;
      pages += 1;
    } while (cursor !== null && pages < 10);
    assert.equal(pages, 3);
    assert.deepEqual(collected, expected);
  });

  test("a limit above the maximum is reduced to it, and the default applies without a limit", async () => {
    const noLimit = await api.request("GET", MARKET, { headers: headersA });
    assert.ok(itemsOf(noLimit).length <= 20);
    const huge = await api.request("GET", `${MARKET}?limit=999999`, {
      headers: headersA,
    });
    assert.equal(huge.status, 200);
    assert.ok(itemsOf(huge).length <= 100);
  });

  test("invalid query or cursor is 400 VALIDATION_FAILED and never echoes the submitted value or key", async () => {
    const secret = "SECRETVALUE";
    const cases = [
      `?bogusKey=${secret}`,
      `?limit=0`,
      `?limit=-1`,
      `?limit=abc${secret}`,
      `?cursor=${secret}`,
      `?centerLat=999&centerLng=72&radiusMeters=10`,
      `?centerLat=23&centerLng=72`,
      `?centerLat=23&centerLng=72&radiusMeters=10&withinMyServiceAreas=true`,
      `?radiusMeters=-5&centerLat=23&centerLng=72`,
      `?pickupFrom=${hours(1)}`,
      `?pickupFrom=${hours(5)}&pickupTo=${hours(1)}`,
      `?pickupFrom=yesterday&pickupTo=today`,
      `?minQuantity=9&maxQuantity=1`,
      `?minQuantity=1e3`,
      `?categoryCodes=`,
      `?withinMyServiceAreas=${secret}`,
    ];
    for (const query of cases) {
      const response = await api.request("GET", `${MARKET}${query}`, {
        headers: headersA,
      });
      assert.equal(response.status, 400, query);
      assert.equal(errorCodeOf(response), "VALIDATION_FAILED", query);
      assert.ok(!response.text.includes(secret), `${query} echoed a value`);
      assert.ok(!response.text.includes("bogusKey"), `${query} echoed a key`);
    }
  });
});

describe("GET /api/v1/marketplace: policy state (AC-009, FR-054)", () => {
  test("with no active policy the list and the detail answer 503 POLICY_NOT_CONFIGURED", async () => {
    const donation = await seed();
    await withoutPolicy(async () => {
      for (const path of [MARKET, `${MARKET}/${donation.donationId}`]) {
        const response = await api.request("GET", path, { headers: headersA });
        assert.equal(response.status, 503, path);
        assert.equal(errorCodeOf(response), "POLICY_NOT_CONFIGURED");
        assert.ok(!("score" in bodyOf(response)));
      }
    });
  });

  test("a stored policy the domain cannot use answers 503 POLICY_NOT_CONFIGURED, not a wrong answer", async () => {
    const donation = await seed();
    const saved = api.policies.rows.splice(0);
    try {
      // A policy row whose weights name a factor the scorer cannot compute (corrupted or legacy row).
      await api.policies.seedActive({
        ...testPolicyInput(),
        scoringWeights: { unknownFactor: 10 },
      });
      const response = await api.request(
        "GET",
        `${MARKET}/${donation.donationId}`,
        { headers: headersA },
      );
      assert.equal(response.status, 503);
      assert.equal(errorCodeOf(response), "POLICY_NOT_CONFIGURED");
    } finally {
      api.policies.rows.splice(0, api.policies.rows.length, ...saved);
    }
  });
});

describe("GET /api/v1/marketplace/{donationId}: detail (FR-017, FR-026)", () => {
  test("an eligible NGO gets its own result and a 0 to 100 score with reasons", async () => {
    const donation = await seed();
    const response = await api.request(
      "GET",
      `${MARKET}/${donation.donationId}`,
      { headers: headersA },
    );
    assert.equal(response.status, 200);
    const body = bodyOf(response);
    assert.deepEqual(Object.keys(body).sort(), [
      "eligibility",
      "listing",
      "policyVersionId",
      "score",
    ]);
    const eligibility = body["eligibility"] as Json;
    assert.equal(eligibility["status"], "ELIGIBLE");
    assert.deepEqual(eligibility["failedChecks"], []);
    const score = body["score"] as Json;
    assert.ok(Number.isInteger(score["score"]));
    assert.ok(
      (score["score"] as number) >= 0 && (score["score"] as number) <= 100,
    );
    assert.ok((score["explanation"] as unknown[]).length > 0);
    assert.equal(score["policyVersionId"], body["policyVersionId"]);
    assert.equal((body["listing"] as Json)["donationId"], donation.donationId);
  });

  test("an ineligible NGO gets stable reason codes with policy text and no score", async () => {
    const donation = await seed({ categoryCode: `${CAT_A}-not-accepted` });
    const response = await api.request(
      "GET",
      `${MARKET}/${donation.donationId}`,
      { headers: headersA },
    );
    assert.equal(response.status, 200);
    const body = bodyOf(response);
    const eligibility = body["eligibility"] as Json;
    assert.equal(eligibility["status"], "INELIGIBLE");
    assert.deepEqual(eligibility["failedChecks"], ["CATEGORY_NOT_ACCEPTED"]);
    assert.deepEqual(eligibility["reasons"], [
      {
        code: "CATEGORY_NOT_ACCEPTED",
        text: "test text for CATEGORY_NOT_ACCEPTED",
      },
    ]);
    assert.ok(!("score" in body));
  });

  test("IDOR: the result is the caller's own, never another NGO's", async () => {
    const donation = await seed({ categoryCode: CAT_B });
    const forA = bodyOf(
      await api.request("GET", `${MARKET}/${donation.donationId}`, {
        headers: headersA,
      }),
    );
    const forB = bodyOf(
      await api.request("GET", `${MARKET}/${donation.donationId}`, {
        headers: headersB,
      }),
    );
    assert.equal((forA["eligibility"] as Json)["status"], "ELIGIBLE");
    assert.equal((forB["eligibility"] as Json)["status"], "INELIGIBLE");
    assert.deepEqual((forB["eligibility"] as Json)["failedChecks"], [
      "SERVICE_AREA_INELIGIBLE",
    ]);
  });

  test("capability and capacity failures are reported by code", async () => {
    const donation = await seed({
      quantity: 500,
      handlingStorageTags: [TAG_COLD],
    });
    const response = bodyOf(
      await api.request("GET", `${MARKET}/${donation.donationId}`, {
        headers: headersA,
      }),
    );
    assert.deepEqual((response["eligibility"] as Json)["failedChecks"], [
      "QUANTITY_CAPACITY_INCOMPATIBLE",
    ]);
  });

  test("an unknown donation is 404 PROJECTION_NOT_FOUND, a non-reservable one 404 NOT_FOUND, a bad id 400", async () => {
    const unknown = await api.request("GET", `${MARKET}/${randomUUID()}`, {
      headers: headersA,
    });
    assert.equal(unknown.status, 404);
    assert.equal(errorCodeOf(unknown), "PROJECTION_NOT_FOUND");
    for (const overrides of [
      { listingStatus: "CANCELLED" as const },
      { listingStatus: "DRAFT" as const },
      {
        collectionDeadline: hours(-1),
        pickupWindow: { from: hours(-3), to: hours(-1) },
      },
    ]) {
      const hiddenRow = await seed(overrides, false);
      const response = await api.request(
        "GET",
        `${MARKET}/${hiddenRow.donationId}`,
        { headers: headersA },
      );
      assert.equal(response.status, 404);
      assert.equal(errorCodeOf(response), "NOT_FOUND");
    }
    const malformed = await api.request("GET", `${MARKET}/not-a-uuid`, {
      headers: headersA,
    });
    assert.equal(malformed.status, 400);
    assert.equal(errorCodeOf(malformed), "VALIDATION_FAILED");
    assert.ok(!malformed.text.includes("not-a-uuid"));
  });

  test("the marketplace is read only: it has no write method", async () => {
    const response = await api.request("POST", MARKET, {
      headers: headersA,
      body: {},
    });
    assert.equal(response.status, 404);
  });
});
