// Report filter predicate (task 2.10, FR-025, FR-034). One shared predicate used by
// every dashboard and report path, so filter semantics never drift between audiences.
// An omitted filter field matches every row on that dimension. Pure, no I/O.
import type { FulfillmentModeCode } from "./funnel-state.ts";

export interface ReportFilter {
  readonly timeRange?: { readonly fromUtc: string; readonly toUtc: string };
  readonly organizationId?: string;
  readonly geographyBucket?: string;
  readonly fulfillmentMode?: FulfillmentModeCode;
  readonly categoryCode?: string;
}

export interface FilterableRow {
  readonly occurredAtUtc?: string | undefined;
  readonly organizationId?: string | undefined;
  readonly geographyBucket?: string | undefined;
  readonly fulfillmentMode?: FulfillmentModeCode | undefined;
  readonly categoryCode?: string | undefined;
}

export function matchesFilter<T extends FilterableRow>(
  row: T,
  filter: ReportFilter,
): boolean {
  if (filter.timeRange !== undefined) {
    if (row.occurredAtUtc === undefined) return false;
    const occurred = Date.parse(row.occurredAtUtc);
    if (
      Number.isNaN(occurred) ||
      occurred < Date.parse(filter.timeRange.fromUtc) ||
      occurred > Date.parse(filter.timeRange.toUtc)
    ) {
      return false;
    }
  }
  if (
    filter.organizationId !== undefined &&
    row.organizationId !== filter.organizationId
  ) {
    return false;
  }
  if (
    filter.geographyBucket !== undefined &&
    (row.geographyBucket ?? "UNKNOWN") !== filter.geographyBucket
  ) {
    return false;
  }
  if (
    filter.fulfillmentMode !== undefined &&
    row.fulfillmentMode !== filter.fulfillmentMode
  ) {
    return false;
  }
  if (
    filter.categoryCode !== undefined &&
    row.categoryCode !== filter.categoryCode
  ) {
    return false;
  }
  return true;
}
