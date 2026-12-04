// Daily dashboard rollup (task 4.4, FR-006, FR-030). One write path at day
// granularity; week/month buckets are summed at read time with bucketByTime, so the
// three granularities can never drift apart. The unique key treats nulls as distinct
// in PostgreSQL, so upsertRollupDelta locates the row explicitly; a rare concurrent
// duplicate key row is harmless because every read sums matching rows.
import { bucketByTime } from "../../domain/time-bucket.ts";
import type { TimeGranularity } from "../../domain/time-bucket.ts";
import type { FulfillmentModeCode } from "../../domain/funnel-state.ts";
import type { ReportFilter } from "../../domain/report-filter.ts";
import type { RoleScope } from "../../domain/role-scope.ts";
import type { ImpactTx } from "./client.ts";
import { Prisma } from "./generated/client.ts";

export interface RollupKey {
  readonly organizationId: string | null;
  /** Day bucket, e.g. "2026-11-24" (Asia/Kolkata-aligned). */
  readonly timeBucket: string;
  /** Null only for count-only deltas; quantity deltas always carry their unit. */
  readonly unitCode: string | null;
  readonly fulfillmentMode: FulfillmentModeCode | null;
  readonly localityLabel: string | null;
  readonly categoryCode: string | null;
}

export interface RollupDeltas {
  readonly listedQuantitySum?: string;
  readonly reservedQuantitySum?: string;
  readonly handedOverQuantitySum?: string;
  readonly partnerCollectedQuantitySum?: string;
  readonly deliveredQuantitySum?: string;
  readonly recipientConfirmedQuantitySum?: string;
  readonly verifiedCompletedQuantitySum?: string;
  readonly completedDonationCount?: number;
}

export interface RollupRow extends RollupDeltas {
  readonly timeBucket: string;
  readonly unitCode: string | null;
}

const SUM_FIELDS = [
  "listedQuantitySum",
  "reservedQuantitySum",
  "handedOverQuantitySum",
  "partnerCollectedQuantitySum",
  "deliveredQuantitySum",
  "recipientConfirmedQuantitySum",
  "verifiedCompletedQuantitySum",
] as const;

export class DashboardAggregateDailyRepository {
  private readonly tx: ImpactTx;

  constructor(tx: ImpactTx) {
    this.tx = tx;
  }

  /** Adds the deltas to the daily row of the key, creating it when absent. */
  async upsertRollupDelta(key: RollupKey, deltas: RollupDeltas): Promise<void> {
    const existing = await this.tx.dashboardAggregateDaily.findFirst({
      where: {
        organizationId: key.organizationId,
        timeBucket: key.timeBucket,
        unitCode: key.unitCode,
        fulfillmentMode: key.fulfillmentMode,
        localityLabel: key.localityLabel,
        categoryCode: key.categoryCode,
      },
    });
    if (existing === null) {
      await this.tx.dashboardAggregateDaily.create({
        data: {
          organizationId: key.organizationId,
          timeBucket: key.timeBucket,
          unitCode: key.unitCode,
          fulfillmentMode: key.fulfillmentMode,
          localityLabel: key.localityLabel,
          categoryCode: key.categoryCode,
          listedQuantitySum: deltas.listedQuantitySum ?? "0",
          reservedQuantitySum: deltas.reservedQuantitySum ?? "0",
          handedOverQuantitySum: deltas.handedOverQuantitySum ?? "0",
          partnerCollectedQuantitySum:
            deltas.partnerCollectedQuantitySum ?? "0",
          deliveredQuantitySum: deltas.deliveredQuantitySum ?? "0",
          recipientConfirmedQuantitySum:
            deltas.recipientConfirmedQuantitySum ?? "0",
          verifiedCompletedQuantitySum:
            deltas.verifiedCompletedQuantitySum ?? "0",
          completedDonationCount: deltas.completedDonationCount ?? 0,
        },
      });
      return;
    }
    await this.tx.dashboardAggregateDaily.update({
      where: { id: existing.id },
      data: {
        ...(deltas.listedQuantitySum !== undefined && {
          listedQuantitySum: { increment: deltas.listedQuantitySum },
        }),
        ...(deltas.reservedQuantitySum !== undefined && {
          reservedQuantitySum: { increment: deltas.reservedQuantitySum },
        }),
        ...(deltas.handedOverQuantitySum !== undefined && {
          handedOverQuantitySum: { increment: deltas.handedOverQuantitySum },
        }),
        ...(deltas.partnerCollectedQuantitySum !== undefined && {
          partnerCollectedQuantitySum: {
            increment: deltas.partnerCollectedQuantitySum,
          },
        }),
        ...(deltas.deliveredQuantitySum !== undefined && {
          deliveredQuantitySum: { increment: deltas.deliveredQuantitySum },
        }),
        ...(deltas.recipientConfirmedQuantitySum !== undefined && {
          recipientConfirmedQuantitySum: {
            increment: deltas.recipientConfirmedQuantitySum,
          },
        }),
        ...(deltas.verifiedCompletedQuantitySum !== undefined && {
          verifiedCompletedQuantitySum: {
            increment: deltas.verifiedCompletedQuantitySum,
          },
        }),
        ...(deltas.completedDonationCount !== undefined && {
          completedDonationCount: {
            increment: deltas.completedDonationCount,
          },
        }),
      },
    });
  }

  /**
   * Sums the caller's daily rows into the requested granularity at read time.
   * RoleScope is mandatory; a non-admin caller only ever reads rows of their
   * own organizations (FR-032).
   */
  async queryRollups(
    scope: RoleScope,
    filter: ReportFilter,
    granularity: TimeGranularity,
  ): Promise<RollupRow[]> {
    const conditions: Prisma.DashboardAggregateDailyWhereInput[] = [];
    if (scope.isPlatformAdmin) {
      // Platform-wide rows are stored once with a null organization, so an
      // unfiltered admin read never double-counts per-organization rows.
      if (filter.organizationId === undefined) {
        conditions.push({ organizationId: null });
      } else {
        conditions.push({ organizationId: filter.organizationId });
      }
    } else {
      if (scope.organizationIds.length === 0) return [];
      conditions.push({
        organizationId: { in: [...scope.organizationIds] },
      });
      if (filter.organizationId !== undefined) {
        conditions.push({ organizationId: filter.organizationId });
      }
    }
    if (filter.fulfillmentMode !== undefined) {
      conditions.push({ fulfillmentMode: filter.fulfillmentMode });
    }
    if (filter.categoryCode !== undefined) {
      conditions.push({ categoryCode: filter.categoryCode });
    }
    if (filter.geographyBucket !== undefined) {
      conditions.push(
        filter.geographyBucket === "UNKNOWN"
          ? { localityLabel: null }
          : { localityLabel: filter.geographyBucket },
      );
    }
    if (filter.timeRange !== undefined) {
      conditions.push({
        timeBucket: {
          gte: bucketByTime(filter.timeRange.fromUtc, "day", "Asia/Kolkata"),
          lte: bucketByTime(filter.timeRange.toUtc, "day", "Asia/Kolkata"),
        },
      });
    }
    const rows = await this.tx.dashboardAggregateDaily.findMany({
      where: conditions.length === 0 ? {} : { AND: conditions },
      orderBy: { timeBucket: "asc" },
    });
    const byBucket = new Map<
      string,
      Record<(typeof SUM_FIELDS)[number], Prisma.Decimal> & {
        completedDonationCount: number;
      }
    >();
    const keyOf = (bucket: string, unitCode: string | null): string =>
      `${bucket}\u0000${unitCode ?? ""}`;
    for (const row of rows) {
      // A day bucket names an IST calendar day; any instant of that local day
      // re-buckets identically at coarser granularities.
      const bucket =
        granularity === "day"
          ? row.timeBucket
          : bucketByTime(
              `${row.timeBucket}T00:00:00.000+05:30`,
              granularity,
              "Asia/Kolkata",
            );
      const mapKey = keyOf(bucket, row.unitCode);
      const current =
        byBucket.get(mapKey) ??
        ({
          listedQuantitySum: new Prisma.Decimal(0),
          reservedQuantitySum: new Prisma.Decimal(0),
          handedOverQuantitySum: new Prisma.Decimal(0),
          partnerCollectedQuantitySum: new Prisma.Decimal(0),
          deliveredQuantitySum: new Prisma.Decimal(0),
          recipientConfirmedQuantitySum: new Prisma.Decimal(0),
          verifiedCompletedQuantitySum: new Prisma.Decimal(0),
          completedDonationCount: 0,
        } as Record<(typeof SUM_FIELDS)[number], Prisma.Decimal> & {
          completedDonationCount: number;
        });
      for (const field of SUM_FIELDS) {
        current[field] = current[field].add(row[field]);
      }
      current.completedDonationCount += row.completedDonationCount;
      byBucket.set(mapKey, current);
    }
    return [...byBucket.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([mapKey, sums]) => {
        const [timeBucket = "", unit = ""] = mapKey.split("\u0000");
        return {
          timeBucket,
          unitCode: unit === "" ? null : unit,
          listedQuantitySum: sums.listedQuantitySum.toString(),
          reservedQuantitySum: sums.reservedQuantitySum.toString(),
          handedOverQuantitySum: sums.handedOverQuantitySum.toString(),
          partnerCollectedQuantitySum:
            sums.partnerCollectedQuantitySum.toString(),
          deliveredQuantitySum: sums.deliveredQuantitySum.toString(),
          recipientConfirmedQuantitySum:
            sums.recipientConfirmedQuantitySum.toString(),
          verifiedCompletedQuantitySum:
            sums.verifiedCompletedQuantitySum.toString(),
          completedDonationCount: sums.completedDonationCount,
        };
      });
  }
}
