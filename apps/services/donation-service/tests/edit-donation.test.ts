// PL-004 task 7.2 unit tests: PATCH body schema and organization checks. No database.
// Validates: FR-010, FR-023, FR-031, SEC-001.
import assert from "node:assert/strict";
import { test } from "node:test";
import { AppError } from "@pantryloop/backend-common";
import { ZodError } from "zod";
import { editDonation } from "../src/modules/donation/application/edit-donation.ts";
import { createTenantScope } from "../src/modules/donation/domain/tenant-scope.ts";
import type { DonationUnitOfWork } from "../src/modules/donation/infrastructure/prisma/repositories.ts";
import { parseEditDonationBody } from "../src/modules/donation/presentation/schemas/donation.schema.ts";

const scope = createTenantScope({
  organizationId: "11111111-1111-4111-8111-111111111111",
  userId: "user-1",
});
const unusedUow = {
  run: () => Promise.reject(new Error("unit of work must not be used")),
} as unknown as DonationUnitOfWork;

test("the body separates expectedVersion, confirmation and fields", () => {
  const parsed = parseEditDonationBody({
    expectedVersion: 3,
    foodName: "  Dal ",
    quantity: 2.5,
    collectionDeadlineAt: "2030-01-01T05:30:00+05:30",
    declarationPolicyVersion: "v1",
    aiSuggestedFieldCodes: ["foodName"],
  });
  assert.equal(parsed.expectedVersion, 3);
  assert.equal(parsed.declarationPolicyVersion, "v1");
  assert.deepEqual(parsed.aiSuggestedFieldCodes, ["foodName"]);
  assert.equal(parsed.fields.foodName, "Dal");
  assert.equal(parsed.fields.quantity, 2.5);
  assert.equal(
    parsed.fields.collectionDeadlineAt?.toISOString(),
    "2030-01-01T00:00:00.000Z",
  );
  assert.equal("expectedVersion" in parsed.fields, false);
});

test("invalid bodies are rejected at the boundary", () => {
  const invalid: unknown[] = [
    undefined,
    {},
    { foodName: "Dal" },
    { expectedVersion: 0 },
    { expectedVersion: 1.5 },
    { expectedVersion: 1, foodName: "   " },
    { expectedVersion: 1, foodName: null },
    { expectedVersion: 1, quantity: -1 },
    { expectedVersion: 1, storageCodes: ["a", "a"] },
    { expectedVersion: 1, listingStatus: "PUBLISHED" },
    { expectedVersion: 1, donorOrganizationId: "x" },
    { expectedVersion: 1, aiSuggestedFieldCodes: ["listingStatus"] },
  ];
  for (const body of invalid) {
    assert.throws(() => parseEditDonationBody(body), ZodError);
  }
});

test("organization checks run before any write", async () => {
  const attempt = (role: string, organizationStatus: string) =>
    editDonation(
      { uow: unusedUow, policy: {} },
      {
        actor: { scope, role, organizationStatus },
        donationId: "22222222-2222-4222-8222-222222222222",
        input: { expectedVersion: 1, fields: {} },
      },
    );
  for (const [role, status, code] of [
    ["NGO_ADMIN", "VERIFIED", "ORGANIZATION_TYPE_NOT_ALLOWED"],
    ["DONOR_ADMIN", "SUSPENDED", "ORGANIZATION_SUSPENDED"],
    ["DONOR_ADMIN", "REJECTED", "ORGANIZATION_NOT_VERIFIED"],
  ] as const) {
    const error: unknown = await attempt(role, status).then(
      () => undefined,
      (e: unknown) => e,
    );
    assert.ok(error instanceof AppError);
    assert.equal(error.code, code);
  }
});
