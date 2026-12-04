// PL-004 task 7.1 unit tests: request schema, idempotency key and organization checks. No database.
// Validates: FR-002, FR-005 to FR-009, FR-020 to FR-030, API-003.
import assert from "node:assert/strict";
import { test } from "node:test";
import { AppError } from "@pantryloop/backend-common";
import { ZodError } from "zod";
import {
  createDonation,
  requireIdempotencyKey,
} from "../src/modules/donation/application/create-donation.ts";
import type { CreateDonationActor } from "../src/modules/donation/application/create-donation.ts";
import { createTenantScope } from "../src/modules/donation/domain/tenant-scope.ts";
import type { DonationUnitOfWork } from "../src/modules/donation/infrastructure/prisma/repositories.ts";
import { parseCreateDonationBody } from "../src/modules/donation/presentation/schemas/donation.schema.ts";

const scope = createTenantScope({
  organizationId: "11111111-1111-4111-8111-111111111111",
  userId: "user-1",
});

/** Every check under test runs before the unit of work, so any use of it is a failure. */
const unusedUow = {
  run: () => Promise.reject(new Error("unit of work must not be used")),
} as unknown as DonationUnitOfWork;

const actor = (
  role: string,
  organizationStatus: string,
): CreateDonationActor => ({
  scope,
  role,
  organizationStatus,
});

function attempt(
  who: CreateDonationActor,
  overrides: { idempotencyKey?: string | undefined; input?: object } = {},
): Promise<unknown> {
  return createDonation(
    { uow: unusedUow, policy: {}, now: () => new Date("2026-01-10T00:00:00Z") },
    {
      actor: who,
      idempotencyKey:
        "idempotencyKey" in overrides ? overrides.idempotencyKey : "key-1",
      input: { foodName: "Dal", ...overrides.input },
    },
  );
}

async function rejectsWith(
  promise: Promise<unknown>,
  status: number,
  code: string,
): Promise<AppError> {
  const error: unknown = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  assert.ok(error instanceof AppError, "expected AppError");
  assert.equal(error.status, status);
  assert.equal(error.code, code);
  return error;
}

test("a draft needs only a food name (FR-008)", () => {
  assert.deepEqual(parseCreateDonationBody({ foodName: "  Dal  " }), {
    foodName: "Dal",
  });
});

test("invalid or forbidden body fields are rejected at the boundary", () => {
  const invalid: unknown[] = [
    undefined,
    {},
    { foodName: "   " },
    { foodName: "x".repeat(201) },
    { foodName: "Dal", quantity: 0, unitCode: "kg" },
    { foodName: "Dal", quantity: -1, unitCode: "kg" },
    { foodName: "Dal", quantity: 1 },
    { foodName: "Dal", unitCode: "kg" },
    { foodName: "Dal", quantity: 1.0001, unitCode: "kg" },
    { foodName: "Dal", preparedAt: "yesterday" },
    { foodName: "Dal", storageCodes: ["a", "a"] },
    { foodName: "Dal", donorOrganizationId: "x" },
    { foodName: "Dal", listingStatus: "PUBLISHED" },
    { foodName: "Dal", aggregateVersion: 9 },
  ];
  for (const body of invalid) {
    assert.throws(() => parseCreateDonationBody(body), ZodError);
  }
});

test("valid optional fields are parsed, dates become Date objects", () => {
  const parsed = parseCreateDonationBody({
    foodName: "Dal",
    description: "ગુજરાતી दाल",
    quantity: 2.5,
    unitCode: "kg",
    allergenMode: "NONE_DECLARED",
    preparedAt: "2026-01-09T10:00:00+05:30",
  });
  assert.equal(parsed.quantity, 2.5);
  assert.equal(parsed.preparedAt?.toISOString(), "2026-01-09T04:30:00.000Z");
});

test("missing or blank Idempotency-Key is IDEMPOTENCY_KEY_REQUIRED (FR-002)", async () => {
  assert.throws(
    () => requireIdempotencyKey(undefined),
    (e: unknown) =>
      e instanceof AppError &&
      e.status === 400 &&
      e.code === "IDEMPOTENCY_KEY_REQUIRED",
  );
  await rejectsWith(
    attempt(actor("DONOR_ADMIN", "VERIFIED"), { idempotencyKey: "   " }),
    400,
    "IDEMPOTENCY_KEY_REQUIRED",
  );
  assert.throws(() => requireIdempotencyKey("x".repeat(129)), AppError);
  assert.equal(requireIdempotencyKey(" abc-1 "), "abc-1");
});

test("organization checks run before any write (FR-005, FR-006, FR-007)", async () => {
  await rejectsWith(
    attempt(actor("NGO_ADMIN", "VERIFIED")),
    422,
    "ORGANIZATION_TYPE_NOT_ALLOWED",
  );
  await rejectsWith(
    attempt(actor("DONOR_STAFF", "SUSPENDED")),
    403,
    "ORGANIZATION_SUSPENDED",
  );
  await rejectsWith(
    attempt(actor("DONOR_ADMIN", "REJECTED")),
    403,
    "ORGANIZATION_NOT_VERIFIED",
  );
});

test("field rules that need the clock or catalogs reject with VALIDATION_FAILED field issues", async () => {
  const error = await rejectsWith(
    attempt(actor("DONOR_ADMIN", "VERIFIED"), {
      input: {
        preparedAt: new Date("2026-02-01T00:00:00Z"),
        allergenMode: "LISTED",
        allergenCodes: [],
      },
    }),
    400,
    "VALIDATION_FAILED",
  );
  assert.deepEqual(error.details, {
    issues: [
      { field: "preparedAt", code: "IN_FUTURE" },
      { field: "allergenCodes", code: "EMPTY_LIST" },
    ],
  });
  const catalogError = await rejectsWith(
    createDonation(
      {
        uow: unusedUow,
        policy: { storageCatalog: new Set(["cold"]) },
      },
      {
        actor: actor("DONOR_ADMIN", "VERIFIED"),
        idempotencyKey: "k",
        input: { foodName: "Dal", storageCodes: ["hot"] },
      },
    ),
    400,
    "VALIDATION_FAILED",
  );
  assert.deepEqual(catalogError.details, {
    issues: [{ field: "storageCodes", code: "NOT_IN_CATALOG" }],
  });
});
