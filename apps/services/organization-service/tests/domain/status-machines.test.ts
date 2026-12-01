import assert from "node:assert/strict";
import { test } from "node:test";
import { isInvalidTransition } from "../../src/modules/organization/domain/invalid-transition.ts";
import {
  INVITATION_STATUSES,
  nextInvitationStatus,
} from "../../src/modules/organization/domain/invitation-status.ts";
import type {
  InvitationAction,
  InvitationStatus,
} from "../../src/modules/organization/domain/invitation-status.ts";
import {
  ORGANIZATION_STATUSES,
  nextOrganizationStatus,
} from "../../src/modules/organization/domain/organization-status.ts";
import type {
  OrganizationStatus,
  OrganizationStatusAction,
} from "../../src/modules/organization/domain/organization-status.ts";
import {
  VERIFICATION_CASE_STATUSES,
  nextCaseStatus,
} from "../../src/modules/organization/domain/verification-case-status.ts";
import type {
  VerificationCaseAction,
  VerificationCaseStatus,
} from "../../src/modules/organization/domain/verification-case-status.ts";

// ---- Organization status (FR-086) ----
const ORG_ACTIONS: OrganizationStatusAction[] = [
  "approve",
  "reject",
  "resubmit",
  "suspend",
  "reactivate",
];
// [from, action, before-suspension, expected]
const ORG_LEGAL: ReadonlyArray<
  readonly [
    OrganizationStatus,
    OrganizationStatusAction,
    OrganizationStatus | undefined,
    OrganizationStatus,
  ]
> = [
  ["PENDING", "approve", undefined, "VERIFIED"],
  ["PENDING", "reject", undefined, "REJECTED"],
  ["REJECTED", "resubmit", undefined, "PENDING"],
  ["PENDING", "suspend", undefined, "SUSPENDED"],
  ["VERIFIED", "suspend", undefined, "SUSPENDED"],
  ["SUSPENDED", "reactivate", "PENDING", "PENDING"],
  ["SUSPENDED", "reactivate", "VERIFIED", "VERIFIED"],
];

test("organization status: every legal FR-086 transition", () => {
  for (const [from, action, before, expected] of ORG_LEGAL) {
    assert.equal(
      nextOrganizationStatus(from, action, before),
      expected,
      `${from} -${action}->`,
    );
  }
});

test("organization status: every other (status, action) pair is illegal", () => {
  let checked = 0;
  for (const from of ORGANIZATION_STATUSES) {
    for (const action of ORG_ACTIONS) {
      const legal = ORG_LEGAL.some(([f, a]) => f === from && a === action);
      if (legal) continue;
      // Supply a valid before-suspension value so only the (from, action) pair is under test.
      const result = nextOrganizationStatus(from, action, "VERIFIED");
      assert.ok(
        isInvalidTransition(result),
        `${from} -${action}-> should be invalid`,
      );
      assert.equal(
        (result as { code: string }).code,
        "INVALID_STATE_TRANSITION",
      );
      checked += 1;
    }
  }
  // 4 statuses x 5 actions = 20 pairs; 6 distinct legal pairs.
  assert.equal(checked, 14);
});

test("organization status: reactivate needs a PENDING or VERIFIED prior status", () => {
  for (const before of [undefined, "REJECTED", "SUSPENDED"] as const) {
    assert.ok(
      isInvalidTransition(
        nextOrganizationStatus("SUSPENDED", "reactivate", before),
      ),
    );
  }
});

test("organization status: unknown action is invalid, never throws", () => {
  const result = nextOrganizationStatus(
    "PENDING",
    "bogus" as OrganizationStatusAction,
  );
  assert.ok(isInvalidTransition(result));
});

// ---- Verification case status ----
const CASE_ACTIONS: VerificationCaseAction[] = [
  "submit",
  "startReview",
  "approve",
  "reject",
];
const CASE_LEGAL: ReadonlyArray<
  readonly [
    VerificationCaseStatus,
    VerificationCaseAction,
    VerificationCaseStatus,
  ]
> = [
  ["DRAFT", "submit", "SUBMITTED"],
  ["SUBMITTED", "startReview", "IN_REVIEW"],
  ["IN_REVIEW", "approve", "APPROVED"],
  ["IN_REVIEW", "reject", "REJECTED"],
];

test("verification case status: every legal transition", () => {
  for (const [from, action, expected] of CASE_LEGAL) {
    assert.equal(nextCaseStatus(from, action), expected);
  }
});

test("verification case status: every other (status, action) pair is illegal", () => {
  let checked = 0;
  for (const from of VERIFICATION_CASE_STATUSES) {
    for (const action of CASE_ACTIONS) {
      if (CASE_LEGAL.some(([f, a]) => f === from && a === action)) continue;
      assert.ok(
        isInvalidTransition(nextCaseStatus(from, action)),
        `${from} -${action}->`,
      );
      checked += 1;
    }
  }
  assert.equal(checked, 16); // 5 x 4 = 20 pairs minus 4 legal
});

test("verification case status: unknown action is invalid", () => {
  assert.ok(
    isInvalidTransition(nextCaseStatus("DRAFT", "x" as VerificationCaseAction)),
  );
});

// ---- Invitation status ----
const INV_ACTIONS: InvitationAction[] = ["accept", "revoke", "expire"];
const INV_TARGET: Record<InvitationAction, InvitationStatus> = {
  accept: "ACCEPTED",
  revoke: "REVOKED",
  expire: "EXPIRED",
};

test("invitation status: PENDING moves to each terminal status", () => {
  for (const action of INV_ACTIONS) {
    assert.equal(nextInvitationStatus("PENDING", action), INV_TARGET[action]);
  }
});

test("invitation status: terminal statuses accept no action", () => {
  let checked = 0;
  for (const from of INVITATION_STATUSES) {
    if (from === "PENDING") continue;
    for (const action of INV_ACTIONS) {
      assert.ok(
        isInvalidTransition(nextInvitationStatus(from, action)),
        `${from} -${action}->`,
      );
      checked += 1;
    }
  }
  assert.equal(checked, 9);
});

test("invitation status: unknown action on PENDING is invalid", () => {
  assert.ok(
    isInvalidTransition(
      nextInvitationStatus("PENDING", "x" as InvitationAction),
    ),
  );
});
