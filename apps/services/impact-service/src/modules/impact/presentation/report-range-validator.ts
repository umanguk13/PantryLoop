// Report filter parsing and range validation (task 8.1, FR-034, FR-035, FS-008,
// FS-010, AC-009). A supplied range is validated before any query runs; the
// user-requested dates are never silently changed. The maximum range is an OD-06
// policy value with no default: while it is unset, a supplied range fails closed
// with POLICY_NOT_CONFIGURED rather than running unvalidated.
import { z } from "zod";
import type { ReportFilter } from "../domain/report-filter.ts";
import type { ImpactPolicyConfig } from "../infrastructure/policy/policy-config.ts";
import { policyNotConfigured, validationFailed } from "./errors.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

const querySchema = z.object({
  fromUtc: z.iso.datetime({ offset: true }).optional(),
  toUtc: z.iso.datetime({ offset: true }).optional(),
  organizationId: z.string().min(1).max(128).optional(),
  geographyBucket: z.string().min(1).max(200).optional(),
  fulfillmentMode: z.enum(["NGO_SELF_PICKUP", "DELIVERY_PARTNER"]).optional(),
  categoryCode: z.string().min(1).max(100).optional(),
});

/**
 * Parses the shared filter query parameters and enforces the configured maximum
 * report range. Omitted filters stay unrestricted (FR-034); a reversed or over-long
 * range is VALIDATION_FAILED with no partial result (FR-035).
 */
export function parseReportFilter(
  query: unknown,
  policy: ImpactPolicyConfig,
): ReportFilter {
  const parsed = querySchema.safeParse(query);
  if (!parsed.success) throw validationFailed();
  const { fromUtc, toUtc } = parsed.data;
  if ((fromUtc === undefined) !== (toUtc === undefined)) {
    throw validationFailed();
  }
  const filter: ReportFilter = {
    ...(parsed.data.organizationId !== undefined && {
      organizationId: parsed.data.organizationId,
    }),
    ...(parsed.data.geographyBucket !== undefined && {
      geographyBucket: parsed.data.geographyBucket,
    }),
    ...(parsed.data.fulfillmentMode !== undefined && {
      fulfillmentMode: parsed.data.fulfillmentMode,
    }),
    ...(parsed.data.categoryCode !== undefined && {
      categoryCode: parsed.data.categoryCode,
    }),
  };
  if (fromUtc === undefined || toUtc === undefined) return filter;
  const from = Date.parse(fromUtc);
  const to = Date.parse(toUtc);
  if (Number.isNaN(from) || Number.isNaN(to) || from > to) {
    throw validationFailed();
  }
  // Fail closed: a range cannot be accepted while its limit is unconfigured.
  if (policy.maxReportRangeDays === undefined) throw policyNotConfigured();
  if (to - from > policy.maxReportRangeDays * DAY_MS) {
    throw validationFailed();
  }
  return { ...filter, timeRange: { fromUtc, toUtc } };
}
