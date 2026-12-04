/**
 * Single reservation read (FR-070 to FR-072, AC-017 read half).
 *
 * The scope (resolved by the scope middleware, which already answered 404 plus a DENIED audit for a caller
 * outside the reservation) limits the repository query to the caller's side, so a row outside the scope
 * can never be returned. A missing row is `NOT_FOUND`. The view carries no address, contact or free text.
 */
import { notFound } from "@pantryloop/backend-common";
import type {
  FulfillmentMode,
  ReservationStatus,
} from "../domain/reservation-status.ts";
import type { ReservationTenantScope } from "../domain/tenant-scope.ts";
import type { ReservationView } from "./reserve.ts";

export interface ReservationReadRow {
  readonly id: string;
  readonly donationId: string;
  readonly donorOrganizationId: string;
  readonly ngoOrganizationId: string;
  readonly fulfillmentMode: string;
  readonly status: string;
  readonly collectionDeadline: Date;
  readonly version: number;
  readonly createdAt: Date;
}

export function toReservationView(row: ReservationReadRow): ReservationView {
  return {
    id: row.id,
    donationId: row.donationId,
    donorOrganizationId: row.donorOrganizationId,
    ngoOrganizationId: row.ngoOrganizationId,
    fulfillmentMode: row.fulfillmentMode as FulfillmentMode,
    status: row.status as ReservationStatus,
    collectionDeadline: row.collectionDeadline.toISOString(),
    version: row.version,
    createdAt: row.createdAt.toISOString(),
  };
}

export interface ReadReservationDependencies {
  readonly reader: {
    findById(
      scope: ReservationTenantScope,
      reservationId: string,
    ): Promise<ReservationReadRow | null>;
  };
}

export type ReadReservationUseCase = (
  scope: ReservationTenantScope,
) => Promise<ReservationView>;

export function createReadReservation(
  deps: ReadReservationDependencies,
): ReadReservationUseCase {
  return async (scope) => {
    const row = await deps.reader.findById(scope, scope.reservationId);
    if (row === null) throw notFound();
    return toReservationView(row);
  };
}
