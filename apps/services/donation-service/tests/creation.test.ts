// PL-004 task 7.5: creation field-rule cases that the 7.1 tests do not cover. No database.
// Validates: AC-004, AC-010, FR-005, FR-008, FR-020, FR-021, FR-023, FR-026 to FR-030.
import assert from "node:assert/strict";
import { test } from "node:test";
import { AppError } from "@pantryloop/backend-common";
import { ZodError } from "zod";
import { createDonation } from "../src/modules/donation/application/create-donation.ts";
import { createTenantScope } from "../src/modules/donation/domain/tenant-scope.ts";
import type { DonationPolicyConfig } from "../src/modules/donation/infrastructure/policy/policy-config.ts";
import type { DonationUnitOfWork } from "../src/modules/donation/infrastructure/prisma/repositories.ts";
import { parseCreateDonationBody } from "../src/modules/donation/presentation/schemas/donation.schema.ts";

const scope = createTenantScope({
  organizationId: "11111111-1111-4111-8111-111111111111",
  userId: "user-1",
});
const unusedUow = {
  run: () => Promise.reject(new Error("unit of work must not be used")),
} as unknown as DonationUnitOfWork;
const NOW = new Date("2026-01-10T00:00:00Z");

async function issuesFor(
  input: object,
  policy: DonationPolicyConfig = {},
): Promise<unknown> {
  const error: unknown = await createDonation(
    { uow: unusedUow, policy, now: () => NOW },
    {
      actor: {
        scope,
        role: "DONOR_ADMIN",
        organizationStatus: "VERIFIED",
      },
      idempotencyKey: "k",
      input: { foodName: "Dal", ...input },
    },
  ).then(
    () => undefined,
    (e: unknown) => e,
  );
  assert.ok(error instanceof AppError, "expected AppError");
  assert.equal(error.status, 400);
  assert.equal(error.code, "VALIDATION_FAILED");
  return error.details;
}

test("AC-010, FR-023: zero, negative, non-finite and unit-less quantities are refused at the boundary", () => {
  for (const body of [
    { foodName: "Dal", quantity: 0, unitCode: "kg" },
    { foodName: "Dal", quantity: -0.5, unitCode: "kg" },
    { foodName: "Dal", quantity: Number.POSITIVE_INFINITY, unitCode: "kg" },
    { foodName: "Dal", quantity: Number.NaN, unitCode: "kg" },
    { foodName: "Dal", quantity: "3", unitCode: "kg" },
    { foodName: "Dal", quantity: 3 },
    { foodName: "Dal", quantity: 3, unitCode: "  " },
  ]) {
    assert.throws(() => parseCreateDonationBody(body), ZodError);
  }
});

test("AC-010, FR-023: the same quantity cases are VALIDATION_FAILED when they reach the use case", async () => {
  assert.deepEqual(await issuesFor({ quantity: 0, unitCode: "kg" }), {
    issues: [{ field: "quantity", code: "NOT_POSITIVE" }],
  });
  assert.deepEqual(
    await issuesFor({ quantity: Number.POSITIVE_INFINITY, unitCode: "kg" }),
    { issues: [{ field: "quantity", code: "NOT_FINITE" }] },
  );
  assert.deepEqual(await issuesFor({ quantity: 2 }), {
    issues: [{ field: "unitCode", code: "REQUIRED" }],
  });
});

test("FR-027: LISTED needs codes, NONE_DECLARED and UNKNOWN refuse codes", async () => {
  assert.deepEqual(
    await issuesFor({ allergenMode: "NONE_DECLARED", allergenCodes: ["milk"] }),
    { issues: [{ field: "allergenCodes", code: "UNEXPECTED_CODES" }] },
  );
  assert.deepEqual(
    await issuesFor({ allergenMode: "UNKNOWN", allergenCodes: ["milk"] }),
    { issues: [{ field: "allergenCodes", code: "UNEXPECTED_CODES" }] },
  );
});

test("FR-028, FR-030: date ordering is enforced with field-level issues", async () => {
  const details = (await issuesFor({
    preparedAt: new Date("2026-01-05T00:00:00Z"),
    useByAt: new Date("2026-01-04T00:00:00Z"),
    collectionWindowStartAt: new Date("2026-01-12T00:00:00Z"),
    collectionDeadlineAt: new Date("2026-01-11T00:00:00Z"),
  })) as { issues: { field: string; code: string }[] };
  const codes = details.issues.map((issue) => `${issue.field}:${issue.code}`);
  for (const expected of [
    "useByAt:BEFORE_PREPARATION",
    "collectionDeadlineAt:AFTER_USE_BY",
    "collectionWindowStartAt:WINDOW_INVERTED",
  ]) {
    assert.ok(codes.includes(expected), `${expected} in ${codes.join(",")}`);
  }
});

test("FR-026, FR-029: configured catalogs gate food condition and handling codes", async () => {
  assert.deepEqual(
    await issuesFor(
      { foodConditionCode: "x", handlingCodes: ["y"] },
      {
        foodConditionCatalog: new Set(["fresh"]),
        handlingCatalog: new Set(["covered"]),
      },
    ),
    {
      issues: [
        { field: "foodConditionCode", code: "NOT_IN_CATALOG" },
        { field: "handlingCodes", code: "NOT_IN_CATALOG" },
      ],
    },
  );
});

test("FR-020, FR-021: Unicode names and descriptions are kept unchanged, the limit is on the trimmed name", () => {
  const description = "  ગુજરાતી  दाल 🍲\nline two  ";
  const parsed = parseCreateDonationBody({
    foodName: `  ${"ક".repeat(200)}  `,
    description,
  });
  assert.equal(parsed.foodName, "ક".repeat(200));
  assert.equal(parsed.description, description);
  assert.throws(
    () => parseCreateDonationBody({ foodName: "ક".repeat(201) }),
    ZodError,
  );
});

test("FR-005, AC-004: every non-donor role is refused before any write", async () => {
  for (const role of ["NGO_ADMIN", "NGO_STAFF", "DELIVERY_ADMIN"]) {
    const error: unknown = await createDonation(
      { uow: unusedUow, policy: {}, now: () => NOW },
      {
        actor: { scope, role, organizationStatus: "VERIFIED" },
        idempotencyKey: "k",
        input: { foodName: "Dal" },
      },
    ).then(
      () => undefined,
      (e: unknown) => e,
    );
    assert.ok(error instanceof AppError);
    assert.equal(error.status, 422);
    assert.equal(error.code, "ORGANIZATION_TYPE_NOT_ALLOWED");
  }
});

test("FR-008: a draft with a food name only needs no other field", () => {
  const parsed = parseCreateDonationBody({ foodName: "Rotli" });
  assert.deepEqual(Object.keys(parsed), ["foodName"]);
});
