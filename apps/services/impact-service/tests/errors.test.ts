import assert from "node:assert/strict";
import { test } from "node:test";
import {
  forbidden,
  notFound,
  policyNotConfigured,
  unauthenticated,
  upstreamUnavailable,
  validationFailed,
} from "../src/modules/impact/presentation/errors.ts";

const cases = [
  [validationFailed, 400, "VALIDATION_FAILED"],
  [unauthenticated, 401, "UNAUTHENTICATED"],
  [forbidden, 403, "FORBIDDEN"],
  [notFound, 404, "NOT_FOUND"],
  [policyNotConfigured, 503, "POLICY_NOT_CONFIGURED"],
  [upstreamUnavailable, 503, "UPSTREAM_UNAVAILABLE"],
] as const;

test("PL-010 error factories provide stable safe responses", () => {
  for (const [factory, status, code] of cases) {
    const error = factory();
    assert.equal(error.status, status, code);
    assert.equal(error.code, code);
    assert.ok(error.message.length > 0);
    assert.ok(!error.message.includes("at "), "no stack trace in the message");
    assert.ok(!/\{|\}|password|secret/i.test(error.message));
  }
});
