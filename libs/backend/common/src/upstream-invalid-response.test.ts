import assert from "node:assert/strict";
import { test } from "node:test";
import { validateErrorEnvelope } from "@pantryloop/contracts";
import {
  AppError,
  UPSTREAM_INVALID_RESPONSE_CODE,
  buildErrorEnvelope,
  upstreamInvalidResponse,
} from "./errors.ts";

test("upstreamInvalidResponse is a 502 with a stable code and a safe envelope", () => {
  const error = upstreamInvalidResponse();
  assert.ok(error instanceof AppError);
  assert.equal(error.status, 502);
  assert.equal(error.code, "UPSTREAM_INVALID_RESPONSE");
  assert.equal(error.code, UPSTREAM_INVALID_RESPONSE_CODE);
  const envelope = buildErrorEnvelope(
    error.code,
    error.message,
    "corr-1",
    error.details,
  );
  assert.deepEqual(validateErrorEnvelope(envelope), { valid: true });
});
