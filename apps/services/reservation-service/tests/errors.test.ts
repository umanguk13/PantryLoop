import assert from "node:assert/strict";
import { test } from "node:test";
import { AppError, buildErrorEnvelope } from "@pantryloop/backend-common";
import type { Response } from "express";
import {
  donationAlreadyReserved,
  donationNotReservable,
  idempotencyKeyRequired,
  idempotencyKeyReused,
  invalidStateTransition,
  notEligible,
  policyNotConfigured,
  upstreamUnavailable,
} from "../src/modules/reservation/presentation/errors.ts";
import { setNoStore } from "../src/modules/reservation/presentation/no-store.ts";

const SUBMITTED = "SUBMITTED-VALUE-123 Private Street";

function check(error: AppError, status: number, code: string): void {
  assert.ok(error instanceof AppError);
  assert.equal(error.status, status);
  assert.equal(error.code, code);
  const body = JSON.stringify(
    buildErrorEnvelope(error.code, error.message, "cid-1", error.details),
  );
  assert.ok(!body.includes("stack"));
  assert.ok(!body.includes("    at "));
  assert.ok(!body.includes(SUBMITTED));
  assert.ok(/^[A-Z][A-Z0-9_]*$/.test(error.code));
}

test("donationAlreadyReserved is 409 DONATION_ALREADY_RESERVED", () => {
  check(donationAlreadyReserved(), 409, "DONATION_ALREADY_RESERVED");
});
test("donationNotReservable is 409 DONATION_NOT_RESERVABLE", () => {
  check(donationNotReservable(), 409, "DONATION_NOT_RESERVABLE");
});
test("notEligible is 422 NOT_ELIGIBLE and carries only reason codes", () => {
  const error = notEligible(["SERVICE_AREA"]);
  check(error, 422, "NOT_ELIGIBLE");
  assert.deepEqual(error.details, {
    reasonCode: "SERVICE_AREA",
    reasonCodes: ["SERVICE_AREA"],
  });
  assert.equal(notEligible().details, undefined);
});
test("invalidStateTransition is 409 INVALID_STATE_TRANSITION", () => {
  check(invalidStateTransition(), 409, "INVALID_STATE_TRANSITION");
});
test("policyNotConfigured is 503 POLICY_NOT_CONFIGURED", () => {
  check(policyNotConfigured(), 503, "POLICY_NOT_CONFIGURED");
});
test("upstreamUnavailable is 503 UPSTREAM_UNAVAILABLE", () => {
  check(upstreamUnavailable(), 503, "UPSTREAM_UNAVAILABLE");
});
test("idempotencyKeyRequired is 400 IDEMPOTENCY_KEY_REQUIRED", () => {
  check(idempotencyKeyRequired(), 400, "IDEMPOTENCY_KEY_REQUIRED");
});
test("idempotencyKeyReused is 422 IDEMPOTENCY_KEY_REUSED", () => {
  check(idempotencyKeyReused(), 422, "IDEMPOTENCY_KEY_REUSED");
});

test("setNoStore sets Cache-Control: no-store and returns the response", () => {
  const headers: Record<string, string> = {};
  const res = {
    setHeader(name: string, value: string) {
      headers[name] = value;
    },
  } as unknown as Response;
  assert.equal(setNoStore(res), res);
  assert.equal(headers["Cache-Control"], "no-store");
});
