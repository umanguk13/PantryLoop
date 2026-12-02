// PL-006 task 11.3 (API-004, API-005; AC-015 shape part): OpenAPI contract tests.
//  1. Every documented public and internal operation is exercised through the real composed app (`createApp`
//     with the real routers and use cases, local Compose PostgreSQL as matching_rt, in-memory policy store and
//     Organization stub, as in tests/helpers/api-harness.ts). Each response (status, headers, body) is validated
//     against openapi.yaml.
//  2. The routes mounted on the composed Express app equal the documented routes, in both directions.
//  3. Every documented response status is produced at least once and every operation produced a 2xx.
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import { loadConfig } from "@pantryloop/backend-common";
import { createApp } from "../../src/app.ts";
import { serviceConfigSchema } from "../../src/config/config.ts";
import { createObservability } from "../../src/observability/observability.ts";
import {
  CAT_A,
  MATCHING_INTERNAL_SCOPES,
  createApiHarness,
  newUserId,
  testPolicyInput,
  type ApiHarness,
} from "../helpers/api-harness.ts";
import {
  conformanceErrors,
  documentedOperations,
  documentedRoutes,
  mountedRoutes,
} from "./openapi-support.ts";

let api: ApiHarness;
let server: Server;
let baseUrl: string;
let app: ReturnType<typeof createApp>;

/** documented operation key to the statuses seen in this run */
const seen = new Map<string, Set<number>>();

interface Reply {
  status: number;
  body: Record<string, unknown>;
  headers: Headers;
}

interface Options {
  headers?: Record<string, string>;
  body?: unknown;
  rawBody?: string;
}

before(async () => {
  api = await createApiHarness();
  const config = loadConfig(serviceConfigSchema, {
    SERVICE_NAME: "matching-service",
    PORT: "3003",
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
  });
  const { logger, metrics } = createObservability(config);
  app = createApp({
    config,
    logger,
    metrics,
    checks: [],
    isShuttingDown: () => false,
    matchingApi: api.routers,
  });
  server = await new Promise<Server>((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  baseUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});

after(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await api.close();
});

/** Sends one request and fails the test when the response does not conform to openapi.yaml. */
async function call(
  method: string,
  path: string,
  options: Options = {},
): Promise<Reply> {
  const headers: Record<string, string> = { ...options.headers };
  let body: string | undefined;
  if (options.rawBody !== undefined) {
    body = options.rawBody;
    headers["content-type"] = "application/json";
  } else if (options.body !== undefined) {
    body = JSON.stringify(options.body);
    headers["content-type"] = "application/json";
  }
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body }),
  });
  const text = await response.text();
  const urlPath = path.split("?")[0] ?? path;
  const { operation, errors } = conformanceErrors(method, urlPath, {
    status: response.status,
    headers: response.headers,
    text,
  });
  assert.deepEqual(
    errors,
    [],
    `${method} ${path} -> ${String(response.status)}: ${text.slice(0, 300)}`,
  );
  if (operation !== undefined) {
    const key = `${operation.method} ${operation.path}`;
    const statuses = seen.get(key) ?? new Set<number>();
    statuses.add(response.status);
    seen.set(key, statuses);
  }
  return {
    status: response.status,
    body:
      text.length === 0 || !text.startsWith("{")
        ? {}
        : (JSON.parse(text) as Record<string, unknown>),
    headers: response.headers,
  };
}

const errorCode = (reply: Reply): unknown =>
  (reply.body["error"] as { code?: unknown } | undefined)?.code;

const NIL_UUID = "00000000-0000-4000-8000-000000000000";
const M = "/api/v1/marketplace";
const MATCHES = "/api/v1/matches";
const P = "/api/v1/match-policies";

describe("every documented route answers as documented (API-004, API-005)", () => {
  test("operational routes", async () => {
    assert.equal((await call("GET", "/health")).status, 200);
    assert.equal((await call("GET", "/ready")).status, 200);
    assert.equal((await call("GET", "/metrics")).status, 200);
  });

  test("without an active policy version every dependent route fails closed", async () => {
    const ngo = await api.seedNgo();
    const headers = await api.asNgoMember(newUserId(), ngo.organizationId);
    const search = await call("GET", M, { headers });
    assert.equal(search.status, 503);
    assert.equal(errorCode(search), "POLICY_NOT_CONFIGURED");
    assert.equal(search.headers.get("cache-control"), "no-store");
    const active = await call("GET", "/internal/v1/match-policies/active", {
      headers: {
        authorization: `Bearer ${api.serviceToken([MATCHING_INTERNAL_SCOPES.readPolicy])}`,
      },
    });
    assert.equal(active.status, 503);
    assert.equal(errorCode(active), "POLICY_NOT_CONFIGURED");
  });

  test("policy administration: create, list, read, activate, rebuild, and their errors", async () => {
    const admin = await api.asPlatformAdmin(newUserId());
    const created = await call("POST", P, {
      headers: admin,
      body: testPolicyInput(),
    });
    assert.equal(created.status, 201);
    assert.equal(created.body["isActive"], false);
    const id = created.body["id"] as string;

    assert.equal(
      (await call("GET", `${P}?limit=1`, { headers: admin })).status,
      200,
    );
    assert.equal(
      (await call("GET", `${P}/${id}`, { headers: admin })).status,
      200,
    );

    const activated = await call("POST", `${P}/${id}/activate`, {
      headers: admin,
    });
    assert.equal(activated.status, 200);
    assert.equal(activated.body["isActive"], true);

    const unknown = await call("GET", `${P}/${NIL_UUID}`, { headers: admin });
    assert.equal(unknown.status, 404);
    assert.equal(errorCode(unknown), "POLICY_VERSION_NOT_FOUND");
    assert.equal(
      (await call("POST", `${P}/${NIL_UUID}/activate`, { headers: admin }))
        .status,
      404,
    );
    assert.equal(
      (await call("GET", `${P}/not-a-uuid`, { headers: admin })).status,
      400,
    );

    const incomplete = await call("POST", P, {
      headers: admin,
      body: { scoringWeights: { distance: 1 } },
    });
    assert.equal(incomplete.status, 422);
    assert.equal(errorCode(incomplete), "POLICY_VERSION_INCOMPLETE");
    assert.equal(
      (await call("POST", P, { headers: admin, body: { address: "x" } }))
        .status,
      400,
    );
    const tooLarge = await call("POST", P, {
      headers: admin,
      rawBody: `{"note":"${"x".repeat(70_000)}"}`,
    });
    assert.equal(tooLarge.status, 413);
    assert.equal(errorCode(tooLarge), "PAYLOAD_TOO_LARGE");

    const rebuild = await call(
      "POST",
      `${P}/rebuild-projections?target=donation`,
      {
        headers: admin,
      },
    );
    assert.equal(rebuild.status, 202);
    assert.deepEqual(rebuild.body, { target: "donation", status: "ACCEPTED" });
    assert.equal(
      (
        await call("POST", `${P}/rebuild-projections?target=other`, {
          headers: admin,
        })
      ).status,
      400,
    );

    // Authentication and role errors.
    assert.equal((await call("GET", P)).status, 401);
    const ngo = await api.seedNgo();
    const ngoHeaders = await api.asNgoMember(newUserId(), ngo.organizationId);
    const forbidden = await call("GET", P, { headers: ngoHeaders });
    assert.equal(forbidden.status, 403);
    assert.equal(errorCode(forbidden), "FORBIDDEN");
  });

  test("marketplace and recommendations", async () => {
    const ngo = await api.seedNgo();
    const donation = await api.seedDonation();
    const headers = await api.asNgoMember(newUserId(), ngo.organizationId);

    const list = await call(
      "GET",
      `${M}?categoryCodes=${CAT_A}&limit=5&withinMyServiceAreas=true`,
      { headers },
    );
    assert.equal(list.status, 200);
    assert.ok(Array.isArray(list.body["items"]));
    const geo = await call(
      "GET",
      `${M}?centerLat=23&centerLng=72.5&radiusMeters=3000&minQuantity=1&maxQuantity=100&pickupFrom=2040-01-01T00:00:00Z&pickupTo=2040-01-02T00:00:00Z`,
      { headers },
    );
    assert.equal(geo.status, 200);
    assert.equal((await call("GET", `${M}?limit=1`, { headers })).status, 200);
    assert.equal(
      (await call("GET", `${M}?unknown=1`, { headers })).status,
      400,
    );
    assert.equal(
      (await call("GET", `${M}?cursor=%21%21`, { headers })).status,
      400,
    );
    assert.equal((await call("GET", M)).status, 401);
    const strangerToken = await api.userToken(newUserId());
    const stranger = await call("GET", M, {
      headers: {
        authorization: `Bearer ${strangerToken}`,
        "x-active-organization-id": ngo.organizationId,
      },
    });
    assert.equal(stranger.status, 403);
    assert.equal(errorCode(stranger), "NGO_NOT_VERIFIED");

    const detail = await call("GET", `${M}/${donation.donationId}`, {
      headers,
    });
    assert.equal(detail.status, 200);
    const unknownDonation = await call("GET", `${M}/${NIL_UUID}`, { headers });
    assert.equal(unknownDonation.status, 404);
    assert.equal(errorCode(unknownDonation), "PROJECTION_NOT_FOUND");
    assert.equal(
      (await call("GET", `${M}/not-a-uuid`, { headers })).status,
      400,
    );

    const forNgo = await call("GET", `${MATCHES}/for-ngo?limit=5`, { headers });
    assert.equal(forNgo.status, 200);
    assert.equal(forNgo.body["type"], "RECOMMENDATION");
    assert.equal(forNgo.body["isReservation"], false);

    const admin = await api.asPlatformAdmin(newUserId());
    const forDonation = await call(
      "GET",
      `${MATCHES}/for-donation/${donation.donationId}?limit=5`,
      { headers: admin },
    );
    assert.equal(forDonation.status, 200);
    const notOwner = await call(
      "GET",
      `${MATCHES}/for-donation/${donation.donationId}`,
      { headers },
    );
    assert.equal(notOwner.status, 403);
    assert.equal(
      (
        await call("GET", `${MATCHES}/for-donation/not-a-uuid`, {
          headers: admin,
        })
      ).status,
      400,
    );
    // A member of an NGO that has no projection row yet is stopped by the gate, never served a guess.
    const noProjection = await api.asNgoMember(
      newUserId(),
      api.h.newOrganizationId(),
    );
    const gated = await call("GET", `${MATCHES}/for-ngo`, {
      headers: noProjection,
    });
    assert.equal(gated.status, 403);
    assert.equal(errorCode(gated), "NGO_NOT_VERIFIED");
  });

  test("internal API with a scoped service token and with refused callers", async () => {
    const donation = await api.seedDonation();
    const ngo = await api.seedNgo();
    const evaluate = {
      donation: {
        donationId: donation.donationId,
        aggregateVersion: donation.aggregateVersion,
        listingStatus: donation.listingStatus,
        categoryCode: donation.categoryCode,
        quantity: donation.quantity,
        unit: donation.unit,
        collectionDeadline: donation.collectionDeadline,
        pickupWindow: donation.pickupWindow,
        handlingStorageTags: donation.handlingStorageTags,
        approxLat: donation.approxLat,
        approxLng: donation.approxLng,
        approxPrecisionMeters: donation.approxPrecisionMeters,
      },
      organization: {
        organizationId: ngo.organizationId,
        aggregateVersion: ngo.aggregateVersion,
        organizationType: "NGO",
        verificationStatus: ngo.verificationStatus,
        serviceAreas: ngo.serviceAreas,
        capabilityCodes: ngo.capabilityCodes,
        capacityValue: ngo.capacityValue,
        capacityUnit: ngo.capacityUnit,
        readinessFlag: ngo.readinessFlag,
      },
      includeScore: true,
    };
    const service = (scope: string): Record<string, string> => ({
      authorization: `Bearer ${api.serviceToken([scope])}`,
    });
    const evaluateHeaders = service(MATCHING_INTERNAL_SCOPES.evaluate);

    const evaluated = await call("POST", "/internal/v1/eligibility/evaluate", {
      headers: evaluateHeaders,
      body: evaluate,
    });
    assert.equal(evaluated.status, 200);
    assert.equal(evaluated.headers.get("cache-control"), "no-store");
    assert.equal(
      (evaluated.body["result"] as { status: string }).status,
      "ELIGIBLE",
    );
    assert.ok(evaluated.body["score"] !== undefined);

    const withoutScore = await call(
      "POST",
      "/internal/v1/eligibility/evaluate",
      {
        headers: evaluateHeaders,
        body: { ...evaluate, includeScore: false },
      },
    );
    assert.equal(withoutScore.status, 200);
    assert.equal(withoutScore.body["score"], undefined);

    const withAddress = await call(
      "POST",
      "/internal/v1/eligibility/evaluate",
      {
        headers: evaluateHeaders,
        body: {
          ...evaluate,
          donation: { ...evaluate.donation, exactAddress: "synthetic" },
        },
      },
    );
    assert.equal(withAddress.status, 400);
    assert.equal(withAddress.headers.get("cache-control"), "no-store");
    const unknownPolicy = await call(
      "POST",
      "/internal/v1/eligibility/evaluate",
      {
        headers: evaluateHeaders,
        body: { ...evaluate, policyVersionId: NIL_UUID },
      },
    );
    assert.equal(unknownPolicy.status, 404);
    const tooLarge = await call("POST", "/internal/v1/eligibility/evaluate", {
      headers: evaluateHeaders,
      rawBody: `{"note":"${"x".repeat(300_000)}"}`,
    });
    assert.equal(tooLarge.status, 413);

    assert.equal(
      (
        await call("POST", "/internal/v1/eligibility/evaluate", {
          body: evaluate,
        })
      ).status,
      401,
    );
    // A user token on an internal route, and a service token without the scope.
    const userHeaders = await api.asPlatformAdmin(newUserId());
    assert.equal(
      (
        await call("POST", "/internal/v1/eligibility/evaluate", {
          headers: userHeaders,
          body: evaluate,
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await call("POST", "/internal/v1/eligibility/evaluate", {
          headers: service(MATCHING_INTERNAL_SCOPES.readPolicy),
          body: evaluate,
        })
      ).status,
      403,
    );

    const active = await call("GET", "/internal/v1/match-policies/active", {
      headers: service(MATCHING_INTERNAL_SCOPES.readPolicy),
    });
    assert.equal(active.status, 200);
    assert.equal(active.headers.get("cache-control"), "no-store");
    assert.equal(
      (await call("GET", "/internal/v1/match-policies/active")).status,
      401,
    );
    assert.equal(
      (
        await call("GET", "/internal/v1/match-policies/active", {
          headers: userHeaders,
        })
      ).status,
      403,
    );
  });

  test("an undocumented path answers 404 with the error envelope", async () => {
    const reply = await fetch(`${baseUrl}/api/v1/unknown`);
    assert.equal(reply.status, 404);
    const body = (await reply.json()) as { error?: { code?: string } };
    assert.equal(body.error?.code, "NOT_FOUND");
    const internal = await fetch(`${baseUrl}/internal/v1/unknown`);
    assert.equal(internal.status, 404);
  });

  test("every documented operation was exercised with a 2xx response and its documented errors", () => {
    for (const op of documentedOperations()) {
      const statuses = seen.get(`${op.method} ${op.path}`);
      assert.ok(
        statuses !== undefined,
        `${op.method} ${op.path} was never called`,
      );
      assert.ok(
        [...statuses].some((s) => s >= 200 && s < 300),
        `${op.method} ${op.path} never returned 2xx (saw ${[...statuses].join(",")})`,
      );
    }
    // Every status the API documents on a public or internal route was produced somewhere in this run.
    const produced = new Set([...seen.values()].flatMap((set) => [...set]));
    const documentedStatuses = new Set(
      documentedOperations()
        .filter(
          (op) =>
            op.path.startsWith("/api/v1") || op.path.startsWith("/internal/v1"),
        )
        .flatMap((op) =>
          Object.keys(
            (op.operation["responses"] ?? {}) as Record<string, unknown>,
          ),
        )
        .filter((status) => status !== "default")
        .map(Number),
    );
    for (const status of documentedStatuses) {
      assert.ok(
        produced.has(status),
        `documented status ${String(status)} was never produced`,
      );
    }
  });
});

describe("mounted routes equal documented routes (API-005)", () => {
  test("no mounted route is undocumented and no documented route is missing", () => {
    const mounted = mountedRoutes(
      app as unknown as { router: { stack: unknown[] } },
    );
    const documented = documentedRoutes();
    assert.ok(mounted.size > 0, "enumerator found no routes");
    assert.deepEqual(
      [...mounted].filter((route) => !documented.has(route)).sort(),
      [],
      "mounted but undocumented",
    );
    assert.deepEqual(
      [...documented].filter((route) => !mounted.has(route)).sort(),
      [],
      "documented but not mounted",
    );
  });

  test("internal routes are documented under the internal tag and public routes are not", () => {
    for (const op of documentedOperations()) {
      const tags = (op.operation["tags"] ?? []) as string[];
      if (op.path.startsWith("/internal/v1")) {
        assert.deepEqual(tags, ["internal"], `${op.method} ${op.path}`);
      } else if (op.path.startsWith("/api/v1")) {
        assert.ok(!tags.includes("internal"), `${op.method} ${op.path}`);
      }
    }
  });
});
