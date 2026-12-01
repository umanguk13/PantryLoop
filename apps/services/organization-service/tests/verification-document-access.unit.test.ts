import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import { AppError } from "@pantryloop/backend-common";
import fc from "fast-check";
import { createVerificationDocumentAccess } from "../src/modules/organization/application/verification-document-access.ts";
import type { OrganizationPolicyConfig } from "../src/modules/organization/infrastructure/policy/policy-config.ts";
import { InMemoryDocumentStorage } from "../src/modules/organization/infrastructure/storage/in-memory-storage.ts";

// PL-003 task 10.3 at unit level (no database): FR-089 fails closed before any database or storage
// access. The access path itself is covered by tests/integration/verification-document-access.test.ts.
// Policy values here are TEST-ONLY: OD-12 is unset by the Product Owner.

const untouchedUow = {
  run: () => assert.fail("the database must not be touched"),
  asCommonUnitOfWork: () => assert.fail("the database must not be touched"),
};

function accessWith(policy: OrganizationPolicyConfig) {
  const storage = new InMemoryDocumentStorage();
  storage.failWith = new Error("storage must not be touched");
  return createVerificationDocumentAccess({
    uow: untouchedUow as never,
    storage,
    policy: () => policy,
  });
}

const base = {
  caseId: randomUUID(),
  documentId: randomUUID(),
  correlationId: randomUUID(),
};
const scope = {
  organizationId: randomUUID(),
  callerUserId: randomUUID(),
  callerRole: "NGO_ADMIN",
} as never;

function isPolicyNotConfigured(error: unknown): boolean {
  assert.ok(error instanceof AppError);
  assert.equal(error.status, 503);
  assert.equal(error.code, "POLICY_NOT_CONFIGURED");
  return true;
}

describe("document access with an unset signed-URL expiry (FR-089)", () => {
  test("member access gives POLICY_NOT_CONFIGURED with no database access", async () => {
    await assert.rejects(
      accessWith({}).accessAsMember({ ...base, scope }),
      isPolicyNotConfigured,
    );
  });

  test("platform admin access gives POLICY_NOT_CONFIGURED with no database access", async () => {
    await assert.rejects(
      accessWith({}).accessAsPlatformAdmin({
        ...base,
        actorUserId: randomUUID(),
      }),
      isPolicyNotConfigured,
    );
  });

  test("property: a non-positive or non-integer expiry is never accepted or defaulted", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(
          fc.integer({ max: 0 }),
          fc.double({ noNaN: false }).filter((n) => !Number.isSafeInteger(n)),
        ),
        async (ttl) => {
          await assert.rejects(
            accessWith({ storageSignedUrlTtlSeconds: ttl }).accessAsMember({
              ...base,
              scope,
            }),
            isPolicyNotConfigured,
          );
        },
      ),
    );
  });
});
