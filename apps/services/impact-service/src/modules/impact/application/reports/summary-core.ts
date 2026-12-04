// Shared summary composition used by every dashboard and the impact-summary report
// (FR-020 to FR-025): one fold path, so every audience computes identical figures.
// Estimates appear only for Admin_Role/Platform_Admin callers and only when a
// Product Owner-approved Estimation_Assumption row exists (FR-024, FR-040-042).
import { countOutcomes, foldStatesByUnit } from "../../domain/aggregate.ts";
import type { UnitTotals } from "../../domain/aggregate.ts";
import { computeEstimate } from "../../domain/estimate.ts";
import type { Estimate } from "../../domain/estimate.ts";
import type { CompletionOutcome } from "../../domain/funnel-state.ts";
import type { ReportFilter } from "../../domain/report-filter.ts";
import type { RoleScope } from "../../domain/role-scope.ts";
import type { PrismaClient } from "../../infrastructure/prisma/generated/client.ts";
import { DonationImpactStateRepository } from "../../infrastructure/prisma/donation-impact-state.repository.ts";
import { EstimationAssumptionRepository } from "../../infrastructure/prisma/estimation-assumption.repository.ts";

export type DashboardAudience = "DONOR" | "NGO" | "DELIVERY" | "PLATFORM";

export interface SummaryView {
  readonly quantities: readonly UnitTotals[];
  readonly completedDonationCount: number;
  readonly outcomes: Record<CompletionOutcome, number>;
  readonly estimates: readonly Estimate[];
}

export interface SummaryDeps {
  readonly client: PrismaClient;
}

export async function buildSummary(
  deps: SummaryDeps,
  scope: RoleScope,
  filter: ReportFilter,
  audience: DashboardAudience,
): Promise<SummaryView> {
  return deps.client.$transaction(async (tx) => {
    const states = await new DonationImpactStateRepository(tx).listForScope(
      scope,
      filter,
      audience === "PLATFORM" ? "ANY" : audience,
    );
    const quantities = foldStatesByUnit(states);
    const outcomes = countOutcomes(states);
    const estimates: Estimate[] = [];
    // FR-024: estimates for Admin_Role/Platform_Admin only. A factor applies to
    // one quantity; with mixed units no estimate is computed (never merged).
    if (scope.hasAdminRole || scope.isPlatformAdmin) {
      const verified = quantities.filter(
        (entry) => entry.verifiedCompleted !== "0",
      );
      if (verified.length === 1 && verified[0] !== undefined) {
        const assumptions = await new EstimationAssumptionRepository(
          tx,
        ).listEffective(new Date().toISOString());
        for (const assumption of assumptions) {
          const estimate = computeEstimate(
            {
              amount: verified[0].verifiedCompleted,
              unitCode: verified[0].unitCode,
            },
            assumption,
          );
          if (estimate !== undefined) estimates.push(estimate);
        }
      }
    }
    return {
      quantities,
      completedDonationCount: outcomes.COMPLETED,
      outcomes,
      estimates,
    };
  });
}
