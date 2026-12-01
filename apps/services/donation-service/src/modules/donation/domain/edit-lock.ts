// FR-013, FR-014. Pure domain predicate: no framework, ORM or policy import.

export type ListingStatus =
  "DRAFT" | "PUBLISHED" | "PAUSED" | "CANCELLED" | "EXPIRED";
export type AvailabilityStatus = "AVAILABLE" | "RESERVED" | "COMPLETED";

export type EditLockCode =
  "EDIT_LOCKED_BY_RESERVATION" | "DONATION_NOT_EDITABLE";

export type EditLockDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly code: EditLockCode };

/**
 * Whether a Content_Field change (edit, location write, image upload or deletion) is allowed.
 * COMPLETED, CANCELLED and EXPIRED are terminal (FR-014). RESERVED locks content (FR-013).
 * Terminal states are checked first so a terminal Donation never reports a reservation lock.
 */
export function canEditContentFields(
  listingStatus: ListingStatus,
  availabilityStatus: AvailabilityStatus,
): EditLockDecision {
  if (
    listingStatus === "CANCELLED" ||
    listingStatus === "EXPIRED" ||
    availabilityStatus === "COMPLETED"
  ) {
    return { allowed: false, code: "DONATION_NOT_EDITABLE" };
  }
  if (availabilityStatus === "RESERVED") {
    return { allowed: false, code: "EDIT_LOCKED_BY_RESERVATION" };
  }
  return { allowed: true };
}
