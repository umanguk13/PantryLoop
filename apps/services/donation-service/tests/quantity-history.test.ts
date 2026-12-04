// PL-004 task 7.3 unit tests for recordOriginalQuantity (no database). Validates: AC-009, FR-024.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { recordOriginalQuantity } from "../src/modules/donation/application/quantity-history.ts";
import { createTenantScope } from "../src/modules/donation/domain/tenant-scope.ts";
import type { DonationHistoryRepository } from "../src/modules/donation/infrastructure/prisma/donation-history.repository.ts";

const scope = createTenantScope({ organizationId: "org", userId: "user" });

function fakeHistory(calls: unknown[]): DonationHistoryRepository {
  return {
    appendQuantityChange: (_s: unknown, _id: string, input: unknown) => {
      calls.push(input);
      return Promise.resolve({});
    },
  } as unknown as DonationHistoryRepository;
}

describe("recordOriginalQuantity", () => {
  test("first publication appends ORIGINAL_DECLARED and returns the original columns", async () => {
    const calls: unknown[] = [];
    const patch = await recordOriginalQuantity(
      fakeHistory(calls),
      scope,
      {
        id: "d",
        originalQuantity: null,
        originalUnitCode: null,
        currentQuantity: "12.5",
        currentUnitCode: "kg",
      },
      2,
    );
    assert.deepEqual(patch, {
      originalQuantity: "12.5",
      originalUnitCode: "kg",
    });
    assert.deepEqual(calls, [
      {
        kind: "ORIGINAL_DECLARED",
        newQuantity: "12.5",
        newUnitCode: "kg",
        donationVersion: 2,
      },
    ]);
  });

  test("an existing original is never replaced and nothing is appended", async () => {
    const calls: unknown[] = [];
    const patch = await recordOriginalQuantity(
      fakeHistory(calls),
      scope,
      {
        id: "d",
        originalQuantity: "10",
        originalUnitCode: "kg",
        currentQuantity: "3",
        currentUnitCode: "kg",
      },
      5,
    );
    assert.equal(patch, null);
    assert.deepEqual(calls, []);
  });

  test("a donation without a quantity cannot declare an original", async () => {
    await assert.rejects(
      recordOriginalQuantity(
        fakeHistory([]),
        scope,
        {
          id: "d",
          originalQuantity: null,
          originalUnitCode: null,
          currentQuantity: null,
          currentUnitCode: null,
        },
        2,
      ),
    );
  });
});
