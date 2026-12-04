import {
  DestroyRef,
  Injectable,
  computed,
  effect,
  inject,
  signal,
  type WritableSignal,
} from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { normalizeNonEnvelopeFailure } from "@pantryloop/frontend/core/api";
import {
  AUTH_ADAPTER,
  registerSessionScoped,
} from "@pantryloop/frontend/core/auth";
import {
  isApiError,
  type ApiError,
  type RequestContext,
} from "@pantryloop/frontend/shared/models";
import {
  type CompletedDonation,
  type FulfillmentMode,
  type Granularity,
  type ImpactAudience,
  type ImpactAuditEvent,
  type ImpactDashboard,
  type ImpactException,
  type ImpactFilters,
  type ImpactGeography,
  type ImpactSummary,
  type ImpactTimeSeries,
  ImpactApi,
} from "./impact-api.ts";

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Picks the single dashboard audience for the signed-in context. A platform administrator always
 * sees the platform dashboard; otherwise the active organization's type decides.
 */
export function audienceForContext(
  context: RequestContext | null,
): ImpactAudience | null {
  if (context === null) return null;
  if (context.platformRoles?.includes("PLATFORM_ADMIN") === true) {
    return "PLATFORM";
  }
  const active = context.memberships.find(
    (membership) => membership.organizationId === context.activeOrganizationId,
  );
  if (active === undefined) return null;
  if (active.organizationType === "DONOR") return "DONOR";
  if (active.organizationType === "NGO") return "NGO";
  return "DELIVERY";
}

interface PanelSequence {
  value: number;
}

// @holds-session-data: clears organization-scoped impact report state and aborts requests on session changes
@Injectable({ providedIn: "root" })
export class ImpactStore {
  private readonly api = inject(ImpactApi);
  private readonly context = toSignal(inject(AUTH_ADAPTER).context, {
    initialValue: null,
  });

  readonly audience = computed(() => audienceForContext(this.context()));
  readonly isPlatformAdmin = computed(() => this.audience() === "PLATFORM");

  readonly fromDate = signal<string | null>(null);
  readonly toDate = signal<string | null>(null);
  readonly fulfillmentMode = signal<FulfillmentMode | null>(null);
  readonly granularity = signal<Granularity>("day");

  readonly dashboard = signal<ImpactDashboard | null>(null);
  readonly dashboardLoading = signal(false);
  readonly dashboardError = signal<ApiError | null>(null);

  readonly summary = signal<ImpactSummary | null>(null);
  readonly summaryLoading = signal(false);
  readonly summaryError = signal<ApiError | null>(null);

  readonly timeSeries = signal<ImpactTimeSeries | null>(null);
  readonly timeSeriesLoading = signal(false);
  readonly timeSeriesError = signal<ApiError | null>(null);

  readonly geography = signal<ImpactGeography | null>(null);
  readonly geographyLoading = signal(false);
  readonly geographyError = signal<ApiError | null>(null);

  readonly completed = signal<readonly CompletedDonation[]>([]);
  readonly completedLoaded = signal(false);
  readonly completedCursor = signal<string | null>(null);
  readonly completedLoading = signal(false);
  readonly completedError = signal<ApiError | null>(null);

  readonly exceptions = signal<readonly ImpactException[]>([]);
  readonly exceptionsLoaded = signal(false);
  readonly exceptionsCursor = signal<string | null>(null);
  readonly exceptionsLoading = signal(false);
  readonly exceptionsError = signal<ApiError | null>(null);

  readonly auditEvents = signal<readonly ImpactAuditEvent[]>([]);
  readonly auditEventsLoaded = signal(false);
  readonly auditEventsCursor = signal<string | null>(null);
  readonly auditEventsLoading = signal(false);
  readonly auditEventsError = signal<ApiError | null>(null);

  private controller = new AbortController();
  private epoch = 0;
  private active = false;
  private contextKey: string | null | undefined;
  private readonly sequences = {
    dashboard: { value: 0 },
    summary: { value: 0 },
    timeSeries: { value: 0 },
    geography: { value: 0 },
    completed: { value: 0 },
    exceptions: { value: 0 },
    auditEvents: { value: 0 },
  } satisfies Record<string, PanelSequence>;

  constructor() {
    registerSessionScoped("impact.workspace", () => this.clear());
    inject(DestroyRef).onDestroy(() => this.clear());
    effect(() => {
      const currentContext = this.context();
      const contextKey =
        currentContext === null
          ? null
          : `${currentContext.userId}:${currentContext.activeOrganizationId ?? ""}`;
      if (contextKey === this.contextKey) return;
      this.contextKey = contextKey;
      const wasActive = this.active;
      this.clear();
      if (currentContext !== null && wasActive) {
        this.active = true;
        void this.loadAll();
      }
    });
  }

  private clear(): void {
    this.epoch++;
    for (const sequence of Object.values(this.sequences)) sequence.value++;
    this.controller.abort();
    this.controller = new AbortController();
    this.active = false;
    this.fromDate.set(null);
    this.toDate.set(null);
    this.fulfillmentMode.set(null);
    this.granularity.set("day");
    this.dashboard.set(null);
    this.dashboardLoading.set(false);
    this.dashboardError.set(null);
    this.summary.set(null);
    this.summaryLoading.set(false);
    this.summaryError.set(null);
    this.timeSeries.set(null);
    this.timeSeriesLoading.set(false);
    this.timeSeriesError.set(null);
    this.geography.set(null);
    this.geographyLoading.set(false);
    this.geographyError.set(null);
    this.completed.set([]);
    this.completedLoaded.set(false);
    this.completedCursor.set(null);
    this.completedLoading.set(false);
    this.completedError.set(null);
    this.exceptions.set([]);
    this.exceptionsLoaded.set(false);
    this.exceptionsCursor.set(null);
    this.exceptionsLoading.set(false);
    this.exceptionsError.set(null);
    this.auditEvents.set([]);
    this.auditEventsLoaded.set(false);
    this.auditEventsCursor.set(null);
    this.auditEventsLoading.set(false);
    this.auditEventsError.set(null);
  }

  private fail(error: unknown): ApiError {
    return isApiError(error)
      ? error
      : normalizeNonEnvelopeFailure({ kind: "contract" });
  }

  /** The current filters as ISO instants for the impact query parameters. */
  filters(): ImpactFilters {
    const from = this.fromDate();
    const to = this.toDate();
    return {
      fromUtc:
        from !== null && DATE_ONLY.test(from) ? `${from}T00:00:00.000Z` : null,
      toUtc: to !== null && DATE_ONLY.test(to) ? `${to}T23:59:59.999Z` : null,
      fulfillmentMode: this.fulfillmentMode(),
    };
  }

  private async run<T>(
    sequence: PanelSequence,
    loading: WritableSignal<boolean>,
    error: WritableSignal<ApiError | null>,
    request: (signal: AbortSignal) => Promise<T>,
    apply: (value: T) => void,
  ): Promise<void> {
    const epoch = this.epoch;
    const current = ++sequence.value;
    const settled = () => epoch === this.epoch && current === sequence.value;
    loading.set(true);
    error.set(null);
    try {
      const value = await request(this.controller.signal);
      if (settled()) apply(value);
    } catch (caught) {
      if (settled()) error.set(this.fail(caught));
    } finally {
      if (settled()) loading.set(false);
    }
  }

  /** Loads every panel for the current context. Called by the dashboard page on entry. */
  async loadAll(): Promise<void> {
    this.active = true;
    if (this.context() === null || this.audience() === null) return;
    const loads = [
      this.loadDashboard(),
      this.loadSummary(),
      this.loadTimeSeries(),
      this.loadGeography(),
      this.loadCompleted(),
    ];
    if (this.isPlatformAdmin()) {
      loads.push(this.loadExceptions(), this.loadAuditEvents());
    }
    await Promise.all(loads);
  }

  async loadDashboard(): Promise<void> {
    const audience = this.audience();
    if (audience === null) return;
    await this.run(
      this.sequences.dashboard,
      this.dashboardLoading,
      this.dashboardError,
      (signal) => this.api.dashboard(audience, this.filters(), signal),
      (value) => this.dashboard.set(value),
    );
  }

  async loadSummary(): Promise<void> {
    await this.run(
      this.sequences.summary,
      this.summaryLoading,
      this.summaryError,
      (signal) => this.api.summary(this.filters(), signal),
      (value) => this.summary.set(value),
    );
  }

  async loadTimeSeries(): Promise<void> {
    await this.run(
      this.sequences.timeSeries,
      this.timeSeriesLoading,
      this.timeSeriesError,
      (signal) => this.api.timeSeries(this.granularity(), this.filters(), signal),
      (value) => this.timeSeries.set(value),
    );
  }

  async loadGeography(): Promise<void> {
    await this.run(
      this.sequences.geography,
      this.geographyLoading,
      this.geographyError,
      (signal) => this.api.geography(this.filters(), signal),
      (value) => this.geography.set(value),
    );
  }

  async loadCompleted(cursor: string | null = null): Promise<void> {
    await this.run(
      this.sequences.completed,
      this.completedLoading,
      this.completedError,
      (signal) => this.api.completedDonations(this.filters(), cursor, signal),
      (page) => {
        this.completed.set(
          cursor === null ? page.items : [...this.completed(), ...page.items],
        );
        this.completedCursor.set(page.nextCursor);
        this.completedLoaded.set(true);
      },
    );
  }

  async loadExceptions(cursor: string | null = null): Promise<void> {
    await this.run(
      this.sequences.exceptions,
      this.exceptionsLoading,
      this.exceptionsError,
      (signal) => this.api.exceptions(this.filters(), cursor, signal),
      (page) => {
        this.exceptions.set(
          cursor === null ? page.items : [...this.exceptions(), ...page.items],
        );
        this.exceptionsCursor.set(page.nextCursor);
        this.exceptionsLoaded.set(true);
      },
    );
  }

  async loadAuditEvents(cursor: string | null = null): Promise<void> {
    await this.run(
      this.sequences.auditEvents,
      this.auditEventsLoading,
      this.auditEventsError,
      (signal) => this.api.auditEvents(this.filters(), cursor, signal),
      (page) => {
        this.auditEvents.set(
          cursor === null ? page.items : [...this.auditEvents(), ...page.items],
        );
        this.auditEventsCursor.set(page.nextCursor);
        this.auditEventsLoaded.set(true);
      },
    );
  }

  /** Applies the date-range and fulfillment-mode filters and reloads every panel. */
  async applyFilters(
    fromDate: string | null,
    toDate: string | null,
    fulfillmentMode: FulfillmentMode | null,
  ): Promise<void> {
    this.fromDate.set(fromDate !== null && DATE_ONLY.test(fromDate) ? fromDate : null);
    this.toDate.set(toDate !== null && DATE_ONLY.test(toDate) ? toDate : null);
    this.fulfillmentMode.set(fulfillmentMode);
    await this.loadAll();
  }

  async setGranularity(granularity: Granularity): Promise<void> {
    this.granularity.set(granularity);
    await this.loadTimeSeries();
  }
}
