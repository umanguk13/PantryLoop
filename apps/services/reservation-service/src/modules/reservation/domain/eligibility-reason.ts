/**
 * Stable reason codes for NOT_ELIGIBLE (FR-006, FR-013). Pure lookup, no I/O,
 * no framework or ORM imports.
 */

export type FailedEligibilityCheck =
  | "SERVICE_AREA"
  | "FOOD_CATEGORY"
  | "QUANTITY_CAPACITY"
  | "HANDLING_STORAGE"
  | "COLLECTION_READINESS"
  | "COLLECTION_DEADLINE";

/** Structural mirror of the Matching client result (design: EligibilityEvaluation). */
export interface EligibilityEvaluationLike {
  readonly eligible: boolean;
  readonly policyVersion: string;
  readonly failedCheck?: FailedEligibilityCheck;
}

/** Pre-check input drawn from the Eligibility_Snapshot (FR-013). */
export interface OrganizationPreCheckInput {
  readonly verificationStatus:
    "PENDING" | "VERIFIED" | "REJECTED" | "SUSPENDED";
  readonly callerMembership: { readonly active: boolean } | null;
}

export const ORGANIZATION_NOT_ELIGIBLE = "ORGANIZATION_NOT_ELIGIBLE" as const;
/** Fail-closed code when an ineligible evaluation names no recognised check. */
export const ELIGIBILITY_UNSPECIFIED = "ELIGIBILITY_CHECK_FAILED" as const;

export const ELIGIBILITY_REASON_CODES: Readonly<
  Record<FailedEligibilityCheck, string>
> = {
  SERVICE_AREA: "SERVICE_AREA_INELIGIBLE",
  FOOD_CATEGORY: "FOOD_CATEGORY_INELIGIBLE",
  QUANTITY_CAPACITY: "QUANTITY_CAPACITY_INELIGIBLE",
  HANDLING_STORAGE: "HANDLING_STORAGE_INELIGIBLE",
  COLLECTION_READINESS: "COLLECTION_READINESS_INELIGIBLE",
  COLLECTION_DEADLINE: "COLLECTION_DEADLINE_INELIGIBLE",
};

/** FR-013: true when the organization is not VERIFIED or the caller's membership is not ACTIVE. */
export function failsOrganizationPreCheck(
  input: OrganizationPreCheckInput,
): boolean {
  return (
    input.verificationStatus !== "VERIFIED" ||
    input.callerMembership?.active !== true
  );
}

/** Reason code for the organization/membership pre-check (FR-013), or null when it passes. */
export function organizationPreCheckReasonCode(
  input: OrganizationPreCheckInput,
): string | null {
  return failsOrganizationPreCheck(input) ? ORGANIZATION_NOT_ELIGIBLE : null;
}

/** Reason code for an ineligible evaluation (FR-006). Returns null when the evaluation is eligible. */
export function eligibilityReasonCode(
  evaluation: EligibilityEvaluationLike,
): string | null {
  if (evaluation.eligible) return null;
  const check = evaluation.failedCheck;
  if (
    check !== undefined &&
    Object.prototype.hasOwnProperty.call(ELIGIBILITY_REASON_CODES, check)
  ) {
    return ELIGIBILITY_REASON_CODES[check];
  }
  return ELIGIBILITY_UNSPECIFIED;
}
