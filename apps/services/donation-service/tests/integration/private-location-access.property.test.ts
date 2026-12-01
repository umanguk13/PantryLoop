// PL-004 task 8.3: Property 15, private-location access is granted only to the owning donor role.
// Real router, real use cases and the local Compose PostgreSQL. Validates: FR-044, FR-045.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import {
  TestAuthProvider,
  correlationIdMiddleware,
  createLogger,
  errorHandler,
  userTokenMiddleware,
} from "@pantryloop/backend-common";
import express from "express";
import fc from "fast-check";
import { createTenantScope } from "../../src/modules/donation/domain/tenant-scope.ts";
import { setPickupLocation } from "../../src/modules/donation/application/set-pickup-location.ts";
import { StubOrganizationContextClient } from "../../src/modules/donation/infrastructure/organization-context/stub-organization-context-client.ts";
import type { DonationPolicyConfig } from "../../src/modules/donation/infrastructure/policy/policy-config.ts";
import { accountStatusMiddleware } from "../../src/modules/donation/presentation/middleware/account-status.middleware.ts";
import { tenantScopeMiddleware } from "../../src/modules/donation/presentation/middleware/tenant-scope.middleware.ts";
import { createDonationsRouter } from "../../src/modules/donation/presentation/routers/donations.router.ts";
import { createHarness, type Harness } from "./runtime.ts";

const NOW = new Date("2030-01-01T00:00:00Z");
const ADDRESS = "Synthetic Property Address 7, Demo Lane";
const policy: DonationPolicyConfig = {
  categoryCatalog: new Set(["COOKED"]),
  publicCoordinatePrecisionMeters: 500,
};

let h: Harness;
let auth: TestAuthProvider;
let server: ReturnType<ReturnType<typeof express>["listen"]>;
let baseUrl: string;
const orgs = new StubOrganizationContextClient();
const admins = new Set<string>();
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
              platformRoles: admins.has(userId) ? ["PLATFORM_ADMIN"] : [],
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

type CallerKind =
  | "OWNER_ADMIN"
  | "OWNER_STAFF"
  | "OWNER_REMOVED"
  | "OTHER_TENANT_DONOR_OWN_HEADER"
  | "OTHER_TENANT_DONOR_FOREIGN_HEADER"
  | "NGO_MEMBER_OF_OWN_ORG"
  | "NGO_ROLE_IN_DONOR_ORG"
  | "PLATFORM_ADMIN_WITH_HEADER"
  | "PLATFORM_ADMIN_NO_HEADER";

const callerArb = fc.constantFrom<CallerKind>(
  "OWNER_ADMIN",
  "OWNER_STAFF",
  "OWNER_REMOVED",
  "OTHER_TENANT_DONOR_OWN_HEADER",
  "OTHER_TENANT_DONOR_FOREIGN_HEADER",
  "NGO_MEMBER_OF_OWN_ORG",
  "NGO_ROLE_IN_DONOR_ORG",
  "PLATFORM_ADMIN_WITH_HEADER",
  "PLATFORM_ADMIN_NO_HEADER",
);

async function seedDonation(org: string, creator: string): Promise<string> {
  const id = randomUUID();
  donationIds.push(id);
  await h.mig.query(
    `INSERT INTO donation.donation
       (id, donor_organization_id, listing_status, availability_status, aggregate_version, food_name,
        category_code, current_quantity, current_unit_code, original_quantity, original_unit_code,
        collection_deadline_at, created_by_user_id, updated_at)
     VALUES ($1::uuid, $2::uuid, 'DRAFT', 'AVAILABLE', 1, 'Dal', 'COOKED', 10, 'kg', 10, 'kg', $3, $4, now())`,
    [id, org, "2030-03-01T00:00:00Z", creator],
  );
  await setPickupLocation(
    { uow: h.uow, policy, now: () => NOW },
    {
      actor: {
        scope: createTenantScope({ organizationId: org, userId: creator }),
        role: "DONOR_ADMIN",
        organizationStatus: "VERIFIED",
      },
      donationId: id,
      input: {
        exactAddress: ADDRESS,
        exactLat: 23.0225,
        exactLng: 72.5714,
        publicLabel: "Demo Bakery",
        localityLabel: "Navrangpura",
        postalCode: "380009",
      },
    },
  );
  return id;
}

test("Property 15: private-location read succeeds with no-store only for an ACTIVE donor-role member of the owning org", async () => {
  await fc.assert(
    fc.asyncProperty(callerArb, async (kind) => {
      const owner = randomUUID();
      const donorOrg = h.newOrganization();
      const otherOrg = h.newOrganization();
      const id = await seedDonation(donorOrg, owner);

      const user = randomUUID();
      let header: string | undefined = donorOrg;
      let expectSuccess = false;
      const donorMember = (role: "DONOR_ADMIN" | "DONOR_STAFF") =>
        ({
          active: true,
          role,
          organizationStatus: "VERIFIED",
        }) as const;
      switch (kind) {
        case "OWNER_ADMIN":
          orgs.setMembership(user, donorOrg, donorMember("DONOR_ADMIN"));
          expectSuccess = true;
          break;
        case "OWNER_STAFF":
          orgs.setMembership(user, donorOrg, donorMember("DONOR_STAFF"));
          expectSuccess = true;
          break;
        case "OWNER_REMOVED":
          orgs.setMembership(user, donorOrg, { active: false });
          break;
        case "OTHER_TENANT_DONOR_OWN_HEADER":
          orgs.setMembership(user, otherOrg, donorMember("DONOR_ADMIN"));
          header = otherOrg;
          break;
        case "OTHER_TENANT_DONOR_FOREIGN_HEADER":
          orgs.setMembership(user, otherOrg, donorMember("DONOR_STAFF"));
          break;
        case "NGO_MEMBER_OF_OWN_ORG":
          orgs.setMembership(user, otherOrg, {
            active: true,
            role: "NGO_STAFF" as unknown as "DONOR_ADMIN",
            organizationStatus: "VERIFIED",
          });
          header = otherOrg;
          break;
        case "NGO_ROLE_IN_DONOR_ORG":
          orgs.setMembership(user, donorOrg, {
            active: true,
            role: "NGO_ADMIN" as unknown as "DONOR_ADMIN",
            organizationStatus: "VERIFIED",
          });
          break;
        case "PLATFORM_ADMIN_WITH_HEADER":
          admins.add(user);
          break;
        case "PLATFORM_ADMIN_NO_HEADER":
          admins.add(user);
          header = undefined;
          break;
      }

      const response = await fetch(
        `${baseUrl}/api/v1/donations/${id}/pickup-location`,
        {
          headers: {
            authorization: `Bearer ${await auth.issueToken({ sub: user })}`,
            ...(header === undefined
              ? {}
              : { "x-active-organization-id": header }),
          },
        },
      );
      const text = await response.text();
      if (expectSuccess) {
        assert.equal(response.status, 200, kind);
        assert.equal(response.headers.get("cache-control"), "no-store", kind);
        assert.equal(
          (JSON.parse(text) as { exactAddress: string }).exactAddress,
          ADDRESS,
        );
      } else {
        assert.equal(response.status, 404, kind);
        assert.equal(text.includes(ADDRESS), false, kind);
        assert.equal(
          (JSON.parse(text) as { error?: { code?: string } }).error?.code,
          "NOT_FOUND",
          kind,
        );
      }
    }),
    { numRuns: 30 },
  );
});
