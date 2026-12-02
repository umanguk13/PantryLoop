// PL-006 tasks 10.5 and 8.3, policy area: AC-009, AC-010, AC-019, FR-050 to FR-056, FR-007 (rebuild endpoint).
// Real PostGIS container (audit and outbox rows, projections) and real routers. The policy_version store is
// in memory, see tests/helpers/api-harness.ts for why. Policy values are TEST-ONLY.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { AppError } from "@pantryloop/backend-common";
import { findPrivateData } from "@pantryloop/contracts";
import {
  CAT_A,
  bodyOf,
  createApiHarness,
  errorCodeOf,
  newUserId,
  testPolicyInput,
  type ApiHarness,
  type ApiResponse,
  type Json,
} from "./helpers/api-harness.ts";

const POLICIES = "/api/v1/match-policies";

let api: ApiHarness;
let adminId: string;
let admin: Record<string, string>;
let ngoHeaders: Record<string, string>;

const detailsOf = (response: ApiResponse): Json =>
  ((bodyOf(response)["error"] as Json)["details"] ?? {}) as Json;

async function create(
  body: unknown = testPolicyInput(),
  headers: Record<string, string> = admin,
): Promise<ApiResponse> {
  return api.request("POST", POLICIES, { headers, body });
}

async function createOk(
  overrides: Parameters<typeof testPolicyInput>[0] = {},
): Promise<Json> {
  const response = await create(testPolicyInput(overrides));
  assert.equal(response.status, 201, response.text);
  return bodyOf(response);
}

async function auditRows(
  actor: string,
): Promise<
  { action: string; resource: string; outcome: string; metadata: Json }[]
> {
  const result = await api.h.mig.query(
    `SELECT action, resource, outcome, metadata FROM matching.audit_event
      WHERE actor = $1 ORDER BY occurred_at, id`,
    [actor],
  );
  return result.rows.map((row) => ({
    action: String(row["action"]),
    resource: String(row["resource"]),
    outcome: String(row["outcome"]),
    metadata: row["metadata"] as Json,
  }));
}

before(async () => {
  api = await createApiHarness();
  adminId = newUserId();
  admin = await api.asPlatformAdmin(adminId);
  const org = await api.seedNgo();
  ngoHeaders = await api.asNgoMember(newUserId(), org.organizationId);
});

after(async () => {
  await api.close();
});

describe("who may manage policies (SEC-002, OD-13)", () => {
  test("an anonymous caller is 401 on every route", async () => {
    const id = randomUUID();
    for (const [method, path] of [
      ["GET", POLICIES],
      ["GET", `${POLICIES}/${id}`],
      ["POST", POLICIES],
      ["POST", `${POLICIES}/${id}/activate`],
      ["POST", `${POLICIES}/rebuild-projections?target=donation`],
    ] as const) {
      const response = await api.request(method, path);
      assert.equal(response.status, 401, `${method} ${path}`);
      assert.equal(errorCodeOf(response), "UNAUTHENTICATED");
    }
  });

  test("an NGO member, a donor and a disabled administrator are 403 on every route", async () => {
    const id = randomUUID();
    const disabledId = newUserId();
    const disabled = await api.asPlatformAdmin(disabledId);
    api.organization.setAccountStatus(disabledId, "DISABLED");
    const countBefore = api.rebuildCalls.length;
    for (const headers of [ngoHeaders, disabled]) {
      for (const [method, path] of [
        ["GET", POLICIES],
        ["GET", `${POLICIES}/${id}`],
        ["POST", POLICIES],
        ["POST", `${POLICIES}/${id}/activate`],
        ["POST", `${POLICIES}/rebuild-projections?target=donation`],
      ] as const) {
        const response = await api.request(method, path, {
          headers,
          ...(method === "POST" && { body: testPolicyInput() }),
        });
        assert.equal(response.status, 403, `${method} ${path}`);
        assert.equal(errorCodeOf(response), "FORBIDDEN");
      }
    }
    assert.equal(api.rebuildCalls.length, countBefore, "no rebuild ran");
  });

  test("Organization_Service unavailable fails closed with 503", async () => {
    api.organization.setUnavailable(true);
    try {
      const response = await api.request("GET", POLICIES, { headers: admin });
      assert.equal(response.status, 503);
      assert.equal(errorCodeOf(response), "UPSTREAM_UNAVAILABLE");
    } finally {
      api.organization.setUnavailable(false);
    }
  });
});

describe("POST /api/v1/match-policies (FR-050, FR-055, AC-019)", () => {
  test("creates an inactive version, audited as an admin action", async () => {
    const countBefore = api.policies.rows.length;
    const response = await create();
    assert.equal(response.status, 201, response.text);
    const body = bodyOf(response);
    assert.equal(body["isActive"], false);
    assert.equal(body["createdByUserId"], adminId);
    assert.equal(typeof body["id"], "string");
    assert.equal(api.policies.rows.length, countBefore + 1);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const rows = await auditRows(adminId);
    const created = rows.find(
      (row) =>
        row.action === "POLICY_VERSION_CREATED" &&
        row.metadata["policyVersionId"] === body["id"],
    );
    assert.ok(created, "creation is audited");
    assert.equal(created.outcome, "SUCCESS");
    assert.deepEqual(findPrivateData(rows), []);
  });

  test("a body that omits a required scoring weight is 422 POLICY_VERSION_INCOMPLETE and creates no row", async () => {
    const countBefore = api.policies.rows.length;
    const withoutWeights = Object.fromEntries(
      Object.entries(testPolicyInput()).filter(
        ([key]) => key !== "scoringWeights",
      ),
    );
    const response = await create(withoutWeights);
    assert.equal(response.status, 422);
    assert.equal(errorCodeOf(response), "POLICY_VERSION_INCOMPLETE");
    assert.deepEqual(detailsOf(response)["missingFields"], ["scoringWeights"]);
    assert.equal(api.policies.rows.length, countBefore);
  });

  test("every missing or malformed parameter is reported by field path only", async () => {
    const secret = "SECRETVALUE";
    const cases: { body: unknown; expected: string[] }[] = [
      {
        body: testPolicyInput({ scoringWeights: {} }),
        expected: ["scoringWeights"],
      },
      {
        body: testPolicyInput({ scoringWeights: { distance: -1 } }),
        expected: ["scoringWeights.distance"],
      },
      {
        body: testPolicyInput({
          scoringWeights: { distance: secret as unknown as number },
        }),
        expected: ["scoringWeights.distance"],
      },
      {
        body: { ...testPolicyInput(), eligibilityParameters: undefined },
        expected: [
          "eligibilityParameters.acceptedCategoryCodes",
          "eligibilityParameters.serviceAreaRule.maxRadiusMeters",
          "eligibilityParameters.capacityComparisonRule",
          "eligibilityParameters.handlingStorageMapping",
          "eligibilityParameters.readinessRequiresFlag",
          "eligibilityParameters.minimumLeadTimeSeconds",
        ],
      },
      {
        body: { ...testPolicyInput(), tieBreakers: [{ field: "distance" }] },
        expected: ["tieBreakers[0].direction"],
      },
      {
        body: { ...testPolicyInput(), reasonCodeCatalog: {} },
        expected: [
          "reasonCodeCatalog.ORG_NOT_VERIFIED_OR_DONATION_NOT_RESERVABLE",
          "reasonCodeCatalog.SERVICE_AREA_INELIGIBLE",
          "reasonCodeCatalog.CATEGORY_NOT_ACCEPTED",
          "reasonCodeCatalog.QUANTITY_CAPACITY_INCOMPATIBLE",
          "reasonCodeCatalog.HANDLING_STORAGE_INCOMPATIBLE",
          "reasonCodeCatalog.NOT_COLLECTION_READY",
          "reasonCodeCatalog.DEADLINE_NOT_SUITABLE",
        ],
      },
      {
        // A weight for a factor the scorer cannot compute would make the policy unusable once active.
        body: testPolicyInput({
          scoringWeights: { distance: 1, madeUpFactor: 2 },
        }),
        expected: ["scoringWeights.madeUpFactor"],
      },
    ];
    const countBefore = api.policies.rows.length;
    for (const { body, expected } of cases) {
      const response = await create(body);
      assert.equal(response.status, 422, response.text);
      assert.equal(errorCodeOf(response), "POLICY_VERSION_INCOMPLETE");
      assert.deepEqual(detailsOf(response)["missingFields"], expected);
      assert.ok(
        !response.text.includes(secret),
        "a submitted value was echoed",
      );
    }
    assert.equal(api.policies.rows.length, countBefore, "nothing was created");
  });

  test("a body that is not a JSON object with the known sections is 400 (VALIDATION_FAILED, or BAD_REQUEST from the JSON parser)", async () => {
    const secret = "SECRETVALUE";
    for (const options of [
      { body: [] },
      { body: { ...testPolicyInput(), [secret]: 1 } },
      { body: "text" },
      {},
    ]) {
      const response = await api.request("POST", POLICIES, {
        headers: admin,
        ...options,
      });
      assert.equal(response.status, 400, JSON.stringify(options).slice(0, 40));
      // A bare JSON string is refused by the body parser before validation runs.
      assert.ok(
        ["VALIDATION_FAILED", "BAD_REQUEST"].includes(
          errorCodeOf(response) ?? "",
        ),
      );
      assert.ok(!response.text.includes(secret));
    }
    const malformed = await api.request("POST", POLICIES, {
      headers: admin,
      rawBody: "{ not json",
    });
    assert.equal(malformed.status, 400);
  });
});

describe("read and activate (FR-051 to FR-053, FR-056, AC-009, AC-010)", () => {
  test("with no active policy the marketplace is 503 until one is activated, then the very next request uses it", async () => {
    const org = await api.seedNgo();
    const headers = await api.asNgoMember(newUserId(), org.organizationId);
    const donation = await api.seedDonation({ categoryCode: CAT_A });
    const saved = api.policies.rows.splice(0);
    try {
      const countBefore = await api.request("GET", "/api/v1/marketplace", {
        headers,
      });
      assert.equal(countBefore.status, 503);
      assert.equal(errorCodeOf(countBefore), "POLICY_NOT_CONFIGURED");

      const first = await createOk();
      const second = await createOk({
        scoringWeights: { distance: 10, capacityMatch: 90 },
      });
      // Created, not active: still no policy.
      assert.equal(
        errorCodeOf(
          await api.request("GET", "/api/v1/marketplace", { headers }),
        ),
        "POLICY_NOT_CONFIGURED",
      );

      const scoreUnder = async (): Promise<Json> => {
        const response = await api.request(
          "GET",
          `/api/v1/marketplace/${donation.donationId}`,
          { headers },
        );
        assert.equal(response.status, 200, response.text);
        return bodyOf(response);
      };

      const activateFirst = await api.request(
        "POST",
        `${POLICIES}/${first["id"] as string}/activate`,
        { headers: admin },
      );
      assert.equal(activateFirst.status, 200);
      assert.equal(bodyOf(activateFirst)["isActive"], true);
      assert.equal(typeof bodyOf(activateFirst)["activatedAt"], "string");
      assert.equal(bodyOf(activateFirst)["activatedByUserId"], adminId);
      const underFirst = await scoreUnder();
      assert.equal(underFirst["policyVersionId"], first["id"]);

      await api.request(
        "POST",
        `${POLICIES}/${second["id"] as string}/activate`,
        {
          headers: admin,
        },
      );
      const underSecond = await scoreUnder();
      assert.equal(
        underSecond["policyVersionId"],
        second["id"],
        "no restart needed",
      );
      assert.notEqual(
        (underFirst["score"] as Json)["score"],
        (underSecond["score"] as Json)["score"],
        "the weights differ, so the score differs",
      );

      // The superseded version stays readable, so its earlier score stays explainable (FR-056).
      const old = await api.request(
        "GET",
        `${POLICIES}/${first["id"] as string}`,
        {
          headers: admin,
        },
      );
      assert.equal(old.status, 200);
      assert.equal(bodyOf(old)["isActive"], false);
      assert.deepEqual(bodyOf(old)["scoringWeights"], {
        distance: 60,
        capacityMatch: 40,
      });
      assert.equal(
        (underFirst["score"] as Json)["policyVersionId"],
        bodyOf(old)["id"],
      );

      // Exactly one version is active.
      const list = await api.request("GET", POLICIES, { headers: admin });
      const items = bodyOf(list)["items"] as Json[];
      assert.equal(items.filter((item) => item["isActive"] === true).length, 1);
    } finally {
      api.policies.rows.splice(0, api.policies.rows.length, ...saved);
    }
  });

  test("activating the active version again is a no-op and writes no second audit row", async () => {
    const policy = await createOk();
    const id = policy["id"] as string;
    const url = `${POLICIES}/${id}/activate`;
    assert.equal(
      (await api.request("POST", url, { headers: admin })).status,
      200,
    );
    const again = await api.request("POST", url, { headers: admin });
    assert.equal(again.status, 200);
    assert.equal(bodyOf(again)["isActive"], true);
    const activations = (await auditRows(adminId)).filter(
      (row) =>
        row.action === "POLICY_VERSION_ACTIVATED" &&
        row.metadata["policyVersionId"] === id,
    );
    assert.equal(activations.length, 1);
    assert.ok(
      "previousPolicyVersionId" in
        (activations[0] as { metadata: Json }).metadata,
    );
  });

  test("an unknown version is 404 POLICY_VERSION_NOT_FOUND and a malformed id is 400 (FR-053)", async () => {
    for (const [method, suffix] of [
      ["GET", ""],
      ["POST", "/activate"],
    ] as const) {
      const unknown = await api.request(
        method,
        `${POLICIES}/${randomUUID()}${suffix}`,
        {
          headers: admin,
        },
      );
      assert.equal(unknown.status, 404, `${method} ${suffix}`);
      assert.equal(errorCodeOf(unknown), "POLICY_VERSION_NOT_FOUND");
      const malformed = await api.request(
        method,
        `${POLICIES}/not-a-uuid${suffix}`,
        {
          headers: admin,
        },
      );
      assert.equal(malformed.status, 400);
      assert.equal(errorCodeOf(malformed), "VALIDATION_FAILED");
      assert.ok(!malformed.text.includes("not-a-uuid"));
    }
  });

  test("the list is newest first with cursor pagination and shows every version", async () => {
    const a = await createOk();
    const b = await createOk();
    const c = await createOk();
    const collected: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const query: URLSearchParams = new URLSearchParams({ limit: "2" });
      if (cursor !== null) query.set("cursor", cursor);
      const page = await api.request("GET", `${POLICIES}?${query.toString()}`, {
        headers: admin,
      });
      assert.equal(page.status, 200);
      collected.push(
        ...(bodyOf(page)["items"] as Json[]).map(
          (item) => item["id"] as string,
        ),
      );
      cursor = bodyOf(page)["nextCursor"] as string | null;
      pages += 1;
    } while (cursor !== null && pages < 50);
    assert.equal(new Set(collected).size, collected.length, "no duplicates");
    const positions = [c, b, a].map((item) =>
      collected.indexOf(item["id"] as string),
    );
    assert.ok(positions.every((position) => position >= 0));
    assert.deepEqual(
      [...positions].sort((x, y) => x - y),
      positions,
      "newest first",
    );
    for (const query of ["?limit=0", "?cursor=SECRETVALUE", "?x=SECRETVALUE"]) {
      const response = await api.request("GET", `${POLICIES}${query}`, {
        headers: admin,
      });
      assert.equal(response.status, 400, query);
      assert.ok(!response.text.includes("SECRETVALUE"));
    }
  });

  test("activation is audited with the previous version, and the trail holds no private data", async () => {
    const first = await createOk();
    const second = await createOk();
    for (const policy of [first, second]) {
      await api.request(
        "POST",
        `${POLICIES}/${policy["id"] as string}/activate`,
        {
          headers: admin,
        },
      );
    }
    const rows = await auditRows(adminId);
    const last = rows
      .filter((row) => row.action === "POLICY_VERSION_ACTIVATED")
      .find((row) => row.metadata["policyVersionId"] === second["id"]);
    assert.ok(last);
    assert.equal(last.metadata["previousPolicyVersionId"], first["id"]);
    assert.deepEqual(findPrivateData(rows), []);
  });
});

describe("POST /api/v1/match-policies/rebuild-projections (task 8.3, FR-007)", () => {
  const url = (query: string): string =>
    `${POLICIES}/rebuild-projections${query}`;

  test("a Platform_Admin starts a rebuild of either target: the injected function gets the target and the actor", async () => {
    const start = api.rebuildCalls.length;
    for (const target of ["donation", "organization"] as const) {
      const response = await api.request("POST", url(`?target=${target}`), {
        headers: admin,
      });
      assert.equal(response.status, 202, response.text);
      assert.deepEqual(response.json, { target, status: "ACCEPTED" });
      assert.equal(response.headers.get("cache-control"), "no-store");
    }
    assert.deepEqual(
      api.rebuildCalls
        .slice(start)
        .map((call) => [call.target, call.actor.userId]),
      [
        ["donation", adminId],
        ["organization", adminId],
      ],
    );
    // Audit of the request is the rebuild use case's job (tests/integration/rebuild-projection.test.ts).
  });

  test("an invalid or missing target, or an extra key, is 400 and runs nothing", async () => {
    const start = api.rebuildCalls.length;
    for (const query of [
      "",
      "?target=SECRETVALUE",
      "?target=",
      "?target=donation&target=organization",
      "?target=donation&extra=SECRETVALUE",
      "?target=DONATION",
    ]) {
      const response = await api.request("POST", url(query), {
        headers: admin,
      });
      assert.equal(response.status, 400, query);
      assert.equal(errorCodeOf(response), "VALIDATION_FAILED");
      assert.ok(!response.text.includes("SECRETVALUE"));
    }
    assert.equal(api.rebuildCalls.length, start);
  });

  test("only a Platform_Admin: an NGO member is 403 and nothing runs", async () => {
    const start = api.rebuildCalls.length;
    const response = await api.request("POST", url("?target=donation"), {
      headers: ngoHeaders,
    });
    assert.equal(response.status, 403);
    assert.equal(api.rebuildCalls.length, start);
  });

  test("an AppError from the rebuild keeps its code, any other failure is a safe 500", async () => {
    let failure: unknown = new AppError(
      409,
      "REBUILD_IN_PROGRESS",
      "A rebuild is already running.",
    );
    const failing = await createApiHarness({
      rebuildProjection: () => Promise.reject(failure),
    });
    try {
      const failingAdmin = await failing.asPlatformAdmin(newUserId());
      const conflict = await failing.request("POST", url("?target=donation"), {
        headers: failingAdmin,
      });
      assert.equal(conflict.status, 409);
      assert.equal(errorCodeOf(conflict), "REBUILD_IN_PROGRESS");
      failure = new Error(
        "connection string postgres://user:SECRETVALUE@host/db",
      );
      const crash = await failing.request("POST", url("?target=donation"), {
        headers: failingAdmin,
      });
      assert.equal(crash.status, 500);
      assert.equal(errorCodeOf(crash), "INTERNAL_ERROR");
      assert.ok(!crash.text.includes("SECRETVALUE"));
    } finally {
      await failing.close();
    }
  });
});
