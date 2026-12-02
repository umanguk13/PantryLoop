// PL-006 task 10.5, internal area: AC-005, AC-006, AC-007, AC-009, AC-017, AC-018, AC-020, SEC-003, SEC-004,
// SEC-008, FS-006, FS-010, FS-011. Real routers and the real PostGIS container (the SQL log proves that no
// projection table is read). The policy store is in memory, see tests/helpers/api-harness.ts. TEST-ONLY values.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { findPrivateData } from "@pantryloop/contracts";
import {
  CAP_COLD,
  CAT_A,
  CENTER,
  MATCHING_INTERNAL_SCOPES,
  TAG_COLD,
  UNIT,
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

const EVALUATE = "/internal/v1/eligibility/evaluate";
const ACTIVE = "/internal/v1/match-policies/active";

let api: ApiHarness;
let evaluateToken: string;
let readPolicyToken: string;
let activePolicyId: string;

function donation(overrides: Json = {}): Json {
  return {
    donationId: randomUUID(),
    aggregateVersion: 1,
    listingStatus: "PUBLISHED",
    categoryCode: CAT_A,
    quantity: 10,
    unit: UNIT,
    collectionDeadline: hours(10),
    pickupWindow: { from: hours(1), to: hours(10) },
    handlingStorageTags: [TAG_COLD],
    approxLat: CENTER.lat,
    approxLng: CENTER.lng,
    approxPrecisionMeters: 500,
    ...overrides,
  };
}

function organization(overrides: Json = {}): Json {
  return {
    organizationId: randomUUID(),
    aggregateVersion: 1,
    organizationType: "NGO",
    verificationStatus: "VERIFIED",
    serviceAreas: [
      {
        kind: "RADIUS",
        centerLat: CENTER.lat,
        centerLng: CENTER.lng,
        radiusMeters: 5000,
      },
    ],
    capabilityCodes: [CAP_COLD],
    capacityValue: 20,
    capacityUnit: UNIT,
    readinessFlag: true,
    ...overrides,
  };
}

const evaluate = (
  body: unknown,
  token: string | null = evaluateToken,
): Promise<ApiResponse> =>
  api.request("POST", EVALUATE, {
    ...(token !== null && { token }),
    body,
  });

const resultOf = (response: ApiResponse): Json =>
  bodyOf(response)["result"] as Json;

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
  activePolicyId = (await api.policies.seedActive()).id;
  evaluateToken = api.serviceToken([MATCHING_INTERNAL_SCOPES.evaluate]);
  readPolicyToken = api.serviceToken([MATCHING_INTERNAL_SCOPES.readPolicy]);
});

after(async () => {
  await api.close();
});

describe("who may call the internal API (SEC-003, FS-010, FS-011, AC-018)", () => {
  test("a user token, a missing scope and a wrong audience are 403 FORBIDDEN", async () => {
    const userToken = await api.userToken(newUserId());
    const noScope = api.serviceToken([]);
    const wrongScope = api.serviceToken([MATCHING_INTERNAL_SCOPES.readPolicy]);
    const wrongAudience = api.serviceToken(
      [MATCHING_INTERNAL_SCOPES.evaluate],
      {
        audience: "donation-service",
      },
    );
    const body = { donation: donation(), organization: organization() };
    for (const token of [userToken, noScope, wrongScope, wrongAudience]) {
      const response = await evaluate(body, token);
      assert.equal(response.status, 403);
      assert.equal(errorCodeOf(response), "FORBIDDEN");
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.ok(!("result" in bodyOf(response)));
    }
    // The policy route needs its own scope: the evaluate scope is not enough.
    const active = await api.request("GET", ACTIVE, { token: evaluateToken });
    assert.equal(active.status, 403);
    const asUser = await api.request("GET", ACTIVE, { token: userToken });
    assert.equal(asUser.status, 403);
  });

  test("a missing, unknown or malformed token is 401 UNAUTHENTICATED", async () => {
    for (const token of [null, "unknown-token", "x.y.z"]) {
      const response = await evaluate(
        { donation: donation(), organization: organization() },
        token,
      );
      assert.equal(response.status, 401, String(token));
      assert.equal(errorCodeOf(response), "UNAUTHENTICATED");
      assert.equal(response.headers.get("cache-control"), "no-store");
    }
    const active = await api.request("GET", ACTIVE);
    assert.equal(active.status, 401);
  });

  test("a service token does not open the public API", async () => {
    const response = await api.request("GET", "/api/v1/marketplace", {
      token: evaluateToken,
    });
    assert.equal(response.status, 401);
  });
});

describe("POST /internal/v1/eligibility/evaluate (FR-020 to FR-026)", () => {
  test("AC-006: all six checks pass, so ELIGIBLE with an empty list and, on request, a 0 to 100 score with reasons", async () => {
    const response = await evaluate({
      donation: donation(),
      organization: organization(),
      includeScore: true,
    });
    assert.equal(response.status, 200, response.text);
    assert.deepEqual(resultOf(response), {
      status: "ELIGIBLE",
      failedChecks: [],
    });
    const score = bodyOf(response)["score"] as Json;
    assert.ok(Number.isInteger(score["score"]));
    assert.ok(
      (score["score"] as number) >= 0 && (score["score"] as number) <= 100,
    );
    assert.ok((score["explanation"] as unknown[]).length > 0);
    assert.equal(score["policyVersionId"], activePolicyId);
    assert.equal(bodyOf(response)["policyVersionId"], activePolicyId);
    assert.equal(response.headers.get("cache-control"), "no-store");
  });

  test("scoring is skipped unless requested, even when ELIGIBLE", async () => {
    for (const extra of [{}, { includeScore: false }]) {
      const response = await evaluate({
        donation: donation(),
        organization: organization(),
        ...extra,
      });
      assert.equal(response.status, 200);
      assert.equal(resultOf(response)["status"], "ELIGIBLE");
      assert.ok(!("score" in bodyOf(response)));
    }
  });

  test("AC-005: a failed service-area check is INELIGIBLE with that reason code and no score", async () => {
    const response = await evaluate({
      donation: donation({ approxLat: CENTER.lat + 1 }),
      organization: organization(),
      includeScore: true,
    });
    assert.equal(response.status, 200);
    assert.deepEqual(resultOf(response), {
      status: "INELIGIBLE",
      failedChecks: ["SERVICE_AREA_INELIGIBLE"],
    });
    assert.ok(!("score" in bodyOf(response)));
  });

  test("every failed check is listed in the fixed order (FR-021, FR-023)", async () => {
    const response = await evaluate({
      donation: donation({
        approxLat: CENTER.lat + 1,
        categoryCode: `${CAT_A}-nope`,
        quantity: 500,
        handlingStorageTags: ["it-unmapped-tag"],
        collectionDeadline: hours(0.5),
        pickupWindow: { from: hours(0), to: hours(0.5) },
      }),
      organization: organization({ readinessFlag: false }),
    });
    assert.deepEqual(resultOf(response)["failedChecks"], [
      "SERVICE_AREA_INELIGIBLE",
      "CATEGORY_NOT_ACCEPTED",
      "QUANTITY_CAPACITY_INCOMPATIBLE",
      "HANDLING_STORAGE_INCOMPATIBLE",
      "NOT_COLLECTION_READY",
      "DEADLINE_NOT_SUITABLE",
    ]);
  });

  test("AC-007: an organization that is not VERIFIED, or a donation that is not reservable, fails the precondition only", async () => {
    const everythingElseFails = {
      approxLat: CENTER.lat + 1,
      categoryCode: `${CAT_A}-nope`,
      quantity: 500,
    };
    const cases: Json[] = [
      {
        donation: donation(everythingElseFails),
        organization: organization({ verificationStatus: "PENDING" }),
      },
      {
        donation: donation(everythingElseFails),
        organization: organization({ verificationStatus: "SUSPENDED" }),
      },
      {
        donation: donation({
          ...everythingElseFails,
          listingStatus: "RESERVED",
        }),
        organization: organization(),
      },
      {
        donation: donation({
          ...everythingElseFails,
          collectionDeadline: hours(-1),
          pickupWindow: { from: hours(-3), to: hours(-1) },
        }),
        organization: organization(),
      },
    ];
    for (const body of cases) {
      const response = await evaluate({ ...body, includeScore: true });
      assert.equal(response.status, 200);
      assert.deepEqual(resultOf(response), {
        status: "INELIGIBLE",
        failedChecks: ["ORG_NOT_VERIFIED_OR_DONATION_NOT_RESERVABLE"],
      });
      assert.ok(!("score" in bodyOf(response)));
    }
  });

  test("AC-020: identical input gives an identical result and score", async () => {
    const body = {
      donation: donation(),
      organization: organization(),
      includeScore: true,
    };
    const first = await evaluate(body);
    const second = await evaluate(body);
    assert.deepEqual(first.json, second.json);
  });

  test("AC-017: only the request snapshots and the policy row are used, never a projection table", async () => {
    // The projection says the donation is CANCELLED and the NGO is SUSPENDED. The request says otherwise.
    const projected = await api.seedDonation({ listingStatus: "CANCELLED" });
    const projectedNgo = await api.seedNgo({ verificationStatus: "SUSPENDED" });
    api.clearSql();
    const response = await evaluate({
      donation: donation({ donationId: projected.donationId }),
      organization: organization({
        organizationId: projectedNgo.organizationId,
      }),
      includeScore: true,
    });
    assert.equal(response.status, 200);
    assert.equal(
      resultOf(response)["status"],
      "ELIGIBLE",
      "the body wins over the projection",
    );
    const projectionSql = api.sql.filter((statement) =>
      /donation_projection|ngo_projection/.test(statement),
    );
    assert.deepEqual(projectionSql, [], "no query touched a projection table");

    // Positive control: the log does see projection queries made by the marketplace.
    const org = await api.seedNgo();
    const headers = await api.asNgoMember(newUserId(), org.organizationId);
    api.clearSql();
    await api.request("GET", "/api/v1/marketplace", { headers });
    assert.ok(
      api.sql.some((statement) => /donation_projection/.test(statement)),
      "the SQL log records projection reads",
    );
  });

  test("the response carries no private field and the route is not part of the public prefixes", async () => {
    const response = await evaluate({
      donation: donation(),
      organization: organization(),
      includeScore: true,
    });
    assert.deepEqual(findPrivateData(response.json), []);
    const publicCall = await api.request(
      "POST",
      "/api/v1/eligibility/evaluate",
      {
        token: evaluateToken,
        body: {},
      },
    );
    assert.equal(publicCall.status, 404);
  });
});

describe("policy selection (FR-051, FR-053, FR-054, AC-009)", () => {
  test("a named version is used instead of the active one, and an unknown one is 404", async () => {
    const other = await api.policies.create({
      ...testPolicyInput({
        eligibilityParameters: {
          ...testPolicyInput().eligibilityParameters,
          acceptedCategoryCodes: ["it-only-this-category"],
        },
      }),
      createdByUserId: "seed",
    });
    const body = { donation: donation(), organization: organization() };
    const underActive = await evaluate(body);
    assert.equal(resultOf(underActive)["status"], "ELIGIBLE");
    const underNamed = await evaluate({ ...body, policyVersionId: other.id });
    assert.equal(bodyOf(underNamed)["policyVersionId"], other.id);
    assert.deepEqual(resultOf(underNamed)["failedChecks"], [
      "CATEGORY_NOT_ACCEPTED",
    ]);

    const missing = await evaluate({ ...body, policyVersionId: randomUUID() });
    assert.equal(missing.status, 404);
    assert.equal(errorCodeOf(missing), "POLICY_VERSION_NOT_FOUND");
    assert.equal(missing.headers.get("cache-control"), "no-store");
  });

  test("with no active policy both routes are 503 POLICY_NOT_CONFIGURED and return no result", async () => {
    await withoutPolicy(async () => {
      const response = await evaluate({
        donation: donation(),
        organization: organization(),
        includeScore: true,
      });
      assert.equal(response.status, 503);
      assert.equal(errorCodeOf(response), "POLICY_NOT_CONFIGURED");
      assert.ok(
        !("result" in bodyOf(response)) && !("score" in bodyOf(response)),
      );
      assert.equal(response.headers.get("cache-control"), "no-store");
      const active = await api.request("GET", ACTIVE, {
        token: readPolicyToken,
      });
      assert.equal(active.status, 503);
      assert.equal(errorCodeOf(active), "POLICY_NOT_CONFIGURED");
    });
  });

  test("a named version needs no active policy", async () => {
    const saved = api.policies.rows.splice(0);
    try {
      const created = await api.policies.create({
        ...testPolicyInput(),
        createdByUserId: "seed",
      });
      const response = await evaluate({
        donation: donation(),
        organization: organization(),
        policyVersionId: created.id,
      });
      assert.equal(response.status, 200);
      assert.equal(bodyOf(response)["policyVersionId"], created.id);
    } finally {
      api.policies.rows.splice(0, api.policies.rows.length, ...saved);
    }
  });
});

describe("GET /internal/v1/match-policies/active", () => {
  test("returns the id of the active policy and nothing else, no-store", async () => {
    const response = await api.request("GET", ACTIVE, {
      token: readPolicyToken,
    });
    assert.equal(response.status, 200);
    assert.deepEqual(response.json, { policyVersionId: activePolicyId });
    assert.equal(response.headers.get("cache-control"), "no-store");
  });

  test("follows an activation at once", async () => {
    const next = await api.policies.create({
      ...testPolicyInput(),
      createdByUserId: "seed",
    });
    await api.policies.activate(next.id, "seed");
    try {
      const response = await api.request("GET", ACTIVE, {
        token: readPolicyToken,
      });
      assert.deepEqual(response.json, { policyVersionId: next.id });
    } finally {
      await api.policies.activate(activePolicyId, "seed");
    }
  });
});

describe("request validation at the boundary (NFR-003, SEC-004, PRV-001)", () => {
  const secret = "SECRETVALUE";

  test("a snapshot with a field outside the contract, such as an address or contact, is refused and not echoed", async () => {
    const cases: Json[] = [
      {
        donation: donation({ exactAddress: secret }),
        organization: organization(),
      },
      {
        donation: donation({ privateLat: 23.1 }),
        organization: organization(),
      },
      {
        donation: donation(),
        organization: organization({ contactPhone: secret }),
      },
      {
        donation: donation(),
        organization: organization({ contactEmail: "a@b.example" }),
      },
      { donation: donation(), organization: organization(), [secret]: 1 },
      {
        donation: donation({
          pickupWindow: { from: hours(1), to: hours(2), address: secret },
        }),
        organization: organization(),
      },
      {
        donation: donation(),
        organization: organization({
          serviceAreas: [
            {
              kind: "RADIUS",
              centerLat: 23,
              centerLng: 72,
              radiusMeters: 1,
              street: secret,
            },
          ],
        }),
      },
    ];
    for (const body of cases) {
      const response = await evaluate(body);
      assert.equal(response.status, 400, JSON.stringify(body).slice(0, 60));
      assert.equal(errorCodeOf(response), "VALIDATION_FAILED");
      assert.ok(
        !response.text.includes(secret),
        "a submitted value or key was echoed",
      );
      assert.ok(!response.text.includes("a@b.example"));
      assert.equal(response.headers.get("cache-control"), "no-store");
    }
  });

  test("missing, mistyped and out-of-range values are 400 with paths only", async () => {
    const cases: Json[] = [
      {},
      { donation: donation() },
      { organization: organization() },
      {
        donation: donation({ quantity: secret }),
        organization: organization(),
      },
      { donation: donation({ quantity: 0 }), organization: organization() },
      { donation: donation({ approxLat: 91 }), organization: organization() },
      { donation: donation({ approxLng: -181 }), organization: organization() },
      {
        donation: donation({ collectionDeadline: "tomorrow" }),
        organization: organization(),
      },
      {
        donation: donation({ listingStatus: "LIVE" }),
        organization: organization(),
      },
      {
        donation: donation(),
        organization: organization({ organizationType: "DONOR" }),
      },
      {
        donation: donation(),
        organization: organization({ verificationStatus: "OK" }),
      },
      {
        donation: donation(),
        organization: organization({
          serviceAreas: [{ kind: "POLYGON", vertices: [] }],
        }),
      },
      {
        donation: donation(),
        organization: organization(),
        includeScore: "yes",
      },
      {
        donation: donation(),
        organization: organization(),
        policyVersionId: "not-a-uuid",
      },
    ];
    for (const body of cases) {
      const response = await evaluate(body);
      assert.equal(response.status, 400, JSON.stringify(body).slice(0, 80));
      assert.equal(errorCodeOf(response), "VALIDATION_FAILED");
      assert.ok(!response.text.includes(secret));
      assert.ok(!response.text.includes("not-a-uuid"));
    }
    const malformed = await api.request("POST", EVALUATE, {
      token: evaluateToken,
      rawBody: "{ not json",
    });
    assert.equal(malformed.status, 400);
    assert.equal(malformed.headers.get("cache-control"), "no-store");
  });

  test("a polygon service area and optional capacity fields are accepted", async () => {
    const response = await evaluate({
      donation: donation(),
      organization: organization({
        serviceAreas: [
          {
            kind: "POLYGON",
            vertices: [
              { lat: CENTER.lat - 0.05, lng: CENTER.lng - 0.05 },
              { lat: CENTER.lat - 0.05, lng: CENTER.lng + 0.05 },
              { lat: CENTER.lat + 0.05, lng: CENTER.lng + 0.05 },
              { lat: CENTER.lat + 0.05, lng: CENTER.lng - 0.05 },
            ],
          },
        ],
      }),
      includeScore: true,
    });
    assert.equal(response.status, 200, response.text);
    assert.equal(resultOf(response)["status"], "ELIGIBLE");
    const noCapacity = await evaluate({
      donation: donation(),
      organization: Object.fromEntries(
        Object.entries(organization()).filter(
          ([key]) => key !== "capacityValue" && key !== "capacityUnit",
        ),
      ),
    });
    assert.deepEqual(resultOf(noCapacity)["failedChecks"], [
      "QUANTITY_CAPACITY_INCOMPATIBLE",
    ]);
  });
});
