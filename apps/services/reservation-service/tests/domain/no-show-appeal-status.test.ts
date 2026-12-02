import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import {
  NO_SHOW_APPEAL_ACTIONS,
  NO_SHOW_APPEAL_STATUSES,
  isAppealInvalidTransition,
  nextAppealStatus,
  type NoShowAppealAction,
  type NoShowAppealStatus,
} from "../../src/modules/reservation/domain/no-show-appeal-status.ts";

const LEGAL: Array<
  [NoShowAppealStatus, NoShowAppealAction, NoShowAppealStatus]
> = [
  ["PENDING", "submitAppeal", "APPEALED"],
  ["APPEALED", "uphold", "UPHELD"],
  ["APPEALED", "overturn", "OVERTURNED"],
];

test("legal appeal transitions (FR-062, FR-063)", () => {
  for (const [from, action, to] of LEGAL) {
    assert.equal(nextAppealStatus(from, action), to);
  }
});

test("every other (status, action) pair is invalid", () => {
  for (const from of NO_SHOW_APPEAL_STATUSES) {
    for (const action of NO_SHOW_APPEAL_ACTIONS) {
      const isLegal = LEGAL.some(([f, a]) => f === from && a === action);
      const result = nextAppealStatus(from, action);
      if (isLegal) {
        assert.ok(!isAppealInvalidTransition(result));
      } else {
        assert.ok(isAppealInvalidTransition(result), `${from} ${action}`);
        assert.equal(result.invalid, true);
        assert.equal(result.from, from);
        assert.equal(result.action, action);
      }
    }
  }
});

test("Property 8: generated appeal transitions match the declared state machine", () => {
  fc.assert(
    fc.property(
      fc.constantFrom(...NO_SHOW_APPEAL_STATUSES),
      fc.constantFrom(...NO_SHOW_APPEAL_ACTIONS),
      (from, action) => {
        const legal = LEGAL.find(
          ([status, candidate]) => status === from && candidate === action,
        );
        const result = nextAppealStatus(from, action);
        if (legal === undefined) {
          assert.ok(isAppealInvalidTransition(result));
          assert.equal(result.from, from);
          assert.equal(result.action, action);
        } else {
          assert.equal(result, legal[2]);
        }
      },
    ),
    { numRuns: 50 },
  );
});

test("UPHELD and OVERTURNED are terminal", () => {
  for (const from of ["UPHELD", "OVERTURNED"] as const) {
    for (const action of NO_SHOW_APPEAL_ACTIONS) {
      assert.ok(isAppealInvalidTransition(nextAppealStatus(from, action)));
    }
  }
});
