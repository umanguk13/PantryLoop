// PL-004 task 7.1: POST /api/v1/donations through the real router, real UnitOfWork and the local Compose
// PostgreSQL. Validates: AC-001 to AC-004, FR-001 to FR-009, API-003.
import assert from "node:assert/strict";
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
import type {
  DonorRole,
  MembershipCheckResult,
} from "../../src/modules/donation/infrastructure/organization-context/organization-context-client.ts";
import { accountStatusMiddleware } from "../../src/modules/donation/presentation/middleware/account-status.middleware.ts";
import type { AccountContext } from "../../src/modules/donation/presentation/middleware/account-status.middleware.ts";
import { tenantScopeMiddleware } from "../../src/modules/donation/presentation/middleware/tenant-scope.middleware.ts";
import { createDonationsRouter } from "../../src/modules/donation/presentation/routers/donations.router.ts";
import { createHarness, type Harness } from "./runtime.ts";

const USER = "00000000-0000-4000-8000-0000000000c7";

let h: Harness;
let auth: TestAuthProvider;
let server: ReturnType<ReturnType<typeof express>["listen"]>;
let baseUrl: string;
const orgs = new StubOrganizationContextClient();
let account: AccountContext = { accountStatus: "ACTIVE", platformRoles: [] };
const denied: unknown[] = [];

before(async () => {
  h = await createHarness();
  auth = await TestAuthProvider.create();
  const app = express();
  app.use(correlationIdMiddleware());
  app.use(
    "/api/v1/donations",
    createDonationsRouter({
      uow: h.uow,
      policy: {},
      authChain: [
        userTokenMiddleware(auth),
        accountStatusMiddleware({
          getAccountContext: () => Promise.resolve(account),
        }),
        tenantScopeMiddleware({
          organizationContext: orgs,
          audit: {
            recordDenied: (entry) => {
              denied.push(entry);
              return Promise.resolve();
            },
          },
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
  if (h !== undefined) {
    // The runtime role cannot delete audit rows, so remove this suite's rows as the migration role.
    const orgIds = created;
    await h.mig.query(
      `DELETE FROM donation.outbox WHERE payload->>'aggregateId' IN
         (SELECT id::text FROM donation.audit_event WHERE metadata->>'donorOrganizationId' = ANY($1::text[]))`,
      [orgIds],
    );
    await h.mig.query(
      `DELETE FROM donation.audit_event WHERE metadata->>'donorOrganizationId' = ANY($1::text[])`,
      [orgIds],
    );
    await h.cleanup();
  }
});

const created: string[] = [];

function member(
  role: "DONOR_ADMIN" | "DONOR_STAFF",
  organizationStatus: "PENDING" | "VERIFIED" | "REJECTED" | "SUSPENDED",
): string {
  const org = h.newOrganization();
  created.push(org);
  const result: MembershipCheckResult = {
    active: true,
    role,
    organizationStatus,
  };
  orgs.setMembership(USER, org, result);
  return org;
}

async function post(
  org: string,
  body: unknown,
  headers: Record<string, string> = { "idempotency-key": "k-default" },
): Promise<{
  status: number;
  body: Record<string, unknown>;
  cache: string | null;
}> {
  const response = await fetch(`${baseUrl}/api/v1/donations`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${await auth.issueToken({ sub: USER })}`,
      "x-active-organization-id": org,
      "content-type": "application/json",
      ...headers,
    },
    // A string is sent as the raw body, so a test can send what JSON.stringify cannot produce (1e999).
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  return {
    status: response.status,
    body: (await response.json()) as Record<string, unknown>,
    cache: response.headers.get("cache-control"),
  };
}

async function count(sql: string, org: string): Promise<number> {
  return Number((await h.mig.query(sql, [org])).rows[0]?.["n"]);
}

const donations = (org: string) =>
  count(
    `SELECT count(*)::int AS n FROM donation.donation WHERE donor_organization_id = $1::uuid`,
    org,
  );

describe("POST /api/v1/donations", () => {
  test("AC-001: creates a DRAFT, AVAILABLE, version 1 donation with history, audit and no donation event", async () => {
    const org = member("DONOR_STAFF", "VERIFIED");
    const res = await post(org, {
      foodName: "Dal",
      quantity: 12.5,
      unitCode: "kg",
    });

    assert.equal(res.status, 201);
    assert.equal(res.cache, "no-store");
    assert.equal(res.body["listingStatus"], "DRAFT");
    assert.equal(res.body["availabilityStatus"], "AVAILABLE");
    assert.equal(res.body["version"], 1);
    assert.equal(res.body["quantity"], 12.5);
    for (const privateKey of [
      "donorOrganizationId",
      "createdByUserId",
      "exactAddress",
    ]) {
      assert.equal(privateKey in res.body, false);
    }

    const id = res.body["id"] as string;
    const stored = (
      await h.mig.query(
        `SELECT donor_organization_id::text AS org, created_by_user_id, original_quantity FROM donation.donation WHERE id = $1::uuid`,
        [id],
      )
    ).rows[0];
    assert.equal(stored?.["org"], org);
    assert.equal(stored?.["created_by_user_id"], USER);
    assert.equal(stored?.["original_quantity"], null);

    const history = (
      await h.mig.query(
        `SELECT to_listing_status, to_availability_status, from_listing_status FROM donation.donation_status_history WHERE donation_id = $1::uuid`,
        [id],
      )
    ).rows;
    assert.deepEqual(history, [
      {
        to_listing_status: "DRAFT",
        to_availability_status: "AVAILABLE",
        from_listing_status: null,
      },
    ]);
    const audits = (
      await h.mig.query(
        `SELECT action, outcome, actor FROM donation.audit_event WHERE resource = $1`,
        [`donation:${id}`],
      )
    ).rows;
    assert.deepEqual(audits, [
      { action: "DONATION_CREATED", outcome: "SUCCESS", actor: USER },
    ]);
    // The only outbox rows are the audit trail's own AuditEventRecorded, never a Donation event.
    const events = (
      await h.mig.query(
        `SELECT DISTINCT event_type FROM donation.outbox WHERE payload->>'aggregateId' IN
           (SELECT id::text FROM donation.audit_event WHERE resource = $1)`,
        [`donation:${id}`],
      )
    ).rows;
    assert.deepEqual(events, [{ event_type: "AuditEventRecorded" }]);
  });

  test("AC-001: a draft with only a food name is valid, a PENDING organization may draft", async () => {
    const org = member("DONOR_ADMIN", "PENDING");
    const res = await post(org, { foodName: "Rotli" });
    assert.equal(res.status, 201);
    assert.equal(res.body["quantity"], null);
  });

  test("AC-002: a replay returns the original body and creates one donation", async () => {
    const org = member("DONOR_ADMIN", "VERIFIED");
    const headers = { "idempotency-key": "k-replay" };
    const first = await post(
      org,
      { foodName: "Dal", description: "x" },
      headers,
    );
    const second = await post(
      org,
      { description: "x", foodName: "Dal" },
      headers,
    );
    assert.equal(first.status, 201);
    assert.equal(second.status, 201);
    assert.deepEqual(second.body, first.body);
    assert.equal(await donations(org), 1);
    assert.equal(
      await count(
        `SELECT count(*)::int AS n FROM donation.audit_event WHERE metadata->>'donorOrganizationId' = $1`,
        org,
      ),
      1,
    );
  });

  test("two concurrent same-key requests create one donation", async () => {
    const org = member("DONOR_ADMIN", "VERIFIED");
    const headers = { "idempotency-key": "k-race" };
    const [a, b] = await Promise.all([
      post(org, { foodName: "Dal" }, headers),
      post(org, { foodName: "Dal" }, headers),
    ]);
    assert.deepEqual(a.body, b.body);
    assert.equal(await donations(org), 1);
  });

  test("AC-003: missing key is 400 IDEMPOTENCY_KEY_REQUIRED, reused key with another payload is 422", async () => {
    const org = member("DONOR_ADMIN", "VERIFIED");
    const missing = await post(org, { foodName: "Dal" }, {});
    assert.equal(missing.status, 400);
    assert.equal(
      (missing.body["error"] as Record<string, unknown>)["code"],
      "IDEMPOTENCY_KEY_REQUIRED",
    );

    const headers = { "idempotency-key": "k-reuse" };
    assert.equal((await post(org, { foodName: "Dal" }, headers)).status, 201);
    const reused = await post(org, { foodName: "Rice" }, headers);
    assert.equal(reused.status, 422);
    assert.equal(
      (reused.body["error"] as Record<string, unknown>)["code"],
      "IDEMPOTENCY_KEY_REUSED",
    );
    assert.equal(await donations(org), 1);
  });

  test("AC-004: suspended and rejected organizations are refused and nothing is written", async () => {
    const suspended = member("DONOR_ADMIN", "SUSPENDED");
    const rejected = member("DONOR_ADMIN", "REJECTED");
    const a = await post(suspended, { foodName: "Dal" });
    const b = await post(rejected, { foodName: "Dal" });
    assert.equal(a.status, 403);
    assert.equal(
      (a.body["error"] as Record<string, unknown>)["code"],
      "ORGANIZATION_SUSPENDED",
    );
    assert.equal(b.status, 403);
    assert.equal(
      (b.body["error"] as Record<string, unknown>)["code"],
      "ORGANIZATION_NOT_VERIFIED",
    );
    assert.equal(await donations(suspended), 0);
    assert.equal(await donations(rejected), 0);
  });

  test("AC-004: a disabled account is FORBIDDEN and a non-member gets 404 with a DENIED audit", async () => {
    const org = member("DONOR_ADMIN", "VERIFIED");
    account = { accountStatus: "DISABLED", platformRoles: [] };
    try {
      const res = await post(org, { foodName: "Dal" });
      assert.equal(res.status, 403);
      assert.equal(
        (res.body["error"] as Record<string, unknown>)["code"],
        "FORBIDDEN",
      );
    } finally {
      account = { accountStatus: "ACTIVE", platformRoles: [] };
    }
    const before = denied.length;
    const stranger = h.newOrganization();
    const res = await post(stranger, { foodName: "Dal" });
    assert.equal(res.status, 404);
    assert.equal(denied.length, before + 1);
    assert.equal(await donations(org), 0);
  });

  test("AC-004, FR-005: an NGO member is ORGANIZATION_TYPE_NOT_ALLOWED and nothing is written", async () => {
    const org = h.newOrganization();
    created.push(org);
    orgs.setMembership(USER, org, {
      active: true,
      // The Organization API can return a non-donor role. The port type only lists donor roles.
      role: "NGO_ADMIN" as unknown as DonorRole,
      organizationStatus: "VERIFIED",
    });
    const res = await post(org, { foodName: "Dal" });
    assert.equal(res.status, 422);
    assert.equal(
      (res.body["error"] as Record<string, unknown>)["code"],
      "ORGANIZATION_TYPE_NOT_ALLOWED",
    );
    assert.equal(await donations(org), 0);
  });

  test("AC-010, FR-023: zero, negative, unit-less and non-finite quantities are VALIDATION_FAILED and write nothing", async () => {
    const org = member("DONOR_ADMIN", "VERIFIED");
    const bodies: unknown[] = [
      { foodName: "Dal", quantity: 0, unitCode: "kg" },
      { foodName: "Dal", quantity: -1, unitCode: "kg" },
      { foodName: "Dal", quantity: 5 },
      { foodName: "Dal", quantity: 5, unitCode: "" },
      '{"foodName":"Dal","quantity":1e999,"unitCode":"kg"}',
      { foodName: "Dal", quantity: "5", unitCode: "kg" },
    ];
    let n = 0;
    for (const body of bodies) {
      n += 1;
      const res = await post(org, body, { "idempotency-key": `k-qty-${n}` });
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.equal(
        (res.body["error"] as Record<string, unknown>)["code"],
        "VALIDATION_FAILED",
      );
    }
    assert.equal(await donations(org), 0);
  });

  test("FR-008, FR-021, FR-030: Unicode is stored unchanged, an inverted collection window is refused", async () => {
    const org = member("DONOR_ADMIN", "VERIFIED");
    const description = "ગુજરાતી दाल 🍲";
    const ok = await post(
      org,
      { foodName: "દાળ", description },
      { "idempotency-key": "k-uni" },
    );
    assert.equal(ok.status, 201);
    assert.equal(ok.body["description"], description);
    const stored = (
      await h.mig.query(
        `SELECT food_name, description FROM donation.donation WHERE id = $1::uuid`,
        [ok.body["id"]],
      )
    ).rows[0];
    assert.deepEqual(stored, { food_name: "દાળ", description });

    const inverted = await post(
      org,
      {
        foodName: "Dal",
        collectionWindowStartAt: "2999-01-02T00:00:00Z",
        collectionDeadlineAt: "2999-01-01T00:00:00Z",
      },
      { "idempotency-key": "k-window" },
    );
    assert.equal(inverted.status, 400);
    assert.equal(await donations(org), 1);
  });

  test("FR-003: the same key from another organization is a separate request", async () => {
    const a = member("DONOR_ADMIN", "VERIFIED");
    const b = member("DONOR_ADMIN", "VERIFIED");
    const headers = { "idempotency-key": "k-shared" };
    const first = await post(a, { foodName: "Dal" }, headers);
    const second = await post(b, { foodName: "Dal" }, headers);
    assert.equal(first.status, 201);
    assert.equal(second.status, 201);
    assert.notEqual(first.body["id"], second.body["id"]);
    assert.equal(await donations(a), 1);
    assert.equal(await donations(b), 1);
  });

  test("invalid fields return VALIDATION_FAILED and write nothing", async () => {
    const org = member("DONOR_ADMIN", "VERIFIED");
    const res = await post(org, {
      foodName: "Dal",
      quantity: -2,
      unitCode: "kg",
    });
    assert.equal(res.status, 400);
    assert.equal(
      (res.body["error"] as Record<string, unknown>)["code"],
      "VALIDATION_FAILED",
    );
    const dateRes = await post(
      org,
      { foodName: "Dal", preparedAt: "2999-01-01T00:00:00Z" },
      { "idempotency-key": "k-date" },
    );
    assert.equal(dateRes.status, 400);
    assert.equal(await donations(org), 0);
  });
});
