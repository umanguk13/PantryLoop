// PL-006 task 8.1: snapshot-API clients against a stubbed HTTP layer (the endpoints exist in PL-003 and PL-004
// but no organization-service or donation-service is reachable from this suite).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import { SnapshotSourceError } from "../../src/modules/matching/application/ports/snapshot-source.ts";
import { DonationServiceClient } from "../../src/modules/matching/infrastructure/snapshot-clients/donation-service-client.ts";
import { OrganizationServiceClient } from "../../src/modules/matching/infrastructure/snapshot-clients/organization-service-client.ts";

interface Call {
  url: URL;
  authorization: string | null;
}

function stubFetch(
  body: unknown,
  status = 200,
): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const impl = (input: URL | string | Request, init?: RequestInit) => {
    calls.push({
      url: new URL(input instanceof Request ? input.url : input),
      authorization: new Headers(init?.headers).get("authorization"),
    });
    return Promise.resolve(
      new Response(typeof body === "string" ? body : JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      }),
    );
  };
  return { fetch: impl as typeof fetch, calls };
}

interface SignedIdentity {
  caller: string;
  audience: string;
  scopes: readonly string[];
  ttl: number;
}

function recordingSigner() {
  const signed: SignedIdentity[] = [];
  return {
    signed,
    signer: {
      sign: (
        identity: {
          caller: string;
          audience: string;
          scopes: readonly string[];
        },
        ttl: number,
      ) => {
        signed.push({ ...identity, ttl });
        return Promise.resolve("signed-token");
      },
    },
  };
}

const NOW = new Date("2026-11-27T10:00:00.000Z");

describe("OrganizationServiceClient", () => {
  const orgId = randomUUID();
  const page = {
    items: [
      {
        organizationId: orgId,
        organizationType: "NGO",
        status: "VERIFIED",
        aggregateVersion: 7,
        capabilityVersion: 3,
        capabilities: ["COLD_STORAGE"],
        serviceAreas: [
          {
            id: randomUUID(),
            kind: "RADIUS",
            center: { lat: 23, lng: 72 },
            radiusMeters: 5000,
          },
          {
            id: randomUUID(),
            kind: "POLYGON",
            vertices: [
              { lat: 23, lng: 72 },
              { lat: 23, lng: 73 },
              { lat: 24, lng: 73 },
            ],
          },
        ],
      },
      {
        organizationId: randomUUID(),
        organizationType: "DONOR",
        status: "VERIFIED",
        aggregateVersion: 2,
        capabilityVersion: 0,
        capabilities: [],
        serviceAreas: [],
      },
    ],
    nextCursor: "next-1",
  };

  test("calls the PL-003 snapshot route with a short-lived service token and maps NGO items", async () => {
    const { fetch: fetchImpl, calls } = stubFetch(page);
    const { signer, signed } = recordingSigner();
    const client = new OrganizationServiceClient({
      baseUrl: "http://organization-service:3001",
      signer,
      tokenTtlSeconds: 30,
      timeoutMs: 1000,
      fetch: fetchImpl,
      now: () => NOW,
    });
    const result = await client.fetchPage("cursor-0", 50);
    assert.equal(
      calls[0]?.url.pathname,
      "/internal/v1/organizations/snapshots",
    );
    assert.equal(calls[0]?.url.searchParams.get("limit"), "50");
    assert.equal(calls[0]?.url.searchParams.get("cursor"), "cursor-0");
    assert.equal(calls[0]?.authorization, "Bearer signed-token");
    assert.deepEqual(signed, [
      {
        caller: "matching-service",
        audience: "organization-service",
        scopes: ["organization:read-snapshot"],
        ttl: 30,
      },
    ]);
    assert.equal(result.nextCursor, "next-1");
    assert.equal(result.skipped, 1, "the donor organization is skipped");
    assert.deepEqual(result.items, [
      {
        organizationId: orgId,
        aggregateVersion: 7,
        sourceEventAt: NOW.toISOString(),
        organizationType: "NGO",
        verificationStatus: "VERIFIED",
        capabilityCodes: ["COLD_STORAGE"],
        capabilitySetVersion: 3,
        serviceAreas: [
          { kind: "RADIUS", centerLat: 23, centerLng: 72, radiusMeters: 5000 },
          {
            kind: "POLYGON",
            vertices: [
              { lat: 23, lng: 72 },
              { lat: 23, lng: 73 },
              { lat: 24, lng: 73 },
            ],
          },
        ],
      },
    ]);
  });

  test("the first page sends no cursor", async () => {
    const { fetch: fetchImpl, calls } = stubFetch({
      items: [],
      nextCursor: null,
    });
    const client = new OrganizationServiceClient({
      baseUrl: "http://organization-service:3001",
      signer: recordingSigner().signer,
      tokenTtlSeconds: 30,
      timeoutMs: 1000,
      fetch: fetchImpl,
    });
    const result = await client.fetchPage(null, 10);
    assert.equal(calls[0]?.url.searchParams.has("cursor"), false);
    assert.deepEqual(result, { items: [], skipped: 0, nextCursor: null });
  });

  test("a non-2xx answer, a bad body and a network failure are stable SnapshotSourceErrors", async () => {
    const options = {
      baseUrl: "http://organization-service:3001",
      signer: recordingSigner().signer,
      tokenTtlSeconds: 30,
      timeoutMs: 1000,
    };
    const cases: [typeof fetch, string][] = [
      [
        stubFetch({ code: "FORBIDDEN" }, 403).fetch,
        "SNAPSHOT_SOURCE_UNAVAILABLE",
      ],
      [stubFetch("not json").fetch, "SNAPSHOT_SOURCE_INVALID"],
      [
        stubFetch({ items: [{ organizationId: "x" }], nextCursor: null }).fetch,
        "SNAPSHOT_SOURCE_INVALID",
      ],
      [
        () => Promise.reject(new Error("ECONNREFUSED")),
        "SNAPSHOT_SOURCE_UNAVAILABLE",
      ],
    ];
    for (const [fetchImpl, code] of cases) {
      const client = new OrganizationServiceClient({
        ...options,
        fetch: fetchImpl,
      });
      await assert.rejects(
        client.fetchPage(null, 10),
        (error: unknown) =>
          error instanceof SnapshotSourceError && error.code === code,
        code,
      );
    }
  });
});

describe("DonationServiceClient", () => {
  const id = randomUUID();
  const base = {
    version: 4,
    listingStatus: "PUBLISHED",
    availabilityStatus: "AVAILABLE",
    categoryCode: "COOKED",
    storageCodes: ["REFRIGERATED"],
    handlingCodes: ["HOT_HOLD", "REFRIGERATED"],
    collectionWindowStartAt: "2099-01-01T08:00:00.000Z",
    collectionDeadlineAt: "2099-01-01T10:00:00.000Z",
    currentQuantity: 12.5,
    currentUnitCode: "kg",
    publicLocation: {
      approxLat: 23.02,
      approxLng: 72.57,
      publicLabel: "Cafe",
      localityLabel: "Navrangpura",
    },
  };
  const options = {
    baseUrl: "http://donation-service:3002",
    tokenTtlSeconds: 30,
    timeoutMs: 1000,
    approxPrecisionMeters: 500,
    now: () => NOW,
  };

  test("calls the PL-004 snapshot route and maps projectable snapshots without labels", async () => {
    const { fetch: fetchImpl, calls } = stubFetch({
      items: [
        { ...base, id },
        { ...base, id: randomUUID(), availabilityStatus: "RESERVED" },
        { ...base, id: randomUUID(), availabilityStatus: "COMPLETED" },
        {
          ...base,
          id: randomUUID(),
          listingStatus: "CANCELLED",
          availabilityStatus: "AVAILABLE",
        },
        { ...base, id: randomUUID(), publicLocation: null },
        { ...base, id: randomUUID(), currentQuantity: null },
      ],
      nextCursor: null,
    });
    const { signer, signed } = recordingSigner();
    const client = new DonationServiceClient({
      ...options,
      signer,
      fetch: fetchImpl,
    });
    const result = await client.fetchPage("c1", 25);
    assert.equal(calls[0]?.url.pathname, "/internal/v1/donations/snapshots");
    assert.equal(calls[0]?.url.searchParams.get("limit"), "25");
    assert.deepEqual(signed[0]?.scopes, ["donation:read-snapshot"]);
    assert.equal(signed[0]?.audience, "donation-service");
    assert.equal(result.skipped, 2);
    assert.equal(result.nextCursor, null);
    assert.deepEqual(
      result.items.map((item) => item.listingStatus),
      ["PUBLISHED", "RESERVED", "COMPLETED", "CANCELLED"],
    );
    assert.deepEqual(result.items[0], {
      donationId: id,
      aggregateVersion: 4,
      sourceEventAt: NOW.toISOString(),
      listingStatus: "PUBLISHED",
      categoryCode: "COOKED",
      quantity: 12.5,
      unit: "kg",
      collectionDeadline: "2099-01-01T10:00:00.000Z",
      pickupWindow: {
        from: "2099-01-01T08:00:00.000Z",
        to: "2099-01-01T10:00:00.000Z",
      },
      handlingStorageTags: ["HOT_HOLD", "REFRIGERATED"],
      approxLat: 23.02,
      approxLng: 72.57,
      approxPrecisionMeters: 500,
    });
    assert.ok(
      !JSON.stringify(result).includes("Navrangpura"),
      "labels are not copied",
    );
  });

  test("requires a positive public precision and maps failures to stable errors", async () => {
    const { signer } = recordingSigner();
    assert.throws(
      () =>
        new DonationServiceClient({
          ...options,
          signer,
          approxPrecisionMeters: 0,
        }),
      RangeError,
    );
    const client = new DonationServiceClient({
      ...options,
      signer,
      fetch: stubFetch({ items: "nope" }).fetch,
    });
    await assert.rejects(
      client.fetchPage(null, 10),
      (error: unknown) =>
        error instanceof SnapshotSourceError &&
        error.code === "SNAPSHOT_SOURCE_INVALID",
    );
  });
});
