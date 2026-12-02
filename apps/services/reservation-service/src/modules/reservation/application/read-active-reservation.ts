/**
 * Active-reservation snapshot for internal consumers (Donation, Matching, Fulfillment), API-002, SEC-005.
 *
 * The view is an allowlist built field by field: no reason text, address, contact or donor details. A donation
 * with no Active_Reservation is `NOT_FOUND`.
 */
import { notFound } from "@pantryloop/backend-common";
import type {
  FulfillmentMode,
  ReservationStatus,
} from "../domain/reservation-status.ts";
import type { PlatformAdminBypass } from "../infrastructure/prisma/access.ts";

export interface ActiveReservationSnapshot {
  readonly reservationId: string;
  readonly status: ReservationStatus;
  readonly ngoOrganizationId: string;
  readonly fulfillmentMode: FulfillmentMode;
  readonly aggregateVersion: number;
}

export interface ActiveReservationRow {
  readonly id: string;
  readonly status: string;
  readonly ngoOrganizationId: string;
  readonly fulfillmentMode: string;
  readonly version: number;
}

export interface ReadActiveReservationDependencies {
  readonly reader: {
    findActiveByDonation(
      access: PlatformAdminBypass,
      donationId: string,
    ): Promise<ActiveReservationRow | null>;
  };
  readonly access: PlatformAdminBypass;
}

export type ReadActiveReservationUseCase = (
  donationId: string,
) => Promise<ActiveReservationSnapshot>;

export function createReadActiveReservation(
  deps: ReadActiveReservationDependencies,
): ReadActiveReservationUseCase {
  return async (donationId) => {
    const row = await deps.reader.findActiveByDonation(deps.access, donationId);
    if (row === null) throw notFound();
    return {
      reservationId: row.id,
      status: row.status as ReservationStatus,
      ngoOrganizationId: row.ngoOrganizationId,
      fulfillmentMode: row.fulfillmentMode as FulfillmentMode,
      aggregateVersion: row.version,
    };
  };
}
