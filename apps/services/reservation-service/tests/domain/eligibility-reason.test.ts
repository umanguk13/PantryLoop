import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ELIGIBILITY_REASON_CODES,
  ELIGIBILITY_UNSPECIFIED,
  ORGANIZATION_NOT_ELIGIBLE,
  eligibilityReasonCode,
  failsOrganizationPreCheck,
  organizationPreCheckReasonCode,
  type FailedEligibilityCheck,
  type OrganizationPreCheckInput,
} from "../../src/modules/reservation/domain/eligibility-reason.ts";

const CHECKS: Array<[FailedEligibilityCheck, string]> = [
  ["SERVICE_AREA", "SERVICE_AREA_INELIGIBLE"],
  ["FOOD_CATEGORY", "FOOD_CATEGORY_INELIGIBLE"],
  ["QUANTITY_CAPACITY", "QUANTITY_CAPACITY_INELIGIBLE"],
  ["HANDLING_STORAGE", "HANDLING_STORAGE_INELIGIBLE"],
  ["COLLECTION_READINESS", "COLLECTION_READINESS_INELIGIBLE"],
  ["COLLECTION_DEADLINE", "COLLECTION_DEADLINE_INELIGIBLE"],
];

test("each of the six mandatory-check failures maps to its stable code (FR-006)", () => {
  for (const [failedCheck, code] of CHECKS) {
    assert.equal(
      eligibilityReasonCode({
        eligible: false,
        policyVersion: "v1",
        failedCheck,
      }),
      code,
    );
  }
  assert.equal(Object.keys(ELIGIBILITY_REASON_CODES).length, 6);
  assert.equal(new Set(Object.values(ELIGIBILITY_REASON_CODES)).size, 6);
});

test("eligible evaluation has no reason code", () => {
  assert.equal(
    eligibilityReasonCode({ eligible: true, policyVersion: "v1" }),
    null,
  );
});

test("ineligible evaluation naming no or an unknown check fails closed", () => {
  assert.equal(
    eligibilityReasonCode({ eligible: false, policyVersion: "v1" }),
    ELIGIBILITY_UNSPECIFIED,
  );
  assert.equal(
    eligibilityReasonCode({
      eligible: false,
      policyVersion: "v1",
      failedCheck: "toString" as unknown as FailedEligibilityCheck,
    }),
    ELIGIBILITY_UNSPECIFIED,
  );
});

test("organization/membership pre-check yields ORGANIZATION_NOT_ELIGIBLE (FR-013)", () => {
  const ok: OrganizationPreCheckInput = {
    verificationStatus: "VERIFIED",
    callerMembership: { active: true },
  };
  assert.equal(failsOrganizationPreCheck(ok), false);
  assert.equal(organizationPreCheckReasonCode(ok), null);

  const failing: OrganizationPreCheckInput[] = [
    { verificationStatus: "PENDING", callerMembership: { active: true } },
    { verificationStatus: "REJECTED", callerMembership: { active: true } },
    { verificationStatus: "SUSPENDED", callerMembership: { active: true } },
    { verificationStatus: "VERIFIED", callerMembership: { active: false } },
    { verificationStatus: "VERIFIED", callerMembership: null },
  ];
  for (const input of failing) {
    assert.equal(failsOrganizationPreCheck(input), true);
    assert.equal(
      organizationPreCheckReasonCode(input),
      ORGANIZATION_NOT_ELIGIBLE,
    );
  }
});
