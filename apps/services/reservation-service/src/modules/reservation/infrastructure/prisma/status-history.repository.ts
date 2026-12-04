import type { StatusHistory } from "./generated/client.ts";
import type { ReservationTx } from "./client.ts";
import {
  isBypass,
  reservationAccessWhere,
  type ReservationAccess,
} from "./access.ts";
import type { ReservationStatus } from "../../domain/reservation-status.ts";

/**
 * Append-only status history (SEC-003). The runtime role has INSERT and SELECT only, so this
 * repository has no update or delete.
 */

export type StatusHistoryRow = StatusHistory;

export interface NewStatusHistory {
  readonly fromStatus: ReservationStatus | null;
  readonly toStatus: ReservationStatus;
  /** A userId, or `system:donation-service` / `system:reservation-scheduler`. */
  readonly actor: string;
  readonly reason?: string;
}

export class StatusHistoryRepository {
  private readonly tx: ReservationTx;

  constructor(tx: ReservationTx) {
    this.tx = tx;
  }

  /**
   * Appends one row. A scope only writes history for the reservation it was resolved for; a different
   * id throws, because that is a programming error rather than a user-reachable case.
   */
  async append(
    access: ReservationAccess,
    reservationId: string,
    entry: NewStatusHistory,
  ): Promise<StatusHistoryRow> {
    if (!isBypass(access) && access.reservationId !== reservationId) {
      throw new RangeError("Status history target is outside the tenant scope");
    }
    return this.tx.statusHistory.create({
      data: {
        reservationId,
        fromStatus: entry.fromStatus,
        toStatus: entry.toStatus,
        actor: entry.actor,
        reason: entry.reason ?? null,
      },
    });
  }

  /** History of one reservation in time order. Empty when the reservation is outside the scope. */
  async listForReservation(
    access: ReservationAccess,
    reservationId: string,
  ): Promise<StatusHistoryRow[]> {
    return this.tx.statusHistory.findMany({
      where: {
        reservationId,
        reservation: reservationAccessWhere(access, reservationId),
      },
      orderBy: [{ occurredAt: "asc" }, { id: "asc" }],
    });
  }

  /**
   * One page of history in `(occurredAt, id)` ascending order (FR-073, FR-074). `take` is the number of
   * rows to read; the use case asks for one more than the page size. Empty when the reservation is
   * outside the scope.
   */
  async listPageForReservation(
    access: ReservationAccess,
    reservationId: string,
    query: {
      readonly after?: { readonly occurredAt: Date; readonly id: string };
      readonly take: number;
    },
  ): Promise<StatusHistoryRow[]> {
    const after = query.after;
    return this.tx.statusHistory.findMany({
      where: {
        reservationId,
        reservation: reservationAccessWhere(access, reservationId),
        ...(after === undefined
          ? {}
          : {
              OR: [
                { occurredAt: { gt: after.occurredAt } },
                { occurredAt: after.occurredAt, id: { gt: after.id } },
              ],
            }),
      },
      orderBy: [{ occurredAt: "asc" }, { id: "asc" }],
      take: query.take,
    });
  }
}
