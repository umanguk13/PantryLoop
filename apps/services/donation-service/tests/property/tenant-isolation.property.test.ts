// PL-004 task 14.4: property test for tenant isolation, through the real donations router, the real UnitOfWork
// and the local Compose PostgreSQL. DB-backed, so numRuns stays modest.
//
// Property 30: Tenant isolation holds for every Donor_Organization-owned resource.
//
// **Validates: Requirements SEC-003, SEC-004, FR-103**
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
import fc from "fast-check";
import sharp from "sharp";
import { StubOrganizationContextClient } from "../../src/modules/donation/infrastructure/organization-context/stub-organization-context-client.ts";
import type { DonationPolicyConfig } from "../../src/modules/donation/infrastructure/policy/policy-config.ts";
import { InMemoryImageStorage } from "../../src/modules/donation/infrastructure/storage/in-memory-storage.ts";
import { accountStatusMiddleware } from "../../src/modules/donation/presentation/middleware/account-status.middleware.ts";
import { tenantScopeMiddleware } from "../../src/modules/donation/presentation/middleware/tenant-scope.middleware.ts";
import { createDonationsRouter } from "../../src/modules/donation/presentation/routers/donations.router.ts";
import { createHarness, type Harness } from "../integration/runtime.ts";

const id = (n: number): string =>
  `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const ADMIN_A = id(0x2c01);
const ADMIN_B = id(0x2c02);
const STAFF_B = id(0x2c03);
const NOW = new Date("2030-01-01T00:00:00Z");
const NUM_RUNS = 25;
const ADDRESS = "Synthetic Tenant Address 77, Demo Lane";
const INSTRUCTIONS = "Ring the synthetic tenant bell";
const FOOD = "TenantMarkerDal";

const policy: DonationPolicyConfig = {
  listDefaultLimit: 2,
  listMaxLimit: 3,
  publicCoordinatePrecisionMeters: 500,
  declarationPolicyVersion: "decl-tenant-prop-1",
  categoryCatalog: new Set(["COOKED", "BAKERY"]),
  imageAllowedContentTypes: ["image/png"],
  imageMaxBytes: 20_000,
  imageMaxCountPerDonation: 100,
  imageSignedUrlTtlSeconds: 90,
};

let h: Harness;
let auth: TestAuthProvider;
let server: ReturnType<ReturnType<typeof express>["listen"]>;
let baseUrl: string;
let orgA: string;
let orgB: string;
const donationIds: string[] = [];
let png: Buffer;

before(async () => {
  h = await createHarness();
  auth = await TestAuthProvider.create();
  orgA = h.newOrganization();
  orgB = h.newOrganization();
  const orgs = new StubOrganizationContextClient();
  const member = (user: string, org: string, role: string): void =>
    orgs.setMembership(user, org, {
      active: true,
      role: role as unknown as "DONOR_ADMIN",
      organizationStatus: "VERIFIED",
    });
  member(ADMIN_A, orgA, "DONOR_ADMIN");
  member(ADMIN_B, orgB, "DONOR_ADMIN");
  member(STAFF_B, orgB, "DONOR_STAFF");
  const userAuth = [
    userTokenMiddleware(auth),
    accountStatusMiddleware({
      getAccountContext: () =>
        Promise.resolve({ accountStatus: "ACTIVE", platformRoles: [] }),
    }),
  ];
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
      now: () => NOW,
      storage: new InMemoryImageStorage(),
      authChain: [...userAuth, tenant],
      userAuthChain: userAuth,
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
  png = await sharp({
    create: {
      width: 8,
      height: 8,
      channels: 3,
      background: { r: 10, g: 20, b: 30 },
    },
  })
    .png()
    .toBuffer();
});

after(async () => {
  await new Promise<void>((resolve) => server?.close(() => resolve()));
  if (h === undefined) return;
  try {
    const resources = donationIds.map((d) => `donation:${d}`);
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
  } finally {
    await h.cleanup();
  }
});

interface Reply {
  status: number;
  raw: string;
  body: Record<string, unknown>;
}

async function send(
  method: string,
  path: string,
  user: string,
  org: string,
  payload?: unknown,
  form?: FormData,
): Promise<Reply> {
  const response = await fetch(`${baseUrl}/api/v1/donations${path}`, {
    method,
    headers: {
      authorization: `Bearer ${await auth.issueToken({ sub: user })}`,
      "x-active-organization-id": org,
      ...(payload === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(form !== undefined
      ? { body: form }
      : payload === undefined
        ? {}
        : { body: JSON.stringify(payload) }),
  });
  const raw = await response.text();
  let body: Record<string, unknown> = {};
  try {
    body = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    body = {};
  }
  return { status: response.status, raw, body };
}

/** Seeds a donation of org A with public and private location and one stored image (uploaded by A's admin). */
async function seed(
  listing: string,
): Promise<{ donationId: string; imageId: string }> {
  const donationId = randomUUID();
  donationIds.push(donationId);
  await h.mig.query(
    `INSERT INTO donation.donation
       (id, donor_organization_id, listing_status, availability_status, aggregate_version, food_name,
        category_code, current_quantity, current_unit_code, original_quantity, original_unit_code,
        collection_deadline_at, published_at, created_by_user_id, created_at, updated_at)
     VALUES ($1::uuid, $2::uuid, $3, 'AVAILABLE', 1, $6, 'COOKED', 10, 'kg', 10, 'kg',
             '2030-03-01T00:00:00Z', CASE WHEN $5::boolean THEN now() END, $4, now(), now())`,
    [donationId, orgA, listing, ADMIN_A, listing === "PUBLISHED", FOOD],
  );
  await h.mig.query(
    `INSERT INTO donation.donation_location_public (donation_id, approx_lat, approx_lng, public_label, locality_label)
     VALUES ($1::uuid, 23.02, 72.57, 'Demo Cafe', 'Navrangpura')`,
    [donationId],
  );
  await h.mig.query(
    `INSERT INTO donation.donation_location_private (donation_id, exact_address, exact_lat, exact_lng, pickup_instructions)
     VALUES ($1::uuid, $2, 23.0212345, 72.5712345, $3)`,
    [donationId, ADDRESS, INSTRUCTIONS],
  );
  const form = new FormData();
  form.append(
    "file",
    new Blob([new Uint8Array(png)], { type: "image/png" }),
    "photo",
  );
  const uploaded = await send(
    "POST",
    `/${donationId}/images`,
    ADMIN_A,
    orgA,
    undefined,
    form,
  );
  assert.equal(uploaded.status, 201, uploaded.raw);
  const imageId = (uploaded.body["id"] ?? uploaded.body["imageId"]) as string;
  assert.equal(typeof imageId, "string", uploaded.raw);
  return { donationId, imageId };
}

interface Route {
  name: string;
  method: string;
  path: (d: string, i: string) => string;
  payload?: unknown;
}

const ROUTES: readonly Route[] = [
  { name: "read", method: "GET", path: (d) => `/${d}` },
  {
    name: "patch",
    method: "PATCH",
    path: (d) => `/${d}`,
    payload: { expectedVersion: 1, foodName: "Hijacked" },
  },
  {
    name: "set location",
    method: "PUT",
    path: (d) => `/${d}/pickup-location`,
    payload: { exactAddress: "Hijack Road 1", exactLat: 23.1, exactLng: 72.6 },
  },
  {
    name: "read location",
    method: "GET",
    path: (d) => `/${d}/pickup-location`,
  },
  { name: "list images", method: "GET", path: (d) => `/${d}/images` },
  {
    name: "delete image",
    method: "DELETE",
    path: (d, i) => `/${d}/images/${i}`,
  },
  {
    name: "image access",
    method: "GET",
    path: (d, i) => `/${d}/images/${i}/access`,
  },
  {
    name: "publish",
    method: "POST",
    path: (d) => `/${d}/publish`,
    payload: { expectedVersion: 1 },
  },
  {
    name: "pause",
    method: "POST",
    path: (d) => `/${d}/pause`,
    payload: { expectedVersion: 1 },
  },
  {
    name: "resume",
    method: "POST",
    path: (d) => `/${d}/resume`,
    payload: { expectedVersion: 1 },
  },
  {
    name: "cancel",
    method: "POST",
    path: (d) => `/${d}/cancel`,
    payload: { expectedVersion: 1, reasonCode: "OTHER" },
  },
  { name: "history", method: "GET", path: (d) => `/${d}/history` },
  { name: "audit-events", method: "GET", path: (d) => `/${d}/audit-events` },
];

async function snapshot(donationId: string): Promise<string> {
  const donation = await h.mig.query(
    `SELECT listing_status, aggregate_version, food_name, current_quantity FROM donation.donation WHERE id = $1::uuid`,
    [donationId],
  );
  const images = await h.mig.query(
    `SELECT count(*)::int AS n FROM donation.donation_image WHERE donation_id = $1::uuid`,
    [donationId],
  );
  const location = await h.mig.query(
    `SELECT exact_address FROM donation.donation_location_private WHERE donation_id = $1::uuid`,
    [donationId],
  );
  return JSON.stringify([donation.rows, images.rows, location.rows]);
}

async function deniedAudits(donationId: string): Promise<number> {
  const result = await h.mig.query(
    `SELECT count(*)::int AS n FROM donation.audit_event
      WHERE resource = $1 AND action = 'ACCESS_DENIED' AND outcome = 'DENIED'`,
    [`donation:${donationId}`],
  );
  return Number(result.rows[0]?.["n"]);
}

describe("Property 30: Tenant isolation holds for every Donor_Organization-owned resource", () => {
  test("every owner route, called from another organization, answers NOT_FOUND with no data, no change and one DENIED audit", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...ROUTES),
        fc.constantFrom(ADMIN_B, STAFF_B),
        fc.constantFrom("DRAFT", "PUBLISHED", "PAUSED"),
        async (route, caller, listing) => {
          const { donationId, imageId } = await seed(listing);
          const before = await snapshot(donationId);
          const deniedBefore = await deniedAudits(donationId);

          const reply = await send(
            route.method,
            route.path(donationId, imageId),
            caller,
            orgB,
            route.payload,
          );

          assert.equal(reply.status, 404, `${route.name}: ${reply.raw}`);
          assert.deepEqual(Object.keys(reply.body), ["error"], route.name);
          assert.equal(
            (reply.body["error"] as Record<string, unknown>)["code"],
            "NOT_FOUND",
            route.name,
          );
          for (const secret of [
            ADDRESS,
            INSTRUCTIONS,
            FOOD,
            imageId,
            "Navrangpura",
          ]) {
            assert.equal(
              reply.raw.includes(secret),
              false,
              `${route.name} leaked ${secret}`,
            );
          }
          assert.equal(
            await snapshot(donationId),
            before,
            `${route.name} changed data`,
          );
          assert.equal(
            await deniedAudits(donationId),
            deniedBefore + 1,
            `${route.name}: DENIED audit count`,
          );
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
