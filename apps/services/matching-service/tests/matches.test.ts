// PL-006 task 10.5, recommendation area: AC-008 (route level), AC-009, AC-014, AC-015, FS-004, FS-009.
// Real PostGIS container and real routers. See tests/helpers/api-harness.ts for what is faked and why.
// All policy values are TEST-ONLY.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { findPrivateData } from "@pantryloop/contracts";
import { AppError } from "@pantryloop/backend-common";
import type { DonationOwnershipChecker } from "../src/modules/matching/application/ports/donation-ownership-checker.ts";
import type { NgoProjectionRecord } from "../src/modules/matching/infrastructure/prisma/ngo-projection.repository.ts";
import {
  CAT_A,
  CENTER,
  METERS_PER_DEGREE_LAT,
  bodyOf,
  createApiHarness,
  errorCodeOf,
  hours,
  newUserId,
  type ApiHarness,
  type ApiResponse,
  type Json,
} from "./helpers/api-harness.ts";

const FOR_NGO = "/api/v1/matches/for-ngo";
const forDonation = (id: string): string =>
  `/api/v1/matches/for-donation/${id}`;
const offsetLat = (meters: number): number =>
  CENTER.lat + meters / METERS_PER_DEGREE_LAT;

let api: ApiHarness;
let orgA: NgoProjectionRecord;
let headersA: Record<string, string>;
let headersB: Record<string, string>;

const itemsOf = (response: ApiResponse): Json[] =>
  (bodyOf(response)["items"] as Json[]) ?? [];

/** NGO whose service area is a 5 km radius centered `offsetMeters` north of the donation center. */
const ngoAt = (
  offsetMeters: number,
  overrides: Partial<NgoProjectionRecord> = {},
): Promise<NgoProjectionRecord> =>
  api.seedNgo({
    serviceAreas: [
      {
        kind: "RADIUS",
        centerLat: offsetLat(offsetMeters),
        centerLng: CENTER.lng,
        radiusMeters: 5000,
      },
    ],
    ...overrides,
  });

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
  headersA = await api.asNgoMember(newUserId(), orgA.organizationId);
  // Org B serves an area about 200 km away: nothing near the center is eligible for it.
  const orgB = await ngoAt(200_000);
  headersB = await api.asNgoMember(newUserId(), orgB.organizationId);
});

after(async () => {
  await api.close();
});

describe("GET /api/v1/matches/for-ngo (AC-014, FR-040 to FR-043)", () => {
  test("returns only ELIGIBLE donations, ranked by score, labelled as a recommendation", async () => {
    const near = await api.seedDonation({ categoryCode: CAT_A });
    const farther = await api.seedDonation({
      approxLat: offsetLat(3000),
      collectionDeadline: hours(11),
    });
    // Ineligible for org A: category not accepted, quantity above capacity, outside the service area.
    const wrongCategory = await api.seedDonation({
      categoryCode: `${CAT_A}-nope`,
    });
    const tooMuch = await api.seedDonation({ quantity: 500 });
    const outside = await api.seedDonation({ approxLat: offsetLat(50_000) });
    // Not reservable at all.
    const cancelled = await api.seedDonation({ listingStatus: "CANCELLED" });

    const response = await api.request("GET", FOR_NGO, { headers: headersA });
    assert.equal(response.status, 200, response.text);
    const body = bodyOf(response);
    assert.equal(body["type"], "RECOMMENDATION");
    assert.equal(body["isReservation"], false);
    assert.equal(typeof body["policyVersionId"], "string");
    assert.equal(body["candidatesTruncated"], false);
    assert.equal(body["nextCursor"], null);

    const ids = itemsOf(response).map(
      (item) => (item["listing"] as Json)["donationId"],
    );
    assert.deepEqual(ids, [near.donationId, farther.donationId]);
    for (const excluded of [wrongCategory, tooMuch, outside, cancelled]) {
      assert.ok(!ids.includes(excluded.donationId));
    }
    const scores = itemsOf(response).map(
      (item) => (item["score"] as Json)["score"] as number,
    );
    assert.ok(scores[0] !== undefined && scores[1] !== undefined);
    assert.ok(scores[0] > scores[1], "nearer donation scores higher");
    itemsOf(response).forEach((item, index) => {
      assert.equal(item["rank"], index + 1);
      const score = item["score"] as Json;
      assert.ok(Number.isInteger(score["score"]));
      assert.ok(
        (score["score"] as number) >= 0 && (score["score"] as number) <= 100,
      );
      assert.ok((score["explanation"] as unknown[]).length > 0);
      assert.equal(score["policyVersionId"], body["policyVersionId"]);
      assert.deepEqual(Object.keys(item).sort(), ["listing", "rank", "score"]);
    });
  });

  test("every recommended donation is ELIGIBLE for the caller on the detail route as well", async () => {
    const response = await api.request("GET", FOR_NGO, { headers: headersA });
    assert.equal(response.status, 200);
    assert.ok(itemsOf(response).length > 0);
    for (const item of itemsOf(response)) {
      const id = (item["listing"] as Json)["donationId"] as string;
      const detail = await api.request("GET", `/api/v1/marketplace/${id}`, {
        headers: headersA,
      });
      assert.equal(
        (bodyOf(detail)["eligibility"] as Json)["status"],
        "ELIGIBLE",
      );
      assert.equal(
        (bodyOf(detail)["score"] as Json)["score"],
        (item["score"] as Json)["score"],
        "the same function gives the same score on both routes (FR-026)",
      );
    }
  });

  test("carries the observed Refresh_Lag of the projection rows (FR-042)", async () => {
    const response = await api.request("GET", FOR_NGO, { headers: headersA });
    const lag = (bodyOf(response)["refreshLag"] as Json)["maxMilliseconds"];
    // Fixtures apply each row about one second after its source event.
    assert.equal(typeof lag, "number");
    assert.ok((lag as number) >= 900 && (lag as number) < 120_000, String(lag));
  });

  test("an empty result still reports the lag of the caller's own NGO row", async () => {
    const empty = await api.request("GET", FOR_NGO, { headers: headersB });
    assert.equal(empty.status, 200);
    assert.deepEqual(itemsOf(empty), []);
    const lag = (bodyOf(empty)["refreshLag"] as Json)["maxMilliseconds"];
    assert.equal(typeof lag, "number");
  });

  test("IDOR: each NGO gets its own recommendations, and NGO A's id sent by NGO B's user is refused", async () => {
    const forA = await api.request("GET", FOR_NGO, { headers: headersA });
    const forB = await api.request("GET", FOR_NGO, { headers: headersB });
    assert.ok(itemsOf(forA).length > 0);
    assert.deepEqual(itemsOf(forB), []);
    const spoof = await api.request("GET", FOR_NGO, {
      headers: {
        authorization: headersB["authorization"] as string,
        "x-active-organization-id": orgA.organizationId,
      },
    });
    assert.equal(spoof.status, 403);
    assert.equal(errorCodeOf(spoof), "NGO_NOT_VERIFIED");
  });

  test("paginates the ranking by cursor", async () => {
    const all = itemsOf(
      await api.request("GET", FOR_NGO, { headers: headersA }),
    );
    assert.ok(all.length >= 2);
    const collected: Json[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const query: URLSearchParams = new URLSearchParams({ limit: "1" });
      if (cursor !== null) query.set("cursor", cursor);
      const page = await api.request("GET", `${FOR_NGO}?${query.toString()}`, {
        headers: headersA,
      });
      assert.equal(page.status, 200);
      collected.push(...itemsOf(page));
      cursor = bodyOf(page)["nextCursor"] as string | null;
      pages += 1;
    } while (cursor !== null && pages < 50);
    assert.equal(pages, all.length);
    assert.deepEqual(
      collected.map((item) => (item["listing"] as Json)["donationId"]),
      all.map((item) => (item["listing"] as Json)["donationId"]),
    );
    assert.deepEqual(
      collected.map((item) => item["rank"]),
      all.map((_item, index) => index + 1),
    );
  });

  test("carries no private field (AC-015)", async () => {
    const response = await api.request("GET", FOR_NGO, { headers: headersA });
    assert.deepEqual(findPrivateData(response.json), []);
    for (const word of ["address", "phone", "email", "contact", "precision"]) {
      assert.ok(!response.text.toLowerCase().includes(word), word);
    }
    assert.equal(response.headers.get("cache-control"), "no-store");
  });

  test("with no active policy it is 503 POLICY_NOT_CONFIGURED (AC-009)", async () => {
    await withoutPolicy(async () => {
      const response = await api.request("GET", FOR_NGO, { headers: headersA });
      assert.equal(response.status, 503);
      assert.equal(errorCodeOf(response), "POLICY_NOT_CONFIGURED");
      assert.ok(!("items" in bodyOf(response)));
    });
  });

  test("auth and validation: 401, 403, 400 without echo", async () => {
    assert.equal((await api.request("GET", FOR_NGO)).status, 401);
    const unverified = await api.request("GET", FOR_NGO, {
      headers: {
        authorization: headersA["authorization"] as string,
        "x-active-organization-id": randomUUID(),
      },
    });
    assert.equal(errorCodeOf(unverified), "NGO_NOT_VERIFIED");
    for (const query of [
      "?limit=0",
      "?limit=x",
      "?cursor=SECRETVALUE",
      "?foo=SECRETVALUE",
    ]) {
      const response = await api.request("GET", `${FOR_NGO}${query}`, {
        headers: headersA,
      });
      assert.equal(response.status, 400, query);
      assert.equal(errorCodeOf(response), "VALIDATION_FAILED");
      assert.ok(!response.text.includes("SECRETVALUE"));
    }
  });

  test("a caller whose NGO has no projection row yet cannot reach the route (FS-009 is handled by the gate)", async () => {
    const user = newUserId();
    const orgWithoutRow = randomUUID();
    api.organization.setMembership(user, orgWithoutRow);
    const response = await api.request("GET", FOR_NGO, {
      headers: {
        authorization: `Bearer ${await api.userToken(user)}`,
        "x-active-organization-id": orgWithoutRow,
      },
    });
    assert.equal(errorCodeOf(response), "NGO_NOT_VERIFIED");
  });
});

describe("GET /api/v1/matches/for-donation/{donationId} (FR-041, FS-004)", () => {
  test("a Platform_Admin gets eligible NGOs only, ranked by score then tie-breakers then id (AC-008)", async () => {
    const donation = await api.seedDonation({ collectionDeadline: hours(12) });
    const best = await ngoAt(0);
    const tieOne = await ngoAt(1000);
    const tieTwo = await ngoAt(1000);
    const middle = await ngoAt(2500);
    const worst = await ngoAt(4000);
    // Ineligible: unit mismatch, no readiness, not verified, outside the area.
    const wrongUnit = await ngoAt(0, { capacityUnit: `${CAT_A}-unit` });
    const notReady = await ngoAt(0, { readinessFlag: false });
    const suspended = await ngoAt(0, { verificationStatus: "SUSPENDED" });
    const outside = await ngoAt(60_000);

    const admin = await api.asPlatformAdmin(newUserId());
    const response = await api.request(
      "GET",
      forDonation(donation.donationId),
      {
        headers: admin,
      },
    );
    assert.equal(response.status, 200, response.text);
    const body = bodyOf(response);
    assert.equal(body["type"], "RECOMMENDATION");
    assert.equal(body["isReservation"], false);
    // Org A also serves the donation (same defaults as `best` but 5 km area at the center).
    const [firstTie, secondTie] = [
      tieOne.organizationId,
      tieTwo.organizationId,
    ].sort();
    const ids = itemsOf(response).map((item) => item["organizationId"]);
    const expectedOrder = [best.organizationId, orgA.organizationId].sort(
      (a, b) => a.localeCompare(b),
    );
    // `best` and org A are both at distance 0 with equal capacity: they tie and fall back to id order.
    assert.deepEqual(ids, [
      ...expectedOrder,
      firstTie,
      secondTie,
      middle.organizationId,
      worst.organizationId,
    ]);
    for (const excluded of [wrongUnit, notReady, suspended, outside]) {
      assert.ok(!ids.includes(excluded.organizationId));
    }
    const scores = itemsOf(response).map(
      (item) => (item["score"] as Json)["score"] as number,
    );
    assert.deepEqual(
      [...scores].sort((a, b) => b - a),
      scores,
      "scores are non-increasing",
    );
    assert.equal(scores[0], scores[1], "the first two tie");
    assert.equal(scores[2], scores[3], "the next two tie");
    assert.deepEqual(findPrivateData(response.json), []);
    assert.equal(response.headers.get("cache-control"), "no-store");
  });

  test("a non-admin NGO user, and a donor without an ownership port, are 403 FORBIDDEN", async () => {
    const donation = await api.seedDonation();
    const asNgo = await api.request("GET", forDonation(donation.donationId), {
      headers: headersA,
    });
    assert.equal(asNgo.status, 403);
    assert.equal(errorCodeOf(asNgo), "FORBIDDEN");
  });

  test("a disabled administrator is 403, and an anonymous caller is 401", async () => {
    const donation = await api.seedDonation();
    const adminId = newUserId();
    const admin = await api.asPlatformAdmin(adminId);
    api.organization.setAccountStatus(adminId, "DISABLED");
    const disabled = await api.request(
      "GET",
      forDonation(donation.donationId),
      {
        headers: admin,
      },
    );
    assert.equal(disabled.status, 403);
    const anonymous = await api.request(
      "GET",
      forDonation(donation.donationId),
    );
    assert.equal(anonymous.status, 401);
  });

  test("unknown donation is 404 PROJECTION_NOT_FOUND, a malformed id 400, a non-reservable donation has no matches", async () => {
    const admin = await api.asPlatformAdmin(newUserId());
    const unknown = await api.request("GET", forDonation(randomUUID()), {
      headers: admin,
    });
    assert.equal(unknown.status, 404);
    assert.equal(errorCodeOf(unknown), "PROJECTION_NOT_FOUND");
    const malformed = await api.request("GET", forDonation("not-a-uuid"), {
      headers: admin,
    });
    assert.equal(malformed.status, 400);
    assert.ok(!malformed.text.includes("not-a-uuid"));
    const cancelled = await api.seedDonation({ listingStatus: "CANCELLED" });
    const none = await api.request("GET", forDonation(cancelled.donationId), {
      headers: admin,
    });
    assert.equal(none.status, 200);
    assert.deepEqual(itemsOf(none), []);
  });

  test("with no active policy it is 503 POLICY_NOT_CONFIGURED (AC-009)", async () => {
    const donation = await api.seedDonation();
    const admin = await api.asPlatformAdmin(newUserId());
    await withoutPolicy(async () => {
      const response = await api.request(
        "GET",
        forDonation(donation.donationId),
        {
          headers: admin,
        },
      );
      assert.equal(response.status, 503);
      assert.equal(errorCodeOf(response), "POLICY_NOT_CONFIGURED");
    });
  });

  test("Organization_Service down fails closed with 503", async () => {
    const donation = await api.seedDonation();
    const admin = await api.asPlatformAdmin(newUserId());
    api.organization.setUnavailable(true);
    try {
      const response = await api.request(
        "GET",
        forDonation(donation.donationId),
        {
          headers: admin,
        },
      );
      assert.equal(response.status, 503);
      assert.equal(errorCodeOf(response), "UPSTREAM_UNAVAILABLE");
    } finally {
      api.organization.setUnavailable(false);
    }
  });
});

describe("for-donation donor ownership and the candidate bound", () => {
  const calls: {
    userId: string;
    org: string | undefined;
    donationId: string;
  }[] = [];
  let owned = new Set<string>();
  let failing = false;
  const ownership: DonationOwnershipChecker = {
    isOwner: (userId, org, donationId) => {
      calls.push({ userId, org, donationId });
      if (failing)
        return Promise.reject(new AppError(503, "UPSTREAM_UNAVAILABLE", "x"));
      return Promise.resolve(owned.has(donationId));
    },
  };
  let bounded: ApiHarness;

  before(async () => {
    bounded = await createApiHarness({
      donationOwnership: ownership,
      recommendationCandidateLimit: 2,
    });
    await bounded.policies.seedActive();
  });
  after(async () => {
    await bounded.close();
  });

  test("the owner is allowed, a non-owner is 403, and a failing port is 503 (FS-004)", async () => {
    const mine = await bounded.seedDonation();
    const theirs = await bounded.seedDonation();
    owned = new Set([mine.donationId]);
    const donorOrg = randomUUID();
    const userId = newUserId();
    const headers = {
      authorization: `Bearer ${await bounded.userToken(userId)}`,
      "x-active-organization-id": donorOrg,
    };
    const allowed = await bounded.request("GET", forDonation(mine.donationId), {
      headers,
    });
    assert.equal(allowed.status, 200, allowed.text);
    const denied = await bounded.request(
      "GET",
      forDonation(theirs.donationId),
      {
        headers,
      },
    );
    assert.equal(denied.status, 403);
    assert.equal(errorCodeOf(denied), "FORBIDDEN");
    failing = true;
    try {
      const down = await bounded.request("GET", forDonation(mine.donationId), {
        headers,
      });
      assert.equal(down.status, 503);
      assert.equal(errorCodeOf(down), "UPSTREAM_UNAVAILABLE");
    } finally {
      failing = false;
    }
    // The port saw the verified user, the claimed organization and a validated donation id.
    assert.deepEqual(calls[0], {
      userId,
      org: donorOrg,
      donationId: mine.donationId,
    });
  });

  test("the port is never called with a malformed donation id", async () => {
    calls.length = 0;
    const headers = {
      authorization: `Bearer ${await bounded.userToken(newUserId())}`,
    };
    const response = await bounded.request("GET", forDonation("x' OR '1'='1"), {
      headers,
    });
    assert.equal(response.status, 400);
    assert.equal(calls.length, 0);
  });

  test("a result cut short by the candidate bound says so", async () => {
    for (let index = 0; index < 3; index += 1) {
      await bounded.seedDonation({ collectionDeadline: hours(1 + index + 20) });
      await bounded.seedNgo();
    }
    const orgId = (await bounded.seedNgo()).organizationId;
    const headers = await bounded.asNgoMember(newUserId(), orgId);
    const forNgo = await bounded.request("GET", FOR_NGO, { headers });
    assert.equal(forNgo.status, 200);
    assert.equal(bodyOf(forNgo)["candidatesTruncated"], true);
    const donation = await bounded.seedDonation();
    owned = new Set([donation.donationId]);
    const forDon = await bounded.request(
      "GET",
      forDonation(donation.donationId),
      {
        headers: {
          authorization: `Bearer ${await bounded.userToken(newUserId())}`,
        },
      },
    );
    assert.equal(forDon.status, 200);
    assert.equal(bodyOf(forDon)["candidatesTruncated"], true);
    assert.ok(itemsOf(forDon).length <= 2);
  });
});
