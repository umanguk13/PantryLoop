// Task 11.1: impact summary across the caller's whole Role_Scope (FR-025, FR-032).
import { buildSummary } from "./summary-core.ts";
import type { SummaryDeps, SummaryView } from "./summary-core.ts";
import type { ReportFilter } from "../../domain/report-filter.ts";
import type { RoleScope } from "../../domain/role-scope.ts";

export function impactSummary(
  deps: SummaryDeps,
  scope: RoleScope,
  filter: ReportFilter,
): Promise<SummaryView> {
  return buildSummary(deps, scope, filter, "PLATFORM");
}
