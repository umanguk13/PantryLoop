import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import { AppError } from "@pantryloop/backend-common";
import fc from "fast-check";
import { createVerificationReviewContacts } from "../src/modules/organization/application/verification-review-contacts.ts";
import {
  AUDIT_METADATA_ALLOWLIST,
  buildAuditMetadata,
} from "../src/modules/organization/infrastructure/audit/audit-writer.ts";

// PL-003 task 10.4 at unit level (no database): FR-097 refuses any purpose other than
// VERIFICATION_REVIEW before the database is touched. The read itself is covered by
// tests/integration/verification-review-contacts.test.ts.
const untouchedUow = {
  run: () => assert.fail("the database must not be touched"),
  asCommonUnitOfWork: () => assert.fail("the database must not be touched"),
};
const contacts = createVerificationReviewContacts({
  uow: untouchedUow as never,
});
const base = {
  actorUserId: randomUUID(),
  caseId: randomUUID(),
  correlationId: randomUUID(),
};

describe("reviewer contact read purpose check (FR-097, AC-033)", () => {
  test("a missing purpose gives 403 FORBIDDEN with no database access", async () => {
    await assert.rejects(
      contacts.readContacts({ ...base, purpose: undefined }),
      (error) => {
        assert.ok(error instanceof AppError);
        assert.equal(error.status, 403);
        assert.equal(error.code, "FORBIDDEN");
        return true;
      },
    );
  });

  test("property: any purpose other than VERIFICATION_REVIEW is refused before the database", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(fc.string(), fc.constant(undefined), fc.array(fc.string())),
        async (purpose) => {
          fc.pre(purpose !== "VERIFICATION_REVIEW");
          await assert.rejects(
            contacts.readContacts({ ...base, purpose }),
            (error) => error instanceof AppError && error.status === 403,
          );
        },
      ),
    );
  });
});

describe("private_contact.admin_read audit metadata (FR-097)", () => {
  test("is allowlisted for case id and purpose code only, and drops contact values", () => {
    assert.deepEqual(AUDIT_METADATA_ALLOWLIST["private_contact.admin_read"], [
      "verificationCaseId",
      "purposeCode",
    ]);
    const metadata = buildAuditMetadata("private_contact.admin_read", {
      organizationId: randomUUID(),
      verificationCaseId: randomUUID(),
      purposeCode: "VERIFICATION_REVIEW",
      phone: "+4915112345678",
      email: "a@example.org",
      name: "Someone",
    });
    assert.deepEqual(Object.keys(metadata).sort(), [
      "organizationId",
      "purposeCode",
      "verificationCaseId",
    ]);
  });
});
