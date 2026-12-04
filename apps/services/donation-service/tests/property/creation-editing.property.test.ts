// PL-004 task 7.6: property tests for creation and editing, through the real router, real UnitOfWork and the
// local Compose PostgreSQL (DB-backed, so numRuns stays modest and every run uses a fresh organization).
//
// Property 1: Creation is idempotent by key.
// Property 2: Organization type, status and account gates are enforced uniformly.
// Property 3: Optimistic concurrency is exact.
// Property 4: A donor-submitted value always overrides a pending AI suggestion.
// Property 6: Editing a published Donation always re-declares and never breaks completeness.
// Property 7: Catalog-gated fields accept exactly the configured catalog.
// Property 9: The Original_Quantity is immutable and the Quantity_History is append-only and accurate.
//
// **Validates: Requirements FR-001, FR-005, FR-010, FR-012, FR-015, FR-022, FR-024**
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
import { recordOriginalQuantity } from "../../src/modules/donation/application/quantity-history.ts";
import { createTenantScope } from "../../src/modules/donation/domain/tenant-scope.ts";
import { checkPublicationCompleteness } from "../../src/modules/donation/domain/publication-completeness.ts";
import type { MembershipCheckResult } from "../../src/modules/donation/infrastructure/organization-context/organization-context-client.ts";
import { StubOrganizationContextClient } from "../../src/modules/donation/infrastructure/organization-context/stub-organization-context-client.ts";
import type { DonationPolicyConfig } from "../../src/modules/donation/infrastructure/policy/policy-config.ts";
import {
  accountStatusMiddleware,
  type AccountContext,
} from "../../src/modules/donation/presentation/middleware/account-status.middleware.ts";
import { tenantScopeMiddleware } from "../../src/modules/donation/presentation/middleware/tenant-scope.middleware.ts";
import { createDonationsRouter } from "../../src/modules/donation/presentation/routers/donations.router.ts";
import { createHarness, type Harness } from "../integration/runtime.ts";

const USER = "00000000-0000-4000-8000-0000000000f6";
const POLICY_VERSION = "decl-prop-1";
const FIXED_NOW = new Date("2030-01-01T00:00:00Z");

let h: Harness;
let auth: TestAuthProvider;
let server: ReturnType<ReturnType<typeof express>["listen"]>;
let baseUrl: string;
const orgs = new StubOrganizationContextClient();
let account: AccountContext = { accountStatus: "ACTIVE", platformRoles: [] };
const donationIds: string[] = [];

/** Mutable on purpose: properties reconfigure catalogs between runs. The router reads it on every request. */
const policy: Record<string, unknown> = {};
function resetPolicy(): void {
  for (const key of Object.keys(policy)) delete policy[key];
  policy["declarationPolicyVersion"] = POLICY_VERSION;
  policy["publicCoordinatePrecisionMeters"] = 500;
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
      now: () => FIXED_NOW,
      authChain: [
        userTokenMiddleware(auth),
        accountStatusMiddleware({
          getAccountContext: () => Promise.resolve(account),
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

// ---------------------------------------------------------------------------------------------- helpers

type Role =
  | "DONOR_ADMIN"
  | "DONOR_STAFF"
  | "NGO_ADMIN"
  | "NGO_STAFF"
  | "DELIVERY_ADMIN"
  | "DELIVERY_OPERATOR";
type OrgStatus = "PENDING" | "VERIFIED" | "REJECTED" | "SUSPENDED";

function newOrg(role: Role = "DONOR_ADMIN", status: OrgStatus = "VERIFIED") {
  const org = h.newOrganization();
  orgs.setMembership(USER, org, {
    active: true,
    role,
    organizationStatus: status,
  } as MembershipCheckResult);
  return org;
}

interface Res {
  status: number;
  body: Record<string, unknown>;
}

async function call(
  method: "POST" | "PATCH" | "PUT",
  path: string,
  org: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Res> {
  const response = await fetch(`${baseUrl}/api/v1/donations${path}`, {
    method,
    headers: {
      authorization: `Bearer ${await auth.issueToken({ sub: USER })}`,
      "x-active-organization-id": org,
      "content-type": "application/json",
      ...headers,
    },
    body: JSON.stringify(body),
  });
  return {
    status: response.status,
    body: (await response.json()) as Record<string, unknown>,
  };
}

const patch = (org: string, id: string, body: unknown) =>
  call("PATCH", `/${id}`, org, body);
const errorCode = (res: Res): unknown =>
  (res.body["error"] as { code?: string } | undefined)?.code;

interface SeedOptions {
  readonly listing?: "DRAFT" | "PUBLISHED" | "PAUSED";
  readonly version?: number;
  readonly withLocation?: boolean;
  readonly original?: boolean;
  readonly foodName?: string;
  readonly description?: string | null;
}

async function seed(org: string, options: SeedOptions = {}): Promise<string> {
  const id = randomUUID();
  donationIds.push(id);
  const original = options.original ?? options.listing === "PUBLISHED";
  await h.mig.query(
    `INSERT INTO donation.donation
       (id, donor_organization_id, listing_status, availability_status, aggregate_version, food_name, description,
        category_code, current_quantity, current_unit_code, original_quantity, original_unit_code,
        collection_deadline_at, created_by_user_id, updated_at)
     VALUES ($1::uuid, $2::uuid, $3, 'AVAILABLE', $4, $5, $6, 'COOKED', 10, 'kg', $7, $8, $9, $10, now())`,
    [
      id,
      org,
      options.listing ?? "DRAFT",
      options.version ?? 1,
      options.foodName ?? "Dal",
      options.description ?? null,
      original ? 10 : null,
      original ? "kg" : null,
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

async function rows(
  sql: string,
  param: string,
): Promise<Record<string, unknown>[]> {
  return (await h.mig.query(sql, [param])).rows;
}

const stored = async (id: string) =>
  (
    await rows(
      `SELECT aggregate_version AS version, food_name, description, category_code,
              current_quantity::float AS qty, current_unit_code AS unit,
              original_quantity::float AS orig_qty, original_unit_code AS orig_unit,
              collection_deadline_at AS deadline
         FROM donation.donation WHERE id = $1::uuid`,
      id,
    )
  )[0] as Record<string, unknown>;

const countOf = async (table: string, id: string): Promise<number> =>
  Number(
    (
      await rows(
        `SELECT count(*)::int AS n FROM donation.${table} WHERE donation_id = $1::uuid`,
        id,
      )
    )[0]?.["n"],
  );

const orgDonationCount = async (org: string): Promise<number> =>
  Number(
    (
      await rows(
        `SELECT count(*)::int AS n FROM donation.donation WHERE donor_organization_id = $1::uuid`,
        org,
      )
    )[0]?.["n"],
  );

const updatedEvents = (id: string) =>
  rows(
    `SELECT payload->'payload'->>'aggregateVersion' AS v FROM donation.outbox
      WHERE event_type = 'DonationUpdated' AND payload->>'aggregateId' = $1 ORDER BY 1`,
    id,
  );

// Alphabets exclude NUL, lone surrogates and leading/trailing whitespace, which are not what these properties test.
const ALPHABET = [..."abcXYZ019-_ગુજરાતીदाल🍲"];
const word = (max = 20) =>
  fc
    .array(fc.constantFrom(...ALPHABET), { minLength: 1, maxLength: max })
    .map((chars) => chars.join(""));
const keyArb = fc.stringMatching(/^[A-Za-z0-9_-]{1,64}$/);
const unitArb = fc.constantFrom("kg", "box", "pcs", "l");
const quantityArb = fc.integer({ min: 1, max: 999_999 }).map((n) => n / 1000);

const RUNS = (n: number) => ({ numRuns: n });

// -------------------------------------------------------------------------------------------- Property 1

describe("creation", () => {
  test("Property 1: creation is idempotent by key (FR-001, FR-002, FR-003, FR-004, AC-001, AC-002, AC-003)", async () => {
    resetPolicy();
    await fc.assert(
      fc.asyncProperty(
        keyArb,
        word(),
        fc.option(fc.tuple(quantityArb, unitArb), { nil: undefined }),
        fc.integer({ min: 1, max: 4 }),
        fc.boolean(),
        async (key, foodName, qty, replays, parallel) => {
          const org = newOrg();
          const payload = {
            foodName,
            ...(qty !== undefined && { quantity: qty[0], unitCode: qty[1] }),
          };
          const headers = { "idempotency-key": key };
          const send = (body: unknown) => call("POST", "", org, body, headers);
          const results = parallel
            ? await Promise.all(
                Array.from({ length: replays }, () => send(payload)),
              )
            : await (async () => {
                const out: Res[] = [];
                for (let i = 0; i < replays; i += 1)
                  out.push(await send(payload));
                return out;
              })();
          for (const result of results) {
            assert.equal(result.status, 201);
            assert.deepEqual(result.body, results[0]?.body);
          }
          assert.equal(await orgDonationCount(org), 1);
          donationIds.push(results[0]?.body["id"] as string);

          const reused = await send({ ...payload, foodName: `${foodName}x` });
          assert.equal(reused.status, 422);
          assert.equal(errorCode(reused), "IDEMPOTENCY_KEY_REUSED");
          assert.equal(await orgDonationCount(org), 1);
        },
      ),
      RUNS(25),
    );
  });
});

// -------------------------------------------------------------------------------------------- Property 2

describe("gates", () => {
  test("Property 2: organization type, status and account gates are uniform across write routes (FR-005, FR-006, FR-007, FR-009, AC-004)", async () => {
    resetPolicy();
    const roles: Role[] = [
      "DONOR_ADMIN",
      "DONOR_STAFF",
      "NGO_ADMIN",
      "NGO_STAFF",
      "DELIVERY_ADMIN",
      "DELIVERY_OPERATOR",
    ];
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("POST", "PATCH", "PUT"),
        fc.constantFrom(...roles),
        fc.constantFrom<OrgStatus>(
          "PENDING",
          "VERIFIED",
          "REJECTED",
          "SUSPENDED",
        ),
        fc.constantFrom<AccountContext["accountStatus"]>("ACTIVE", "DISABLED"),
        async (route, role, status, accountStatus) => {
          const org = newOrg(role, status);
          account = { accountStatus, platformRoles: [] };
          const isDonor = role === "DONOR_ADMIN" || role === "DONOR_STAFF";
          const expected: [number, string] | null =
            accountStatus === "DISABLED"
              ? [403, "FORBIDDEN"]
              : !isDonor
                ? [422, "ORGANIZATION_TYPE_NOT_ALLOWED"]
                : status === "SUSPENDED"
                  ? [403, "ORGANIZATION_SUSPENDED"]
                  : status === "REJECTED"
                    ? [403, "ORGANIZATION_NOT_VERIFIED"]
                    : null;
          try {
            const id =
              route === "POST"
                ? null
                : await seed(org, { withLocation: false });
            const res =
              route === "POST"
                ? await call(
                    "POST",
                    "",
                    org,
                    { foodName: "Dal" },
                    {
                      "idempotency-key": randomUUID(),
                    },
                  )
                : route === "PATCH"
                  ? await patch(org, id as string, {
                      expectedVersion: 1,
                      foodName: "Changed",
                    })
                  : await call("PUT", `/${id as string}/pickup-location`, org, {
                      exactAddress: "synthetic address",
                      exactLat: 23,
                      exactLng: 72.5,
                    });
            if (expected === null) {
              assert.ok(
                res.status === 200 || res.status === 201,
                `${route} ${role} ${status}: ${String(res.status)} ${JSON.stringify(res.body)}`,
              );
              return;
            }
            assert.deepEqual(
              [res.status, errorCode(res)],
              expected,
              `${route} ${role} ${status} ${accountStatus}`,
            );
            // Rejected writes leave nothing behind.
            if (id === null) {
              assert.equal(await orgDonationCount(org), 0);
            } else {
              const row = await stored(id);
              assert.equal(row["version"], 1);
              assert.equal(row["food_name"], "Dal");
              assert.equal(await countOf("donation_location_private", id), 0);
              assert.equal(await countOf("donation_revision", id), 0);
            }
          } finally {
            account = { accountStatus: "ACTIVE", platformRoles: [] };
          }
        },
      ),
      RUNS(45),
    );
  });
});

// -------------------------------------------------------------------------------------------- Property 3

describe("optimistic concurrency", () => {
  test("Property 3: a differing expectedVersion is VERSION_CONFLICT and changes nothing (FR-010, FR-011, AC-006)", async () => {
    resetPolicy();
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("DRAFT", "PAUSED", "PUBLISHED"),
        fc.integer({ min: 1, max: 40 }),
        fc.integer({ min: 1, max: 60 }),
        word(),
        async (listing, version, expectedVersion, name) => {
          fc.pre(expectedVersion !== version);
          const org = newOrg();
          const id = await seed(org, { listing, version });
          const res = await patch(org, id, {
            expectedVersion,
            foodName: `${name}!`,
            declarationPolicyVersion: POLICY_VERSION,
          });
          assert.equal(res.status, 409);
          assert.equal(errorCode(res), "VERSION_CONFLICT");
          const row = await stored(id);
          assert.equal(row["version"], version);
          assert.equal(row["food_name"], "Dal");
          assert.equal(await countOf("donation_revision", id), 0);
          assert.equal(await countOf("donor_declaration", id), 0);
          assert.equal((await updatedEvents(id)).length, 0);
        },
      ),
      RUNS(25),
    );
  });

  test("Property 3: concurrent edits at one stored version commit exactly one (NFR-011, AC-006)", async () => {
    resetPolicy();
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("DRAFT", "PAUSED", "PUBLISHED"),
        fc.integer({ min: 1, max: 20 }),
        fc.integer({ min: 2, max: 4 }),
        async (listing, version, writers) => {
          const org = newOrg();
          const id = await seed(org, { listing, version });
          const results = await Promise.all(
            Array.from({ length: writers }, (_, i) =>
              patch(org, id, {
                expectedVersion: version,
                foodName: `Writer${String(i)}`,
                declarationPolicyVersion: POLICY_VERSION,
              }),
            ),
          );
          const statuses = results.map((r) => r.status).sort();
          assert.deepEqual(statuses, [
            200,
            ...Array<number>(writers - 1).fill(409),
          ]);
          const row = await stored(id);
          assert.equal(row["version"], version + 1);
          assert.equal(await countOf("donation_revision", id), 1);
          const winner = results.find((r) => r.status === 200);
          assert.equal(row["food_name"], winner?.body["foodName"]);
        },
      ),
      RUNS(15),
    );
  });
});

// -------------------------------------------------------------------------------------------- Property 4

describe("donor value over AI suggestion", () => {
  test("Property 4: the submitted value is stored with donor provenance and the suggestion never returns (FR-012, FR-031, AC-033)", async () => {
    resetPolicy();
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("foodName", "description"),
        word(),
        fc.boolean(),
        async (field, submitted, acceptedFromAi) => {
          const org = newOrg();
          // The stored value and its provenance are the pending AI suggestion.
          const id = await seed(org, {
            foodName: "AI-suggested",
            description: "AI-suggested",
          });
          await h.mig.query(
            `INSERT INTO donation.field_provenance (donation_id, field_code, source, updated_at)
             VALUES ($1::uuid, $2, 'DONOR_CONFIRMED_AI_SUGGESTION', now())`,
            [id, field],
          );
          const value = `${submitted}-donor`; // never equal to the suggestion
          const res = await patch(org, id, {
            expectedVersion: 1,
            [field]: value,
            ...(acceptedFromAi && { aiSuggestedFieldCodes: [field] }),
          });
          assert.equal(res.status, 200);
          assert.equal(res.body[field], value);

          const readBack = async () => ({
            row: await stored(id),
            provenance: (
              await rows(
                `SELECT source FROM donation.field_provenance WHERE donation_id = $1::uuid AND field_code = '${field}'`,
                id,
              )
            )[0]?.["source"],
          });
          const first = await readBack();
          const column = field === "foodName" ? "food_name" : "description";
          assert.equal(first.row[column], value);
          assert.equal(
            first.provenance,
            acceptedFromAi ? "DONOR_CONFIRMED_AI_SUGGESTION" : "DONOR_ENTERED",
          );

          // A later, unrelated edit does not bring the suggestion back.
          const other = field === "foodName" ? "description" : "foodName";
          const later = await patch(org, id, {
            expectedVersion: 2,
            [other]: `${submitted}-later`,
          });
          assert.equal(later.status, 200);
          const second = await readBack();
          assert.equal(second.row[column], value);
          assert.equal(second.provenance, first.provenance);
        },
      ),
      RUNS(20),
    );
  });
});

// -------------------------------------------------------------------------------------------- Property 6

type PublishedOp =
  | { kind: "name"; value: string }
  | { kind: "description"; value: string }
  | { kind: "category"; value: "COOKED" | "BAKERY" | "ZZZ" }
  | { kind: "deadline"; value: string };

const DAY_MS = 86_400_000;
const publishedOpArb: fc.Arbitrary<PublishedOp> = fc.oneof(
  word().map((value): PublishedOp => ({ kind: "name", value })),
  word().map((value): PublishedOp => ({ kind: "description", value })),
  fc
    .constantFrom<"COOKED" | "BAKERY" | "ZZZ">("COOKED", "BAKERY", "ZZZ")
    .map((value): PublishedOp => ({ kind: "category", value })),
  // Before FIXED_NOW (incomplete), the seeded deadline itself (no change), or a later day (complete).
  fc.integer({ min: -30, max: 120 }).map((days): PublishedOp => ({
    kind: "deadline",
    value: new Date(
      Date.parse("2030-03-01T00:00:00Z") + days * DAY_MS,
    ).toISOString(),
  })),
);

describe("editing a published donation", () => {
  test("Property 6: a changing edit re-declares and emits once, an incomplete edit is rejected, a no-op writes nothing (FR-015, FR-016, FR-017, PRV-003, AC-008)", async () => {
    resetPolicy();
    await fc.assert(
      fc.asyncProperty(
        fc.array(publishedOpArb, { minLength: 1, maxLength: 5 }),
        async (ops) => {
          const org = newOrg();
          const id = await seed(org, { listing: "PUBLISHED" });
          const model = {
            version: 1,
            name: "Dal",
            description: null as string | null,
            category: "COOKED",
            deadline: Date.parse("2030-03-01T00:00:00Z"),
          };
          const committedVersions: number[] = [];
          for (const op of ops) {
            const body: Record<string, unknown> = {
              expectedVersion: model.version,
              declarationPolicyVersion: POLICY_VERSION,
            };
            let changes = false;
            let incomplete = false;
            if (op.kind === "name") {
              body["foodName"] = op.value;
              changes = op.value !== model.name;
            } else if (op.kind === "description") {
              body["description"] = op.value;
              changes = op.value !== model.description;
            } else if (op.kind === "category") {
              body["categoryCode"] = op.value;
              changes = op.value !== model.category;
              incomplete = op.value === "ZZZ";
            } else {
              body["collectionDeadlineAt"] = op.value;
              changes = Date.parse(op.value) !== model.deadline;
              incomplete = Date.parse(op.value) <= FIXED_NOW.getTime();
            }
            const before = await stored(id);
            const res = await patch(org, id, body);
            if (changes && incomplete) {
              assert.equal(res.status, 422, JSON.stringify([op, res.body]));
              assert.equal(errorCode(res), "DONATION_INCOMPLETE");
              assert.deepEqual(await stored(id), before);
            } else if (!changes) {
              assert.equal(res.status, 200, JSON.stringify([op, res.body]));
              assert.equal(res.body["version"], model.version);
              assert.deepEqual(await stored(id), before);
            } else {
              assert.equal(res.status, 200, JSON.stringify([op, res.body]));
              model.version += 1;
              committedVersions.push(model.version);
              assert.equal(res.body["version"], model.version);
              if (op.kind === "name") model.name = op.value;
              else if (op.kind === "description") model.description = op.value;
              else if (op.kind === "category") model.category = op.value;
              else model.deadline = Date.parse(op.value);
            }
          }
          const row = await stored(id);
          assert.equal(row["version"], model.version);
          assert.equal(row["food_name"], model.name);
          assert.equal(row["category_code"], model.category);
          // One declaration and one event per committed edit, each at the resulting version, none otherwise.
          const declarations = await rows(
            `SELECT donation_version AS v, declaration_policy_version AS p FROM donation.donor_declaration
              WHERE donation_id = $1::uuid ORDER BY donation_version`,
            id,
          );
          assert.deepEqual(
            declarations,
            committedVersions.map((v) => ({ v, p: POLICY_VERSION })),
          );
          assert.deepEqual(
            (await updatedEvents(id)).map((r) => Number(r["v"])),
            committedVersions,
          );
          assert.equal(
            await countOf("donation_revision", id),
            committedVersions.length,
          );
        },
      ),
      RUNS(15),
    );
  });
});

// -------------------------------------------------------------------------------------------- Property 7

const POOL = ["A", "B", "C", "D", "E"] as const;
const codeArb = fc.constantFrom(...POOL, "Z");
const catalogArb = fc.option(
  fc
    .subarray([...POOL], { minLength: 1 })
    .map((items) => new Set<string>(items)),
  { nil: undefined },
);
type GatedField =
  "foodConditionCode" | "allergenCodes" | "storageCodes" | "handlingCodes";
const CATALOG_KEY: Record<GatedField, string> = {
  foodConditionCode: "foodConditionCatalog",
  allergenCodes: "allergenCatalog",
  storageCodes: "storageCatalog",
  handlingCodes: "handlingCatalog",
};

describe("catalog gating", () => {
  test("Property 7: food condition, allergen, storage and handling codes are accepted exactly when the configured catalog holds them (FR-026, FR-029, AC-032)", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<GatedField>(
          "foodConditionCode",
          "allergenCodes",
          "storageCodes",
          "handlingCodes",
        ),
        fc.constantFrom("create", "edit"),
        codeArb,
        catalogArb,
        async (field, via, code, catalog) => {
          resetPolicy();
          policy[CATALOG_KEY[field]] = catalog;
          const org = newOrg();
          const fields =
            field === "foodConditionCode"
              ? { foodConditionCode: code }
              : field === "allergenCodes"
                ? { allergenMode: "LISTED", allergenCodes: [code] }
                : { [field]: [code] };
          const accepted = catalog === undefined || catalog.has(code);
          let res: Res;
          let id: string | null = null;
          if (via === "create") {
            res = await call(
              "POST",
              "",
              org,
              { foodName: "Dal", ...fields },
              { "idempotency-key": randomUUID() },
            );
            if (res.status === 201) donationIds.push(res.body["id"] as string);
          } else {
            id = await seed(org);
            res = await patch(org, id, { expectedVersion: 1, ...fields });
          }
          assert.equal(
            res.status,
            accepted ? (via === "create" ? 201 : 200) : 400,
            `${field} ${code} ${JSON.stringify(catalog && [...catalog])}: ${JSON.stringify(res.body)}`,
          );
          if (!accepted) {
            assert.equal(errorCode(res), "VALIDATION_FAILED");
            if (via === "create") assert.equal(await orgDonationCount(org), 0);
            else assert.equal((await stored(id as string))["version"], 1);
          }
        },
      ),
      RUNS(50),
    );
    resetPolicy();
  });

  test("Property 7: a category is accepted on a published donation exactly when the configured catalog holds it (FR-022)", async () => {
    await fc.assert(
      fc.asyncProperty(
        codeArb,
        fc.subarray([...POOL], { minLength: 0 }),
        async (code, extra) => {
          resetPolicy();
          // COOKED stays in the catalog so that the stored category is valid before the edit.
          policy["categoryCatalog"] = new Set(["COOKED", ...extra]);
          const org = newOrg();
          const id = await seed(org, { listing: "PUBLISHED" });
          const catalog = policy["categoryCatalog"] as Set<string>;
          const res = await patch(org, id, {
            expectedVersion: 1,
            categoryCode: code,
            declarationPolicyVersion: POLICY_VERSION,
          });
          if (catalog.has(code)) {
            assert.equal(res.status, 200, JSON.stringify(res.body));
            assert.equal((await stored(id))["category_code"], code);
          } else {
            assert.equal(res.status, 422);
            assert.equal(errorCode(res), "DONATION_INCOMPLETE");
            assert.equal((await stored(id))["category_code"], "COOKED");
            assert.equal((await stored(id))["version"], 1);
          }
        },
      ),
      RUNS(25),
    );
    resetPolicy();
  });

  test("Property 7: publication completeness accepts a category only from a configured catalog that holds it (FR-022)", () => {
    fc.assert(
      fc.property(codeArb, catalogArb, (code, catalog) => {
        const result = checkPublicationCompleteness(
          {
            foodName: "Dal",
            category: code,
            quantity: 1,
            unit: "kg",
            hasPickupLocation: true,
            collectionDeadline: new Date("2030-03-01T00:00:00Z"),
            donorConfirmed: true,
          },
          catalog,
          FIXED_NOW,
        );
        const categoryOk =
          result.complete || !result.missingFieldCodes.includes("CATEGORY");
        assert.equal(categoryOk, catalog !== undefined && catalog.has(code));
      }),
      { numRuns: 200 },
    );
  });
});

// -------------------------------------------------------------------------------------------- Property 9

interface QuantityOp {
  readonly quantity: number | undefined;
  readonly unit: string | undefined;
}
const quantityOpArb: fc.Arbitrary<QuantityOp> = fc.record({
  quantity: fc.option(fc.oneof(quantityArb, fc.constant(10), fc.constant(7)), {
    nil: undefined,
  }),
  unit: fc.option(unitArb, { nil: undefined }),
});

describe("quantity history", () => {
  test("Property 9: the original is fixed at first publication and every later change appends one accurate CHANGED row (FR-024, FR-025, AC-009)", async () => {
    resetPolicy();
    await fc.assert(
      fc.asyncProperty(
        fc.array(quantityOpArb, { maxLength: 2 }),
        fc.array(fc.record({ op: quantityOpArb, republish: fc.boolean() }), {
          minLength: 1,
          maxLength: 5,
        }),
        async (draftOps, publishedOps) => {
          const org = newOrg();
          const id = await seed(org, { original: false });
          const scope = createTenantScope({
            organizationId: org,
            userId: USER,
          });
          let current = { quantity: 10, unit: "kg" };

          const applyEdit = async (op: QuantityOp, published: boolean) => {
            const next = {
              quantity: op.quantity ?? current.quantity,
              unit: op.unit ?? current.unit,
            };
            const version = Number((await stored(id))["version"]);
            const res = await patch(org, id, {
              expectedVersion: version,
              ...(op.quantity !== undefined && { quantity: op.quantity }),
              ...(op.unit !== undefined && { unitCode: op.unit }),
              ...(published && { declarationPolicyVersion: POLICY_VERSION }),
            });
            assert.equal(res.status, 200, JSON.stringify([op, res.body]));
            const changed =
              next.quantity !== current.quantity || next.unit !== current.unit;
            assert.equal(res.body["version"], changed ? version + 1 : version);
            const previous = current;
            current = next;
            return changed ? { previous, next, version: version + 1 } : null;
          };

          // Before first publication there is no original, so draft edits add no history.
          for (const op of draftOps) await applyEdit(op, false);
          assert.equal(await countOf("donation_quantity_history", id), 0);

          const published = current;
          await h.uow.run(async ({ repositories, lockDonation }) => {
            await lockDonation(id);
            const row = await repositories.donations.findById(scope, id);
            assert.ok(row !== null);
            const original = await recordOriginalQuantity(
              repositories.history,
              scope,
              row,
              row.aggregateVersion + 1,
            );
            await repositories.donations.update(
              scope,
              id,
              row.aggregateVersion,
              {
                listingStatus: "PUBLISHED",
                ...original,
              },
            );
          });

          const expected: {
            previous: typeof current;
            next: typeof current;
            version: number;
          }[] = [];
          for (const { op, republish } of publishedOps) {
            const change = await applyEdit(op, true);
            if (change !== null) expected.push(change);
            if (republish) {
              // A republish (resume) must not declare a second original or touch the first.
              await h.uow.run(async ({ repositories, lockDonation }) => {
                await lockDonation(id);
                const row = await repositories.donations.findById(scope, id);
                assert.ok(row !== null);
                const again = await recordOriginalQuantity(
                  repositories.history,
                  scope,
                  row,
                  row.aggregateVersion + 1,
                );
                assert.equal(again, null);
                await repositories.donations.update(
                  scope,
                  id,
                  row.aggregateVersion,
                  {
                    listingStatus: "PUBLISHED",
                  },
                );
              });
            }
          }

          const row = await stored(id);
          assert.equal(row["orig_qty"], published.quantity);
          assert.equal(row["orig_unit"], published.unit);
          assert.equal(row["qty"], current.quantity);
          assert.equal(row["unit"], current.unit);

          const history = await rows(
            `SELECT kind, previous_quantity::float AS pq, previous_unit_code AS pu,
                    new_quantity::float AS nq, new_unit_code AS nu, donation_version AS v
               FROM donation.donation_quantity_history WHERE donation_id = $1::uuid
              ORDER BY occurred_at, donation_version`,
            id,
          );
          assert.equal(
            history.filter((r) => r["kind"] === "ORIGINAL_DECLARED").length,
            1,
          );
          assert.deepEqual(history[0], {
            kind: "ORIGINAL_DECLARED",
            pq: null,
            pu: null,
            nq: published.quantity,
            nu: published.unit,
            v: history[0]?.["v"],
          });
          assert.deepEqual(
            history.slice(1),
            expected.map((e) => ({
              kind: "CHANGED",
              pq: e.previous.quantity,
              pu: e.previous.unit,
              nq: e.next.quantity,
              nu: e.next.unit,
              v: e.version,
            })),
          );
        },
      ),
      RUNS(15),
    );
  });
});
