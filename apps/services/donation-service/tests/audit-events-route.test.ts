// PL-004 task 14.2: GET /api/v1/donations/:id/audit-events. Real PostgreSQL via the Compose container.
// Validates: FR-122, FR-123.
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

const DONOR_ADMIN_A = "00000000-0000-4000-8000-0000000000f1";
const DONOR_STAFF_A = "00000000-0000-4000-8000-0000000000f2";
const DONOR_ADMIN_B = "00000000-0000-4000-8000-0000000000f3";
const NGO = "00000000-0000-4000-8000-0000000000f4";
const ADMIN = "00000000-0000-4000-8000-0000000000f5";
const ADDRESS = "Synthetic Test Address 12, Demo Lane";
const SIGNED_URL = "https://storage.example.test/object?token=abc123";
const policy: DonationPolicyConfig = { listDefaultLimit: 2, listMaxLimit: 3 };

let h: Harness;
let auth: TestAuthProvider;
let server: ReturnType<ReturnType<typeof express>["listen"]>;
let baseUrl: string;
const orgs = new StubOrganizationContextClient();
const donationIds: string[] = [];
let orgA: string;
let orgB: string;
let ngoOrg: string;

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
  const member = (user: string, org: string, role: string): void =>
    orgs.setMembership(user, org, {
      active: true,
      role: role as unknown as "DONOR_ADMIN",
      organizationStatus: "VERIFIED",
    });
  member(DONOR_ADMIN_A, orgA, "DONOR_ADMIN");
  member(DONOR_STAFF_A, orgA, "DONOR_STAFF");
  member(DONOR_ADMIN_B, orgB, "DONOR_ADMIN");
  member(NGO, ngoOrg, "NGO_ADMIN");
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

async function seedDonation(org: string): Promise<string> {
  const id = randomUUID();
  donationIds.push(id);
  await h.mig.query(
    `INSERT INTO donation.donation
       (id, donor_organization_id, listing_status, availability_status, aggregate_version, food_name,
        category_code, current_quantity, current_unit_code, original_quantity, original_unit_code,
        collection_deadline_at, created_by_user_id, created_at, updated_at)
     VALUES ($1::uuid, $2::uuid, 'DRAFT', 'AVAILABLE', 1, 'Dal', 'COOKED', 10, 'kg', 10, 'kg',
             '2030-03-01T00:00:00Z', $3, now(), now())`,
    [id, org, DONOR_ADMIN_A],
  );
  return id;
}

async function seedAudit(
  donationId: string,
  action: string,
  at: string,
  metadata: Record<string, unknown> = {},
): Promise<void> {
  await h.mig.query(
    `INSERT INTO donation.audit_event (occurred_at, actor, action, resource, outcome, metadata)
     VALUES ($1::timestamptz, $2, $3, $4, 'SUCCESS', $5::jsonb)`,
    [
      at,
      DONOR_ADMIN_A,
      action,
      `donation:${donationId}`,
      JSON.stringify(metadata),
    ],
  );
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

async function deniedAudits(id: string): Promise<number> {
  const result = await h.mig.query(
    `SELECT count(*)::int AS n FROM donation.audit_event
      WHERE resource = $1 AND action = 'ACCESS_DENIED' AND outcome = 'DENIED'`,
    [`donation:${id}`],
  );
  return result.rows[0]?.["n"] as number;
}

describe("GET /api/v1/donations/:id/audit-events (FR-122, FR-123)", () => {
  test("DONOR_ADMIN and Platform_Admin page through the events in order, with no private data", async () => {
    const id = await seedDonation(orgA);
    await seedAudit(id, "DONATION_CREATED", "2030-01-01T00:00:01Z", {
      donationId: id,
    });
    await seedAudit(id, "DONATION_UPDATED", "2030-01-01T00:00:02Z", {
      changedFieldCodes: ["foodName"],
    });
    // Same instant as the previous row: the id breaks the tie. Private values must not come back.
    await seedAudit(id, "DONATION_PUBLISHED", "2030-01-01T00:00:02Z", {
      donationId: id,
      exactAddress: ADDRESS,
      signedUrl: SIGNED_URL,
    });
    await seedAudit(id, "DONATION_PAUSED", "2030-01-01T00:00:03Z");
    await seedAudit(id, "DONATION_RESUMED", "2030-01-01T00:00:04Z");

    const collect = async (user: string, org?: string): Promise<string[]> => {
      const ids: string[] = [];
      const actions: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const query: string =
          cursor === null
            ? "?limit=2"
            : `?limit=2&cursor=${encodeURIComponent(cursor)}`;
        const page = await get(`/${id}/audit-events${query}`, user, org);
        assert.equal(page.status, 200);
        assert.equal(page.cacheControl, "no-store");
        assert.equal(page.raw.includes(ADDRESS), false);
        assert.equal(page.raw.includes(SIGNED_URL), false);
        assert.equal(page.raw.includes("exactAddress"), false);
        const items = page.body["items"] as { id: string; action: string }[];
        ids.push(...items.map((i) => i.id));
        actions.push(...items.map((i) => i.action));
        cursor = page.body["nextCursor"] as string | null;
        pages += 1;
      } while (cursor !== null);
      assert.equal(pages, 3);
      assert.equal(new Set(ids).size, 5);
      return actions;
    };
    const expected = await collect(DONOR_ADMIN_A, orgA);
    assert.equal(expected[0], "DONATION_CREATED");
    assert.equal(expected[4], "DONATION_RESUMED");
    assert.deepEqual(await collect(ADMIN), expected);
  });

  test("DONOR_STAFF, an NGO member, another tenant and an unknown id are refused with 404", async () => {
    const id = await seedDonation(orgA);
    await seedAudit(id, "DONATION_CREATED", "2030-01-01T00:00:01Z");
    assert.equal(
      (await get(`/${id}/audit-events`, DONOR_STAFF_A, orgA)).status,
      404,
    );
    assert.equal(await deniedAudits(id), 1);
    assert.equal((await get(`/${id}/audit-events`, NGO, ngoOrg)).status, 404);
    assert.equal(
      (await get(`/${id}/audit-events`, DONOR_ADMIN_B, orgB)).status,
      404,
    );
    assert.equal(
      (await get(`/${id}/audit-events`, DONOR_ADMIN_A, orgB)).status,
      404,
    );
    const unknown = randomUUID();
    donationIds.push(unknown);
    assert.equal(
      (await get(`/${unknown}/audit-events`, DONOR_ADMIN_A, orgA)).status,
      404,
    );
    assert.equal((await get(`/${unknown}/audit-events`, ADMIN)).status, 404);
    assert.equal(
      (await get("/not-a-uuid/audit-events", DONOR_ADMIN_A, orgA)).status,
      404,
    );
  });

  test("a malformed cursor, an unknown query key and a bad limit give 400", async () => {
    const id = await seedDonation(orgA);
    for (const query of [
      "?cursor=bad",
      `?cursor=${Buffer.from(JSON.stringify(["x", "y"])).toString("base64url")}`,
      "?orgId=x",
      "?limit=0",
    ]) {
      assert.equal(
        (await get(`/${id}/audit-events${query}`, DONOR_ADMIN_A, orgA)).status,
        400,
        query,
      );
    }
  });
});
