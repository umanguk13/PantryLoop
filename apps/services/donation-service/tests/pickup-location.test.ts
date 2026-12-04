// PL-004 task 8.2: pickup location gap tests. Complements tests/integration/pickup-location-write.test.ts
// (HTTP happy paths, FR-042, FR-043, FR-047 range, FR-048) and tests/domain/location-helpers.test.ts
// (pure helpers). Real PostgreSQL via the Compose container.
// Validates: FR-040 to FR-048, AC-012, AC-013.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import {
  TestAuthProvider,
  correlationIdMiddleware,
  createLogger,
  errorHandler,
  userTokenMiddleware,
} from "@pantryloop/backend-common";
import express from "express";
import { setPickupLocation } from "../src/modules/donation/application/set-pickup-location.ts";
import { approximateCoordinates } from "../src/modules/donation/domain/location-approximation.ts";
import { createTenantScope } from "../src/modules/donation/domain/tenant-scope.ts";
import { StubOrganizationContextClient } from "../src/modules/donation/infrastructure/organization-context/stub-organization-context-client.ts";
import type { DonationPolicyConfig } from "../src/modules/donation/infrastructure/policy/policy-config.ts";
import { accountStatusMiddleware } from "../src/modules/donation/presentation/middleware/account-status.middleware.ts";
import { tenantScopeMiddleware } from "../src/modules/donation/presentation/middleware/tenant-scope.middleware.ts";
import { createDonationsRouter } from "../src/modules/donation/presentation/routers/donations.router.ts";
import { createHarness, type Harness } from "./integration/runtime.ts";

const DONOR = "00000000-0000-4000-8000-0000000000f1";
const NGO_STAFF = "00000000-0000-4000-8000-0000000000f2";
const ADMIN = "00000000-0000-4000-8000-0000000000f3";
const NOW = new Date("2030-01-01T00:00:00Z");
const ADDRESS = "Synthetic Test Address 12, Demo Lane";
const PRECISION = 500;
const policy: DonationPolicyConfig = {
  categoryCatalog: new Set(["COOKED"]),
  publicCoordinatePrecisionMeters: PRECISION,
};

let h: Harness;
let auth: TestAuthProvider;
let server: ReturnType<ReturnType<typeof express>["listen"]>;
let baseUrl: string;
const orgs = new StubOrganizationContextClient();
const donationIds: string[] = [];

before(async () => {
  h = await createHarness();
  auth = await TestAuthProvider.create();
  const app = express();
  app.use(correlationIdMiddleware());
  app.use(
    "/api/v1/donations",
    createDonationsRouter({
      uow: h.uow,
      policy,
      now: () => NOW,
      authChain: [
        userTokenMiddleware(auth),
        accountStatusMiddleware({
          getAccountContext: (userId: string) =>
            Promise.resolve({
              accountStatus: "ACTIVE",
              platformRoles: userId === ADMIN ? ["PLATFORM_ADMIN"] : [],
            }),
        }),
        tenantScopeMiddleware({
          organizationContext: orgs,
          audit: { recordDenied: () => Promise.resolve() },
        }),
      ],
    }),
  );
  app.use(
    errorHandler(
      createLogger({ service: "donation-service-test", level: "silent" }),
    ),
  );
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});

after(async () => {
  await new Promise<void>((resolve) => server?.close(() => resolve()));
  if (h === undefined) return;
  const resources = donationIds.map((id) => `donation:${id}`);
  await h.mig.query(
    `DELETE FROM donation.outbox WHERE payload->>'aggregateId' = ANY($1::text[])
       OR payload->>'aggregateId' IN
          (SELECT id::text FROM donation.audit_event WHERE resource = ANY($2::text[]))`,
    [donationIds, resources],
  );
  await h.mig.query(
    `DELETE FROM donation.audit_event WHERE resource = ANY($1::text[])`,
    [resources],
  );
  await h.cleanup();
});

function newOrg(): string {
  const org = h.newOrganization();
  orgs.setMembership(DONOR, org, {
    active: true,
    role: "DONOR_ADMIN",
    organizationStatus: "VERIFIED",
  });
  return org;
}

async function seed(
  org: string,
  listing: "DRAFT" | "PUBLISHED" = "DRAFT",
  availability: "AVAILABLE" | "RESERVED" = "AVAILABLE",
): Promise<string> {
  const id = randomUUID();
  donationIds.push(id);
  await h.mig.query(
    `INSERT INTO donation.donation
       (id, donor_organization_id, listing_status, availability_status, aggregate_version, food_name,
        category_code, current_quantity, current_unit_code, original_quantity, original_unit_code,
        collection_deadline_at, created_by_user_id, updated_at)
     VALUES ($1::uuid, $2::uuid, $3, $4, 1, 'Dal', 'COOKED', 10, 'kg', 10, 'kg', $5, $6, now())`,
    [id, org, listing, availability, "2030-03-01T00:00:00Z", DONOR],
  );
  return id;
}

interface Reply {
  status: number;
  body: Record<string, unknown>;
  cacheControl: string | null;
}

async function call(
  method: "PUT" | "GET",
  org: string | undefined,
  id: string,
  options: { user?: string; body?: unknown } = {},
): Promise<Reply> {
  const response = await fetch(
    `${baseUrl}/api/v1/donations/${id}/pickup-location`,
    {
      method,
      headers: {
        authorization: `Bearer ${await auth.issueToken({ sub: options.user ?? DONOR })}`,
        ...(org === undefined ? {} : { "x-active-organization-id": org }),
        "content-type": "application/json",
      },
      ...(options.body === undefined
        ? {}
        : { body: JSON.stringify(options.body) }),
    },
  );
  return {
    status: response.status,
    body: (await response.json()) as Record<string, unknown>,
    cacheControl: response.headers.get("cache-control"),
  };
}

const rows = async (sql: string, params: unknown[]) =>
  (await h.mig.query(sql, params)).rows as Record<string, unknown>[];

const valid = {
  exactAddress: ADDRESS,
  exactLat: 23.0225,
  exactLng: 72.5714,
  pickupInstructions: "Ring the bell twice",
  publicLabel: "Demo Bakery",
  localityLabel: "Navrangpura",
  postalCode: "380009",
};

const errorCode = (reply: Reply): unknown =>
  (reply.body["error"] as Record<string, unknown> | undefined)?.["code"];

describe("FR-040 table separation", () => {
  test("private and public data live in different tables with no shared data column", async () => {
    const columns = async (table: string): Promise<string[]> =>
      (
        await rows(
          `SELECT column_name FROM information_schema.columns
            WHERE table_schema = 'donation' AND table_name = $1`,
          [table],
        )
      ).map((row) => String(row["column_name"]));
    const priv = await columns("donation_location_private");
    const pub = await columns("donation_location_public");
    assert.ok(priv.includes("exact_address") && priv.includes("exact_lat"));
    assert.ok(pub.includes("approx_lat") && pub.includes("public_label"));
    assert.deepEqual(
      priv.filter((column) => pub.includes(column)),
      ["donation_id"],
    );
    assert.equal(
      pub.some((c) => c.startsWith("exact_") || c === "pickup_instructions"),
      false,
    );
  });

  test("a write fills both tables and the stored public point equals the pure approximation", async () => {
    const org = newOrg();
    const id = await seed(org);
    assert.equal((await call("PUT", org, id, { body: valid })).status, 200);
    const pub = await rows(
      `SELECT approx_lat, approx_lng FROM donation.donation_location_public WHERE donation_id = $1::uuid`,
      [id],
    );
    const priv = await rows(
      `SELECT exact_lat FROM donation.donation_location_private WHERE donation_id = $1::uuid`,
      [id],
    );
    assert.equal(pub.length, 1);
    assert.equal(priv.length, 1);
    const expected = approximateCoordinates(
      { latitude: valid.exactLat, longitude: valid.exactLng },
      PRECISION,
    );
    assert.equal(pub[0]?.["approx_lat"], expected.latitude);
    assert.equal(pub[0]?.["approx_lng"], expected.longitude);
  });
});

describe("FR-041 approximation determinism", () => {
  test("repeated calls over a range of points give identical output and never the exact point", () => {
    for (let i = 0; i < 200; i += 1) {
      const point = { latitude: -80 + i * 0.8, longitude: -179 + i * 1.7 };
      const a = approximateCoordinates(point, PRECISION);
      assert.deepEqual(approximateCoordinates(point, PRECISION), a);
      assert.notEqual(a.latitude, point.latitude);
    }
  });
});

describe("FR-043 label guard over HTTP", () => {
  test("labels that do not repeat the address line or postal code are accepted", async () => {
    const org = newOrg();
    const id = await seed(org);
    for (const labels of [
      { publicLabel: "Demo Lane Bakery", localityLabel: "Ahmedabad 380" },
      { publicLabel: "Synthetic Test Address", localityLabel: "Navrangpura" },
    ]) {
      const res = await call("PUT", org, id, { body: { ...valid, ...labels } });
      assert.equal(res.status, 200);
    }
  });

  test("a leaking label is rejected with 422 and leaves the stored location and version unchanged", async () => {
    const org = newOrg();
    const id = await seed(org);
    assert.equal((await call("PUT", org, id, { body: valid })).status, 200);
    const res = await call("PUT", org, id, {
      body: { ...valid, publicLabel: "Pickup 380009" },
    });
    assert.equal(res.status, 422);
    assert.equal(errorCode(res), "PUBLIC_LABEL_CONTAINS_PRIVATE_DATA");
    const stored = await rows(
      `SELECT public_label FROM donation.donation_location_public WHERE donation_id = $1::uuid`,
      [id],
    );
    assert.equal(stored[0]?.["public_label"], "Demo Bakery");
    const version = await rows(
      `SELECT aggregate_version FROM donation.donation WHERE id = $1::uuid`,
      [id],
    );
    assert.equal(version[0]?.["aggregate_version"], 2);
  });
});

describe("FR-047 non-finite and out-of-range coordinates", () => {
  test("the use case rejects NaN, Infinity and out-of-range values and a blank address, writing nothing", async () => {
    const org = newOrg();
    const id = await seed(org);
    const actor = {
      scope: createTenantScope({ organizationId: org, userId: DONOR }),
      role: "DONOR_ADMIN" as const,
      organizationStatus: "VERIFIED" as const,
    };
    const bads = [
      { exactLat: Number.NaN },
      { exactLng: Number.NaN },
      { exactLat: Number.POSITIVE_INFINITY },
      { exactLng: Number.NEGATIVE_INFINITY },
      { exactLat: -90.0001 },
      { exactLng: 180.0001 },
      { exactAddress: "  " },
    ];
    for (const bad of bads) {
      await assert.rejects(
        () =>
          setPickupLocation(
            { uow: h.uow, policy, now: () => NOW },
            { actor, donationId: id, input: { ...valid, ...bad } },
          ),
        (error: unknown) =>
          (error as { code?: string }).code === "VALIDATION_FAILED",
      );
    }
    assert.equal(
      (
        await rows(
          `SELECT 1 FROM donation.donation_location_private WHERE donation_id = $1::uuid`,
          [id],
        )
      ).length,
      0,
    );
  });

  test("boundary coordinates are accepted", async () => {
    const org = newOrg();
    const id = await seed(org);
    for (const [exactLat, exactLng] of [
      [90, 180],
      [-90, -180],
    ] as const) {
      const res = await call("PUT", org, id, {
        body: { ...valid, exactLat, exactLng },
      });
      assert.equal(res.status, 200);
    }
  });
});

describe("FR-044, FR-045 access and FR-013 edit lock", () => {
  test("Platform_Admin and an NGO staff member get 404 on the private read, with or without an organization header", async () => {
    const org = newOrg();
    const id = await seed(org);
    await call("PUT", org, id, { body: valid });

    orgs.setMembership(NGO_STAFF, org, {
      active: true,
      role: "NGO_STAFF" as unknown as "DONOR_ADMIN",
      organizationStatus: "VERIFIED",
    });
    const ngo = await call("GET", org, id, { user: NGO_STAFF });
    assert.equal(ngo.status, 404);
    assert.equal(JSON.stringify(ngo.body).includes(ADDRESS), false);

    // Platform_Admin holds no membership in the donor organization.
    assert.equal((await call("GET", org, id, { user: ADMIN })).status, 404);
    assert.equal(
      (await call("GET", undefined, id, { user: ADMIN })).status,
      404,
    );
    // Platform_Admin cannot write either.
    const write = await call("PUT", org, id, { user: ADMIN, body: valid });
    assert.equal(write.status, 404);
  });

  test("a RESERVED donation rejects the write, keeps the stored location and version, and the owner can still read", async () => {
    const org = newOrg();
    const id = await seed(org, "PUBLISHED");
    assert.equal((await call("PUT", org, id, { body: valid })).status, 200);
    await h.mig.query(
      `UPDATE donation.donation SET availability_status = 'RESERVED' WHERE id = $1::uuid`,
      [id],
    );
    const res = await call("PUT", org, id, {
      body: { ...valid, exactAddress: "Another Address 99" },
    });
    assert.equal(res.status, 409);
    assert.equal(errorCode(res), "EDIT_LOCKED_BY_RESERVATION");
    const stored = await rows(
      `SELECT exact_address FROM donation.donation_location_private WHERE donation_id = $1::uuid`,
      [id],
    );
    assert.equal(stored[0]?.["exact_address"], ADDRESS);
    const version = await rows(
      `SELECT aggregate_version FROM donation.donation WHERE id = $1::uuid`,
      [id],
    );
    assert.equal(version[0]?.["aggregate_version"], 2);
    assert.equal((await call("GET", org, id)).status, 200);
  });
});

describe("FR-046 response shapes and no-store", () => {
  test("write response holds only public fields, read response holds only private fields, and no key is shared", async () => {
    const org = newOrg();
    const id = await seed(org);
    const put = await call("PUT", org, id, { body: valid });
    assert.equal(put.status, 200);
    const publicKeys = Object.keys(put.body["publicLocation"] as object).sort();
    assert.deepEqual(publicKeys, [
      "approxLat",
      "approxLng",
      "localityLabel",
      "publicLabel",
    ]);
    assert.deepEqual(Object.keys(put.body).sort(), [
      "donationId",
      "publicLocation",
      "version",
    ]);

    const get = await call("GET", org, id);
    assert.equal(get.status, 200);
    assert.equal(get.cacheControl, "no-store");
    const privateKeys = Object.keys(get.body).sort();
    assert.deepEqual(privateKeys, [
      "donationId",
      "exactAddress",
      "exactLat",
      "exactLng",
      "pickupInstructions",
    ]);
    assert.deepEqual(
      privateKeys.filter((key) => publicKeys.includes(key)),
      [],
    );
  });
});
