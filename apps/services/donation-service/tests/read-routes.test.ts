// PL-004 task 14.1: list, read, public view and history routes. Real PostgreSQL via the Compose container.
// Validates: FR-100, FR-101, FR-102, FR-103, FR-104, AC-005, AC-011.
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
import { StubOrganizationContextClient } from "../src/modules/donation/infrastructure/organization-context/stub-organization-context-client.ts";
import type { DonationPolicyConfig } from "../src/modules/donation/infrastructure/policy/policy-config.ts";
import { accountStatusMiddleware } from "../src/modules/donation/presentation/middleware/account-status.middleware.ts";
import { tenantScopeMiddleware } from "../src/modules/donation/presentation/middleware/tenant-scope.middleware.ts";
import { createDonationsRouter } from "../src/modules/donation/presentation/routers/donations.router.ts";
import { createHarness, type Harness } from "./integration/runtime.ts";

const DONOR_A = "00000000-0000-4000-8000-0000000000e1";
const DONOR_B = "00000000-0000-4000-8000-0000000000e2";
const NGO = "00000000-0000-4000-8000-0000000000e3";
const NGO_PENDING = "00000000-0000-4000-8000-0000000000e4";
const ADMIN = "00000000-0000-4000-8000-0000000000e5";
const ADDRESS = "Synthetic Test Address 12, Demo Lane";
const INSTRUCTIONS = "Ring the synthetic bell twice";
const policy: DonationPolicyConfig = { listDefaultLimit: 2, listMaxLimit: 3 };
const FORBIDDEN_KEYS = [
  "exactAddress",
  "exactLat",
  "exactLng",
  "pickupInstructions",
  "reservationId",
  "donorOrganizationId",
  "createdByUserId",
  "storageKey",
];

let h: Harness;
let auth: TestAuthProvider;
let server: ReturnType<ReturnType<typeof express>["listen"]>;
let baseUrl: string;
const orgs = new StubOrganizationContextClient();
const donationIds: string[] = [];
let orgA: string;
let orgB: string;
let ngoOrg: string;
let pendingNgoOrg: string;

before(async () => {
  h = await createHarness();
  auth = await TestAuthProvider.create();
  const token = userTokenMiddleware(auth);
  const account = accountStatusMiddleware({
    getAccountContext: (userId: string) =>
      Promise.resolve({
        accountStatus: "ACTIVE",
        platformRoles: userId === ADMIN ? ["PLATFORM_ADMIN"] : [],
      }),
  });
  const tenant = tenantScopeMiddleware({
    organizationContext: orgs,
    audit: { recordDenied: () => Promise.resolve() },
  });
  const app = express();
  app.use(correlationIdMiddleware());
  app.use(
    "/api/v1/donations",
    createDonationsRouter({
      uow: h.uow,
      policy,
      authChain: [token, account, tenant],
      userAuthChain: [token, account],
      tenantScopeChain: [tenant],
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

  orgA = h.newOrganization();
  orgB = h.newOrganization();
  ngoOrg = randomUUID();
  pendingNgoOrg = randomUUID();
  const donor = (user: string, org: string): void =>
    orgs.setMembership(user, org, {
      active: true,
      role: "DONOR_ADMIN",
      organizationStatus: "VERIFIED",
    });
  donor(DONOR_A, orgA);
  donor(DONOR_B, orgB);
  // The live check can report an NGO role that the port type does not list.
  orgs.setMembership(NGO, ngoOrg, {
    active: true,
    role: "NGO_ADMIN" as unknown as "DONOR_ADMIN",
    organizationStatus: "VERIFIED",
  });
  orgs.setMembership(NGO_PENDING, pendingNgoOrg, {
    active: true,
    role: "NGO_ADMIN" as unknown as "DONOR_ADMIN",
    organizationStatus: "PENDING",
  });
});

after(async () => {
  await new Promise<void>((resolve) => server?.close(() => resolve()));
  if (h === undefined) return;
  const resources = donationIds.map((id) => `donation:${id}`);
  await h.mig.query(
    `DELETE FROM donation.outbox WHERE payload->>'aggregateId' IN
       (SELECT id::text FROM donation.audit_event WHERE resource = ANY($1::text[]))`,
    [resources],
  );
  await h.mig.query(
    `DELETE FROM donation.audit_event WHERE resource = ANY($1::text[])`,
    [resources],
  );
  await h.cleanup();
});

async function seed(
  org: string,
  options: {
    listing?: string;
    availability?: string;
    withLocation?: boolean;
    createdAt?: string;
  } = {},
): Promise<string> {
  const id = randomUUID();
  donationIds.push(id);
  await h.mig.query(
    `INSERT INTO donation.donation
       (id, donor_organization_id, listing_status, availability_status, aggregate_version, food_name,
        category_code, current_quantity, current_unit_code, original_quantity, original_unit_code,
        collection_deadline_at, published_at, created_by_user_id, created_at, updated_at)
     VALUES ($1::uuid, $2::uuid, $3, $4, 1, 'Dal', 'COOKED', 10, 'kg', 10, 'kg',
             '2030-03-01T00:00:00Z', CASE WHEN $7::boolean THEN now() END,
             $5, COALESCE($6::timestamptz, now()), now())`,
    [
      id,
      org,
      options.listing ?? "DRAFT",
      options.availability ?? "AVAILABLE",
      DONOR_A,
      options.createdAt ?? null,
      (options.listing ?? "DRAFT") === "PUBLISHED",
    ],
  );
  if (options.withLocation === true) {
    await h.mig.query(
      `INSERT INTO donation.donation_location_public (donation_id, approx_lat, approx_lng, public_label, locality_label)
       VALUES ($1::uuid, 23.02, 72.57, 'Demo Cafe', 'Navrangpura')`,
      [id],
    );
    await h.mig.query(
      `INSERT INTO donation.donation_location_private (donation_id, exact_address, exact_lat, exact_lng, pickup_instructions)
       VALUES ($1::uuid, $2, 23.0212345, 72.5712345, $3)`,
      [id, ADDRESS, INSTRUCTIONS],
    );
  }
  return id;
}

interface Reply {
  status: number;
  body: Record<string, unknown>;
  cacheControl: string | null;
  raw: string;
}

async function get(path: string, user: string, org?: string): Promise<Reply> {
  const response = await fetch(`${baseUrl}/api/v1/donations${path}`, {
    headers: {
      authorization: `Bearer ${await auth.issueToken({ sub: user })}`,
      ...(org === undefined ? {} : { "x-active-organization-id": org }),
    },
  });
  const raw = await response.text();
  return {
    status: response.status,
    body: raw.length === 0 ? {} : (JSON.parse(raw) as Record<string, unknown>),
    cacheControl: response.headers.get("cache-control"),
    raw,
  };
}

function assertNoPrivateData(reply: Reply): void {
  assert.equal(reply.raw.includes(ADDRESS), false);
  assert.equal(reply.raw.includes(INSTRUCTIONS), false);
  for (const key of FORBIDDEN_KEYS) {
    assert.equal(reply.raw.includes(`"${key}"`), false, `leaked key ${key}`);
  }
}

async function deniedAudits(id: string): Promise<number> {
  const result = await h.mig.query(
    `SELECT count(*)::int AS n FROM donation.audit_event
      WHERE resource = $1 AND action = 'ACCESS_DENIED' AND outcome = 'DENIED'`,
    [`donation:${id}`],
  );
  return result.rows[0]?.["n"] as number;
}

describe("GET /api/v1/donations (FR-100)", () => {
  test("is tenant scoped, filtered, cursor paginated and clamped to the max limit", async () => {
    const own: string[] = [];
    for (let i = 0; i < 5; i++) {
      own.push(
        await seed(orgA, {
          listing: i < 4 ? "PUBLISHED" : "DRAFT",
          availability: i === 0 ? "RESERVED" : "AVAILABLE",
          withLocation: true,
          createdAt: `2030-01-0${String(i + 1)}T00:00:00Z`,
        }),
      );
    }
    const foreign = await seed(orgB, { listing: "PUBLISHED" });

    const first = await get("", DONOR_A, orgA);
    assert.equal(first.status, 200);
    assert.equal(first.cacheControl, "no-store");
    const firstItems = first.body["items"] as { id: string }[];
    assert.equal(firstItems.length, 2); // default limit
    assert.notEqual(first.body["nextCursor"], null);

    const seen = firstItems.map((i) => i.id);
    let cursor = first.body["nextCursor"] as string | null;
    while (cursor !== null) {
      const page = await get(
        `?limit=2&cursor=${encodeURIComponent(cursor)}`,
        DONOR_A,
        orgA,
      );
      assert.equal(page.status, 200);
      seen.push(...(page.body["items"] as { id: string }[]).map((i) => i.id));
      cursor = page.body["nextCursor"] as string | null;
    }
    assert.deepEqual([...seen].sort(), [...own].sort());
    assert.equal(seen.includes(foreign), false);
    assertNoPrivateData(first);

    const clamped = await get("?limit=100", DONOR_A, orgA);
    assert.equal((clamped.body["items"] as unknown[]).length, 3);

    const drafts = await get("?listingStatus=DRAFT", DONOR_A, orgA);
    assert.deepEqual(
      (drafts.body["items"] as { id: string }[]).map((i) => i.id),
      [own[4]],
    );
    const reserved = await get("?availabilityStatus=RESERVED", DONOR_A, orgA);
    assert.deepEqual(
      (reserved.body["items"] as { id: string }[]).map((i) => i.id),
      [own[0]],
    );
  });

  test("rejects a malformed cursor, an unknown filter and an NGO caller", async () => {
    assert.equal(
      (await get("?cursor=not-a-cursor", DONOR_A, orgA)).status,
      400,
    );
    assert.equal(
      (await get("?listingStatus=BOGUS", DONOR_A, orgA)).status,
      400,
    );
    assert.equal((await get("?orgId=x", DONOR_A, orgA)).status, 400);
    assert.equal((await get("", NGO, ngoOrg)).status, 422);
  });
});

describe("GET /api/v1/donations/:id (FR-101, FR-103, AC-005, AC-011)", () => {
  test("owner and Platform_Admin get the public location only", async () => {
    const id = await seed(orgA, { listing: "PUBLISHED", withLocation: true });
    for (const reply of [
      await get(`/${id}`, DONOR_A, orgA),
      await get(`/${id}`, ADMIN),
    ]) {
      assert.equal(reply.status, 200);
      assert.equal(reply.cacheControl, "no-store");
      assert.equal(reply.body["id"], id);
      assert.deepEqual(reply.body["publicLocation"], {
        approxLat: 23.02,
        approxLng: 72.57,
        publicLabel: "Demo Cafe",
        localityLabel: "Navrangpura",
      });
      assertNoPrivateData(reply);
    }
  });

  test("another tenant, an NGO member and an unknown id all get 404; a cross-tenant miss is audited", async () => {
    const id = await seed(orgB, { listing: "PUBLISHED", withLocation: true });
    const crossTenant = await get(`/${id}`, DONOR_A, orgA);
    assert.equal(crossTenant.status, 404);
    assertNoPrivateData(crossTenant);
    assert.equal(await deniedAudits(id), 1);

    assert.equal((await get(`/${id}`, NGO, ngoOrg)).status, 404);
    assert.equal((await get(`/${id}`, DONOR_A, orgB)).status, 404); // not a member of the header org
    const unknown = randomUUID();
    donationIds.push(unknown);
    assert.equal((await get(`/${unknown}`, DONOR_A, orgA)).status, 404);
    assert.equal((await get("/not-a-uuid", DONOR_A, orgA)).status, 404);
  });
});

describe("GET /api/v1/donations/:id/public (FR-102, AC-011)", () => {
  test("a VERIFIED NGO member reads the public shape of a PUBLISHED donation", async () => {
    const id = await seed(orgA, {
      listing: "PUBLISHED",
      availability: "RESERVED",
      withLocation: true,
    });
    const reply = await get(`/${id}/public`, NGO, ngoOrg);
    assert.equal(reply.status, 200);
    assert.equal(reply.cacheControl, "no-store");
    assert.equal(reply.body["id"], id);
    assert.equal(reply.body["foodName"], "Dal");
    assert.deepEqual(reply.body["publicLocation"], {
      approxLat: 23.02,
      approxLng: 72.57,
      publicLabel: "Demo Cafe",
      localityLabel: "Navrangpura",
    });
    assertNoPrivateData(reply);
    assert.equal(reply.raw.includes(orgA), false);
  });

  test("every other state, caller and organization status gets 404", async () => {
    for (const listing of ["DRAFT", "PAUSED", "CANCELLED", "EXPIRED"]) {
      const id = await seed(orgA, { listing, withLocation: true });
      assert.equal((await get(`/${id}/public`, NGO, ngoOrg)).status, 404);
    }
    const published = await seed(orgA, { listing: "PUBLISHED" });
    assert.equal(
      (await get(`/${published}/public`, NGO_PENDING, pendingNgoOrg)).status,
      404,
    );
    assert.equal(
      (await get(`/${published}/public`, DONOR_A, orgA)).status,
      404,
    );
    assert.equal((await get(`/${published}/public`, ADMIN)).status, 403);
    assert.ok((await deniedAudits(published)) >= 2);
  });
});

describe("GET /api/v1/donations/:id/history (FR-104, AC-005)", () => {
  test("returns status, quantity and revision rows in stable order with cursor pagination", async () => {
    const id = await seed(orgA, { listing: "PUBLISHED" });
    const rows: [string, string][] = [
      ["status", "2030-01-01T00:00:01Z"],
      ["quantity", "2030-01-01T00:00:02Z"],
      ["revision", "2030-01-01T00:00:03Z"],
      ["status", "2030-01-01T00:00:03Z"],
      ["status", "2030-01-01T00:00:04Z"],
    ];
    for (const [kind, at] of rows) {
      if (kind === "status") {
        await h.mig.query(
          `INSERT INTO donation.donation_status_history
             (donation_id, from_listing_status, to_listing_status, actor_user_id, occurred_at)
           VALUES ($1::uuid, 'DRAFT', 'PUBLISHED', $2, $3::timestamptz)`,
          [id, DONOR_A, at],
        );
      } else if (kind === "quantity") {
        await h.mig.query(
          `INSERT INTO donation.donation_quantity_history
             (donation_id, kind, new_quantity, new_unit_code, actor_user_id, donation_version, occurred_at)
           VALUES ($1::uuid, 'ORIGINAL_DECLARED', 10, 'kg', $2, 2, $3::timestamptz)`,
          [id, DONOR_A, at],
        );
      } else {
        await h.mig.query(
          `INSERT INTO donation.donation_revision
             (donation_id, changed_field_codes, actor_user_id, donation_version, occurred_at)
           VALUES ($1::uuid, ARRAY['foodName'], $2, 3, $3::timestamptz)`,
          [id, DONOR_A, at],
        );
      }
    }

    const collect = async (user: string, org?: string): Promise<string[]> => {
      const kinds: string[] = [];
      let cursor: string | null = null;
      do {
        const query: string =
          cursor === null
            ? "?limit=2"
            : `?limit=2&cursor=${encodeURIComponent(cursor)}`;
        const page = await get(`/${id}/history${query}`, user, org);
        assert.equal(page.status, 200);
        assert.equal(page.cacheControl, "no-store");
        assertNoPrivateData(page);
        assert.equal(page.raw.includes(DONOR_A), false); // no actor identity
        kinds.push(
          ...(page.body["items"] as { kind: string }[]).map((i) => i.kind),
        );
        cursor = page.body["nextCursor"] as string | null;
      } while (cursor !== null);
      return kinds;
    };
    const expected = ["STATUS", "QUANTITY", "STATUS", "REVISION", "STATUS"];
    assert.deepEqual(await collect(DONOR_A, orgA), expected);
    assert.deepEqual(await collect(ADMIN), expected);
  });

  test("another tenant, an NGO member and a bad cursor are refused", async () => {
    const id = await seed(orgB, { listing: "PUBLISHED" });
    assert.equal((await get(`/${id}/history`, DONOR_A, orgA)).status, 404);
    assert.equal(await deniedAudits(id), 1);
    assert.equal((await get(`/${id}/history`, NGO, ngoOrg)).status, 404);
    assert.equal(
      (await get(`/${id}/history?cursor=bad`, DONOR_B, orgB)).status,
      400,
    );
    assert.equal((await get(`/${id}/history`, DONOR_B, orgB)).status, 200);
  });
});
