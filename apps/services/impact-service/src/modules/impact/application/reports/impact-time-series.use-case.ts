// Task 11.1: time-series report over the daily rollup, summed to the requested
// Asia/Kolkata-aligned granularity at read time (FR-030, AC-008).
import type { ReportFilter } from "../../domain/report-filter.ts";
import type { RoleScope } from "../../domain/role-scope.ts";
import type { TimeGranularity } from "../../domain/time-bucket.ts";
import type { PrismaClient } from "../../infrastructure/prisma/generated/client.ts";
import { DashboardAggregateDailyRepository } from "../../infrastructure/prisma/dashboard-aggregate-daily.repository.ts";
import type { RollupRow } from "../../infrastructure/prisma/dashboard-aggregate-daily.repository.ts";

export interface TimeSeriesView {
  readonly granularity: TimeGranularity;
  readonly buckets: readonly {
    readonly timeBucket: string;
    readonly unitCode: string | null;
    readonly listed: string;
    readonly reserved: string;
    readonly handedOver: string;
    readonly partnerCollected: string;
    readonly delivered: string;
    readonly recipientConfirmed: string;
    readonly verifiedCompleted: string;
    readonly completedDonationCount: number;
  }[];
}

const toBucket = (row: RollupRow) => ({
  timeBucket: row.timeBucket,
  unitCode: row.unitCode,
  listed: row.listedQuantitySum ?? "0",
  reserved: row.reservedQuantitySum ?? "0",
  handedOver: row.handedOverQuantitySum ?? "0",
  partnerCollected: row.partnerCollectedQuantitySum ?? "0",
  delivered: row.deliveredQuantitySum ?? "0",
  recipientConfirmed: row.recipientConfirmedQuantitySum ?? "0",
  verifiedCompleted: row.verifiedCompletedQuantitySum ?? "0",
  completedDonationCount: row.completedDonationCount ?? 0,
});

export async function impactTimeSeries(
  deps: { readonly client: PrismaClient },
  scope: RoleScope,
  filter: ReportFilter,
  granularity: TimeGranularity,
): Promise<TimeSeriesView> {
  const rows = await deps.client.$transaction((tx) =>
    new DashboardAggregateDailyRepository(tx).queryRollups(
      scope,
      filter,
      granularity,
    ),
  );
  return { granularity, buckets: rows.map(toBucket) };
}
