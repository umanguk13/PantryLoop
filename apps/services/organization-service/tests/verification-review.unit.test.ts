import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import { AppError } from "@pantryloop/backend-common";
import fc from "fast-check";
import { encodeAuditCursor } from "../src/modules/organization/application/audit-history.ts";
import { createVerificationWorkflow } from "../src/modules/organization/application/verification-workflow.ts";
import type { OrganizationPolicyConfig } from "../src/modules/organization/infrastructure/policy/policy-config.ts";
import { InMemoryDocumentStorage } from "../src/modules/organization/infrastructure/storage/in-memory-storage.ts";
import { FakeImageSanitizer } from "./support/verification-fixtures.ts";

// PL-003 task 10.2 at unit level (no database): FR-080 and queue input validation fail before any
// database access. The submit, review and decision paths are covered by
// tests/integration/verification-review.test.ts. Policy values here are TEST-ONLY (OD-01, OD-02 unset).

const untouchedUow = {
  run: () => assert.fail("the database must not be touched"),
  asCommonUnitOfWork: () => assert.fail("the database must not be touched"),
};

function workflowWith(policy: OrganizationPolicyConfig = {}) {
  return createVerificationWorkflow({
    uow: untouchedUow as never,
    storage: new InMemoryDocumentStorage(),
    sanitizer: new FakeImageSanitizer(),
    policy: () => policy,
  });
}

const rejectBase = {
  actorUserId: randomUUID(),
  caseId: randomUUID(),
  correlationId: randomUUID(),
};

function assertAppError(status: number, code: string) {
  return (error: unknown): boolean => {
    assert.ok(error instanceof AppError);
    assert.equal(error.status, status);
    assert.equal(error.code, code);
    return true;
  };
}

describe("reject reason (FR-080)", () => {
  for (const reason of [undefined, null, "", "   ", "\n\t", 42, {}, []]) {
    test(`reason ${JSON.stringify(reason) ?? "undefined"} gives VALIDATION_FAILED with no database access`, async () => {
      await assert.rejects(
        workflowWith().rejectCase({ ...rejectBase, reason }),
        assertAppError(400, "VALIDATION_FAILED"),
      );
    });
  }

  test("property: any whitespace-only reason is refused before the database", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.stringMatching(/^[ \t\r\n]{0,40}$/),
        async (reason) => {
          await assert.rejects(
            workflowWith().rejectCase({ ...rejectBase, reason }),
            assertAppError(400, "VALIDATION_FAILED"),
          );
        },
      ),
    );
  });
});

describe("review queue input (FR-076)", () => {
  for (const limit of [0, -1, 1.5, Number.NaN, 101]) {
    test(`limit ${String(limit)} is VALIDATION_FAILED under the default maximum`, async () => {
      await assert.rejects(
        workflowWith().listReviewQueue({ limit }),
        assertAppError(400, "VALIDATION_FAILED"),
      );
    });
  }

  test("a configured listMaxLimit lowers the accepted maximum", async () => {
    await assert.rejects(
      workflowWith({ listMaxLimit: 5 }).listReviewQueue({ limit: 6 }),
      assertAppError(400, "VALIDATION_FAILED"),
    );
  });

  for (const cursor of ["", "not-base64-json", "e30", "x".repeat(300)]) {
    test(`malformed cursor ${JSON.stringify(cursor.slice(0, 12))} is VALIDATION_FAILED`, async () => {
      await assert.rejects(
        workflowWith().listReviewQueue({ cursor }),
        assertAppError(400, "VALIDATION_FAILED"),
      );
    });
  }

  test("a well-formed cursor passes validation and reaches the database", async () => {
    const cursor = encodeAuditCursor({
      occurredAt: new Date(),
      id: randomUUID(),
    });
    await assert.rejects(
      workflowWith().listReviewQueue({ cursor }),
      /the database must not be touched/,
    );
  });
});
