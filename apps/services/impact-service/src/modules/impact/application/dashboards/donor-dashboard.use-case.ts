// Task 10.1: donor dashboard (FR-020). Shared composition in reports/summary-core.ts.
import { buildSummary } from "../reports/summary-core.ts";
import type { SummaryDeps, SummaryView } from "../reports/summary-core.ts";
import type { ReportFilter } from "../../domain/report-filter.ts";
import type { RoleScope } from "../../domain/role-scope.ts";

export function donorDashboard(
  deps: SummaryDeps,
  scope: RoleScope,
  filter: ReportFilter,
): Promise<SummaryView> {
  return buildSummary(deps, scope, filter, "DONOR");
}
