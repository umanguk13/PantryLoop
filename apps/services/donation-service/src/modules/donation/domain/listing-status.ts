/** Pure Listing_Status machine (FR-067). No framework or ORM imports. */

export type ListingStatus =
  "DRAFT" | "PUBLISHED" | "PAUSED" | "CANCELLED" | "EXPIRED";
export type AvailabilityStatus = "AVAILABLE" | "RESERVED" | "COMPLETED";
export type ListingAction =
  "PUBLISH" | "PAUSE" | "RESUME" | "CANCEL" | "EXPIRE";

export interface InvalidTransition {
  readonly kind: "InvalidTransition";
  readonly from: ListingStatus;
  readonly to: ListingStatus;
}

const TARGET: Readonly<Record<ListingAction, ListingStatus>> = {
  PUBLISH: "PUBLISHED",
  PAUSE: "PAUSED",
  RESUME: "PUBLISHED",
  CANCEL: "CANCELLED",
  EXPIRE: "EXPIRED",
};

/** Source statuses allowed per action, from the "Listing_Status transitions" table. */
const ALLOWED_FROM: Readonly<Record<ListingAction, readonly ListingStatus[]>> =
  {
    PUBLISH: ["DRAFT"],
    PAUSE: ["PUBLISHED"],
    RESUME: ["PAUSED"],
    CANCEL: ["DRAFT", "PUBLISHED", "PAUSED"],
    EXPIRE: ["PUBLISHED", "PAUSED"],
  };

export function isInvalidTransition(
  value: ListingStatus | InvalidTransition,
): value is InvalidTransition {
  return typeof value === "object";
}

/**
 * FR-067. Returns the next status or a typed InvalidTransition. Never throws.
 * Availability constraints: PAUSE and EXPIRE need AVAILABLE (FR-064, FR-068); RESUME needs AVAILABLE
 * because COMPLETED is terminal (FR-082) and a RESERVED Donation must not be re-published;
 * CANCEL is refused once COMPLETED (FR-066).
 * Pause kind (resume only for DONOR pauses) and active Holds (FR-088) are checked by the caller.
 */
export function nextListingStatus(
  current: ListingStatus,
  action: ListingAction,
  availability: AvailabilityStatus,
): ListingStatus | InvalidTransition {
  const to = TARGET[action];
  const invalid: InvalidTransition = {
    kind: "InvalidTransition",
    from: current,
    to,
  };

  if (!ALLOWED_FROM[action].includes(current)) return invalid;
  if (
    (action === "PAUSE" || action === "EXPIRE" || action === "RESUME") &&
    availability !== "AVAILABLE"
  )
    return invalid;
  if (action === "CANCEL" && availability === "COMPLETED") return invalid;
  return to;
}
