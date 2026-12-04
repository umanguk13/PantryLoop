import type { Reservation } from "./generated/client.ts";
import type { ReservationTx } from "./client.ts";
import {
  reservationAccessWhere,
  type PlatformAdminBypass,
  type ReservationAccess,
} from "./access.ts";
import type { ReservationListScope } from "../../domain/list-scope.ts";
import type {
  FulfillmentMode,
  ReservationStatus,
} from "../../domain/reservation-status.ts";

/**
 * Reservation aggregate repository (SEC-003, SEC-004, FR-044).
 *
 * Every method takes a `ReservationTenantScope` or the explicit `PlatformAdminBypass` first. A scoped
 * call can only reach the one reservation the scope was resolved for, and only on the caller's side
 * (NGO or donor organization). There is no lookup by identifier alone.
 *
 * Mutating methods issue one `UPDATE ... WHERE id = ? AND status IN (...)` and return the affected-row
 * count. `0` means the reservation is missing, outside the caller's scope, or no longer in a legal
 * predecessor status (a losing concurrent transition). The caller maps `0` to INVALID_STATE_TRANSITION.
 * Each successful transition increments the aggregate `version`.
 */

export type ReservationRow = Reservation;

export interface NewReservation {
  readonly donationId: string;
  readonly donorOrganizationId: string;
  readonly ngoOrganizationId: string;
  readonly fulfillmentMode: FulfillmentMode;
  readonly collectionDeadline: Date;
  readonly donationAggregateVersion: number;
  readonly createdBy: string;
}

/** Legal predecessor statuses per mutating action (the Lifecycle table). */
const ACCEPT_FROM: readonly ReservationStatus[] = ["RESERVED"];
const CANCEL_FROM: readonly ReservationStatus[] = ["RESERVED", "ACCEPTED"];
const EXPIRE_FROM: readonly ReservationStatus[] = ["RESERVED", "ACCEPTED"];
const NO_SHOW_FROM: readonly ReservationStatus[] = ["ACCEPTED"];
const REJECT_FROM: readonly ReservationStatus[] = ["RESERVED"];

export interface AcceptOptions {
  /** Extra guard: the accept path is mode-specific (delivery accept vs donor approval). */
  readonly fulfillmentMode?: FulfillmentMode;
}

export interface CancelOptions {
  /** Narrows the predecessor statuses (for example donor denial is `["RESERVED"]` only). */
  readonly allowedFrom?: readonly ReservationStatus[];
}

export interface ExpiryCandidateQuery {
  readonly now: Date;
  readonly limit: number;
}

export interface ReservationListQuery {
  readonly status?: ReservationStatus;
  readonly donationId?: string;
  /** Keyset position of the last row of the previous page. */
  readonly after?: { readonly createdAt: Date; readonly id: string };
  readonly take: number;
}

/** Row filter for a list scope. The nil UUID matches nothing, so an empty organization fails closed. */
function listSideWhere(scope: ReservationListScope): {
  ngoOrganizationId?: string;
  donorOrganizationId?: string;
} {
  switch (scope.actingAs) {
    case "NGO":
      return { ngoOrganizationId: scope.organizationId };
    case "DONOR":
      return { donorOrganizationId: scope.organizationId };
    case "PLATFORM_ADMIN":
      return {};
    default: {
      const unreachable: never = scope.actingAs;
      void unreachable;
      return { ngoOrganizationId: NIL_UUID };
    }
  }
}

const NIL_UUID = "00000000-0000-0000-0000-000000000000";

export class ReservationRepository {
  private readonly tx: ReservationTx;

  constructor(tx: ReservationTx) {
    this.tx = tx;
  }

  /**
   * Inserts a RESERVED reservation. The partial unique index on active reservations per donation raises
   * a unique-constraint error (Prisma `P2002`) when another active reservation exists; the use case
   * maps it to DONATION_ALREADY_RESERVED.
   */
  async insert(
    _access: ReservationAccess,
    data: NewReservation,
  ): Promise<ReservationRow> {
    // A new row has no id yet, so there is no row-level tenant filter to apply. The use case has already
    // validated the caller's NGO membership; the row is created for the caller's organization.
    return this.tx.reservation.create({
      data: { ...data, status: "RESERVED" },
    });
  }

  /** The reservation, or null when it is missing or outside the caller's scope. */
  async findById(
    access: ReservationAccess,
    reservationId: string,
  ): Promise<ReservationRow | null> {
    return this.tx.reservation.findFirst({
      where: reservationAccessWhere(access, reservationId),
    });
  }

  /**
   * One page of reservations visible to the list scope, newest first, ordered by `(createdAt, id)` descending
   * (stable, FR-074). NGO callers see rows where their organization reserved, donor callers see rows of
   * their donations, Platform_Admin sees all (FR-070 to FR-072). `take` is the number of rows to read; the
   * use case asks for one more than the page size to learn whether a next page exists.
   */
  async listPage(
    scope: ReservationListScope,
    query: ReservationListQuery,
  ): Promise<ReservationRow[]> {
    const side = listSideWhere(scope);
    const after = query.after;
    return this.tx.reservation.findMany({
      where: {
        ...side,
        ...(query.status === undefined ? {} : { status: query.status }),
        ...(query.donationId === undefined
          ? {}
          : { donationId: query.donationId }),
        ...(after === undefined
          ? {}
          : {
              OR: [
                { createdAt: { lt: after.createdAt } },
                { createdAt: after.createdAt, id: { lt: after.id } },
              ],
            }),
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: query.take,
    });
  }

  /** RESERVED -> ACCEPTED. Returns the affected-row count. */
  async accept(
    access: ReservationAccess,
    reservationId: string,
    options: AcceptOptions = {},
  ): Promise<number> {
    return this.guardedTransition(
      access,
      reservationId,
      ACCEPT_FROM,
      "ACCEPTED",
      options.fulfillmentMode,
    );
  }

  /** RESERVED or ACCEPTED -> CANCELLED. Returns the affected-row count. */
  async cancel(
    access: ReservationAccess,
    reservationId: string,
    options: CancelOptions = {},
  ): Promise<number> {
    const from = options.allowedFrom
      ? CANCEL_FROM.filter((s) => options.allowedFrom?.includes(s))
      : CANCEL_FROM;
    return this.guardedTransition(access, reservationId, from, "CANCELLED");
  }

  /** RESERVED or ACCEPTED -> EXPIRED. Zero rows means another process already moved it (FR-053). */
  async expire(
    access: ReservationAccess,
    reservationId: string,
  ): Promise<number> {
    return this.guardedTransition(
      access,
      reservationId,
      EXPIRE_FROM,
      "EXPIRED",
    );
  }

  /** ACCEPTED -> NO_SHOW. Returns the affected-row count. */
  async markNoShow(
    access: ReservationAccess,
    reservationId: string,
  ): Promise<number> {
    return this.guardedTransition(
      access,
      reservationId,
      NO_SHOW_FROM,
      "NO_SHOW",
    );
  }

  /** RESERVED -> REJECTED, the compensation when Donation rejects the reservation (FR-005). */
  async reject(
    access: ReservationAccess,
    reservationId: string,
  ): Promise<number> {
    return this.guardedTransition(
      access,
      reservationId,
      REJECT_FROM,
      "REJECTED",
    );
  }

  /**
   * Expiry sweep: ids of active reservations past their collection deadline, locked with
   * `FOR UPDATE SKIP LOCKED` so concurrent sweeps skip rows another worker holds. System flow only,
   * so it accepts the bypass type and nothing else. Call inside the unit of work transaction.
   */
  async lockExpiryCandidates(
    _access: PlatformAdminBypass,
    query: ExpiryCandidateQuery,
  ): Promise<string[]> {
    const limit = Math.max(1, Math.floor(query.limit));
    const rows = await this.tx.$queryRaw<{ id: string }[]>`
      SELECT id::text AS id
      FROM reservation.reservation
      WHERE status IN ('RESERVED', 'ACCEPTED')
        AND collection_deadline < ${query.now}
      ORDER BY collection_deadline
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED`;
    return rows.map((row) => row.id);
  }

  /**
   * The Active_Reservation (RESERVED or ACCEPTED) of a donation, or null. At most one exists (partial unique
   * index). System read for the internal snapshot route, so it takes the explicit bypass (SEC-003).
   */
  async findActiveByDonation(
    _access: PlatformAdminBypass,
    donationId: string,
  ): Promise<ReservationRow | null> {
    return this.tx.reservation.findFirst({
      where: { donationId, status: { in: ["RESERVED", "ACCEPTED"] } },
    });
  }

  private async guardedTransition(
    access: ReservationAccess,
    reservationId: string,
    fromStatuses: readonly ReservationStatus[],
    toStatus: ReservationStatus,
    fulfillmentMode?: FulfillmentMode,
  ): Promise<number> {
    if (fromStatuses.length === 0) return 0;
    const result = await this.tx.reservation.updateMany({
      where: {
        ...reservationAccessWhere(access, reservationId),
        status: { in: [...fromStatuses] },
        ...(fulfillmentMode === undefined ? {} : { fulfillmentMode }),
      },
      data: { status: toStatus, version: { increment: 1 } },
    });
    return result.count;
  }
}
