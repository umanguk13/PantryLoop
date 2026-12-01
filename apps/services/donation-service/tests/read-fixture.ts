// Shared fixture for the PL-004 task 14.3 read, history and audit tests. Real PostgreSQL via the Compose container.
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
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

export const ADDRESS = "Synthetic Test Address 12, Demo Lane";
export const INSTRUCTIONS = "Ring the synthetic bell twice";

export interface Reply {
  status: number;
  body: Record<string, unknown>;
  cacheControl: string | null;
  raw: string;
}

export interface ReadFixture {
  h: Harness;
  users: Record<
    "adminA" | "staffA" | "adminB" | "staffB" | "ngo" | "ngoPending" | "admin",
    string
  >;
  orgA: string;
  orgB: string;
  ngoOrg: string;
  pendingNgoOrg: string;
  seed: (org: string, listing?: string) => Promise<string>;
  get: (path: string, user: string, org?: string) => Promise<Reply>;
  anonymous: (path: string) => Promise<Reply>;
  deniedAudits: (id: string) => Promise<number>;
  close: () => Promise<void>;
}

const id = (n: number): string =>
  `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

export async function startReadFixture(
  base: number,
  policy: DonationPolicyConfig = { listDefaultLimit: 2, listMaxLimit: 3 },
): Promise<ReadFixture> {
  const users = {
    adminA: id(base + 1),
    staffA: id(base + 2),
    adminB: id(base + 3),
    staffB: id(base + 4),
    ngo: id(base + 5),
    ngoPending: id(base + 6),
    admin: id(base + 7),
  };
  const h = await createHarness();
  const auth = await TestAuthProvider.create();
  const orgs = new StubOrganizationContextClient();
  const token = userTokenMiddleware(auth);
  const account = accountStatusMiddleware({
    getAccountContext: (userId: string) =>
      Promise.resolve({
        accountStatus: "ACTIVE",
        platformRoles: userId === users.admin ? ["PLATFORM_ADMIN"] : [],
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
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const baseUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;

  const orgA = h.newOrganization();
  const orgB = h.newOrganization();
  const ngoOrg = randomUUID();
  const pendingNgoOrg = randomUUID();
  const member = (
    user: string,
    org: string,
    role: string,
    status: "VERIFIED" | "PENDING" = "VERIFIED",
  ): void =>
    orgs.setMembership(user, org, {
      active: true,
      // The live check can report roles that the port type does not list.
      role: role as unknown as "DONOR_ADMIN",
      organizationStatus: status,
    });
  member(users.adminA, orgA, "DONOR_ADMIN");
  member(users.staffA, orgA, "DONOR_STAFF");
  member(users.adminB, orgB, "DONOR_ADMIN");
  member(users.staffB, orgB, "DONOR_STAFF");
  member(users.ngo, ngoOrg, "NGO_ADMIN");
  member(users.ngoPending, pendingNgoOrg, "NGO_ADMIN", "PENDING");

  const donationIds: string[] = [];
  const seed = async (org: string, listing = "DRAFT"): Promise<string> => {
    const donationId = randomUUID();
    donationIds.push(donationId);
    await h.mig.query(
      `INSERT INTO donation.donation
         (id, donor_organization_id, listing_status, availability_status, aggregate_version, food_name,
          category_code, current_quantity, current_unit_code, original_quantity, original_unit_code,
          collection_deadline_at, published_at, created_by_user_id, created_at, updated_at)
       VALUES ($1::uuid, $2::uuid, $3, 'AVAILABLE', 1, 'Dal', 'COOKED', 10, 'kg', 10, 'kg',
               '2030-03-01T00:00:00Z', CASE WHEN $5::boolean THEN now() END, $4, now(), now())`,
      [donationId, org, listing, users.adminA, listing === "PUBLISHED"],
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
    return donationId;
  };

  return {
    h,
    users,
    orgA,
    orgB,
    ngoOrg,
    pendingNgoOrg,
    seed,
    async get(path, user, org) {
      const response = await fetch(`${baseUrl}/api/v1/donations${path}`, {
        headers: {
          authorization: `Bearer ${await auth.issueToken({ sub: user })}`,
          ...(org === undefined ? {} : { "x-active-organization-id": org }),
        },
      });
      const raw = await response.text();
      return {
        status: response.status,
        body:
          raw.length === 0 ? {} : (JSON.parse(raw) as Record<string, unknown>),
        cacheControl: response.headers.get("cache-control"),
        raw,
      };
    },
    async anonymous(path) {
      const response = await fetch(`${baseUrl}/api/v1/donations${path}`);
      const raw = await response.text();
      return {
        status: response.status,
        body: {},
        cacheControl: response.headers.get("cache-control"),
        raw,
      };
    },
    async deniedAudits(donationId) {
      const result = await h.mig.query(
        `SELECT count(*)::int AS n FROM donation.audit_event
          WHERE resource = $1 AND action = 'ACCESS_DENIED' AND outcome = 'DENIED'`,
        [`donation:${donationId}`],
      );
      return result.rows[0]?.["n"] as number;
    },
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      const resources = donationIds.map((d) => `donation:${d}`);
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
    },
  };
}
