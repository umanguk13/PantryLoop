import assert from "node:assert/strict";
import { test } from "node:test";
import { AppError, buildErrorEnvelope } from "@pantryloop/backend-common";
import type { Response } from "express";
import * as errors from "../src/modules/donation/presentation/errors.ts";
import { setNoStore } from "../src/modules/donation/presentation/no-store.ts";

const SUBMITTED = "SUBMITTED-SECRET-VALUE-12 Palm Street";

const cases: ReadonlyArray<readonly [string, () => AppError, string, number]> =
  [
    [
      "versionConflict",
      () => errors.versionConflict(3),
      "VERSION_CONFLICT",
      409,
    ],
    [
      "invalidStateTransition",
      errors.invalidStateTransition,
      "INVALID_STATE_TRANSITION",
      409,
    ],
    [
      "editLockedByReservation",
      errors.editLockedByReservation,
      "EDIT_LOCKED_BY_RESERVATION",
      409,
    ],
    [
      "donationNotEditable",
      errors.donationNotEditable,
      "DONATION_NOT_EDITABLE",
      409,
    ],
    [
      "donationIncomplete",
      () => errors.donationIncomplete(["foodName"]),
      "DONATION_INCOMPLETE",
      422,
    ],
    [
      "publicLabelContainsPrivateData",
      errors.publicLabelContainsPrivateData,
      "PUBLIC_LABEL_CONTAINS_PRIVATE_DATA",
      422,
    ],
    ["imageRejected", errors.imageRejected, "IMAGE_REJECTED", 422],
    [
      "organizationNotVerified",
      errors.organizationNotVerified,
      "ORGANIZATION_NOT_VERIFIED",
      403,
    ],
    [
      "organizationSuspended",
      errors.organizationSuspended,
      "ORGANIZATION_SUSPENDED",
      403,
    ],
    [
      "organizationTypeNotAllowed",
      errors.organizationTypeNotAllowed,
      "ORGANIZATION_TYPE_NOT_ALLOWED",
      422,
    ],
    [
      "policyNotConfigured",
      errors.policyNotConfigured,
      "POLICY_NOT_CONFIGURED",
      503,
    ],
    [
      "idempotencyKeyRequired",
      errors.idempotencyKeyRequired,
      "IDEMPOTENCY_KEY_REQUIRED",
      400,
    ],
    [
      "idempotencyKeyReused",
      errors.idempotencyKeyReused,
      "IDEMPOTENCY_KEY_REUSED",
      422,
    ],
    [
      "storageUnavailable",
      errors.storageUnavailable,
      "STORAGE_UNAVAILABLE",
      503,
    ],
    [
      "upstreamUnavailable",
      errors.upstreamUnavailable,
      "UPSTREAM_UNAVAILABLE",
      503,
    ],
  ];

for (const [name, make, code, status] of cases) {
  test(`${name} yields ${code} ${status} with a safe body`, () => {
    const error = make();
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
  const headers: Record<string, string> = {};
  const res = {
    setHeader: (k: string, v: string) => {
      headers[k] = v;
    },
  } as unknown as Response;
  assert.equal(setNoStore(res), res);
  assert.equal(headers["Cache-Control"], "no-store");
});
