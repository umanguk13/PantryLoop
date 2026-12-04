import { Injectable, inject } from "@angular/core";
import {
  API_CLIENT,
  normalizeNonEnvelopeFailure,
  type ApiResponse,
  type QueryValue,
} from "@pantryloop/frontend/core/api";
import { z } from "zod";

export const POLICY_NOT_CONFIGURED_CODE = "POLICY_NOT_CONFIGURED";

export const IMPACT_AUDIENCES = [
  "DONOR",
  "NGO",
  "DELIVERY",
  "PLATFORM",
] as const;
export type ImpactAudience = (typeof IMPACT_AUDIENCES)[number];

export const GRANULARITIES = ["day", "week", "month"] as const;
export type Granularity = (typeof GRANULARITIES)[number];

export const FULFILLMENT_MODES = [
  "NGO_SELF_PICKUP",
  "DELIVERY_PARTNER",
] as const;
export type FulfillmentMode = (typeof FULFILLMENT_MODES)[number];

export const OUTCOME_KEYS = [
  "PENDING",
  "COMPLETED",
  "UNRECONCILED",
  "ENDED_WITHOUT_COMPLETION",
] as const;
export type OutcomeKey = (typeof OUTCOME_KEYS)[number];

/**
 * Quantity amounts are decimal strings. They are displayed as-is, grouped by `unitCode`, and are
 * never summed or converted on the client (no float math across units).
 */
const decimalString = z.string().regex(/^-?\d+(\.\d+)?$/);

const quantityStagesSchema = z.object({
  unitCode: z.string().min(1),
  listed: decimalString,
  reserved: decimalString,
  handedOver: decimalString,
  partnerCollected: decimalString,
  delivered: decimalString,
  recipientConfirmed: decimalString,
  verifiedCompleted: decimalString,
});
export type QuantityStages = z.infer<typeof quantityStagesSchema>;

const outcomesSchema = z.object({
  PENDING: z.number().int().nonnegative(),
  COMPLETED: z.number().int().nonnegative(),
  UNRECONCILED: z.number().int().nonnegative(),
  ENDED_WITHOUT_COMPLETION: z.number().int().nonnegative(),
});
export type ImpactOutcomes = z.infer<typeof outcomesSchema>;

/** `isEstimate` always accompanies an estimate; the UI must label these as estimates. */
const estimateSchema = z.object({
  value: decimalString,
  estimateType: z.string().min(1),
  assumptionId: z.string().min(1),
  assumptionVersion: z.number().int(),
  isEstimate: z.boolean(),
});
export type ImpactEstimate = z.infer<typeof estimateSchema>;

const impactSummarySchema = z.object({
  quantities: z.array(quantityStagesSchema),
  completedDonationCount: z.number().int().nonnegative(),
  outcomes: outcomesSchema,
  estimates: z.array(estimateSchema),
});
export type ImpactSummary = z.infer<typeof impactSummarySchema>;

const dashboardSchema = impactSummarySchema.extend({
  audience: z.enum(IMPACT_AUDIENCES),
});
export type ImpactDashboard = z.infer<typeof dashboardSchema>;

const timeSeriesSchema = z.object({
  granularity: z.enum(GRANULARITIES),
  buckets: z.array(
    quantityStagesSchema.extend({
      timeBucket: z.string().min(1),
      completedDonationCount: z.number().int().nonnegative(),
    }),
  ),
});
export type ImpactTimeSeries = z.infer<typeof timeSeriesSchema>;
export type ImpactTimeSeriesBucket = ImpactTimeSeries["buckets"][number];

export const UNKNOWN_GEOGRAPHY_BUCKET = "UNKNOWN";

const geographySchema = z.object({
  buckets: z.array(
    quantityStagesSchema.extend({
      geographyBucket: z.string().min(1),
      completedDonationCount: z.number().int().nonnegative(),
    }),
  ),
});
export type ImpactGeography = z.infer<typeof geographySchema>;
export type ImpactGeographyBucket = ImpactGeography["buckets"][number];

const completedDonationSchema = z.object({
  donationId: z.uuid(),
  donorOrganizationId: z.uuid(),
  ngoOrganizationId: z.uuid().nullable(),
  fulfillmentMode: z.enum(FULFILLMENT_MODES).nullable(),
  verifiedCompletedQuantity: z.object({
    amount: decimalString,
    unitCode: z.string().min(1),
  }),
  completedAt: z.iso.datetime({ offset: true }),
});
export type CompletedDonation = z.infer<typeof completedDonationSchema>;

const completedDonationPageSchema = z.object({
  items: z.array(completedDonationSchema),
  nextCursor: z.string().nullable(),
});
export type CompletedDonationPage = z.infer<typeof completedDonationPageSchema>;

const exceptionItemSchema = z.object({
  donationId: z.uuid(),
  donorOrganizationId: z.uuid(),
  ngoOrganizationId: z.uuid().nullable(),
  completedAt: z.iso.datetime({ offset: true }).nullable(),
});
export type ImpactException = z.infer<typeof exceptionItemSchema>;

const exceptionPageSchema = z.object({
  items: z.array(exceptionItemSchema),
  nextCursor: z.string().nullable(),
});
export type ImpactExceptionPage = z.infer<typeof exceptionPageSchema>;

const auditEventSchema = z.object({
  id: z.string().min(1),
  occurredAt: z.iso.datetime({ offset: true }),
  actor: z.string(),
  action: z.string(),
  resource: z.string(),
  outcome: z.string(),
  correlationId: z.string().nullable(),
});
export type ImpactAuditEvent = z.infer<typeof auditEventSchema>;

const auditEventPageSchema = z.object({
  items: z.array(auditEventSchema),
  nextCursor: z.string().nullable(),
});
export type ImpactAuditEventPage = z.infer<typeof auditEventPageSchema>;

/** Optional query filters accepted by every impact endpoint. */
export interface ImpactFilters {
  readonly fromUtc?: string | null;
  readonly toUtc?: string | null;
  readonly organizationId?: string | null;
  readonly geographyBucket?: string | null;
  readonly fulfillmentMode?: FulfillmentMode | null;
  readonly categoryCode?: string | null;
}

const DASHBOARD_PATHS: Readonly<Record<ImpactAudience, string>> = {
  DONOR: "/dashboards/donor",
  NGO: "/dashboards/ngo",
  DELIVERY: "/dashboards/delivery",
  PLATFORM: "/dashboards/platform",
};

const PAGE_LIMIT = 20;

function filterQuery(
  filters: ImpactFilters,
): Readonly<Record<string, QueryValue>> {
  return {
    ...(filters.fromUtc ? { fromUtc: filters.fromUtc } : {}),
    ...(filters.toUtc ? { toUtc: filters.toUtc } : {}),
    ...(filters.organizationId
      ? { organizationId: filters.organizationId }
      : {}),
    ...(filters.geographyBucket
      ? { geographyBucket: filters.geographyBucket }
      : {}),
    ...(filters.fulfillmentMode
      ? { fulfillmentMode: filters.fulfillmentMode }
      : {}),
    ...(filters.categoryCode ? { categoryCode: filters.categoryCode } : {}),
  };
}

function decode<T>(response: ApiResponse, schema: z.ZodType<T>): T {
  const parsed = schema.safeParse(response.body);
  if (!parsed.success) {
    throw normalizeNonEnvelopeFailure({
      kind: "contract",
      status: response.status,
      correlationIdHeader: response.correlationId ?? null,
    });
  }
  return parsed.data;
}

// @no-session-data: stateless central-client adapter; session data lives in ImpactStore
@Injectable({ providedIn: "root" })
export class ImpactApi {
  private readonly client = inject(API_CLIENT);

  async dashboard(
    audience: ImpactAudience,
    filters: ImpactFilters,
    signal: AbortSignal,
  ): Promise<ImpactDashboard> {
    return decode(
      await this.client.get(DASHBOARD_PATHS[audience], {
        query: filterQuery(filters),
        signal,
      }),
      dashboardSchema,
    );
  }

  async summary(
    filters: ImpactFilters,
    signal: AbortSignal,
  ): Promise<ImpactSummary> {
    return decode(
      await this.client.get("/impact/summary", {
        query: filterQuery(filters),
        signal,
      }),
      impactSummarySchema,
    );
  }

  async timeSeries(
    granularity: Granularity,
    filters: ImpactFilters,
    signal: AbortSignal,
  ): Promise<ImpactTimeSeries> {
    return decode(
      await this.client.get("/impact/time-series", {
        query: { granularity, ...filterQuery(filters) },
        signal,
      }),
      timeSeriesSchema,
    );
  }

  async geography(
    filters: ImpactFilters,
    signal: AbortSignal,
  ): Promise<ImpactGeography> {
    return decode(
      await this.client.get("/impact/geography", {
        query: filterQuery(filters),
        signal,
      }),
      geographySchema,
    );
  }

  async completedDonations(
    filters: ImpactFilters,
    cursor: string | null,
    signal: AbortSignal,
  ): Promise<CompletedDonationPage> {
    return decode(
      await this.client.get("/impact/completed-donations", {
        query: {
          limit: PAGE_LIMIT,
          ...(cursor ? { cursor } : {}),
          ...filterQuery(filters),
        },
        signal,
      }),
      completedDonationPageSchema,
    );
  }

  async exceptions(
    filters: ImpactFilters,
    cursor: string | null,
    signal: AbortSignal,
  ): Promise<ImpactExceptionPage> {
    return decode(
      await this.client.get("/impact/exceptions", {
        query: {
          limit: PAGE_LIMIT,
          ...(cursor ? { cursor } : {}),
          ...filterQuery(filters),
        },
        signal,
      }),
      exceptionPageSchema,
    );
  }

  async auditEvents(
    filters: ImpactFilters,
    cursor: string | null,
    signal: AbortSignal,
  ): Promise<ImpactAuditEventPage> {
    return decode(
      await this.client.get("/impact/audit-events", {
        query: {
          limit: PAGE_LIMIT,
          ...(cursor ? { cursor } : {}),
          ...filterQuery(filters),
        },
        signal,
      }),
      auditEventPageSchema,
    );
  }
}
