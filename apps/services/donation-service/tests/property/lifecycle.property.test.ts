// PL-004 task 9.4: property tests for the listing lifecycle, through the real donations router (publish, pause,
// resume, cancel), the real UnitOfWork, the real expiration sweep and the local Compose PostgreSQL.
// DB-backed, so numRuns stays modest and every run uses a fresh organization.
//
// Property 19: Publication succeeds exactly when the Donation is complete and the organization is eligible.
// Property 21: Expiration is exactly-once under concurrency and immediate in snapshots.
// Property 22: Cancellation emits an event only for a Donation that was ever published.
//
// **Validates: Requirements FR-061, FR-068, FR-070, FR-066**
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
import { runExpirationSweep } from "../../src/modules/donation/application/run-expiration-sweep.ts";
import { evaluateReservable } from "../../src/modules/donation/domain/hold.ts";
import type { HoldKind } from "../../src/modules/donation/domain/hold.ts";
import { createTenantScope } from "../../src/modules/donation/domain/tenant-scope.ts";
import type { MembershipCheckResult } from "../../src/modules/donation/infrastructure/organization-context/organization-context-client.ts";
import { StubOrganizationContextClient } from "../../src/modules/donation/infrastructure/organization-context/stub-organization-context-client.ts";
import type { DonationPolicyConfig } from "../../src/modules/donation/infrastructure/policy/policy-config.ts";
import { accountStatusMiddleware } from "../../src/modules/donation/presentation/middleware/account-status.middleware.ts";
import { tenantScopeMiddleware } from "../../src/modules/donation/presentation/middleware/tenant-scope.middleware.ts";
import { createDonationsRouter } from "../../src/modules/donation/presentation/routers/donations.router.ts";
import { createHarness, type Harness } from "../integration/runtime.ts";

const USER = "00000000-0000-4000-8000-0000000000f9";
const DECLARATION = "decl-life-prop-1";
const NOW = new Date("2030-01-01T00:00:00Z");
const PAST_DEADLINE = "2029-12-31T00:00:00Z";
const FUTURE_DEADLINE = "2030-03-01T00:00:00Z";

type Listing = "DRAFT" | "PUBLISHED" | "PAUSED";
type OrgStatus = "PENDING" | "VERIFIED" | "REJECTED" | "SUSPENDED";
type Action = "publish" | "pause" | "resume" | "cancel";

let h: Harness;
let auth: TestAuthProvider;
let server: ReturnType<ReturnType<typeof express>["listen"]>;
let baseUrl: string;
const orgs = new StubOrganizationContextClient();
const donationIds: string[] = [];

/** Mutable on purpose: Property 19 reconfigures the declaration policy between runs. */
const policy: Record<string, unknown> = {};
function resetPolicy(): void {
  for (const key of Object.keys(policy)) delete policy[key];
  policy["declarationPolicyVersion"] = DECLARATION;
  policy["categoryCatalog"] = new Set(["COOKED", "BAKERY"]);
}

before(async () => {
  h = await createHarness();
  auth = await TestAuthProvider.create();
  resetPolicy();
  const app = express();
  app.use(correlationIdMiddleware());
  app.use(
    "/api/v1/donations",
    createDonationsRouter({
      uow: h.uow,
      policy: policy as DonationPolicyConfig,
      now: () => NOW,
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
  try {
    // The runtime role cannot delete audit rows, so this suite removes its own as the migration role.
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
  } finally {
    await h.cleanup();
  }
});

// ---------------------------------------------------------------------------------------------- helpers

function newOrg(status: OrgStatus = "VERIFIED"): string {
  const org = h.newOrganization();
  orgs.setMembership(USER, org, {
    active: true,
    role: "DONOR_ADMIN",
    organizationStatus: status,
  } as MembershipCheckResult);
  return org;
}

interface SeedOptions {
  readonly listing?: Listing;
  readonly foodName?: string | null;
  readonly category?: string | null;
  readonly quantity?: number | null;
  readonly unit?: string | null;
  readonly deadline?: string | null;
  readonly withLocation?: boolean;
  readonly availability?: "AVAILABLE";
  readonly withPublishedAt?: boolean;
}

async function seed(org: string, options: SeedOptions = {}): Promise<string> {
  const id = randomUUID();
  donationIds.push(id);
  const listing = options.listing ?? "DRAFT";
  const quantity = options.quantity === undefined ? 10 : options.quantity;
  const unit = options.unit === undefined ? "kg" : options.unit;
  const published = listing !== "DRAFT";
  await h.mig.query(
    `INSERT INTO donation.donation
       (id, donor_organization_id, listing_status, availability_status, aggregate_version, food_name,
        category_code, current_quantity, current_unit_code, original_quantity, original_unit_code,
        collection_deadline_at, published_at, created_by_user_id, updated_at)
     VALUES ($1::uuid, $2::uuid, $3, 'AVAILABLE', 1, $4, $5, $6, $7, $8, $9, $10, $11, $12, now())`,
    [
      id,
      org,
      listing,
      options.foodName === undefined ? "Dal" : options.foodName,
      options.category === undefined ? "COOKED" : options.category,
      quantity,
      unit,
      published ? quantity : null,
      published ? unit : null,
      options.deadline === undefined ? FUTURE_DEADLINE : options.deadline,
      published ? "2029-12-30T00:00:00Z" : null,
      USER,
    ],
  );
  if (options.withLocation !== false) {
    await h.mig.query(
      `INSERT INTO donation.donation_location_public (donation_id, approx_lat, approx_lng) VALUES ($1::uuid, 23.0, 72.5)`,
      [id],
    );
    await h.mig.query(
      `INSERT INTO donation.donation_location_private (donation_id, exact_address, exact_lat, exact_lng)
       VALUES ($1::uuid, 'synthetic test address', 23.0001, 72.5001)`,
      [id],
    );
  }
  if (published) {
    await h.mig.query(
      `INSERT INTO donation.donor_declaration (donation_id, user_id, declaration_policy_version, donation_version)
       VALUES ($1::uuid, $2, $3, 1)`,
      [id, USER, DECLARATION],
    );
  }
  return id;
}

interface Res {
  status: number;
  body: Record<string, unknown>;
}

async function act(
  action: Action,
  org: string,
  id: string,
  body: Record<string, unknown>,
): Promise<Res> {
  const response = await fetch(`${baseUrl}/api/v1/donations/${id}/${action}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${await auth.issueToken({ sub: USER })}`,
      "x-active-organization-id": org,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
  return {
    status: response.status,
    body: (await response.json()) as Record<string, unknown>,
  };
}

const errorCode = (res: Res): unknown =>
  (res.body["error"] as { code?: string } | undefined)?.code;

const rows = async (sql: string, params: unknown[]) =>
  (await h.mig.query(sql, params)).rows as Record<string, unknown>[];

const stored = async (id: string) =>
  (
    await rows(
      `SELECT listing_status AS listing, aggregate_version AS version FROM donation.donation WHERE id = $1::uuid`,
      [id],
    )
  )[0] as { listing: string; version: number };

const eventCount = async (id: string, type: string): Promise<number> =>
  Number(
    (
      await rows(
        `SELECT count(*)::int AS n FROM donation.outbox WHERE event_type = $2 AND payload->>'aggregateId' = $1`,
        [id, type],
      )
    )[0]?.["n"],
  );

const anyEventCount = async (id: string): Promise<number> =>
  Number(
    (
      await rows(
        `SELECT count(*)::int AS n FROM donation.outbox
          WHERE payload->>'aggregateId' = $1 AND event_type <> 'AuditEventRecorded'`,
        [id],
      )
    )[0]?.["n"],
  );

const RUNS = (n: number) => ({ numRuns: n });

// ------------------------------------------------------------------------------------------ Property 19

describe("Property 19: publication succeeds exactly when the Donation is complete and the organization is eligible (FR-061)", () => {
  const spec = fc.record({
    // food_name is NOT NULL in the schema, so "missing" is a blank value here.
    foodName: fc.constantFrom<string>("Dal", "  "),
    category: fc.constantFrom<string | null>(
      "COOKED",
      "BAKERY",
      "UNKNOWN",
      null,
    ),
    quantity: fc.constantFrom<number | null>(10, 0.5, null),
    unit: fc.constantFrom<string | null>("kg", null),
    deadline: fc.constantFrom<string | null>(
      FUTURE_DEADLINE,
      PAST_DEADLINE,
      NOW.toISOString(),
      null,
    ),
    withLocation: fc.boolean(),
    confirmed: fc.boolean(),
    status: fc.constantFrom<OrgStatus>(
      "VERIFIED",
      "VERIFIED",
      "PENDING",
      "REJECTED",
      "SUSPENDED",
    ),
    policyConfigured: fc.boolean(),
    catalogConfigured: fc.boolean(),
  });

  test("[Property 19] publish succeeds iff every required field is valid, the organization is VERIFIED and the policy is configured; otherwise the most specific code and the Donation stays DRAFT", async () => {
    try {
      await fc.assert(
        fc.asyncProperty(spec, async (s) => {
          if (s.policyConfigured)
            policy["declarationPolicyVersion"] = DECLARATION;
          else delete policy["declarationPolicyVersion"];
          if (s.catalogConfigured)
            policy["categoryCatalog"] = new Set(["COOKED", "BAKERY"]);
          else delete policy["categoryCatalog"];
          const org = newOrg(s.status);
          const id = await seed(org, {
            foodName: s.foodName,
            category: s.category,
            quantity: s.quantity,
            unit: s.unit,
            deadline: s.deadline,
            withLocation: s.withLocation,
          });

          const complete =
            s.foodName.trim().length > 0 &&
            (s.category === "COOKED" || s.category === "BAKERY") &&
            s.quantity !== null &&
            s.unit !== null &&
            s.withLocation &&
            s.deadline !== null &&
            new Date(s.deadline).getTime() > NOW.getTime() &&
            s.confirmed;
          const expectedCode =
            !s.policyConfigured || !s.catalogConfigured
              ? "POLICY_NOT_CONFIGURED"
              : s.status === "SUSPENDED"
                ? "ORGANIZATION_SUSPENDED"
                : s.status !== "VERIFIED"
                  ? "ORGANIZATION_NOT_VERIFIED"
                  : !complete
                    ? "DONATION_INCOMPLETE"
                    : null;

          const res = await act("publish", org, id, {
            expectedVersion: 1,
            ...(s.confirmed ? { declarationPolicyVersion: DECLARATION } : {}),
          });

          if (expectedCode === null) {
            assert.equal(res.status, 200, JSON.stringify(res.body));
            assert.deepEqual(await stored(id), {
              listing: "PUBLISHED",
              version: 2,
            });
            assert.equal(await eventCount(id, "DonationPublished"), 1);
          } else {
            assert.equal(errorCode(res), expectedCode, JSON.stringify(s));
            assert.deepEqual(await stored(id), {
              listing: "DRAFT",
              version: 1,
            });
            assert.equal(await anyEventCount(id), 0);
          }
        }),
        RUNS(40),
      );
    } finally {
      resetPolicy();
    }
  });
});

// ------------------------------------------------------------------------------------------ Property 21

describe("Property 21: expiration is exactly-once under concurrency and immediate in snapshots (FR-068, FR-070)", () => {
  const SWEEP_AT = new Date("2030-03-01T12:00:00.000Z");

  async function seedDue(
    org: string,
    listing: "PUBLISHED" | "PAUSED",
    deadline: Date,
  ): Promise<string> {
    return seed(org, { listing, deadline: deadline.toISOString() });
  }

  test("[Property 21] a Donation at or past its deadline is never Reservable in a snapshot, before any sweep runs", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<"PUBLISHED" | "PAUSED">("PUBLISHED", "PAUSED"),
        fc.integer({ min: -3_600_000, max: 3_600_000 }),
        async (listing, offsetMs) => {
          const org = newOrg();
          const deadline = new Date(SWEEP_AT.getTime());
          const id = await seedDue(org, listing, deadline);
          const now = new Date(deadline.getTime() + offsetMs);

          const scope = createTenantScope({
            organizationId: org,
            userId: USER,
          });
          const result = await h.uow.run(async ({ repositories }) => {
            const row = await repositories.donations.findById(scope, id);
            if (row === null) throw new Error("donation not found");
            const holds = await repositories.holds.listActive(scope, id);
            return evaluateReservable({
              listingStatus: row.listingStatus,
              availabilityStatus: row.availabilityStatus,
              activeHolds: holds.map((hold) => hold.kind as HoldKind),
              collectionDeadline: row.collectionDeadlineAt as Date,
              now,
              currentQuantity: Number(row.currentQuantity),
            });
          });

          const passed = offsetMs >= 0;
          if (passed) {
            assert.equal(result.reservable, false);
            assert.ok(result.reasons.includes("DEADLINE_PASSED"));
          } else {
            assert.equal(
              result.reservable,
              listing === "PUBLISHED",
              JSON.stringify(result),
            );
          }
          // The sweeper has not run: nothing is stored or emitted.
          assert.equal((await stored(id)).listing, listing);
          assert.equal(await eventCount(id, "DonationExpired"), 0);
        },
      ),
      RUNS(25),
    );
  });

  test("[Property 21] any number of concurrent sweepers expire each due Donation once and emit one DonationExpired", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.constantFrom<"PUBLISHED" | "PAUSED">("PUBLISHED", "PAUSED"),
          {
            minLength: 1,
            maxLength: 6,
          },
        ),
        fc.integer({ min: 2, max: 4 }),
        fc.integer({ min: 0, max: 2 }),
        async (listings, sweepers, notDue) => {
          const org = newOrg();
          const due: string[] = [];
          for (const listing of listings) {
            due.push(
              await seedDue(org, listing, new Date(SWEEP_AT.getTime() - 1000)),
            );
          }
          const notDueIds: string[] = [];
          for (let i = 0; i < notDue; i += 1) {
            notDueIds.push(
              await seedDue(
                org,
                "PUBLISHED",
                new Date(SWEEP_AT.getTime() + 1000),
              ),
            );
          }

          const results = await Promise.all(
            Array.from({ length: sweepers }, () =>
              runExpirationSweep({
                uow: h.uow,
                now: () => SWEEP_AT,
                donorOrganizationId: org,
              }),
            ),
          );

          const expired = results.flatMap((r) => [...r.expiredIds]);
          assert.deepEqual([...expired].sort(), [...due].sort());
          for (const r of results) assert.deepEqual(r.failedIds, []);
          for (const id of due) {
            assert.deepEqual(await stored(id), {
              listing: "EXPIRED",
              version: 2,
            });
            assert.equal(await eventCount(id, "DonationExpired"), 1);
            assert.equal(
              Number(
                (
                  await rows(
                    `SELECT count(*)::int AS n FROM donation.donation_status_history WHERE donation_id = $1::uuid`,
                    [id],
                  )
                )[0]?.["n"],
              ),
              1,
            );
          }
          for (const id of notDueIds) {
            assert.deepEqual(await stored(id), {
              listing: "PUBLISHED",
              version: 1,
            });
            assert.equal(await eventCount(id, "DonationExpired"), 0);
          }
        },
      ),
      RUNS(15),
    );
  });
});

// ------------------------------------------------------------------------------------------ Property 22

describe("Property 22: cancellation emits an event only for a Donation that was ever published (FR-066)", () => {
  const step = fc.constantFrom<Action>("publish", "pause", "resume");

  test("[Property 22] after any action sequence from DRAFT, cancel emits DonationCancelled iff publish ever succeeded", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(step, { maxLength: 5 }),
        fc.constantFrom<OrgStatus>("VERIFIED", "SUSPENDED"),
        async (steps, status) => {
          const org = newOrg(status);
          const id = await seed(org, {});
          let everPublished = false;
          for (const action of steps) {
            const version = (await stored(id)).version;
            const res = await act(
              action,
              org,
              id,
              action === "publish"
                ? {
                    expectedVersion: version,
                    declarationPolicyVersion: DECLARATION,
                  }
                : { expectedVersion: version },
            );
            if (action === "publish" && res.status === 200)
              everPublished = true;
          }

          const version = (await stored(id)).version;
          const cancel = await act("cancel", org, id, {
            expectedVersion: version,
            reasonCode: "DONOR_REQUEST",
          });
          assert.equal(cancel.status, 200, JSON.stringify(cancel.body));
          assert.equal((await stored(id)).listing, "CANCELLED");
          assert.equal(
            await eventCount(id, "DonationCancelled"),
            everPublished ? 1 : 0,
            JSON.stringify({ steps, status, everPublished }),
          );
        },
      ),
      RUNS(30),
    );
  });

  test("[Property 22] cancelling a seeded PUBLISHED or PAUSED Donation emits exactly one event, a DRAFT none", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<Listing>("DRAFT", "PUBLISHED", "PAUSED"),
        fc.constantFrom<OrgStatus>("VERIFIED", "SUSPENDED"),
        async (listing, status) => {
          const org = newOrg(status);
          const id = await seed(org, { listing });
          const cancel = await act("cancel", org, id, {
            expectedVersion: 1,
            reasonCode: "DONOR_REQUEST",
          });
          assert.equal(cancel.status, 200, JSON.stringify(cancel.body));
          assert.equal(
            await eventCount(id, "DonationCancelled"),
            listing === "DRAFT" ? 0 : 1,
          );
        },
      ),
      RUNS(15),
    );
  });
});
