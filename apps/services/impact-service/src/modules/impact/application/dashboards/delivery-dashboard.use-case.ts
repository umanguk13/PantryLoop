// Task 10.1: delivery dashboard (FR-022). Shared composition in reports/summary-core.ts.
import { buildSummary } from "../reports/summary-core.ts";
import type { SummaryDeps, SummaryView } from "../reports/summary-core.ts";
import type { ReportFilter } from "../../domain/report-filter.ts";
import type { RoleScope } from "../../domain/role-scope.ts";

export function deliveryDashboard(
  deps: SummaryDeps,
  scope: RoleScope,
  filter: ReportFilter,
): Promise<SummaryView> {
  return buildSummary(deps, scope, filter, "DELIVERY");
}
