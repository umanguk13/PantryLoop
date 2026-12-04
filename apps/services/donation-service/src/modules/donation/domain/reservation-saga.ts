/** Pure reservation saga decision for a consumed DonationReserved event (FR-080). No framework or ORM imports. */

import { evaluateReservable } from "./hold.ts";
import type { HoldKind, NotReservableReason } from "./hold.ts";
import type { AvailabilityStatus, ListingStatus } from "./listing-status.ts";

/** Authoritative Donation state, read under the row lock. */
export interface SagaDonationState {
  readonly version: number;
  readonly listingStatus: ListingStatus;
  readonly availabilityStatus: AvailabilityStatus;
  readonly activeHolds: readonly HoldKind[];
  readonly collectionDeadline: Date;
  readonly currentQuantity: number;
}

export interface DonationReservedPayload {
  readonly donationId: string;
  readonly reservationId: string;
  readonly validatedDonationVersion: number;
}

export type SagaRejectionReason = NotReservableReason | "VERSION_MISMATCH";

export type ReservationSagaDecision =
  | { readonly outcome: "ACCEPTED" }
  | { readonly outcome: "REJECTED"; readonly reasonCode: SagaRejectionReason };

/**
 * ACCEPTED only when the Donation is Reservable at `now` and its version equals the event's
 * validatedDonationVersion. Otherwise REJECTED with one reason code: the first failing
 * reservability reason (fixed order from evaluateReservable), else VERSION_MISMATCH.
 */
export function decideReservation(
  donation: SagaDonationState,
  event: DonationReservedPayload,
  now: Date,
): ReservationSagaDecision {
  const reservable = evaluateReservable({
    listingStatus: donation.listingStatus,
    availabilityStatus: donation.availabilityStatus,
    activeHolds: donation.activeHolds,
    collectionDeadline: donation.collectionDeadline,
    now,
    currentQuantity: donation.currentQuantity,
  });
  const firstReason = reservable.reasons[0];
  if (firstReason !== undefined)
    return { outcome: "REJECTED", reasonCode: firstReason };
  if (donation.version !== event.validatedDonationVersion) {
    return { outcome: "REJECTED", reasonCode: "VERSION_MISMATCH" };
  }
  return { outcome: "ACCEPTED" };
}
