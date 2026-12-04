import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import { isInvalidTransition } from "../../src/modules/organization/domain/invalid-transition.ts";
import {
  ORGANIZATION_STATUSES,
  nextOrganizationStatus,
} from "../../src/modules/organization/domain/organization-status.ts";
import type {
  OrganizationStatus,
  OrganizationStatusAction,
} from "../../src/modules/organization/domain/organization-status.ts";

const ACTIONS: OrganizationStatusAction[] = [
  "approve",
  "reject",
  "resubmit",
  "suspend",
  "reactivate",
];

// FR-086 table: key "from|action" -> expected status (reactivate handled separately).
const LEGAL = new Map<string, OrganizationStatus>([
  ["PENDING|approve", "VERIFIED"],
  ["PENDING|reject", "REJECTED"],
  ["REJECTED|resubmit", "PENDING"],
  ["PENDING|suspend", "SUSPENDED"],
  ["VERIFIED|suspend", "SUSPENDED"],
]);

const statusArb = fc.constantFrom(...ORGANIZATION_STATUSES);
const actionArb = fc.constantFrom(...ACTIONS);
const suspendableArb = fc.constantFrom<OrganizationStatus>(
  "PENDING",
  "VERIFIED",
);

// Feature: pl-003-organization-membership-verification, Property 9: Verification status transitions are exactly the declared set
// **Validates: Requirements FR-086**
test("Property 9: transitions are exactly the declared set", () => {
  fc.assert(
    fc.property(
      statusArb,
      actionArb,
      fc.option(statusArb, { nil: undefined }),
      (from, action, before) => {
        const result = nextOrganizationStatus(from, action, before);
        let expected: OrganizationStatus | undefined;
        if (action === "reactivate") {
          expected =
            from === "SUSPENDED" &&
            (before === "PENDING" || before === "VERIFIED")
              ? before
              : undefined;
        } else {
          expected = LEGAL.get(`${from}|${action}`);
        }
        if (expected === undefined) {
          assert.ok(isInvalidTransition(result));
          if (isInvalidTransition(result)) {
            assert.equal(result.code, "INVALID_STATE_TRANSITION");
          }
        } else {
          assert.equal(result, expected);
        }
      },
    ),
    { numRuns: 500 },
  );
});

// Feature: pl-003-organization-membership-verification, Property 11: Suspension and reactivation round-trip the prior status
// **Validates: Requirements FR-083, FR-084**
test("Property 11: suspend then reactivate returns the prior status", () => {
  fc.assert(
    fc.property(suspendableArb, (prior) => {
      const suspended = nextOrganizationStatus(prior, "suspend");
      assert.equal(suspended, "SUSPENDED");
      const restored = nextOrganizationStatus("SUSPENDED", "reactivate", prior);
      assert.equal(restored, prior);
    }),
    { numRuns: 100 },
  );
});
