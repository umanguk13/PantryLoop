// Synthetic-response tests only: every payload below is invented test data and no live backend
// integration is claimed.
import { createApplication } from "@angular/platform-browser";
import { runInInjectionContext } from "@angular/core";
import {
  API_CLIENT,
  ApiClient,
  normalizeHttpError,
  type PreparedRequest,
} from "@pantryloop/frontend/core/api";
import { AUTH_ADAPTER, SessionScope } from "@pantryloop/frontend/core/auth";
import { createFakeAuthAdapter } from "@pantryloop/frontend/core/auth/testing";
import type { RequestContext } from "@pantryloop/frontend/shared/models";
import { afterEach, expect, test } from "vitest";
import {
  ImpactApi,
  type ImpactAudience,
  type ImpactDashboard,
} from "./impact-api.ts";
import { ImpactStore, audienceForContext } from "./impact-store.ts";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const ORG_ID = "22222222-2222-4222-8222-222222222222";
const DONATION_ID = "33333333-3333-4333-8333-333333333333";
const SECOND_DONATION_ID = "44444444-4444-4444-8444-444444444444";
const ASSUMPTION_ID = "55555555-5555-4555-8555-555555555555";

const syntheticQuantityRow = {
  unitCode: "KG",
  listed: "10",
  reserved: "10",
  handedOver: "9.5",
  partnerCollected: "0",
  delivered: "0",
  recipientConfirmed: "9",
  verifiedCompleted: "9",
};
const syntheticQuantities = [syntheticQuantityRow];
const syntheticOutcomes = {
  PENDING: 0,
  COMPLETED: 1,
  UNRECONCILED: 0,
  ENDED_WITHOUT_COMPLETION: 0,
};
const syntheticEstimate = {
  value: "18",
  estimateType: "MEALS_EQUIVALENT",
  assumptionId: ASSUMPTION_ID,
  assumptionVersion: 2,
  isEstimate: true,
};
const dashboardFor = (audience: ImpactAudience): ImpactDashboard => ({
  audience,
  quantities: syntheticQuantities,
  completedDonationCount: 1,
  outcomes: syntheticOutcomes,
  estimates: [syntheticEstimate],
});
const syntheticCompleted = {
  donationId: DONATION_ID,
  donorOrganizationId: ORG_ID,
  ngoOrganizationId: null,
  fulfillmentMode: "NGO_SELF_PICKUP" as const,
  verifiedCompletedQuantity: { amount: "9", unitCode: "KG" },
  completedAt: "2026-11-30T10:00:00Z",
};

const membership = (
  organizationType: "DONOR" | "NGO" | "DELIVERY_PARTNER",
  role: "DONOR_ADMIN" | "NGO_ADMIN" | "DELIVERY_OPERATOR",
) => ({
  organizationId: ORG_ID,
  organizationType,
  role,
  organizationStatus: "VERIFIED" as const,
});

const CONTEXTS = {
  donor: {
    userId: USER_ID,
    memberships: [membership("DONOR", "DONOR_ADMIN")],
    activeOrganizationId: ORG_ID,
  },
  ngo: {
    userId: USER_ID,
    memberships: [membership("NGO", "NGO_ADMIN")],
    activeOrganizationId: ORG_ID,
  },
  delivery: {
    userId: USER_ID,
    memberships: [membership("DELIVERY_PARTNER", "DELIVERY_OPERATOR")],
    activeOrganizationId: ORG_ID,
  },
  platform: {
    userId: USER_ID,
    memberships: [],
    platformRoles: ["PLATFORM_ADMIN"],
  },
} satisfies Record<string, RequestContext>;

const cleanup: (() => void)[] = [];
afterEach(() => cleanup.splice(0).forEach((destroy) => destroy()));

interface HarnessOptions {
  readonly context?: RequestContext;
  readonly failSummaryWithPolicy?: boolean;
  readonly invalidSummaryBody?: boolean;
}

async function harness(options: HarnessOptions = {}) {
  const auth = createFakeAuthAdapter({
    restorable: options.context ?? CONTEXTS.ngo,
  });
  await auth.restoreSession();
  const requests: PreparedRequest[] = [];
  const client = new ApiClient({
    runtime: { apiBaseUrl: "https://synthetic.example.test" },
    platform: "web",
    context: {
      getActiveOrganizationId: () =>
        auth.currentContext?.activeOrganizationId ?? null,
      getLocale: () => "en",
    },
    tokens: auth,
    transport: async (request) => {
      requests.push(request);
      const url = new URL(request.url);
      if (request.path === "/impact/summary") {
        if (options.failSummaryWithPolicy) {
          throw normalizeHttpError({
            status: 503,
            body: {
              error: {
                code: "POLICY_NOT_CONFIGURED",
                message: "A required policy is not configured.",
                correlationId: "synthetic-correlation",
              },
            },
          });
        }
        if (options.invalidSummaryBody) {
          return {
            status: 200,
            body: { quantities: "not-an-array" },
            headers: {},
          };
        }
      }
      const body = request.path.startsWith("/dashboards/")
        ? dashboardFor(
            request.path === "/dashboards/donor"
              ? "DONOR"
              : request.path === "/dashboards/ngo"
                ? "NGO"
                : request.path === "/dashboards/delivery"
                  ? "DELIVERY"
                  : "PLATFORM",
          )
        : request.path === "/impact/summary"
          ? {
              quantities: syntheticQuantities,
              completedDonationCount: 1,
              outcomes: syntheticOutcomes,
              estimates: [],
            }
          : request.path === "/impact/time-series"
            ? {
                granularity: url.searchParams.get("granularity") ?? "day",
                buckets: [
                  {
                    timeBucket: "2026-11-30",
                    ...syntheticQuantities[0],
                    completedDonationCount: 1,
                  },
                ],
              }
            : request.path === "/impact/geography"
              ? {
                  buckets: [
                    {
                      geographyBucket: "UNKNOWN",
                      ...syntheticQuantities[0],
                      completedDonationCount: 1,
                    },
                  ],
                }
              : request.path === "/impact/completed-donations"
                ? url.searchParams.get("cursor") === null
                  ? { items: [syntheticCompleted], nextCursor: "cursor-2" }
                  : {
                      items: [
                        {
                          ...syntheticCompleted,
                          donationId: SECOND_DONATION_ID,
                        },
                      ],
                      nextCursor: null,
                    }
                : request.path === "/impact/exceptions"
                  ? {
                      items: [
                        {
                          donationId: DONATION_ID,
                          donorOrganizationId: ORG_ID,
                          ngoOrganizationId: null,
                          completedAt: null,
                        },
                      ],
                      nextCursor: null,
                    }
                  : {
                      items: [
                        {
                          id: "audit-1",
                          occurredAt: "2026-11-30T10:00:00Z",
                          actor: "synthetic-actor",
                          action: "IMPACT_REPORT_VIEWED",
                          resource: "impact/summary",
                          outcome: "SUCCESS",
                          correlationId: null,
                        },
                      ],
                      nextCursor: null,
                    };
      return {
        status: 200,
        body,
        headers: {},
        correlationId: "synthetic-correlation",
      };
    },
  });
  const app = await createApplication({
    providers: [
      { provide: AUTH_ADAPTER, useValue: auth },
      { provide: API_CLIENT, useValue: client },
    ],
  });
  cleanup.push(() => app.destroy());
  const api = runInInjectionContext(app.injector, () => new ImpactApi());
  const store = runInInjectionContext(app.injector, () => new ImpactStore());
  return { app, api, store, requests, auth };
}

test("audienceForContext picks exactly one audience per context shape", () => {
  expect(audienceForContext(null)).toBeNull();
  expect(audienceForContext(CONTEXTS.donor)).toBe("DONOR");
  expect(audienceForContext(CONTEXTS.ngo)).toBe("NGO");
  expect(audienceForContext(CONTEXTS.delivery)).toBe("DELIVERY");
  expect(audienceForContext(CONTEXTS.platform)).toBe("PLATFORM");
  expect(
    audienceForContext({ userId: USER_ID, memberships: [] }),
  ).toBeNull();
});

test.each([
  ["donor", "/dashboards/donor"],
  ["ngo", "/dashboards/ngo"],
  ["delivery", "/dashboards/delivery"],
] as const)(
  "loadAll for a %s context calls its dashboard only and no platform-only report",
  async (contextName, dashboardPath) => {
    const { store, requests } = await harness({
      context: CONTEXTS[contextName],
    });
    await store.loadAll();
    const paths = requests.map(({ path }) => path);
    expect(paths.filter((path) => path.startsWith("/dashboards/"))).toEqual([
      dashboardPath,
    ]);
    expect(paths).toContain("/impact/summary");
    expect(paths).toContain("/impact/time-series");
    expect(paths).toContain("/impact/geography");
    expect(paths).toContain("/impact/completed-donations");
    expect(paths).not.toContain("/impact/exceptions");
    expect(paths).not.toContain("/impact/audit-events");
    expect(store.dashboard()?.audience).toBe(
      contextName.toUpperCase() as ImpactAudience,
    );
  },
);

test("loadAll for a platform administrator calls the platform dashboard plus exceptions and audit events", async () => {
  const { store, requests } = await harness({ context: CONTEXTS.platform });
  await store.loadAll();
  const paths = requests.map(({ path }) => path);
  expect(paths.filter((path) => path.startsWith("/dashboards/"))).toEqual([
    "/dashboards/platform",
  ]);
  expect(paths).toContain("/impact/exceptions");
  expect(paths).toContain("/impact/audit-events");
  expect(store.isPlatformAdmin()).toBe(true);
  expect(store.exceptions()).toHaveLength(1);
  expect(store.auditEvents()[0]?.correlationId).toBeNull();
});

test("filters become documented query parameters and quantity strings are kept verbatim", async () => {
  const { store, requests } = await harness();
  await store.applyFilters("2026-11-01", "2026-11-30", "NGO_SELF_PICKUP");
  const summaryRequest = requests.find(
    ({ path }) => path === "/impact/summary",
  );
  if (summaryRequest === undefined) throw new Error("No summary request.");
  const params = new URL(summaryRequest.url).searchParams;
  expect(params.get("fromUtc")).toBe("2026-11-01T00:00:00.000Z");
  expect(params.get("toUtc")).toBe("2026-11-30T23:59:59.999Z");
  expect(params.get("fulfillmentMode")).toBe("NGO_SELF_PICKUP");
  // Decimal amounts stay strings end to end; nothing is summed or converted.
  expect(store.dashboard()?.quantities[0]?.handedOver).toBe("9.5");
  expect(store.dashboard()?.quantities[0]?.verifiedCompleted).toBe("9");
  expect(store.dashboard()?.estimates[0]?.isEstimate).toBe(true);
});

test("the time-series granularity selector reloads only the time series", async () => {
  const { store, requests } = await harness();
  await store.loadAll();
  requests.length = 0;
  await store.setGranularity("week");
  expect(requests.map(({ path }) => path)).toEqual(["/impact/time-series"]);
  const timeSeriesRequest = requests[0];
  if (timeSeriesRequest === undefined)
    throw new Error("No time-series request.");
  const params = new URL(timeSeriesRequest.url).searchParams;
  expect(params.get("granularity")).toBe("week");
  expect(store.timeSeries()?.granularity).toBe("week");
});

test("completed donations paginate with limit and cursor and append the next page", async () => {
  const { store, requests } = await harness();
  await store.loadCompleted();
  expect(store.completedCursor()).toBe("cursor-2");
  await store.loadCompleted(store.completedCursor());
  expect(store.completed().map(({ donationId }) => donationId)).toEqual([
    DONATION_ID,
    SECOND_DONATION_ID,
  ]);
  expect(store.completedCursor()).toBeNull();
  const [first, second] = requests.map((request) => new URL(request.url));
  expect(first?.searchParams.get("limit")).toBe("20");
  expect(first?.searchParams.get("cursor")).toBeNull();
  expect(second?.searchParams.get("cursor")).toBe("cursor-2");
});

test("a policy-not-configured failure stays an error with its code and correlation id", async () => {
  const { store } = await harness({ failSummaryWithPolicy: true });
  await store.loadSummary();
  expect(store.summary()).toBeNull();
  expect(store.summaryError()?.code).toBe("POLICY_NOT_CONFIGURED");
  expect(store.summaryError()?.status).toBe(503);
  expect(store.summaryLoading()).toBe(false);
});

test("a response outside the documented contract becomes a contract error, not rendered data", async () => {
  const { api } = await harness({ invalidSummaryBody: true });
  const controller = new AbortController();
  await expect(api.summary({}, controller.signal)).rejects.toMatchObject({
    kind: "contract",
  });
});

test("clearing session-scoped state resets every impact panel and filter", async () => {
  const { app, store } = await harness();
  await store.loadAll();
  await store.applyFilters("2026-11-01", "2026-11-30", "DELIVERY_PARTNER");
  expect(store.dashboard()).not.toBeNull();
  await app.injector.get(SessionScope).clearAll("organizationChanged");
  expect(store.dashboard()).toBeNull();
  expect(store.summary()).toBeNull();
  expect(store.timeSeries()).toBeNull();
  expect(store.geography()).toBeNull();
  expect(store.completed()).toEqual([]);
  expect(store.exceptions()).toEqual([]);
  expect(store.auditEvents()).toEqual([]);
  expect(store.fromDate()).toBeNull();
  expect(store.toDate()).toBeNull();
  expect(store.fulfillmentMode()).toBeNull();
  expect(store.granularity()).toBe("day");
});
