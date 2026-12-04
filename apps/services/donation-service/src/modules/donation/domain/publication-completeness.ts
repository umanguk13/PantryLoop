// FR-061. Pure domain check. The caller resolves the category catalog and the current time,
// so the domain holds no policy state.

export interface DonationDraftView {
  readonly foodName?: string | null;
  readonly category?: string | null;
  readonly quantity?: number | null;
  readonly unit?: string | null;
  /** True when both the private and the public pickup location rows exist. */
  readonly hasPickupLocation: boolean;
  readonly collectionDeadline?: Date | null;
  /** True when the donor confirmation is present. */
  readonly donorConfirmed: boolean;
}

export type PublicationCompleteness =
  | { readonly complete: true }
  | { readonly complete: false; readonly missingFieldCodes: readonly string[] };

export const MISSING_FIELD_CODES = [
  "FOOD_NAME",
  "CATEGORY",
  "QUANTITY",
  "UNIT",
  "PICKUP_LOCATION",
  "COLLECTION_DEADLINE",
  "DONOR_CONFIRMATION",
] as const;

function isNonBlank(value: string | null | undefined): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * Returns every missing or invalid field code, in a fixed order, and never any value.
 * An undefined catalog means the catalog is not configured, so the category cannot be valid.
 */
export function checkPublicationCompleteness(
  donation: DonationDraftView,
  resolvedCategoryCatalog: ReadonlySet<string> | undefined,
  now: Date,
): PublicationCompleteness {
  const missing: string[] = [];

  if (!isNonBlank(donation.foodName)) missing.push("FOOD_NAME");
  if (
    !isNonBlank(donation.category) ||
    resolvedCategoryCatalog === undefined ||
    !resolvedCategoryCatalog.has(donation.category)
  ) {
    missing.push("CATEGORY");
  }
  if (
    typeof donation.quantity !== "number" ||
    !Number.isFinite(donation.quantity) ||
    donation.quantity <= 0
  ) {
    missing.push("QUANTITY");
  }
  if (!isNonBlank(donation.unit)) missing.push("UNIT");
  if (!donation.hasPickupLocation) missing.push("PICKUP_LOCATION");
  const deadline = donation.collectionDeadline;
  if (
    !(deadline instanceof Date) ||
    Number.isNaN(deadline.getTime()) ||
    deadline.getTime() <= now.getTime()
  ) {
    missing.push("COLLECTION_DEADLINE");
  }
  if (!donation.donorConfirmed) missing.push("DONOR_CONFIRMATION");

  return missing.length === 0
    ? { complete: true }
    : { complete: false, missingFieldCodes: missing };
}
