/**
 * Snapshot and eligibility types of PL-006 (design.md, "Domain layer").
 *
 * NOTE: field names are PLACEHOLDERS pending the Donation and Reservation specs
 * (requirements A-10, A-13, OD-11). Expect renames when those contracts land.
 * Pure types only: no framework, ORM or I/O imports.
 */

export type ListingStatus =
  | "DRAFT"
  | "PUBLISHED"
  | "PAUSED"
  | "CANCELLED"
  | "EXPIRED"
  | "RESERVED"
  | "COMPLETED";

export type VerificationStatus =
  "PENDING" | "VERIFIED" | "REJECTED" | "SUSPENDED";

export interface GeoPoint {
  readonly lat: number;
  readonly lng: number;
}

/**
 * One NGO service area as mirrored from the Organization service (PL-003).
 * The design names this type but does not define it. RADIUS and POLYGON mirror
 * the `kind` column of `NgoProjectionServiceArea`. Polygon vertices are an open
 * ring (the last vertex is not repeated).
 */
export type ServiceAreaSummary =
  | {
      readonly kind: "RADIUS";
      readonly centerLat: number;
      readonly centerLng: number;
      readonly radiusMeters: number;
    }
  | {
      readonly kind: "POLYGON";
      readonly vertices: readonly GeoPoint[];
    };

export interface DonationSnapshot {
  readonly donationId: string;
  readonly aggregateVersion: number;
  readonly listingStatus: ListingStatus;
  readonly categoryCode: string;
  readonly quantity: number;
  readonly unit: string;
  readonly collectionDeadline: string; // ISO 8601 UTC
  readonly pickupWindow: { readonly from: string; readonly to: string };
  readonly handlingStorageTags: readonly string[];
  readonly approxLat: number;
  readonly approxLng: number;
  readonly approxPrecisionMeters: number;
}

export interface OrganizationSnapshot {
  readonly organizationId: string;
  readonly aggregateVersion: number;
  readonly organizationType: "NGO";
  readonly verificationStatus: VerificationStatus;
  readonly serviceAreas: readonly ServiceAreaSummary[];
  readonly capabilityCodes: readonly string[];
  readonly capacityValue?: number;
  readonly capacityUnit?: string;
  /** Present only once OD-05's catalog defines it. */
  readonly readinessFlag?: boolean;
}

/** Fixed order: precondition code first, then checks 1 to 6 (FR-021, FR-022). */
export const ELIGIBILITY_REASON_CODES = [
  "ORG_NOT_VERIFIED_OR_DONATION_NOT_RESERVABLE", // precondition (FR-022)
  "SERVICE_AREA_INELIGIBLE", // check 1
  "CATEGORY_NOT_ACCEPTED", // check 2
  "QUANTITY_CAPACITY_INCOMPATIBLE", // check 3
  "HANDLING_STORAGE_INCOMPATIBLE", // check 4
  "NOT_COLLECTION_READY", // check 5
  "DEADLINE_NOT_SUITABLE", // check 6
] as const;

export type EligibilityReasonCode = (typeof ELIGIBILITY_REASON_CODES)[number];
