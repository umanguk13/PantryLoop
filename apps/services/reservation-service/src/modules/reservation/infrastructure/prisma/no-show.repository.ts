import type { NoShowRecord } from "./generated/client.ts";
import type { ReservationTx } from "./client.ts";
import {
  isBypass,
  reservationAccessWhere,
  type PlatformAdminBypass,
  type ReservationAccess,
} from "./access.ts";
import type { NoShowAppealStatus } from "../../domain/no-show-appeal-status.ts";

/**
 * No_Show_Record repository (FR-060 to FR-063). At most one row per reservation, enforced by the
 * unique constraint on `reservation_id`.
 */

export type NoShowRow = NoShowRecord;

export interface RepeatedNoShowRow {
  readonly organizationId: string;
  readonly noShowCount: number;
  readonly lastNoShowAt: Date;
}

export interface NewNoShow {
  readonly reportedBy: string;
  readonly reason: string;
}

export interface AppealUpdate {
  readonly appealStatement: string;
  readonly appealedAt: Date;
}

export interface ResolutionUpdate {
  readonly resolvedBy: string;
  readonly resolvedAt: Date;
}

export class NoShowRepository {
  private readonly tx: ReservationTx;

  constructor(tx: ReservationTx) {
    this.tx = tx;
  }

  /** Creates the record with appealStatus PENDING. A second record for one reservation raises P2002. */
  async create(
    access: ReservationAccess,
    reservationId: string,
    data: NewNoShow,
  ): Promise<NoShowRow> {
    if (!isBypass(access) && access.reservationId !== reservationId) {
      throw new RangeError("No-show target is outside the tenant scope");
    }
    return this.tx.noShowRecord.create({
      data: {
        reservationId,
        reportedBy: data.reportedBy,
        reason: data.reason,
        appealStatus: "PENDING",
      },
    });
  }

  /** The record, or null when none exists or the reservation is outside the caller's scope. */
  async findByReservation(
    access: ReservationAccess,
    reservationId: string,
  ): Promise<NoShowRow | null> {
    return this.tx.noShowRecord.findFirst({
      where: {
        reservationId,
        reservation: reservationAccessWhere(access, reservationId),
      },
    });
  }

  /**
   * Organizations with at least `minCount` no-show records against them as the reserving NGO, for manual
   * Platform_Admin review only (FR-065). Overturned records do not count. Counts and timestamps only: no
   * reason or statement text leaves this query. Ordered by organization id, keyset on `afterOrganizationId`.
   * Takes the explicit bypass type, so only a Platform_Admin flow can call it.
   */
  async listRepeatedByOrganization(
    _access: PlatformAdminBypass,
    query: {
      readonly minCount: number;
      readonly afterOrganizationId?: string;
      readonly take: number;
    },
  ): Promise<RepeatedNoShowRow[]> {
    const after = query.afterOrganizationId ?? null;
    const rows = await this.tx.$queryRaw<
      {
        organization_id: string;
        no_show_count: number;
        last_no_show_at: Date;
      }[]
    >`
      SELECT r.ngo_organization_id::text AS organization_id,
             count(*)::int AS no_show_count,
             max(n.created_at) AS last_no_show_at
      FROM reservation.no_show_record n
      JOIN reservation.reservation r ON r.id = n.reservation_id
      WHERE n.appeal_status <> 'OVERTURNED'
        AND (${after}::uuid IS NULL OR r.ngo_organization_id > ${after}::uuid)
      GROUP BY r.ngo_organization_id
      HAVING count(*) >= ${query.minCount}
      ORDER BY r.ngo_organization_id
      LIMIT ${query.take}`;
    return rows.map((row) => ({
      organizationId: row.organization_id,
      noShowCount: row.no_show_count,
      lastNoShowAt: row.last_no_show_at,
    }));
  }

  /** PENDING -> APPEALED, guarded on the current appeal status. Returns the affected-row count. */
  async submitAppeal(
    access: ReservationAccess,
    reservationId: string,
    update: AppealUpdate,
  ): Promise<number> {
    return this.guardedUpdate(access, reservationId, ["PENDING"], {
      appealStatus: "APPEALED",
      appealStatement: update.appealStatement,
      appealedAt: update.appealedAt,
    });
  }

  /** APPEALED -> UPHELD or OVERTURNED, guarded on the current appeal status. Returns the affected-row count. */
  async resolveAppeal(
    access: ReservationAccess,
    reservationId: string,
    outcome: "UPHELD" | "OVERTURNED",
    update: ResolutionUpdate,
  ): Promise<number> {
    return this.guardedUpdate(access, reservationId, ["APPEALED"], {
      appealStatus: outcome,
      resolvedBy: update.resolvedBy,
      resolvedAt: update.resolvedAt,
    });
  }

  private async guardedUpdate(
    access: ReservationAccess,
    reservationId: string,
    fromStatuses: readonly NoShowAppealStatus[],
    data: {
      appealStatus: NoShowAppealStatus;
      appealStatement?: string;
      appealedAt?: Date;
      resolvedBy?: string;
      resolvedAt?: Date;
    },
  ): Promise<number> {
    const result = await this.tx.noShowRecord.updateMany({
      where: {
        reservationId,
        appealStatus: { in: [...fromStatuses] },
        reservation: reservationAccessWhere(access, reservationId),
      },
      data,
    });
    return result.count;
  }
}
