// Task 11.1: geography report over Public_Location-derived buckets only (FR-031).
// Rows without published public location stay "UNKNOWN"; nothing is inferred.
import { countOutcomes, foldStatesByUnit } from "../../domain/aggregate.ts";
import { bucketByGeography } from "../../domain/geographic-bucket.ts";
import type { DonationFunnelState } from "../../domain/funnel-state.ts";
import type { ReportFilter } from "../../domain/report-filter.ts";
import type { RoleScope } from "../../domain/role-scope.ts";
import type { PrismaClient } from "../../infrastructure/prisma/generated/client.ts";
import { DonationImpactStateRepository } from "../../infrastructure/prisma/donation-impact-state.repository.ts";

export interface GeographyView {
  readonly buckets: readonly {
    readonly geographyBucket: string;
    readonly unitCode: string;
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

export async function impactGeography(
  deps: { readonly client: PrismaClient },
  scope: RoleScope,
  filter: ReportFilter,
): Promise<GeographyView> {
  const states = await deps.client.$transaction((tx) =>
    new DonationImpactStateRepository(tx).listForScope(scope, filter, "ANY"),
  );
  const byBucket = new Map<string, DonationFunnelState[]>();
  for (const state of states) {
    const bucket = bucketByGeography(state);
    const group = byBucket.get(bucket) ?? [];
    group.push(state);
    byBucket.set(bucket, group);
  }
  const buckets: GeographyView["buckets"][number][] = [];
  for (const [geographyBucket, group] of [...byBucket.entries()].sort(
    ([a], [b]) => a.localeCompare(b),
  )) {
    const completed = countOutcomes(group).COMPLETED;
    for (const totals of foldStatesByUnit(group)) {
      buckets.push({
        geographyBucket,
        unitCode: totals.unitCode,
        listed: totals.listed,
        reserved: totals.reserved,
        handedOver: totals.handedOver,
        partnerCollected: totals.partnerCollected,
        delivered: totals.delivered,
        recipientConfirmed: totals.recipientConfirmed,
        verifiedCompleted: totals.verifiedCompleted,
        completedDonationCount: completed,
      });
    }
  }
  return { buckets };
}
