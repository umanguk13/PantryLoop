import assert from "node:assert/strict";
import { test } from "node:test";
import { AppError, buildErrorEnvelope } from "@pantryloop/backend-common";
import { validateErrorEnvelope } from "@pantryloop/contracts";
import type { Response } from "express";
import * as errors from "../src/modules/matching/presentation/errors.ts";
import { setNoStore } from "../src/modules/matching/presentation/no-store.ts";

const SUBMITTED = "SUBMITTED-SECRET-VALUE-12 Palm Street";

const cases: ReadonlyArray<readonly [string, () => AppError, string, number]> =
  [
    ["ngoNotVerified", errors.ngoNotVerified, "NGO_NOT_VERIFIED", 403],
    [
      "policyVersionNotFound",
      errors.policyVersionNotFound,
      "POLICY_VERSION_NOT_FOUND",
      404,
    ],
    [
      "policyNotConfigured",
      errors.policyNotConfigured,
      "POLICY_NOT_CONFIGURED",
      503,
    ],
    [
      "policyVersionIncomplete",
      () => errors.policyVersionIncomplete(["scoringWeights"]),
      "POLICY_VERSION_INCOMPLETE",
      422,
    ],
    [
      "projectionNotFound",
      errors.projectionNotFound,
      "PROJECTION_NOT_FOUND",
      404,
    ],
  ];

for (const [name, make, code, status] of cases) {
  test(`${name} yields ${code} ${status} with a safe body`, () => {
    const error = make();
    assert.ok(error instanceof AppError);
    assert.equal(error.code, code);
    assert.equal(error.status, status);
    const envelope = buildErrorEnvelope(
      error.code,
      error.message,
      "corr-1",
      error.details,
    );
    assert.equal(envelope.error.correlationId, "corr-1");
    assert.equal(validateErrorEnvelope(envelope).valid, true);
    const body = JSON.stringify(envelope);
    assert.ok(!body.includes("stack"));
    assert.ok(!body.includes(" at "));
    assert.ok(!body.includes(SUBMITTED));
  });
}

test("policyVersionIncomplete lists field paths and omits details when none are given", () => {
  assert.deepEqual(errors.policyVersionIncomplete(["a", "b"]).details, {
    missingFields: ["a", "b"],
  });
  assert.equal(errors.policyVersionIncomplete().details, undefined);
});

test("setNoStore sets Cache-Control: no-store", () => {
  const headers: Record<string, string> = {};
  const res = {
    setHeader: (k: string, v: string) => {
      headers[k] = v;
    },
  } as unknown as Response;
  assert.equal(setNoStore(res), res);
  assert.equal(headers["Cache-Control"], "no-store");
});
