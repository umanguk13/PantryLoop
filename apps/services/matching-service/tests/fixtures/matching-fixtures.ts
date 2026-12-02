/**
 * TEST-ONLY fixture values. None of these are product policy: category codes,
 * radii, weights, lead times and tag mappings are made-up numbers and labels used
 * to exercise the pure domain code. The real values are open decisions OD-01 to
 * OD-09 and come from a Product Owner supplied PolicyVersion.
 */
import { ELIGIBILITY_REASON_CODES } from "../../src/modules/matching/domain/snapshot-types.ts";
import type {
  DonationSnapshot,
  EligibilityReasonCode,
  OrganizationSnapshot,
} from "../../src/modules/matching/domain/snapshot-types.ts";
import type { PolicyVersion } from "../../src/modules/matching/domain/policy-version.ts";

export const NOW = new Date("2030-01-01T00:00:00.000Z");
export const TEST_LEAD_SECONDS = 3600;
export const DONATION_LAT = 23.0;
export const DONATION_LNG = 72.5;
/** Meters per degree of latitude on the sphere used by the domain code (about). */
export const METERS_PER_DEGREE_LAT = 111_195;

export const iso = (offsetSeconds: number): string =>
  new Date(NOW.getTime() + offsetSeconds * 1000).toISOString();

export const reasonCatalog = (): Record<EligibilityReasonCode, string> =>
  Object.fromEntries(
    ELIGIBILITY_REASON_CODES.map((code) => [code, `test text for ${code}`]),
  ) as Record<EligibilityReasonCode, string>;

export function makePolicy(
  overrides: Partial<PolicyVersion> = {},
): PolicyVersion {
  return {
    id: "test-policy-v1",
    createdAt: "2029-12-01T00:00:00.000Z",
    isActive: true,
    eligibilityParameters: {
      acceptedCategoryCodes: ["test-cat-a", "test-cat-b"],
      serviceAreaRule: { maxRadiusMeters: 10_000 },
      capacityComparisonRule: "UNIT_EXACT",
      handlingStorageMapping: {
        "test-tag-cold": ["test-cap-cold"],
        "test-tag-hot": ["test-cap-hot", "test-cap-hot-alt"],
      },
      readinessRequiresFlag: true,
      minimumLeadTimeSeconds: TEST_LEAD_SECONDS,
    },
    scoringWeights: { distance: 60, capacityMatch: 40 },
    tieBreakers: [{ field: "distance", direction: "ASC" }],
    reasonCodeCatalog: reasonCatalog(),
    ...overrides,
  };
}

export function makeDonation(
  overrides: Partial<DonationSnapshot> = {},
): DonationSnapshot {
  return {
    donationId: "00000000-0000-4000-8000-0000000000d1",
    aggregateVersion: 1,
    listingStatus: "PUBLISHED",
    categoryCode: "test-cat-a",
    quantity: 10,
    unit: "test-unit",
    collectionDeadline: iso(10 * 3600),
    pickupWindow: { from: iso(3600), to: iso(10 * 3600) },
    handlingStorageTags: ["test-tag-cold"],
    approxLat: DONATION_LAT,
    approxLng: DONATION_LNG,
    approxPrecisionMeters: 500,
    ...overrides,
  };
}

export function makeOrg(
  overrides: Partial<OrganizationSnapshot> = {},
): OrganizationSnapshot {
  return {
    organizationId: "00000000-0000-4000-8000-0000000000a1",
    aggregateVersion: 1,
    organizationType: "NGO",
    verificationStatus: "VERIFIED",
    serviceAreas: [
      {
        kind: "RADIUS",
        centerLat: DONATION_LAT,
        centerLng: DONATION_LNG,
        radiusMeters: 5000,
      },
    ],
    capabilityCodes: ["test-cap-cold"],
    capacityValue: 20,
    capacityUnit: "test-unit",
    readinessFlag: true,
    ...overrides,
  };
}
