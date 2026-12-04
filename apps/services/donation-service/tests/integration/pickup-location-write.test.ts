// PL-004 task 8.1: PUT and GET /api/v1/donations/{id}/pickup-location through the real router, real
// UnitOfWork and the local Compose PostgreSQL. Validates: AC-012, AC-013, FR-040 to FR-048.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import {
  TestAuthProvider,
  correlationIdMiddleware,
  errorHandler,
  userTokenMiddleware,
  createLogger,
} from "@pantryloop/backend-common";
import express from "express";
import { StubOrganizationContextClient } from "../../src/modules/donation/infrastructure/organization-context/stub-organization-context-client.ts";
import type { DonationPolicyConfig } from "../../src/modules/donation/infrastructure/policy/policy-config.ts";
import { accountStatusMiddleware } from "../../src/modules/donation/presentation/middleware/account-status.middleware.ts";
import { tenantScopeMiddleware } from "../../src/modules/donation/presentation/middleware/tenant-scope.middleware.ts";
import { createDonationsRouter } from "../../src/modules/donation/presentation/routers/donations.router.ts";
import { createHarness, type Harness } from "./runtime.ts";

const USER = "00000000-0000-4000-8000-0000000000e8";
const NGO_USER = "00000000-0000-4000-8000-0000000000e9";
const FIXED_NOW = new Date("2030-01-01T00:00:00Z");
const ADDRESS = "Synthetic Test Address 12, Demo Lane";
let h: Harness;
let auth: TestAuthProvider;
let server: ReturnType<ReturnType<typeof express>["listen"]>;
let baseUrl: string;
const orgs = new StubOrganizationContextClient();
const donationIds: string[] = [];

const configured: DonationPolicyConfig = {
  categoryCatalog: new Set(["COOKED"]),
  publicCoordinatePrecisionMeters: 500,
};
const unconfigured: DonationPolicyConfig = {
  categoryCatalog: new Set(["COOKED"]),
};

function mount(
  app: express.Express,
  path: string,
  policy: DonationPolicyConfig,
) {
  app.use(
    path,
    createDonationsRouter({
      uow: h.uow,
      policy,
      now: () => FIXED_NOW,
      authChain: [
        userTokenMiddleware(auth),
        accountStatusMiddleware({
          getAccountContext: () =>
            Promise.resolve({ accountStatus: "ACTIVE", platformRoles: [] }),
        }),
        tenantScopeMiddleware({
          organizationContext: orgs,
          audit: { recordDenied: () => Promise.resolve() },
        }),
      ],
    }),
  );
}

before(async () => {
  h = await createHarness();
  auth = await TestAuthProvider.create();
  const app = express();
  app.use(correlationIdMiddleware());
  mount(app, "/ok/api/v1/donations", configured);
  mount(app, "/nopolicy/api/v1/donations", unconfigured);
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
  orgs.setMembership(USER, org, {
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
    [id, org, listing, availability, "2030-03-01T00:00:00Z", USER],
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
  org: string,
  id: string,
  body?: unknown,
  options: { base?: string; user?: string } = {},
): Promise<Reply> {
  const response = await fetch(
    `${baseUrl}/${options.base ?? "ok"}/api/v1/donations/${id}/pickup-location`,
    {
      method,
      headers: {
        authorization: `Bearer ${await auth.issueToken({ sub: options.user ?? USER })}`,
        "x-active-organization-id": org,
        "content-type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
  );
  return {
    status: response.status,
    body: (await response.json()) as Record<string, unknown>,
    cacheControl: response.headers.get("cache-control"),
  };
}

const rows = async (sql: string, id: string) =>
  (await h.mig.query(sql, [id])).rows as Record<string, unknown>[];

const valid = {
  exactAddress: ADDRESS,
  exactLat: 23.0225,
  exactLng: 72.5714,
  pickupInstructions: "Ring the bell twice",
  publicLabel: "Demo Bakery",
  localityLabel: "Navrangpura",
  postalCode: "380009",
};

describe("PUT /api/v1/donations/{id}/pickup-location", () => {
  test("AC-012: writes private and public rows, derives coordinates deterministically, returns public shape only", async () => {
    const org = newOrg();
    const id = await seed(org);
    const first = await call("PUT", org, id, valid);
    assert.equal(first.status, 200);
    assert.equal(first.cacheControl, "no-store");
    assert.equal(first.body["version"], 2);
    const location = first.body["publicLocation"] as Record<string, unknown>;
    assert.equal(location["publicLabel"], "Demo Bakery");
    const text = JSON.stringify(first.body);
    for (const secret of [ADDRESS, "Ring the bell", "23.0225", "72.5714"]) {
      assert.equal(text.includes(secret), false);
    }
    const priv = await rows(
      `SELECT exact_address, exact_lat, exact_lng, pickup_instructions FROM donation.donation_location_private WHERE donation_id = $1::uuid`,
      id,
    );
    assert.equal(priv.length, 1);
    assert.equal(priv[0]?.["exact_address"], ADDRESS);
    const pub = await rows(
      `SELECT approx_lat, approx_lng FROM donation.donation_location_public WHERE donation_id = $1::uuid`,
      id,
    );
    assert.equal(pub.length, 1);
    assert.notEqual(pub[0]?.["approx_lat"], 23.0225);

    // Same exact point again: same approximation. A nearby point in the same cell: same approximation.
    const again = await call("PUT", org, id, valid);
    assert.deepEqual(again.body["publicLocation"], location);
    const nearby = await call("PUT", org, id, {
      ...valid,
      exactLat: 23.0226,
      exactLng: 72.5715,
    });
    assert.deepEqual(nearby.body["publicLocation"], location);
    // A DRAFT write emits no DonationUpdated.
    assert.equal(
      (
        await rows(
          `SELECT 1 FROM donation.outbox WHERE event_type = 'DonationUpdated' AND payload->>'aggregateId' = $1`,
          id,
        )
      ).length,
      0,
    );
  });

  test("FR-043: a label containing the address line or postal code is rejected and nothing is written", async () => {
    const org = newOrg();
    const id = await seed(org);
    for (const leaking of [
      { publicLabel: "Bakery at synthetic test address 12 demo lane" },
      { localityLabel: "Area 380 009" },
    ]) {
      const res = await call("PUT", org, id, { ...valid, ...leaking });
      assert.equal(res.status, 422);
      assert.equal(
        (res.body["error"] as Record<string, unknown>)["code"],
        "PUBLIC_LABEL_CONTAINS_PRIVATE_DATA",
      );
    }
    assert.equal(
      (
        await rows(
          `SELECT 1 FROM donation.donation_location_private WHERE donation_id = $1::uuid`,
          id,
        )
      ).length,
      0,
    );
  });

  test("FR-047: blank address and out-of-range coordinates are VALIDATION_FAILED", async () => {
    const org = newOrg();
    const id = await seed(org);
    for (const bad of [
      { exactAddress: "   " },
      { exactLat: 91 },
      { exactLng: -181 },
      { exactLat: "23" },
    ]) {
      const res = await call("PUT", org, id, { ...valid, ...bad });
      assert.equal(res.status, 400);
      assert.equal(
        (res.body["error"] as Record<string, unknown>)["code"],
        "VALIDATION_FAILED",
      );
    }
  });

  test("FR-042: unset precision is 503 POLICY_NOT_CONFIGURED and writes nothing", async () => {
    const org = newOrg();
    const id = await seed(org);
    const res = await call("PUT", org, id, valid, { base: "nopolicy" });
    assert.equal(res.status, 503);
    assert.equal(
      (res.body["error"] as Record<string, unknown>)["code"],
      "POLICY_NOT_CONFIGURED",
    );
    assert.equal(
      (
        await rows(
          `SELECT 1 FROM donation.donation_location_public WHERE donation_id = $1::uuid`,
          id,
        )
      ).length,
      0,
    );
  });

  test("FR-013: a RESERVED donation is EDIT_LOCKED_BY_RESERVATION", async () => {
    const org = newOrg();
    const id = await seed(org, "PUBLISHED", "RESERVED");
    const res = await call("PUT", org, id, valid);
    assert.equal(res.status, 409);
    assert.equal(
      (res.body["error"] as Record<string, unknown>)["code"],
      "EDIT_LOCKED_BY_RESERVATION",
    );
  });

  test("FR-048: a PUBLISHED write bumps the version and emits DonationUpdated without location data", async () => {
    const org = newOrg();
    const id = await seed(org, "PUBLISHED");
    const res = await call("PUT", org, id, valid);
    assert.equal(res.status, 200);
    assert.equal(res.body["version"], 2);
    const events = await rows(
      `SELECT payload FROM donation.outbox WHERE event_type = 'DonationUpdated' AND payload->>'aggregateId' = $1`,
      id,
    );
    assert.equal(events.length, 1);
    const text = JSON.stringify(events[0]);
    for (const secret of [ADDRESS, "Ring the bell", "23.0225", "72.5714"]) {
      assert.equal(text.includes(secret), false);
    }
    const audit = await rows(
      `SELECT metadata::text AS metadata FROM donation.audit_event WHERE resource = 'donation:' || $1 AND action = 'DONATION_LOCATION_WRITTEN'`,
      id,
    );
    assert.equal(audit.length, 1);
    assert.equal(String(audit[0]?.["metadata"]).includes(ADDRESS), false);
  });
});

describe("GET /api/v1/donations/{id}/pickup-location", () => {
  test("AC-013: the owning donor gets the private shape, no-store, and an audit event", async () => {
    const org = newOrg();
    const id = await seed(org);
    await call("PUT", org, id, valid);
    const res = await call("GET", org, id);
    assert.equal(res.status, 200);
    assert.equal(res.cacheControl, "no-store");
    assert.deepEqual(res.body, {
      donationId: id,
      exactAddress: ADDRESS,
      exactLat: 23.0225,
      exactLng: 72.5714,
      pickupInstructions: "Ring the bell twice",
    });
    assert.equal("approxLat" in res.body, false);
    assert.equal("publicLabel" in res.body, false);
    const audit = await rows(
      `SELECT actor FROM donation.audit_event WHERE resource = 'donation:' || $1 AND action = 'PRIVATE_LOCATION_READ'`,
      id,
    );
    assert.equal(audit.length, 1);
  });

  test("FR-045: NGO member, other tenant, unknown id and a donation without a location all get 404", async () => {
    const org = newOrg();
    const id = await seed(org);
    // No location written yet.
    assert.equal((await call("GET", org, id)).status, 404);
    await call("PUT", org, id, valid);

    // The live membership check may report a non-donor role for an NGO member. The stub type only lists donor
    // roles, so the value is cast to reach that path.
    orgs.setMembership(NGO_USER, org, {
      active: true,
      role: "NGO_ADMIN" as unknown as "DONOR_ADMIN",
      organizationStatus: "VERIFIED",
    });
    assert.equal(
      (await call("GET", org, id, undefined, { user: NGO_USER })).status,
      404,
    );

    // A caller with no active-organization header (for example a Platform_Admin) also gets 404.
    const noHeader = await fetch(
      `${baseUrl}/ok/api/v1/donations/${id}/pickup-location`,
      {
        headers: {
          authorization: `Bearer ${await auth.issueToken({ sub: USER })}`,
        },
      },
    );
    assert.equal(noHeader.status, 404);

    const otherOrg = newOrg();
    assert.equal((await call("GET", otherOrg, id)).status, 404);
    assert.equal((await call("GET", org, randomUUID())).status, 404);
  });
});
