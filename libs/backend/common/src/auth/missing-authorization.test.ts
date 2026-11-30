/**
 * PL-002 task 2.5 (R10, acceptance A4): missing or malformed credentials.
 *
 * The authn middleware (task 3.1) does not exist yet, so this file covers the unit
 * available now: the AuthProvider must never accept an absent, empty or non-bearer
 * credential, and must reject it without any JWKS fetch. The HTTP-level
 * "401 UNAUTHENTICATED on a route requiring auth" check belongs to task 3.1.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { TestAuthProvider, isAuthFailure } from "./auth-provider.ts";

describe("missing Authorization credential (R10, A4)", () => {
  const credentials: [string, string][] = [
    ["empty string (header absent or empty)", ""],
    ["whitespace only", "   "],
    ["bearer scheme with no token", "Bearer"],
    ["bearer scheme prefix passed as token", "Bearer "],
    ["undefined coerced to text", "undefined"],
    ["null coerced to text", "null"],
    ["single segment", "abc"],
    ["two segments", "abc.def"],
    ["non-base64 segments", "!!!.@@@.###"],
  ];

  for (const [label, value] of credentials) {
    it(`rejects ${label} as invalid without a JWKS fetch`, async () => {
      const provider = await TestAuthProvider.create();
      const result = await provider.verifyAccessToken(value);
      assert.ok(isAuthFailure(result));
      assert.deepEqual(result, { reason: "invalid" });
      assert.equal(provider.jwksLoadCount, 0);
    });
  }

  it("never reports a missing credential as expired", async () => {
    const provider = await TestAuthProvider.create();
    assert.notDeepEqual(await provider.verifyAccessToken(""), {
      reason: "expired",
    });
  });
});
