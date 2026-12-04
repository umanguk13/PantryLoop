// Task 10.2: platform dashboard (FR-023, FR-024, FR-052, FR-060). Cross-organization
// totals, the unreconciled-completion count and labelled Estimate fields; every read
// writes a CROSS_ORG_REPORT_READ Audit_Event in the same transaction scope.
import type { ReportFilter } from "../../domain/report-filter.ts";
import type { RoleScope } from "../../domain/role-scope.ts";
import { writeAuditEvent } from "../../infrastructure/audit/audit-writer.ts";
import { buildSummary } from "../reports/summary-core.ts";
import type { SummaryDeps, SummaryView } from "../reports/summary-core.ts";

export interface PlatformDashboardView extends SummaryView {
  readonly unreconciledCompletionCount: number;
}

export async function platformDashboard(
  deps: SummaryDeps,
  scope: RoleScope,
  filter: ReportFilter,
  actor: string,
): Promise<PlatformDashboardView> {
  const summary = await buildSummary(deps, scope, filter, "PLATFORM");
  await deps.client.$transaction((tx) =>
    writeAuditEvent(tx, {
      actor,
      outcome: "SUCCESS",
      entry: {
        action: "CROSS_ORG_REPORT_READ",
        resource: "impact-report",
        metadata: { route: "/api/v1/dashboards/platform" },
      },
    }),
  );
  return {
    ...summary,
    unreconciledCompletionCount: summary.outcomes.UNRECONCILED,
  };
}
