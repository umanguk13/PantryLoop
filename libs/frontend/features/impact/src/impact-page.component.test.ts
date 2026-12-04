// Component tests with clearly synthetic store data only; no live integration is claimed.
import { Pipe, signal } from "@angular/core";
import { getTestBed, TestBed } from "@angular/core/testing";
import {
  BrowserTestingModule,
  platformBrowserTesting,
} from "@angular/platform-browser/testing";
import { TranslocoPipe } from "@jsverse/transloco";
import type { ApiError } from "@pantryloop/frontend/shared/models";
import { expectNoAxeViolations } from "@pantryloop/frontend/shared/testing";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import type {
  CompletedDonation,
  FulfillmentMode,
  Granularity,
  ImpactAudience,
  ImpactAuditEvent,
  ImpactDashboard,
  ImpactException,
  ImpactGeography,
  ImpactSummary,
  ImpactTimeSeries,
} from "./impact-api.ts";
import { ImpactDashboardPage } from "./impact-dashboard-page.ts";
import { ImpactErrorNotice } from "./impact-error-notice.ts";
import { ImpactStore } from "./impact-store.ts";
import { ImpactSummaryPanel } from "./impact-summary-panel.ts";

const syntheticSummary: ImpactSummary = {
  quantities: [
    {
      unitCode: "KG",
      listed: "10",
      reserved: "10",
      handedOver: "9.5",
      partnerCollected: "0",
      delivered: "0",
      recipientConfirmed: "9",
      verifiedCompleted: "9",
    },
  ],
  completedDonationCount: 1,
  outcomes: {
    PENDING: 0,
    COMPLETED: 1,
    UNRECONCILED: 0,
    ENDED_WITHOUT_COMPLETION: 0,
  },
  estimates: [
    {
      value: "18",
      estimateType: "MEALS_EQUIVALENT",
      assumptionId: "55555555-5555-4555-8555-555555555555",
      assumptionVersion: 2,
      isEstimate: true,
    },
  ],
};
const syntheticDashboard: ImpactDashboard = {
  ...syntheticSummary,
  audience: "NGO",
};
const syntheticError: ApiError = {
  kind: "upstreamUnavailable",
  code: "POLICY_NOT_CONFIGURED",
  status: 503,
  correlationId: "synthetic-correlation",
  retryable: true,
  i18nKey: "ui.state.error.title",
};

const labels: Readonly<Record<string, string>> = {
  "impact.title": "Impact",
  "impact.estimates.badge": "Estimate (assumptions v{version})",
  "impact.estimates.none": "No approved estimation factors configured",
  "impact.geography.unknown": "Location not published",
  "impact.policyNotConfigured":
    "A required policy is not configured by the Product Owner",
  "impact.noAudience": "No impact context",
  "impact.retry": "Retry",
  "ui.state.loading.label": "Loading",
  "ui.state.error.title": "Something went wrong",
  "ui.state.error.supportReference": "Support reference",
};

@Pipe({ name: "transloco", standalone: true })
class SyntheticTranslocoPipe {
  transform(key: string, params?: { version?: number }): string {
    return (labels[key] ?? key).replace("{version}", `${params?.version ?? ""}`);
  }
}

beforeAll(() =>
  getTestBed().initTestEnvironment(
    BrowserTestingModule,
    platformBrowserTesting(),
  ),
);
afterEach(() => TestBed.resetTestingModule());

function createStore() {
  return {
    audience: signal<ImpactAudience | null>("NGO"),
    isPlatformAdmin: signal(false),
    fromDate: signal<string | null>(null),
    toDate: signal<string | null>(null),
    fulfillmentMode: signal<FulfillmentMode | null>(null),
    granularity: signal<Granularity>("day"),
    dashboard: signal<ImpactDashboard | null>(null),
    dashboardLoading: signal(true),
    dashboardError: signal<ApiError | null>(null),
    summary: signal<ImpactSummary | null>(null),
    summaryLoading: signal(false),
    summaryError: signal<ApiError | null>(null),
    timeSeries: signal<ImpactTimeSeries | null>(null),
    timeSeriesLoading: signal(false),
    timeSeriesError: signal<ApiError | null>(null),
    geography: signal<ImpactGeography | null>(null),
    geographyLoading: signal(false),
    geographyError: signal<ApiError | null>(null),
    completed: signal<readonly CompletedDonation[]>([]),
    completedLoaded: signal(false),
    completedCursor: signal<string | null>(null),
    completedLoading: signal(false),
    completedError: signal<ApiError | null>(null),
    exceptions: signal<readonly ImpactException[]>([]),
    exceptionsLoaded: signal(false),
    exceptionsCursor: signal<string | null>(null),
    exceptionsLoading: signal(false),
    exceptionsError: signal<ApiError | null>(null),
    auditEvents: signal<readonly ImpactAuditEvent[]>([]),
    auditEventsLoaded: signal(false),
    auditEventsCursor: signal<string | null>(null),
    auditEventsLoading: signal(false),
    auditEventsError: signal<ApiError | null>(null),
    loadAll: vi.fn().mockResolvedValue(undefined),
    loadDashboard: vi.fn().mockResolvedValue(undefined),
    loadSummary: vi.fn().mockResolvedValue(undefined),
    loadTimeSeries: vi.fn().mockResolvedValue(undefined),
    loadGeography: vi.fn().mockResolvedValue(undefined),
    loadCompleted: vi.fn().mockResolvedValue(undefined),
    loadExceptions: vi.fn().mockResolvedValue(undefined),
    loadAuditEvents: vi.fn().mockResolvedValue(undefined),
    applyFilters: vi.fn().mockResolvedValue(undefined),
    setGranularity: vi.fn().mockResolvedValue(undefined),
  };
}
type FakeStore = ReturnType<typeof createStore>;

function setup(store: FakeStore) {
  for (const component of [
    ImpactDashboardPage,
    ImpactSummaryPanel,
    ImpactErrorNotice,
  ]) {
    TestBed.overrideComponent(component, {
      remove: { imports: [TranslocoPipe] },
      add: { imports: [SyntheticTranslocoPipe] },
    });
  }
  TestBed.configureTestingModule({
    providers: [
      { provide: ImpactStore, useValue: store as unknown as ImpactStore },
    ],
  });
  const fixture = TestBed.createComponent(ImpactDashboardPage);
  fixture.detectChanges();
  return fixture;
}

test(
  "renders loading, then the dashboard with labelled estimates, and passes axe checks",
  // Axe scans the full dashboard DOM, which can exceed the default test timeout.
  { timeout: 30_000 },
  async () => {
  const store = createStore();
  const fixture = setup(store);
  const host = fixture.nativeElement as HTMLElement;

  expect(store.loadAll).toHaveBeenCalledOnce();
  const dashboardPanel = host.querySelector(
    '[data-testid="impact-dashboard-panel"]',
  );
  expect(dashboardPanel?.querySelector('[role="status"]')?.textContent).toContain(
    "Loading",
  );

  store.dashboardLoading.set(false);
  store.dashboard.set(syntheticDashboard);
  fixture.detectChanges();
  expect(dashboardPanel?.textContent).toContain("Estimate (assumptions v2)");
  expect(dashboardPanel?.textContent).toContain("18");
  expect(dashboardPanel?.textContent).toContain("9.5");

  // The summary report without estimates shows the no-factors note instead of invented numbers.
  store.summary.set({ ...syntheticSummary, estimates: [] });
  fixture.detectChanges();
  const summaryPanel = host.querySelector(
    '[data-testid="impact-summary-panel"]',
  );
  expect(summaryPanel?.textContent).toContain(
    "No approved estimation factors configured",
  );

  const main = document.createElement("main");
  const rendered = host.cloneNode(true);
  main.append(rendered);
  document.body.append(main);
  try {
    await expectNoAxeViolations(main);
  } finally {
    main.remove();
  }
});

test("shows the policy-not-configured error state and retries the failed panel only", async () => {
  const store = createStore();
  const fixture = setup(store);
  store.dashboardLoading.set(false);
  store.dashboardError.set(syntheticError);
  fixture.detectChanges();

  const host = fixture.nativeElement as HTMLElement;
  const alert = host.querySelector('[role="alert"]');
  expect(alert?.textContent).toContain(
    "A required policy is not configured by the Product Owner",
  );
  expect(alert?.textContent).toContain("POLICY_NOT_CONFIGURED");
  expect(alert?.textContent).toContain("synthetic-correlation");
  const retry = Array.from(alert?.querySelectorAll("button") ?? []).find(
    (button) => button.textContent?.trim() === "Retry",
  );
  if (retry === undefined) throw new Error("Missing retry button.");
  retry.click();
  expect(store.loadDashboard).toHaveBeenCalledOnce();
  expect(store.loadSummary).not.toHaveBeenCalled();
});

test("labels the UNKNOWN geography bucket as a location-not-published row", () => {
  const store = createStore();
  const fixture = setup(store);
  store.geography.set({
    buckets: [
      {
        geographyBucket: "UNKNOWN",
        unitCode: "KG",
        listed: "10",
        reserved: "10",
        handedOver: "9.5",
        partnerCollected: "0",
        delivered: "0",
        recipientConfirmed: "9",
        verifiedCompleted: "9",
        completedDonationCount: 1,
      },
    ],
  });
  fixture.detectChanges();
  const panel = (fixture.nativeElement as HTMLElement).querySelector(
    '[data-testid="impact-geography-panel"]',
  );
  const rowHeader = panel?.querySelector("tbody th");
  expect(rowHeader?.textContent).toContain("Location not published");
  expect(rowHeader?.textContent).not.toContain("UNKNOWN");
});

test("platform-only panels render for platform administrators and paginate by cursor", () => {
  const store = createStore();
  const fixture = setup(store);
  const host = fixture.nativeElement as HTMLElement;
  expect(host.querySelector('[data-testid="impact-exceptions-panel"]')).toBeNull();
  expect(host.querySelector('[data-testid="impact-audit-panel"]')).toBeNull();

  store.audience.set("PLATFORM");
  store.isPlatformAdmin.set(true);
  store.exceptionsLoaded.set(true);
  store.exceptionsCursor.set("cursor-2");
  fixture.detectChanges();
  const exceptionsPanel = host.querySelector(
    '[data-testid="impact-exceptions-panel"]',
  );
  expect(exceptionsPanel).not.toBeNull();
  expect(host.querySelector('[data-testid="impact-audit-panel"]')).not.toBeNull();
  const loadMore = Array.from(
    exceptionsPanel?.querySelectorAll("button") ?? [],
  ).find((button) => button.textContent?.trim() === "impact.loadMore");
  if (loadMore === undefined) throw new Error("Missing load-more button.");
  loadMore.click();
  expect(store.loadExceptions).toHaveBeenCalledWith("cursor-2");
});

test("applies date-range and mode filters and changes the time-series granularity", () => {
  const store = createStore();
  const fixture = setup(store);
  const host = fixture.nativeElement as HTMLElement;

  const fromInput = host.querySelector(
    'input[name="fromDate"]',
  ) as HTMLInputElement | null;
  const toInput = host.querySelector(
    'input[name="toDate"]',
  ) as HTMLInputElement | null;
  const modeSelect = host.querySelector(
    'select[name="fulfillmentMode"]',
  ) as HTMLSelectElement | null;
  const form = host.querySelector("form");
  if (!fromInput || !toInput || !modeSelect || !form)
    throw new Error("Missing filter controls.");
  fromInput.value = "2026-11-01";
  toInput.value = "2026-11-30";
  modeSelect.value = "DELIVERY_PARTNER";
  form.dispatchEvent(new Event("submit", { cancelable: true }));
  expect(store.applyFilters).toHaveBeenCalledWith(
    "2026-11-01",
    "2026-11-30",
    "DELIVERY_PARTNER",
  );

  const granularitySelect = host.querySelector(
    '[data-testid="impact-time-series-panel"] select',
  ) as HTMLSelectElement | null;
  if (!granularitySelect) throw new Error("Missing granularity select.");
  granularitySelect.value = "week";
  granularitySelect.dispatchEvent(new Event("change"));
  expect(store.setGranularity).toHaveBeenCalledWith("week");
});

test("shows the no-audience state without filters or panels when no context applies", () => {
  const store = createStore();
  store.audience.set(null);
  const fixture = setup(store);
  const host = fixture.nativeElement as HTMLElement;
  expect(host.querySelector('[data-testid="impact-no-audience"]')).not.toBeNull();
  expect(host.querySelector("form")).toBeNull();
  expect(host.querySelector('[data-testid="impact-dashboard-panel"]')).toBeNull();
});
