import type { ConsentRecord } from "./generated/client.ts";
import type { ReservationTx } from "./client.ts";
import {
  isBypass,
  reservationAccessWhere,
  type ReservationAccess,
} from "./access.ts";

/**
 * Consent_Record persistence (PRV-002). Append-only: the runtime role has INSERT and SELECT only, so this
 * repository has no update or delete. Holds donor-approval consent only, never an address or contact.
 */

export type ConsentRow = ConsentRecord;

/** The only consent purpose this service records (distinct from Fulfillment's own grant records). */
export const PICKUP_ADDRESS_DISCLOSURE_APPROVAL =
  "PICKUP_ADDRESS_DISCLOSURE_APPROVAL";

export interface NewConsent {
  readonly userId: string;
  readonly purpose: typeof PICKUP_ADDRESS_DISCLOSURE_APPROVAL;
  readonly policyVersion: string;
}

export class ConsentRepository {
  private readonly tx: ReservationTx;

  constructor(tx: ReservationTx) {
    this.tx = tx;
  }

  /**
   * Appends one row. A scope only writes consent for the reservation it was resolved for; a different id
   * throws, because that is a programming error rather than a user-reachable case.
   */
  async append(
    access: ReservationAccess,
    reservationId: string,
    entry: NewConsent,
  ): Promise<ConsentRow> {
    if (!isBypass(access) && access.reservationId !== reservationId) {
      throw new RangeError("Consent target is outside the tenant scope");
    }
    return this.tx.consentRecord.create({
      data: {
        reservationId,
        userId: entry.userId,
        purpose: entry.purpose,
        policyVersion: entry.policyVersion,
      },
    });
  }

  /** Consent records of one reservation in time order. Empty when the reservation is outside the scope. */
  async listForReservation(
    access: ReservationAccess,
    reservationId: string,
  ): Promise<ConsentRow[]> {
    return this.tx.consentRecord.findMany({
      where: {
        reservationId,
        reservation: reservationAccessWhere(access, reservationId),
      },
      orderBy: [{ occurredAt: "asc" }, { id: "asc" }],
    });
  }
}
