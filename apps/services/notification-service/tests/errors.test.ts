import assert from "node:assert/strict";
import { test } from "node:test";
import {
  deepLinkRejected,
  policyNotConfigured,
  templateValidationFailed,
} from "../src/modules/notification/presentation/errors.ts";

test("PL-009 error factories provide stable safe responses", () => {
  for (const [error, status, code] of [
    [policyNotConfigured(), 503, "POLICY_NOT_CONFIGURED"],
    [templateValidationFailed(), 400, "VALIDATION_FAILED"],
    [deepLinkRejected(), 400, "VALIDATION_FAILED"],
  ] as const) {
    assert.equal(error.status, status);
    assert.equal(error.code, code);
    assert.equal(error.details, undefined);
    assert.equal(error.message.includes("stack"), false);
  }
});
