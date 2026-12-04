import { haversineMeters, pointInPolygon } from "./geo.ts";
import { assertPolicySections } from "./policy-version.ts";
import type { PolicyVersion } from "./policy-version.ts";
import type {
  DonationSnapshot,
  EligibilityReasonCode,
  OrganizationSnapshot,
  ServiceAreaSummary,
} from "./snapshot-types.ts";

export interface EligibilityResult {
  readonly status: "ELIGIBLE" | "INELIGIBLE";
  /** Fixed order (FR-021). Empty if and only if ELIGIBLE. */
  readonly failedChecks: readonly EligibilityReasonCode[];
}

type Params = PolicyVersion["eligibilityParameters"];

const MS_PER_SECOND = 1000;

const ineligible = (
  failedChecks: readonly EligibilityReasonCode[],
): EligibilityResult => ({ status: "INELIGIBLE", failedChecks });

/** Unparseable timestamps become NaN, and every comparison with NaN is false, so they fail closed. */
const parseTime = (iso: string): number => Date.parse(iso);

/**
 * Effective radius of a RADIUS service area: the area's own radius, capped by
 * the policy ceiling (OD-02). Exported so scoring uses the same rule.
 */
export const effectiveRadiusMeters = (
  area: Extract<ServiceAreaSummary, { kind: "RADIUS" }>,
  policy: PolicyVersion,
): number =>
  Math.min(
    area.radiusMeters,
    policy.eligibilityParameters.serviceAreaRule.maxRadiusMeters,
  );

/** True when the donation's approximate point lies inside the service area (boundary inclusive for RADIUS). */
export function serviceAreaContains(
  area: ServiceAreaSummary,
  donation: DonationSnapshot,
  policy: PolicyVersion,
): boolean {
  const point = { lat: donation.approxLat, lng: donation.approxLng };
  if (area.kind === "RADIUS") {
    const distance = haversineMeters(
      { lat: area.centerLat, lng: area.centerLng },
      point,
    );
    return distance <= effectiveRadiusMeters(area, policy);
  }
  return pointInPolygon(point, area.vertices);
}

/** Precondition (FR-022): organization VERIFIED, donation PUBLISHED with a future deadline. */
function preconditionHolds(
  donation: DonationSnapshot,
  org: OrganizationSnapshot,
  nowMs: number,
): boolean {
  return (
    org.verificationStatus === "VERIFIED" &&
    donation.listingStatus === "PUBLISHED" &&
    parseTime(donation.collectionDeadline) > nowMs
  );
}

const checkServiceArea = (
  donation: DonationSnapshot,
  org: OrganizationSnapshot,
  policy: PolicyVersion,
): boolean =>
  org.serviceAreas.some((area) => serviceAreaContains(area, donation, policy));

/** Check 2 (OD-01): the donation category must be in the policy allowlist. */
const checkCategory = (donation: DonationSnapshot, params: Params): boolean =>
  params.acceptedCategoryCodes.includes(donation.categoryCode);

/**
 * Check 3 (OD-03, UNIT_EXACT): units must be identical (no conversion) and the
 * declared capacity must be at least the donated quantity. Missing capacity fails.
 */
function checkCapacity(
  donation: DonationSnapshot,
  org: OrganizationSnapshot,
): boolean {
  if (org.capacityValue === undefined || org.capacityUnit === undefined) {
    return false;
  }
  return (
    org.capacityUnit === donation.unit && org.capacityValue >= donation.quantity
  );
}

/**
 * Check 4 (OD-04): every donation handling/storage tag needs a mapping entry in
 * the policy, and the NGO must hold at least one of the mapped capability codes.
 * An unmapped tag fails the check (fail closed, no invented mapping).
 */
function checkHandling(
  donation: DonationSnapshot,
  org: OrganizationSnapshot,
  params: Params,
): boolean {
  return donation.handlingStorageTags.every((tag) => {
    if (!Object.hasOwn(params.handlingStorageMapping, tag)) return false;
    const accepted = params.handlingStorageMapping[tag] ?? [];
    return accepted.some((code) => org.capabilityCodes.includes(code));
  });
}

/** Check 5 (OD-05): when the policy requires a flag, the NGO must carry `readinessFlag === true`. */
const checkReadiness = (org: OrganizationSnapshot, params: Params): boolean =>
  !params.readinessRequiresFlag || org.readinessFlag === true;

/** Check 6 (OD-06): time left before the collection deadline must reach the policy minimum lead time. */
const checkDeadline = (
  donation: DonationSnapshot,
  params: Params,
  nowMs: number,
): boolean =>
  parseTime(donation.collectionDeadline) - nowMs >=
  params.minimumLeadTimeSeconds * MS_PER_SECOND;

/**
 * Pure (FR-020). No I/O, no clock read: the caller passes `now`.
 *
 * Evaluates the precondition first. If it fails, returns INELIGIBLE with only
 * `ORG_NOT_VERIFIED_OR_DONATION_NOT_RESERVABLE`, without reading the policy
 * (FR-022). Otherwise evaluates the six checks in fixed order and returns every
 * failed code in that order (FR-021, FR-023, FR-024).
 *
 * @throws PolicyIncompleteError when `policy.eligibilityParameters` has a
 * missing or malformed value. Callers map it to POLICY_NOT_CONFIGURED.
 */
export function evaluateEligibility(
  donation: DonationSnapshot,
  org: OrganizationSnapshot,
  policy: PolicyVersion,
  now: Date,
): EligibilityResult {
  const nowMs = now.getTime();
  if (!preconditionHolds(donation, org, nowMs)) {
    return ineligible(["ORG_NOT_VERIFIED_OR_DONATION_NOT_RESERVABLE"]);
  }
  assertPolicySections(policy, ["eligibilityParameters"]);
  const params = policy.eligibilityParameters;

  const failed: EligibilityReasonCode[] = [];
  if (!checkServiceArea(donation, org, policy)) {
    failed.push("SERVICE_AREA_INELIGIBLE");
  }
  if (!checkCategory(donation, params)) failed.push("CATEGORY_NOT_ACCEPTED");
  if (!checkCapacity(donation, org)) {
    failed.push("QUANTITY_CAPACITY_INCOMPATIBLE");
  }
  if (!checkHandling(donation, org, params)) {
    failed.push("HANDLING_STORAGE_INCOMPATIBLE");
  }
  if (!checkReadiness(org, params)) failed.push("NOT_COLLECTION_READY");
  if (!checkDeadline(donation, params, nowMs)) {
    failed.push("DEADLINE_NOT_SUITABLE");
  }
  return failed.length === 0
    ? { status: "ELIGIBLE", failedChecks: [] }
    : ineligible(failed);
}
