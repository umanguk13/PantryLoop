import assert from "node:assert/strict";
import { test } from "node:test";
import { AppError, buildErrorEnvelope } from "@pantryloop/backend-common";
import * as errors from "../src/modules/fulfillment/presentation/errors.ts";
import { setNoStore } from "../src/modules/fulfillment/presentation/no-store.ts";

for (const [factory, status, code] of [
  [errors.pickupNotAuthorized, 403, "PICKUP_NOT_AUTHORIZED"],
  [errors.assignmentConflict, 409, "ASSIGNMENT_CONFLICT"],
  [errors.discrepancyReasonRequired, 422, "DISCREPANCY_REASON_REQUIRED"],
  [errors.otpInvalid, 422, "OTP_INVALID"],
  [errors.otpExpired, 422, "OTP_EXPIRED"],
  [errors.otpAttemptsExceeded, 429, "OTP_ATTEMPTS_EXCEEDED"],
  [errors.accessGrantInvalid, 403, "ACCESS_GRANT_INVALID"],
  [errors.fulfillmentOnHold, 403, "FULFILLMENT_ON_HOLD"],
  [errors.quantityOutOfRange, 400, "VALIDATION_FAILED"],
  [errors.invalidStateTransition, 409, "INVALID_STATE_TRANSITION"],
  [errors.policyNotConfigured, 503, "POLICY_NOT_CONFIGURED"],
  [errors.upstreamUnavailable, 503, "UPSTREAM_UNAVAILABLE"],
  [errors.idempotencyKeyRequired, 400, "IDEMPOTENCY_KEY_REQUIRED"],
  [errors.idempotencyKeyReused, 422, "IDEMPOTENCY_KEY_REUSED"],
] as const) {
  test(`${code} is rendered with its specified HTTP status and a safe envelope`, () => {
    const error = factory();
    assert.ok(error instanceof AppError);
    assert.equal(error.status, status);
    const body = buildErrorEnvelope(
      error.code,
      error.message,
      "correlation-test",
      error.details,
    );
    assert.equal(body.error.code, code);
    assert.equal(body.error.correlationId, "correlation-test");
    assert.doesNotMatch(
      JSON.stringify(body),
      /stack|codeHash|OTP_HASH_SECRET|Bearer | {4}at /,
    );
    if (factory === errors.quantityOutOfRange)
      assert.deepEqual(body.error.details, {
        reasonCode: "QUANTITY_OUT_OF_RANGE",
      });
  });
}

test("no-store helper replaces any cacheable response directive", () => {
  const headers = new Map([["Cache-Control", "public, max-age=3600"]]);
  const response = {
    setHeader: (name: string, value: string) => headers.set(name, value),
  };
  assert.equal(setNoStore(response), response);
  assert.equal(headers.get("Cache-Control"), "no-store");
});
