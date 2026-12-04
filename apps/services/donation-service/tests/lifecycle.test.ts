// PL-004 task 9.3: HTTP-level lifecycle tests (publish, pause, resume, cancel) through the real donations
// router, auth chain and error handler, against the local Compose PostgreSQL (real roles).
// Complements tests/publication-lifecycle.test.ts (use-case level) and tests/integration/expiration-sweep.test.ts
// (concurrent sweepers expire once; referenced here, not duplicated). Expiry is covered in tests/expiration.test.ts.
// Validates: FR-060 to FR-067, AC-016, AC-017; testing.md Lifecycle tests.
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
import type { DonorRole } from "../src/modules/donation/infrastructure/organization-context/organization-context-client.ts";
import { StubOrganizationContextClient } from "../src/modules/donation/infrastructure/organization-context/stub-organization-context-client.ts";
import type { DonationPolicyConfig } from "../src/modules/donation/infrastructure/policy/policy-config.ts";
import { accountStatusMiddleware } from "../src/modules/donation/presentation/middleware/account-status.middleware.ts";
import { tenantScopeMiddleware } from "../src/modules/donation/presentation/middleware/tenant-scope.middleware.ts";
import { createDonationsRouter } from "../src/modules/donation/presentation/routers/donations.router.ts";
import { createHarness, type Harness } from "./integration/runtime.ts";

const DONOR = "00000000-0000-4000-8000-0000000000c1";
const NGO_USER = "00000000-0000-4000-8000-0000000000c2";
const NOW = new Date("2030-01-01T00:00:00Z");
const DECLARATION = "decl-lifecycle-1";
const policy: DonationPolicyConfig = {
  categoryCatalog: new Set(["COOKED"]),
  declarationPolicyVersion: DECLARATION,
};

type Listing = "DRAFT" | "PUBLISHED" | "PAUSED" | "CANCELLED" | "EXPIRED";
type Availability = "AVAILABLE" | "RESERVED" | "COMPLETED";
type Action = "publish" | "pause" | "resume" | "cancel";
type OrgStatus = "VERIFIED" | "SUSPENDED" | "PENDING";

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

function newOrg(
  status: OrgStatus = "VERIFIED",
  role: DonorRole = "DONOR_ADMIN",
): string {
  const org = h.newOrganization();
  orgs.setMembership(DONOR, org, {
    active: true,
    role,
    organizationStatus: status,
  });
  return org;
}

async function seed(
  org: string,
  listing: Listing,
  availability: Availability = "AVAILABLE",
  publishedAt: string | null = null,
): Promise<string> {
  const id = randomUUID();
  donationIds.push(id);
  await h.mig.query(
    `INSERT INTO donation.donation
       (id, donor_organization_id, listing_status, availability_status, aggregate_version, food_name,
        category_code, current_quantity, current_unit_code, original_quantity, original_unit_code,
        collection_deadline_at, published_at, created_by_user_id, updated_at)
     VALUES ($1::uuid, $2::uuid, $3, $4, 1, 'Dal', 'COOKED', 12.5, 'kg', $5, $6, '2030-03-01T00:00:00Z', $7, $8, now())`,
    [
      id,
      org,
      listing,
      availability,
      listing === "DRAFT" ? null : 12.5,
      listing === "DRAFT" ? null : "kg",
      publishedAt ?? (listing === "DRAFT" ? null : "2029-12-31T00:00:00Z"),
      DONOR,
    ],
  );
  await h.mig.query(
    `INSERT INTO donation.donation_location_private (donation_id, exact_address, exact_lat, exact_lng)
     VALUES ($1::uuid, 'Synthetic Address 1', 23.02, 72.57)`,
    [id],
  );
  await h.mig.query(
    `INSERT INTO donation.donation_location_public (donation_id, approx_lat, approx_lng)
     VALUES ($1::uuid, 23.0, 72.5)`,
    [id],
  );
  if (listing !== "DRAFT") {
    await h.mig.query(
      `INSERT INTO donation.donor_declaration (donation_id, user_id, declaration_policy_version, donation_version)
       VALUES ($1::uuid, $2, $3, 1)`,
      [id, DONOR, DECLARATION],
    );
  }
  return id;
}

interface Reply {
  status: number;
  body: Record<string, unknown>;
  cacheControl: string | null;
}

async function call(
  action: Action,
  org: string,
  id: string,
  body: Record<string, unknown>,
  user: string = DONOR,
): Promise<Reply> {
  const response = await fetch(`${baseUrl}/api/v1/donations/${id}/${action}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${await auth.issueToken({ sub: user })}`,
      "x-active-organization-id": org,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
  return {
    status: response.status,
    body: (await response.json()) as Record<string, unknown>,
    cacheControl: response.headers.get("cache-control"),
  };
}

const bodyFor = (
  action: Action,
  expectedVersion: number,
): Record<string, unknown> =>
  action === "publish"
    ? { expectedVersion, declarationPolicyVersion: DECLARATION }
    : action === "cancel"
      ? { expectedVersion, reasonCode: "DONOR_REQUEST" }
      : { expectedVersion };

const errorCode = (reply: Reply): unknown =>
  (reply.body["error"] as Record<string, unknown> | undefined)?.["code"];

const rows = async (sql: string, params: unknown[]) =>
  (await h.mig.query(sql, params)).rows as Record<string, unknown>[];
const listingOf = async (id: string): Promise<unknown> =>
  (
    await rows(
      `SELECT listing_status FROM donation.donation WHERE id = $1::uuid`,
      [id],
    )
  )[0]?.["listing_status"];
const versionOf = async (id: string): Promise<unknown> =>
  (
    await rows(
      `SELECT aggregate_version FROM donation.donation WHERE id = $1::uuid`,
      [id],
    )
  )[0]?.["aggregate_version"];
const eventCount = async (id: string, type?: string): Promise<number> =>
  Number(
    (
      await rows(
        `SELECT count(*) AS n FROM donation.outbox
          WHERE payload->>'aggregateId' = $1 AND ($2::text IS NULL OR event_type = $2)
            AND event_type <> 'AuditEventRecorded'`,
        [id, type ?? null],
      )
    )[0]?.["n"],
  );

// Declared Listing_Status transition table (design.md "Listing_Status transitions"), written out
// independently of the production module: [action, allowed source listing statuses, target].
const TABLE: Readonly<Record<Action, { from: Listing[]; to: Listing }>> = {
  publish: { from: ["DRAFT"], to: "PUBLISHED" },
  pause: { from: ["PUBLISHED"], to: "PAUSED" },
  resume: { from: ["PAUSED"], to: "PUBLISHED" },
  cancel: { from: ["DRAFT", "PUBLISHED", "PAUSED"], to: "CANCELLED" },
};
const LISTINGS: Listing[] = [
  "DRAFT",
  "PUBLISHED",
  "PAUSED",
  "CANCELLED",
  "EXPIRED",
];
const ACTIONS: Action[] = ["publish", "pause", "resume", "cancel"];

describe("transition table over HTTP (FR-067, AC-016, AC-017)", () => {
  for (const action of ACTIONS) {
    for (const from of LISTINGS) {
      const legal = TABLE[action].from.includes(from);
      test(`${action} from ${from} ${legal ? `moves to ${TABLE[action].to}` : "fails with INVALID_STATE_TRANSITION"}`, async () => {
        const org = newOrg();
        const id = await seed(org, from);
        const reply = await call(action, org, id, bodyFor(action, 1));
        if (legal) {
          assert.equal(reply.status, 200, JSON.stringify(reply.body));
          assert.equal(reply.cacheControl, "no-store");
          assert.equal(await listingOf(id), TABLE[action].to);
          assert.equal(await versionOf(id), 2);
          assert.equal(
            (
              await rows(
                `SELECT count(*) AS n FROM donation.donation_status_history
                  WHERE donation_id = $1::uuid AND from_listing_status = $2 AND to_listing_status = $3`,
                [id, from, TABLE[action].to],
              )
            )[0]?.["n"],
            "1",
          );
        } else {
          assert.equal(reply.status, 409);
          assert.equal(errorCode(reply), "INVALID_STATE_TRANSITION");
          assert.equal(await listingOf(id), from);
          assert.equal(await versionOf(id), 1);
          assert.equal(await eventCount(id), 0);
        }
      });
    }
  }

  test("availability constraints: pause needs AVAILABLE, cancel is refused once COMPLETED", async () => {
    const org = newOrg();
    const reserved = await seed(org, "PUBLISHED", "RESERVED");
    const completed = await seed(org, "PUBLISHED", "COMPLETED");
    assert.equal(
      errorCode(await call("pause", org, reserved, bodyFor("pause", 1))),
      "INVALID_STATE_TRANSITION",
    );
    assert.equal(
      errorCode(await call("pause", org, completed, bodyFor("pause", 1))),
      "INVALID_STATE_TRANSITION",
    );
    assert.equal(
      errorCode(await call("cancel", org, completed, bodyFor("cancel", 1))),
      "INVALID_STATE_TRANSITION",
    );
    // A RESERVED donation may still be cancelled by the donor (FR-066).
    assert.equal(
      (await call("cancel", org, reserved, bodyFor("cancel", 1))).status,
      200,
    );
    assert.equal(await listingOf(reserved), "CANCELLED");
  });

  test("a replayed action after success is rejected and creates no second event or history row", async () => {
    const org = newOrg();
    const id = await seed(org, "PUBLISHED");
    assert.equal(
      (await call("cancel", org, id, bodyFor("cancel", 1))).status,
      200,
    );
    const replay = await call("cancel", org, id, bodyFor("cancel", 1));
    assert.equal(replay.status, 409);
    assert.equal(errorCode(replay), "INVALID_STATE_TRANSITION");
    assert.equal(await eventCount(id, "DonationCancelled"), 1);
    assert.equal(
      (
        await rows(
          `SELECT count(*) AS n FROM donation.donation_status_history WHERE donation_id = $1::uuid`,
          [id],
        )
      )[0]?.["n"],
      "1",
    );
  });
});

describe("request guards (FR-060 to FR-066)", () => {
  test("a stale expectedVersion returns VERSION_CONFLICT with the current version and changes nothing", async () => {
    const org = newOrg();
    for (const action of ["pause", "cancel"] as const) {
      const id = await seed(org, "PUBLISHED");
      const reply = await call(action, org, id, bodyFor(action, 9));
      assert.equal(reply.status, 409);
      assert.equal(errorCode(reply), "VERSION_CONFLICT");
      assert.equal(await listingOf(id), "PUBLISHED");
    }
    const draft = await seed(org, "DRAFT");
    assert.equal(
      errorCode(await call("publish", org, draft, bodyFor("publish", 9))),
      "VERSION_CONFLICT",
    );
    const paused = await seed(org, "PAUSED");
    assert.equal(
      errorCode(await call("resume", org, paused, bodyFor("resume", 9))),
      "VERSION_CONFLICT",
    );
  });

  test("unknown keys, a missing version and a malformed id are rejected", async () => {
    const org = newOrg();
    const id = await seed(org, "PUBLISHED");
    const unknownKey = await call("pause", org, id, {
      expectedVersion: 1,
      listingStatus: "EXPIRED",
    });
    assert.equal(unknownKey.status, 400);
    assert.equal(errorCode(unknownKey), "VALIDATION_FAILED");
    assert.equal((await call("pause", org, id, {})).status, 400);
    const malformed = await call(
      "pause",
      org,
      "not-a-uuid",
      bodyFor("pause", 1),
    );
    assert.equal(malformed.status, 404);
    assert.equal(await listingOf(id), "PUBLISHED");
  });

  test("another organization's donation answers NOT_FOUND for every action", async () => {
    const owner = newOrg();
    const other = newOrg();
    const id = await seed(owner, "PUBLISHED");
    for (const action of ACTIONS) {
      const reply = await call(action, other, id, bodyFor(action, 1));
      assert.equal(reply.status, 404, action);
      assert.equal(errorCode(reply), "NOT_FOUND");
    }
    assert.equal(await listingOf(id), "PUBLISHED");
  });

  test("a non-donor role cannot run a lifecycle action", async () => {
    const org = h.newOrganization();
    orgs.setMembership(NGO_USER, org, {
      active: true,
      role: "NGO_ADMIN" as DonorRole,
      organizationStatus: "VERIFIED",
    });
    const id = await seed(org, "PUBLISHED");
    const reply = await call("cancel", org, id, bodyFor("cancel", 1), NGO_USER);
    assert.ok(
      reply.status === 403 || reply.status === 422,
      String(reply.status),
    );
    assert.equal(await listingOf(id), "PUBLISHED");
  });
});

describe("suspended and unverified organizations (FR-062, FR-065, FR-066)", () => {
  test("publish and resume are blocked for a SUSPENDED organization with no write", async () => {
    const org = newOrg("SUSPENDED");
    const draft = await seed(org, "DRAFT");
    const paused = await seed(org, "PAUSED");
    for (const [action, id] of [
      ["publish", draft],
      ["resume", paused],
    ] as const) {
      const reply = await call(action, org, id, bodyFor(action, 1));
      assert.equal(reply.status, 403, action);
      assert.equal(errorCode(reply), "ORGANIZATION_SUSPENDED");
      assert.equal(await versionOf(id), 1);
      assert.equal(await eventCount(id), 0);
    }
    assert.equal(await listingOf(draft), "DRAFT");
    assert.equal(await listingOf(paused), "PAUSED");
  });

  test("publish and resume are blocked for a PENDING organization", async () => {
    const org = newOrg("PENDING");
    const draft = await seed(org, "DRAFT");
    const paused = await seed(org, "PAUSED");
    assert.equal(
      errorCode(await call("publish", org, draft, bodyFor("publish", 1))),
      "ORGANIZATION_NOT_VERIFIED",
    );
    assert.equal(
      errorCode(await call("resume", org, paused, bodyFor("resume", 1))),
      "ORGANIZATION_NOT_VERIFIED",
    );
  });

  test("cancel is allowed while SUSPENDED: a draft emits no event, a published donation emits exactly one", async () => {
    const org = newOrg("SUSPENDED");
    const draft = await seed(org, "DRAFT");
    const published = await seed(org, "PUBLISHED");
    const paused = await seed(org, "PAUSED");
    for (const id of [draft, published, paused]) {
      const reply = await call("cancel", org, id, bodyFor("cancel", 1));
      assert.equal(reply.status, 200, JSON.stringify(reply.body));
      assert.equal(await listingOf(id), "CANCELLED");
    }
    assert.equal(await eventCount(draft, "DonationCancelled"), 0);
    assert.equal(await eventCount(published, "DonationCancelled"), 1);
    assert.equal(await eventCount(paused, "DonationCancelled"), 1);
  });

  test("pause is allowed while SUSPENDED (it only reduces exposure)", async () => {
    const org = newOrg("SUSPENDED");
    const id = await seed(org, "PUBLISHED");
    assert.equal(
      (await call("pause", org, id, bodyFor("pause", 1))).status,
      200,
    );
    assert.equal(await listingOf(id), "PAUSED");
  });
});

describe("events per action (FR-061, FR-064, FR-065, FR-066)", () => {
  test("publish emits one DonationPublished, then pause, resume and cancel emit one event each, in order", async () => {
    const org = newOrg();
    const id = await seed(org, "DRAFT");
    assert.equal(
      (await call("publish", org, id, bodyFor("publish", 1))).status,
      200,
    );
    assert.equal(
      (await call("pause", org, id, bodyFor("pause", 2))).status,
      200,
    );
    assert.equal(
      (await call("resume", org, id, bodyFor("resume", 3))).status,
      200,
    );
    assert.equal(
      (await call("cancel", org, id, bodyFor("cancel", 4))).status,
      200,
    );
    assert.equal(await eventCount(id, "DonationPublished"), 1);
    assert.equal(await eventCount(id, "DonationPaused"), 1);
    assert.equal(await eventCount(id, "DonationUpdated"), 1);
    assert.equal(await eventCount(id, "DonationCancelled"), 1);
    assert.equal(await eventCount(id), 4);
    assert.equal(await versionOf(id), 5);
  });

  test("a draft cancelled over HTTP emits nothing, and a previously published then paused donation emits one", async () => {
    const org = newOrg();
    const draft = await seed(org, "DRAFT");
    assert.equal(
      (await call("cancel", org, draft, bodyFor("cancel", 1))).status,
      200,
    );
    assert.equal(await eventCount(draft), 0);
    const published = await seed(org, "PUBLISHED");
    await call("pause", org, published, bodyFor("pause", 1));
    await call("cancel", org, published, bodyFor("cancel", 2));
    assert.equal(await eventCount(published, "DonationCancelled"), 1);
  });
});

describe("concurrency on the same expectedVersion (FR-067, testing.md)", () => {
  const RACERS = 6;

  for (const [action, from] of [
    ["publish", "DRAFT"],
    ["pause", "PUBLISHED"],
    ["resume", "PAUSED"],
    ["cancel", "PUBLISHED"],
  ] as const) {
    test(`${RACERS} simultaneous ${action} requests: exactly one succeeds and one event is emitted`, async () => {
      const org = newOrg();
      const id = await seed(org, from);
      const replies = await Promise.all(
        Array.from({ length: RACERS }, () =>
          call(action, org, id, bodyFor(action, 1)),
        ),
      );
      assert.equal(replies.filter((r) => r.status === 200).length, 1);
      for (const r of replies.filter((x) => x.status !== 200)) {
        assert.equal(r.status, 409);
        assert.ok(
          ["VERSION_CONFLICT", "INVALID_STATE_TRANSITION"].includes(
            String(errorCode(r)),
          ),
          String(errorCode(r)),
        );
      }
      assert.equal(await listingOf(id), TABLE[action].to);
      assert.equal(await versionOf(id), 2);
      assert.equal(
        (
          await rows(
            `SELECT count(*) AS n FROM donation.donation_status_history WHERE donation_id = $1::uuid`,
            [id],
          )
        )[0]?.["n"],
        "1",
      );
      assert.equal(await eventCount(id), 1);
    });
  }

  test("pause and cancel racing on the same version: one wins, the other is refused", async () => {
    const org = newOrg();
    const id = await seed(org, "PUBLISHED");
    const [pause, cancel] = await Promise.all([
      call("pause", org, id, bodyFor("pause", 1)),
      call("cancel", org, id, bodyFor("cancel", 1)),
    ]);
    assert.deepEqual([pause.status, cancel.status].sort(), [200, 409]);
    assert.equal(await versionOf(id), 2);
    assert.equal(await eventCount(id), 1);
  });
});
