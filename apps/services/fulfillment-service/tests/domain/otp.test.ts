import assert from "node:assert/strict";
import { test } from "node:test";
import {
  verifyOtp,
  type OtpRecord,
} from "../../src/modules/fulfillment/domain/otp.ts";
import { createOtpHasher } from "../../src/modules/fulfillment/infrastructure/otp/hmac-otp-hasher.ts";

const hasher = createOtpHasher("synthetic-test-secret-for-otp-hmac-only");
const now = new Date("2026-12-02T10:00:00Z");
const record: OtpRecord = {
  purpose: "PICKUP",
  codeHash: hasher.hash("012345"),
  issuedAt: new Date(now.getTime() - 1000),
  expiresAt: new Date(now.getTime() + 1000),
  attempts: 0,
  maxAttempts: 3,
  consumedAt: null,
  invalidatedAt: null,
};

test("OTP verification accepts only the matching code and exposes no code or mutation", () => {
  const before = structuredClone(record);
  assert.equal(verifyOtp(record, "012345", now, hasher.compare), "VERIFIED");
  assert.equal(verifyOtp(record, "wrong", now, hasher.compare), "OTP_INVALID");
  assert.deepEqual(record, before);
  assert.notEqual(record.codeHash, "012345");
  assert.equal(hasher.compare("012345", "malformed"), false);
  assert.equal(
    createOtpHasher("another-synthetic-test-secret-for-hmac").compare(
      "012345",
      record.codeHash,
    ),
    false,
  );
  assert.throws(() => createOtpHasher("short"), /OTP_HASH_SECRET/);
});

for (const [name, patch, at, expected] of [
  ["expiry boundary", {}, record.expiresAt, "OTP_EXPIRED"],
  ["already consumed", { consumedAt: now }, now, "OTP_INVALID"],
  ["revoked", { invalidatedAt: now }, now, "OTP_INVALID"],
  [
    "locked even for the correct code",
    { attempts: 3 },
    now,
    "OTP_ATTEMPTS_EXCEEDED",
  ],
  [
    "locked past expiry",
    { attempts: 3 },
    record.expiresAt,
    "OTP_ATTEMPTS_EXCEEDED",
  ],
  ["invalid clock", {}, new Date(Number.NaN), "OTP_INVALID"],
  [
    "future issuance",
    { issuedAt: new Date(now.getTime() + 500) },
    now,
    "OTP_INVALID",
  ],
  [
    "invalid expiration",
    { expiresAt: new Date(Number.NaN) },
    now,
    "OTP_INVALID",
  ],
  ["invalid attempts", { attempts: -1 }, now, "OTP_INVALID"],
  ["zero attempt limit", { maxAttempts: 0 }, now, "OTP_INVALID"],
] as const) {
  test(`OTP rejects ${name} before calling the comparator`, () => {
    let compared = false;
    assert.equal(
      verifyOtp({ ...record, ...patch }, "012345", at, () => {
        compared = true;
        return true;
      }),
      expected,
    );
    assert.equal(compared, false);
  });
}
