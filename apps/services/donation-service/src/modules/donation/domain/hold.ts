/** Pure Hold kinds and Reservable evaluation (FR-069, FR-088, A-17). No framework or ORM imports. */

import type { AvailabilityStatus, ListingStatus } from "./listing-status.ts";

export type HoldKind =
  "ORGANIZATION_SUSPENDED" | "FOOD_SAFETY_CONCERN" | "ADMIN_MODERATION";
export type PauseKind = "DONOR" | "HOLD";

export const HOLD_KINDS: readonly HoldKind[] = [
  "ORGANIZATION_SUSPENDED",
  "FOOD_SAFETY_CONCERN",
  "ADMIN_MODERATION",
];

export type NotReservableReason =
  | "LISTING_NOT_PUBLISHED"
  | "NOT_AVAILABLE"
  | "ACTIVE_HOLD"
  | "DEADLINE_PASSED"
  | "QUANTITY_NOT_POSITIVE";

export interface ReservableInput {
  readonly listingStatus: ListingStatus;
  readonly availabilityStatus: AvailabilityStatus;
  readonly activeHolds: readonly HoldKind[];
  readonly collectionDeadline: Date;
  readonly now: Date;
  readonly currentQuantity: number;
}

export interface ReservableResult {
  readonly reservable: boolean;
  readonly reasons: readonly NotReservableReason[];
}

/** Returns every failing reason, in a fixed order. A Hold never changes Listing_Status (A-17). */
export function evaluateReservable(input: ReservableInput): ReservableResult {
  const reasons: NotReservableReason[] = [];
  if (input.listingStatus !== "PUBLISHED")
    reasons.push("LISTING_NOT_PUBLISHED");
  if (input.availabilityStatus !== "AVAILABLE") reasons.push("NOT_AVAILABLE");
  if (input.activeHolds.length > 0) reasons.push("ACTIVE_HOLD");
  // FR-069: not earlier than the deadline means not reservable.
  if (!(input.now.getTime() < input.collectionDeadline.getTime()))
    reasons.push("DEADLINE_PASSED");
  if (!(input.currentQuantity > 0)) reasons.push("QUANTITY_NOT_POSITIVE");
  return { reservable: reasons.length === 0, reasons };
}
