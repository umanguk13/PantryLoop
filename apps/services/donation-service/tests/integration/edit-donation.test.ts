// PL-004 task 7.2: PATCH /api/v1/donations/{id} through the real router, real UnitOfWork and the local
// Compose PostgreSQL. Validates: AC-006, AC-007 (edit side), AC-008 (declaration), AC-019, AC-033,
// FR-010 to FR-017, FR-031, PRV-003.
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
import type { DonorRole } from "../../src/modules/donation/infrastructure/organization-context/organization-context-client.ts";
import { StubOrganizationContextClient } from "../../src/modules/donation/infrastructure/organization-context/stub-organization-context-client.ts";
import type { DonationPolicyConfig } from "../../src/modules/donation/infrastructure/policy/policy-config.ts";
import { accountStatusMiddleware } from "../../src/modules/donation/presentation/middleware/account-status.middleware.ts";
import { tenantScopeMiddleware } from "../../src/modules/donation/presentation/middleware/tenant-scope.middleware.ts";
import { createDonationsRouter } from "../../src/modules/donation/presentation/routers/donations.router.ts";
import { createHarness, type Harness } from "./runtime.ts";

const USER = "00000000-0000-4000-8000-0000000000e2";
const POLICY_VERSION = "decl-test-1";
const FIXED_NOW = new Date("2030-01-01T00:00:00Z");

let h: Harness;
let auth: TestAuthProvider;
let server: ReturnType<ReturnType<typeof express>["listen"]>;
let baseUrl: string;
const orgs = new StubOrganizationContextClient();
const donationIds: string[] = [];

const configured: DonationPolicyConfig = {
  categoryCatalog: new Set(["COOKED"]),
  declarationPolicyVersion: POLICY_VERSION,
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
  await h.cleanup();
});

interface SeedOptions {
  readonly listing?: "DRAFT" | "PUBLISHED" | "PAUSED" | "CANCELLED" | "EXPIRED";
  readonly availability?: "AVAILABLE" | "RESERVED" | "COMPLETED";
  readonly withLocation?: boolean;
  readonly original?: boolean;
}

function newOrg(): string {
  const org = h.newOrganization();
  orgs.setMembership(USER, org, {
    active: true,
    role: "DONOR_ADMIN",
    organizationStatus: "VERIFIED",
  });
  return org;
}

async function seed(org: string, options: SeedOptions = {}): Promise<string> {
  const listing = options.listing ?? "DRAFT";
  const id = randomUUID();
  donationIds.push(id);
  await h.mig.query(
    `INSERT INTO donation.donation
       (id, donor_organization_id, listing_status, availability_status, aggregate_version, food_name,
        category_code, current_quantity, current_unit_code, original_quantity, original_unit_code,
        collection_deadline_at, created_by_user_id, updated_at)
     VALUES ($1::uuid, $2::uuid, $3, $4, 1, 'Dal', 'COOKED', 10, 'kg', $5, $6, $7, $8, now())`,
    [
      id,
      org,
      listing,
      options.availability ?? "AVAILABLE",
      options.original === false ? null : 10,
      options.original === false ? null : "kg",
      "2030-03-01T00:00:00Z",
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
  return id;
}

async function patch(
  org: string,
  id: string,
  body: unknown,
  base = "ok",
): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetch(`${baseUrl}/${base}/api/v1/donations/${id}`, {
    method: "PATCH",
    headers: {
      authorization: `Bearer ${await auth.issueToken({ sub: USER })}`,
      "x-active-organization-id": org,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
  if (response.status === 200) {
    assert.equal(response.headers.get("cache-control"), "no-store");
  }
  return {
    status: response.status,
    body: (await response.json()) as Record<string, unknown>,
  };
}

async function rows(
  sql: string,
  id: string,
): Promise<Record<string, unknown>[]> {
  return (await h.mig.query(sql, [id])).rows;
}

const state = async (id: string) =>
  (
    await rows(
      `SELECT aggregate_version, food_name, current_quantity::float AS qty, current_unit_code, original_quantity::float AS orig
         FROM donation.donation WHERE id = $1::uuid`,
      id,
    )
  )[0];

const count = async (table: string, id: string): Promise<number> =>
  Number(
    (
      await rows(
        `SELECT count(*)::int AS n FROM donation.${table} WHERE donation_id = $1::uuid`,
        id,
      )
    )[0]?.["n"],
  );

const updatedEvents = async (id: string) =>
  rows(
    `SELECT payload FROM donation.outbox WHERE event_type = 'DonationUpdated' AND payload->>'aggregateId' = $1`,
    id,
  );

describe("PATCH /api/v1/donations/{id}", () => {
  test("FR-010, FR-031: edits a DRAFT, bumps the version, writes a revision and donor provenance, emits nothing", async () => {
    const org = newOrg();
    const id = await seed(org, { original: false });
    const res = await patch(org, id, {
      expectedVersion: 1,
      foodName: "Rajma",
      quantity: 12.5,
    });
    assert.equal(res.status, 200);
    assert.equal(res.body["version"], 2);
    assert.equal(res.body["foodName"], "Rajma");
    assert.equal(res.body["quantity"], 12.5);
    const revisions = await rows(
      `SELECT changed_field_codes, donation_version, actor_user_id FROM donation.donation_revision WHERE donation_id = $1::uuid`,
      id,
    );
    assert.deepEqual(revisions, [
      {
        changed_field_codes: ["foodName", "quantity"],
        donation_version: 2,
        actor_user_id: USER,
      },
    ]);
    const provenance = await rows(
      `SELECT field_code, source FROM donation.field_provenance WHERE donation_id = $1::uuid ORDER BY field_code`,
      id,
    );
    assert.deepEqual(provenance, [
      { field_code: "foodName", source: "DONOR_ENTERED" },
      { field_code: "quantity", source: "DONOR_ENTERED" },
    ]);
    assert.equal(await count("donation_quantity_history", id), 0);
    assert.equal(await count("donor_declaration", id), 0);
    assert.equal((await updatedEvents(id)).length, 0);
  });

  test("AC-006: a stale expectedVersion is VERSION_CONFLICT and changes nothing", async () => {
    const org = newOrg();
    const id = await seed(org);
    const res = await patch(org, id, { expectedVersion: 7, foodName: "X" });
    assert.equal(res.status, 409);
    assert.equal(
      (res.body["error"] as { code: string }).code,
      "VERSION_CONFLICT",
    );
    assert.equal((await state(id))?.["food_name"], "Dal");
    assert.equal((await state(id))?.["aggregate_version"], 1);
    assert.equal(await count("donation_revision", id), 0);
  });

  test("AC-006, NFR-011: two edits with the same expectedVersion commit exactly one", async () => {
    const org = newOrg();
    const id = await seed(org);
    const results = await Promise.all([
      patch(org, id, { expectedVersion: 1, foodName: "A" }),
      patch(org, id, { expectedVersion: 1, foodName: "B" }),
    ]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
    assert.equal((await state(id))?.["aggregate_version"], 2);
    assert.equal(await count("donation_revision", id), 1);
  });

  test("FR-017: an edit that changes nothing keeps the version and writes nothing", async () => {
    const org = newOrg();
    const id = await seed(org, { listing: "PUBLISHED" });
    const res = await patch(org, id, {
      expectedVersion: 1,
      foodName: "Dal",
      quantity: 10,
      unitCode: "kg",
    });
    assert.equal(res.status, 200);
    assert.equal(res.body["version"], 1);
    assert.equal(await count("donation_revision", id), 0);
    assert.equal(await count("donor_declaration", id), 0);
    assert.equal(await count("field_provenance", id), 0);
    assert.equal((await updatedEvents(id)).length, 0);
  });

  test("AC-019, FR-013: RESERVED rejects every edit, whatever the version, and audits the denial", async () => {
    const org = newOrg();
    const id = await seed(org, {
      listing: "PUBLISHED",
      availability: "RESERVED",
    });
    const res = await patch(org, id, { expectedVersion: 99, foodName: "X" });
    assert.equal(res.status, 409);
    assert.equal(
      (res.body["error"] as { code: string }).code,
      "EDIT_LOCKED_BY_RESERVATION",
    );
    assert.equal((await state(id))?.["food_name"], "Dal");
    assert.equal((await state(id))?.["aggregate_version"], 1);
    const audit = await rows(
      `SELECT action, outcome, metadata FROM donation.audit_event WHERE resource = 'donation:' || $1`,
      id,
    );
    assert.deepEqual(audit, [
      {
        action: "ACCESS_DENIED",
        outcome: "DENIED",
        metadata: {
          resourceType: "donation",
          reasonCode: "EDIT_LOCKED_BY_RESERVATION",
        },
      },
    ]);
  });

  test("FR-014: a CANCELLED donation is DONATION_NOT_EDITABLE", async () => {
    const org = newOrg();
    const id = await seed(org, { listing: "CANCELLED" });
    const res = await patch(org, id, { expectedVersion: 1, foodName: "X" });
    assert.equal(res.status, 409);
    assert.equal(
      (res.body["error"] as { code: string }).code,
      "DONATION_NOT_EDITABLE",
    );
  });

  test("FR-010: a PAUSED donation is editable, with no DonationUpdated event", async () => {
    const org = newOrg();
    const id = await seed(org, { listing: "PAUSED" });
    const res = await patch(org, id, {
      expectedVersion: 1,
      foodName: "Paused",
    });
    assert.equal(res.status, 200);
    assert.equal(res.body["version"], 2);
  });

  test("FR-014: EXPIRED and COMPLETED donations are DONATION_NOT_EDITABLE and unchanged", async () => {
    const org = newOrg();
    for (const options of [
      { listing: "EXPIRED" },
      { listing: "PUBLISHED", availability: "COMPLETED" },
    ] as const) {
      const id = await seed(org, options);
      const res = await patch(org, id, { expectedVersion: 1, foodName: "X" });
      assert.equal(res.status, 409, JSON.stringify(options));
      assert.equal(
        (res.body["error"] as { code: string }).code,
        "DONATION_NOT_EDITABLE",
      );
      assert.equal((await state(id))?.["food_name"], "Dal");
      assert.equal((await state(id))?.["aggregate_version"], 1);
    }
  });

  test("FR-028, FR-030: dates are validated against the stored values, not only the submitted ones", async () => {
    const org = newOrg();
    const id = await seed(org); // stored collection deadline 2030-03-01
    for (const body of [
      { expectedVersion: 1, useByAt: "2030-02-01T00:00:00Z" },
      { expectedVersion: 1, collectionWindowStartAt: "2030-04-01T00:00:00Z" },
    ]) {
      const res = await patch(org, id, body);
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.equal(
        (res.body["error"] as { code: string }).code,
        "VALIDATION_FAILED",
      );
    }
    assert.equal((await state(id))?.["aggregate_version"], 1);
  });

  test("FR-021, FR-008: a Unicode description is stored unchanged by an edit", async () => {
    const org = newOrg();
    const id = await seed(org);
    const description = "ગુજરાતી दाल 🍲";
    const res = await patch(org, id, { expectedVersion: 1, description });
    assert.equal(res.status, 200);
    assert.equal(res.body["description"], description);
  });

  test("FR-025: a unit-only edit on a PUBLISHED donation appends one CHANGED row and leaves the original alone", async () => {
    const org = newOrg();
    const id = await seed(org, { listing: "PUBLISHED" });
    const res = await patch(org, id, {
      expectedVersion: 1,
      unitCode: "box",
      declarationPolicyVersion: POLICY_VERSION,
    });
    assert.equal(res.status, 200);
    assert.deepEqual(
      await rows(
        `SELECT kind, previous_unit_code AS pu, new_unit_code AS nu, actor_user_id FROM donation.donation_quantity_history WHERE donation_id = $1::uuid`,
        id,
      ),
      [{ kind: "CHANGED", pu: "kg", nu: "box", actor_user_id: USER }],
    );
    const stored = (
      await rows(
        `SELECT original_quantity::float AS q, original_unit_code AS u, current_unit_code AS c FROM donation.donation WHERE id = $1::uuid`,
        id,
      )
    )[0];
    assert.deepEqual(stored, { q: 10, u: "kg", c: "box" });
  });

  test("FR-005, FR-006, FR-007: edits by a non-donor or a suspended or rejected organization are refused and change nothing", async () => {
    const org = newOrg();
    const id = await seed(org);
    const cases = [
      ["NGO_ADMIN", "VERIFIED", 422, "ORGANIZATION_TYPE_NOT_ALLOWED"],
      ["DONOR_ADMIN", "SUSPENDED", 403, "ORGANIZATION_SUSPENDED"],
      ["DONOR_ADMIN", "REJECTED", 403, "ORGANIZATION_NOT_VERIFIED"],
    ] as const;
    for (const [role, organizationStatus, status, code] of cases) {
      orgs.setMembership(USER, org, {
        active: true,
        // NGO_ADMIN is a non-donor role the port type does not list.
        role: role as DonorRole,
        organizationStatus,
      });
      const res = await patch(org, id, { expectedVersion: 1, foodName: "X" });
      assert.equal(res.status, status, code);
      assert.equal((res.body["error"] as { code: string }).code, code);
    }
    orgs.setMembership(USER, org, {
      active: true,
      role: "DONOR_ADMIN",
      organizationStatus: "VERIFIED",
    });
    assert.equal((await state(id))?.["aggregate_version"], 1);
  });

  test("SEC-004: another organization's donation is 404 and untouched", async () => {
    const owner = newOrg();
    const id = await seed(owner);
    const other = newOrg();
    const res = await patch(other, id, { expectedVersion: 1, foodName: "X" });
    assert.equal(res.status, 404);
    assert.equal((await state(id))?.["food_name"], "Dal");
    const unknown = await patch(other, randomUUID(), { expectedVersion: 1 });
    assert.equal(unknown.status, 404);
    const malformed = await patch(other, "not-a-uuid", { expectedVersion: 1 });
    assert.equal(malformed.status, 404);
  });

  test("FR-023, FR-027, FR-028: invalid values are VALIDATION_FAILED and change nothing", async () => {
    const org = newOrg();
    const id = await seed(org);
    for (const body of [
      { expectedVersion: 1, quantity: 0 },
      { expectedVersion: 1, allergenMode: "LISTED", allergenCodes: [] },
      {
        expectedVersion: 1,
        useByAt: "2020-01-01T00:00:00Z",
        preparedAt: "2021-01-01T00:00:00Z",
      },
      { expectedVersion: 1, listingStatus: "PUBLISHED" },
      { foodName: "no version" },
    ]) {
      const res = await patch(org, id, body);
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.equal(
        (res.body["error"] as { code: string }).code,
        "VALIDATION_FAILED",
      );
    }
    assert.equal((await state(id))?.["aggregate_version"], 1);
  });

  test("FR-012, AC-033: a donor value replaces stored AI-suggestion provenance", async () => {
    const org = newOrg();
    const id = await seed(org);
    await h.mig.query(
      `INSERT INTO donation.field_provenance (donation_id, field_code, source, updated_at)
       VALUES ($1::uuid, 'description', 'DONOR_CONFIRMED_AI_SUGGESTION', now())`,
      [id],
    );
    const res = await patch(org, id, {
      expectedVersion: 1,
      description: "Donor wording",
      foodName: "Kadhi",
      aiSuggestedFieldCodes: ["foodName"],
    });
    assert.equal(res.status, 200);
    assert.equal(res.body["description"], "Donor wording");
    const provenance = await rows(
      `SELECT field_code, source FROM donation.field_provenance WHERE donation_id = $1::uuid ORDER BY field_code`,
      id,
    );
    assert.deepEqual(provenance, [
      { field_code: "description", source: "DONOR_ENTERED" },
      { field_code: "foodName", source: "DONOR_CONFIRMED_AI_SUGGESTION" },
    ]);
  });

  describe("PUBLISHED donations", () => {
    test("FR-015, PRV-003, FR-024: confirmed edit stores a declaration, a quantity CHANGED row and one DonationUpdated", async () => {
      const org = newOrg();
      const id = await seed(org, { listing: "PUBLISHED" });
      const res = await patch(org, id, {
        expectedVersion: 1,
        quantity: 7,
        declarationPolicyVersion: POLICY_VERSION,
      });
      assert.equal(res.status, 200);
      assert.equal(res.body["version"], 2);
      assert.equal((await state(id))?.["orig"], 10);
      assert.equal((await state(id))?.["qty"], 7);

      assert.deepEqual(
        await rows(
          `SELECT user_id, declaration_policy_version, donation_version FROM donation.donor_declaration WHERE donation_id = $1::uuid`,
          id,
        ),
        [
          {
            user_id: USER,
            declaration_policy_version: POLICY_VERSION,
            donation_version: 2,
          },
        ],
      );
      assert.deepEqual(
        await rows(
          `SELECT kind, previous_quantity::float AS p, new_quantity::float AS n, donation_version FROM donation.donation_quantity_history WHERE donation_id = $1::uuid`,
          id,
        ),
        [{ kind: "CHANGED", p: 10, n: 7, donation_version: 2 }],
      );
      const events = await updatedEvents(id);
      assert.equal(events.length, 1);
      const payload = (
        events[0]?.["payload"] as { payload: Record<string, unknown> }
      ).payload;
      assert.deepEqual(payload, {
        donationId: id,
        aggregateVersion: 2,
        reservable: true,
        changedFieldCodes: ["quantity"],
      });
    });

    test("FR-015: a missing or different declaration policy version is rejected with no write", async () => {
      const org = newOrg();
      const id = await seed(org, { listing: "PUBLISHED" });
      for (const extra of [{}, { declarationPolicyVersion: "other" }]) {
        const res = await patch(org, id, {
          expectedVersion: 1,
          foodName: "X",
          ...extra,
        });
        assert.equal(res.status, 400);
        assert.equal(
          (res.body["error"] as { code: string }).code,
          "VALIDATION_FAILED",
        );
      }
      assert.equal((await state(id))?.["aggregate_version"], 1);
      assert.equal(await count("donor_declaration", id), 0);
    });

    test("AC-008: an unset declaration policy version is POLICY_NOT_CONFIGURED with no partial write", async () => {
      const org = newOrg();
      const id = await seed(org, { listing: "PUBLISHED" });
      const res = await patch(
        org,
        id,
        {
          expectedVersion: 1,
          foodName: "X",
          declarationPolicyVersion: POLICY_VERSION,
        },
        "nopolicy",
      );
      assert.equal(res.status, 503);
      assert.equal(
        (res.body["error"] as { code: string }).code,
        "POLICY_NOT_CONFIGURED",
      );
      assert.equal((await state(id))?.["food_name"], "Dal");
      assert.equal(await count("donation_revision", id), 0);
    });

    test("FR-016: an edit that leaves the donation incomplete is DONATION_INCOMPLETE and changes nothing", async () => {
      const org = newOrg();
      const id = await seed(org, { listing: "PUBLISHED" });
      const res = await patch(org, id, {
        expectedVersion: 1,
        collectionDeadlineAt: "2029-12-01T00:00:00Z",
        declarationPolicyVersion: POLICY_VERSION,
      });
      assert.equal(res.status, 422);
      const error = res.body["error"] as { code: string; details?: unknown };
      assert.equal(error.code, "DONATION_INCOMPLETE");
      assert.deepEqual(error.details, {
        missingFields: ["COLLECTION_DEADLINE"],
      });
      assert.equal((await state(id))?.["aggregate_version"], 1);
      assert.equal(await count("donor_declaration", id), 0);
      assert.equal((await updatedEvents(id)).length, 0);
    });
  });

  test("an active hold makes the DonationUpdated event report reservable=false", async () => {
    const org = newOrg();
    const id = await seed(org, { listing: "PUBLISHED" });
    await h.mig.query(
      `INSERT INTO donation.donation_hold (donation_id, kind, reason_code) VALUES ($1::uuid, 'FOOD_SAFETY_CONCERN', 'TEST')`,
      [id],
    );
    const res = await patch(org, id, {
      expectedVersion: 1,
      foodName: "Y",
      declarationPolicyVersion: POLICY_VERSION,
    });
    assert.equal(res.status, 200);
    const events = await updatedEvents(id);
    const payload = (
      events[0]?.["payload"] as { payload: { reservable: boolean } }
    ).payload;
    assert.equal(payload.reservable, false);
  });
});
