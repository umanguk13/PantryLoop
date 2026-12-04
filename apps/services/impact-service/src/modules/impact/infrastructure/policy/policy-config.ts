// PL-010 policy port (task 1.1). Report-range limits are OD-06 policy values with no
// default anywhere in code: an absent field is a real, representable state that the
// dependent route answers with POLICY_NOT_CONFIGURED (FS-010). Pagination bounds are
// engineering values and may carry defaults (A-06).
export interface ImpactPolicyConfig {
  readonly maxReportRangeDays?: number;
  readonly defaultReportRangeDays?: number;
  readonly listDefaultLimit: number;
  readonly listMaxLimit: number;
}

export interface ImpactPolicySource {
  readonly IMPACT_MAX_REPORT_RANGE_DAYS?: number | undefined;
  readonly IMPACT_DEFAULT_REPORT_RANGE_DAYS?: number | undefined;
  readonly IMPACT_LIST_DEFAULT_LIMIT: number;
  readonly IMPACT_LIST_MAX_LIMIT: number;
}

export const IMPACT_POLICY_ENV_VARS = [
  "IMPACT_MAX_REPORT_RANGE_DAYS",
  "IMPACT_DEFAULT_REPORT_RANGE_DAYS",
] as const;

export const toImpactPolicyConfig = (
  source: ImpactPolicySource,
): ImpactPolicyConfig => ({
  ...(source.IMPACT_MAX_REPORT_RANGE_DAYS !== undefined && {
    maxReportRangeDays: source.IMPACT_MAX_REPORT_RANGE_DAYS,
  }),
  ...(source.IMPACT_DEFAULT_REPORT_RANGE_DAYS !== undefined && {
    defaultReportRangeDays: source.IMPACT_DEFAULT_REPORT_RANGE_DAYS,
  }),
  listDefaultLimit: source.IMPACT_LIST_DEFAULT_LIMIT,
  listMaxLimit: source.IMPACT_LIST_MAX_LIMIT,
});
