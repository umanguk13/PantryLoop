import assert from "node:assert/strict";
import { test } from "node:test";
import { AppError, buildErrorEnvelope } from "@pantryloop/backend-common";
import * as errors from "../src/modules/organization/presentation/errors.ts";
import { setNoStore } from "../src/modules/organization/presentation/no-store.ts";

const SUBMITTED = "secret-submitted-value-123";

const cases: ReadonlyArray<readonly [keyof typeof errors, string, number]> = [
  ["versionConflict", "VERSION_CONFLICT", 409],
  ["invalidStateTransition", "INVALID_STATE_TRANSITION", 409],
  ["lastAdminProtected", "LAST_ADMIN_PROTECTED", 409],
  ["invitationInvalid", "INVITATION_INVALID", 404],
  ["membershipAlreadyExists", "MEMBERSHIP_ALREADY_EXISTS", 409],
  ["documentRejected", "DOCUMENT_REJECTED", 422],
  ["verificationRequirementsNotMet", "VERIFICATION_REQUIREMENTS_NOT_MET", 422],
  ["consentRequired", "CONSENT_REQUIRED", 422],
  ["policyNotConfigured", "POLICY_NOT_CONFIGURED", 503],
  ["idempotencyKeyRequired", "IDEMPOTENCY_KEY_REQUIRED", 400],
  ["idempotencyKeyReused", "IDEMPOTENCY_KEY_REUSED", 422],
  ["roleIncompatible", "ROLE_INCOMPATIBLE_WITH_ORGANIZATION_TYPE", 422],
  ["organizationTypeNotAllowed", "ORGANIZATION_TYPE_NOT_ALLOWED", 422],
  ["organizationSuspended", "ORGANIZATION_SUSPENDED", 403],
  ["storageUnavailable", "STORAGE_UNAVAILABLE", 503],
];

for (const [name, code, status] of cases) {
  test(`${name} yields ${code} (${status}) with a safe body`, () => {
    const factory = errors[name] as () => AppError;
    const error = factory();
    assert.ok(error instanceof AppError);
    assert.equal(error.code, code);
    assert.equal(error.status, status);
    const body = JSON.stringify(
      buildErrorEnvelope(error.code, error.message, "corr-1", error.details),
    );
    assert.ok(!body.includes("stack"));
    assert.ok(!body.includes(" at "));
    assert.ok(!body.includes(SUBMITTED));
  });
}

test("setNoStore sets Cache-Control: no-store", () => {
  const headers = new Map<string, string>();
  const res = {
    setHeader: (k: string, v: string) => headers.set(k, v),
  };
  setNoStore(res as never);
  assert.equal(headers.get("Cache-Control"), "no-store");
});
