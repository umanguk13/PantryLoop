import { ChangeDetectionStrategy, Component, inject } from "@angular/core";
import { TranslocoPipe } from "@jsverse/transloco";
import {
  FULFILLMENT_MODES,
  GRANULARITIES,
  UNKNOWN_GEOGRAPHY_BUCKET,
  type Granularity,
} from "./impact-api.ts";
import { ImpactErrorNotice } from "./impact-error-notice.ts";
import { ImpactStore } from "./impact-store.ts";
import { ImpactSummaryPanel, STAGE_COLUMNS } from "./impact-summary-panel.ts";

// i18n-used: impact.audience.DONOR, impact.audience.NGO, impact.audience.DELIVERY, impact.audience.PLATFORM
// i18n-used: impact.mode.NGO_SELF_PICKUP, impact.mode.DELIVERY_PARTNER
// i18n-used: impact.granularity.day, impact.granularity.week, impact.granularity.month
/**
 * Role-aware impact dashboard with the shared reports. The dashboard panel calls exactly one
 * audience dashboard endpoint for the signed-in context. Quantity figures stay grouped by unit
 * code and are shown as separate funnel stages; estimates are always labelled as estimates.
 */
@Component({
  selector: "pl-impact-dashboard-page",
  standalone: true,
  imports: [TranslocoPipe, ImpactErrorNotice, ImpactSummaryPanel],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="impact-page">
      <header>
        <h2>{{ "impact.title" | transloco }}</h2>
        <p>{{ "impact.description" | transloco }}</p>
      </header>

      @if (store.audience() === null) {
        <p class="impact-empty" data-testid="impact-no-audience">
          {{ "impact.noAudience" | transloco }}
        </p>
      } @else {
        <form class="impact-filters" (submit)="apply($event)">
          <fieldset>
            <legend>{{ "impact.filters.legend" | transloco }}</legend>
            <div class="impact-filter-fields">
              <label>
                {{ "impact.filters.from" | transloco }}
                <input
                  type="date"
                  name="fromDate"
                  [value]="store.fromDate() ?? ''"
                />
              </label>
              <label>
                {{ "impact.filters.to" | transloco }}
                <input
                  type="date"
                  name="toDate"
                  [value]="store.toDate() ?? ''"
                />
              </label>
              <label>
                {{ "impact.filters.mode" | transloco }}
                <select
                  name="fulfillmentMode"
                  [value]="store.fulfillmentMode() ?? ''"
                >
                  <option value="">
                    {{ "impact.filters.allModes" | transloco }}
                  </option>
                  @for (mode of modes; track mode) {
                    <option [value]="mode">
                      {{ "impact.mode." + mode | transloco }}
                    </option>
                  }
                </select>
              </label>
              <button type="submit">
                {{ "impact.filters.apply" | transloco }}
              </button>
            </div>
          </fieldset>
        </form>

        <section
          class="impact-panel"
          data-testid="impact-dashboard-panel"
          [attr.aria-busy]="store.dashboardLoading()"
        >
          <h3>{{ "impact.dashboard.title" | transloco }}</h3>
          @if (store.audience(); as audience) {
            <p class="impact-audience">
              {{ "impact.audienceLabel" | transloco }}:
              {{ "impact.audience." + audience | transloco }}
            </p>
          }
          @if (store.dashboardLoading()) {
            <p role="status">{{ "ui.state.loading.label" | transloco }}</p>
          }
          @if (store.dashboardError(); as error) {
            <pl-impact-error-notice
              [error]="error"
              (retry)="store.loadDashboard()"
            />
          }
          @if (store.dashboard(); as dashboard) {
            <pl-impact-summary-panel [summary]="dashboard" />
          }
        </section>

        <section class="impact-reports">
          <h3>{{ "impact.reports.title" | transloco }}</h3>

          <section
            class="impact-panel"
            data-testid="impact-summary-panel"
            [attr.aria-busy]="store.summaryLoading()"
          >
            <h4>{{ "impact.summary.title" | transloco }}</h4>
            @if (store.summaryLoading()) {
              <p role="status">{{ "ui.state.loading.label" | transloco }}</p>
            }
            @if (store.summaryError(); as error) {
              <pl-impact-error-notice
                [error]="error"
                (retry)="store.loadSummary()"
              />
            }
            @if (store.summary(); as summary) {
              <pl-impact-summary-panel [summary]="summary" />
            }
          </section>

          <section
            class="impact-panel"
            data-testid="impact-time-series-panel"
            [attr.aria-busy]="store.timeSeriesLoading()"
          >
            <h4>{{ "impact.timeSeries.title" | transloco }}</h4>
            <label class="impact-granularity">
              {{ "impact.timeSeries.granularity" | transloco }}
              <select
                [value]="store.granularity()"
                [disabled]="store.timeSeriesLoading()"
                (change)="changeGranularity($event)"
              >
                @for (granularity of granularities; track granularity) {
                  <option [value]="granularity">
                    {{ "impact.granularity." + granularity | transloco }}
                  </option>
                }
              </select>
            </label>
            @if (store.timeSeriesLoading()) {
              <p role="status">{{ "ui.state.loading.label" | transloco }}</p>
            }
            @if (store.timeSeriesError(); as error) {
              <pl-impact-error-notice
                [error]="error"
                (retry)="store.loadTimeSeries()"
              />
            }
            @if (store.timeSeries(); as timeSeries) {
              @if (timeSeries.buckets.length === 0) {
                <p class="impact-empty">
                  {{ "impact.timeSeries.empty" | transloco }}
                </p>
              } @else {
                <div class="impact-table-wrap" tabindex="0">
                  <table class="impact-table">
                    <caption>
                      {{ "impact.timeSeries.title" | transloco }}
                    </caption>
                    <thead>
                      <tr>
                        <th scope="col">
                          {{ "impact.timeSeries.bucket" | transloco }}
                        </th>
                        <th scope="col">
                          {{ "impact.funnel.unit" | transloco }}
                        </th>
                        @for (column of stageColumns; track column) {
                          <th scope="col">
                            {{ "impact.funnel." + column | transloco }}
                          </th>
                        }
                        <th scope="col">
                          {{ "impact.completedCount" | transloco }}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      @for (bucket of timeSeries.buckets; track $index) {
                        <tr>
                          <th scope="row">{{ bucket.timeBucket }}</th>
                          <td>{{ bucket.unitCode }}</td>
                          @for (column of stageColumns; track column) {
                            <td>{{ bucket[column] }}</td>
                          }
                          <td>{{ bucket.completedDonationCount }}</td>
                        </tr>
                      }
                    </tbody>
                  </table>
                </div>
              }
            }
          </section>

          <section
            class="impact-panel"
            data-testid="impact-geography-panel"
            [attr.aria-busy]="store.geographyLoading()"
          >
            <h4>{{ "impact.geography.title" | transloco }}</h4>
            @if (store.geographyLoading()) {
              <p role="status">{{ "ui.state.loading.label" | transloco }}</p>
            }
            @if (store.geographyError(); as error) {
              <pl-impact-error-notice
                [error]="error"
                (retry)="store.loadGeography()"
              />
            }
            @if (store.geography(); as geography) {
              @if (geography.buckets.length === 0) {
                <p class="impact-empty">
                  {{ "impact.geography.empty" | transloco }}
                </p>
              } @else {
                <div class="impact-table-wrap" tabindex="0">
                  <table class="impact-table">
                    <caption>
                      {{ "impact.geography.title" | transloco }}
                    </caption>
                    <thead>
                      <tr>
                        <th scope="col">
                          {{ "impact.geography.bucket" | transloco }}
                        </th>
                        <th scope="col">
                          {{ "impact.funnel.unit" | transloco }}
                        </th>
                        @for (column of stageColumns; track column) {
                          <th scope="col">
                            {{ "impact.funnel." + column | transloco }}
                          </th>
                        }
                        <th scope="col">
                          {{ "impact.completedCount" | transloco }}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      @for (bucket of geography.buckets; track $index) {
                        <tr>
                          <th scope="row">
                            @if (bucket.geographyBucket === unknownBucket) {
                              {{ "impact.geography.unknown" | transloco }}
                            } @else {
                              {{ bucket.geographyBucket }}
                            }
                          </th>
                          <td>{{ bucket.unitCode }}</td>
                          @for (column of stageColumns; track column) {
                            <td>{{ bucket[column] }}</td>
                          }
                          <td>{{ bucket.completedDonationCount }}</td>
                        </tr>
                      }
                    </tbody>
                  </table>
                </div>
              }
            }
          </section>

          <section
            class="impact-panel"
            data-testid="impact-completed-panel"
            [attr.aria-busy]="store.completedLoading()"
          >
            <h4>{{ "impact.completed.title" | transloco }}</h4>
            @if (store.completedLoading()) {
              <p role="status">{{ "ui.state.loading.label" | transloco }}</p>
            }
            @if (store.completedError(); as error) {
              <pl-impact-error-notice
                [error]="error"
                (retry)="store.loadCompleted()"
              />
            }
            @if (store.completedLoaded() && store.completed().length === 0) {
              <p class="impact-empty">
                {{ "impact.completed.empty" | transloco }}
              </p>
            }
            @if (store.completed().length > 0) {
              <div class="impact-table-wrap" tabindex="0">
                <table class="impact-table">
                  <caption>
                    {{ "impact.completed.title" | transloco }}
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">
                        {{ "impact.completed.donation" | transloco }}
                      </th>
                      <th scope="col">
                        {{ "impact.completed.mode" | transloco }}
                      </th>
                      <th scope="col">
                        {{ "impact.completed.quantity" | transloco }}
                      </th>
                      <th scope="col">
                        {{ "impact.completed.completedAt" | transloco }}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    @for (item of store.completed(); track item.donationId) {
                      <tr>
                        <td>
                          <code>{{ item.donationId }}</code>
                        </td>
                        <td>
                          @if (item.fulfillmentMode; as mode) {
                            {{ "impact.mode." + mode | transloco }}
                          } @else {
                            &mdash;
                          }
                        </td>
                        <td>
                          {{ item.verifiedCompletedQuantity.amount }}
                          {{ item.verifiedCompletedQuantity.unitCode }}
                        </td>
                        <td>
                          <time [attr.datetime]="item.completedAt">{{
                            item.completedAt
                          }}</time>
                        </td>
                      </tr>
                    }
                  </tbody>
                </table>
              </div>
            }
            @if (store.completedCursor(); as cursor) {
              <button
                type="button"
                [disabled]="store.completedLoading()"
                (click)="store.loadCompleted(cursor)"
              >
                {{ "impact.loadMore" | transloco }}
              </button>
            }
          </section>

          @if (store.isPlatformAdmin()) {
            <section
              class="impact-panel"
              data-testid="impact-exceptions-panel"
              [attr.aria-busy]="store.exceptionsLoading()"
            >
              <h4>{{ "impact.exceptions.title" | transloco }}</h4>
              @if (store.exceptionsLoading()) {
                <p role="status">{{ "ui.state.loading.label" | transloco }}</p>
              }
              @if (store.exceptionsError(); as error) {
                <pl-impact-error-notice
                  [error]="error"
                  (retry)="store.loadExceptions()"
                />
              }
              @if (
                store.exceptionsLoaded() && store.exceptions().length === 0
              ) {
                <p class="impact-empty">
                  {{ "impact.exceptions.empty" | transloco }}
                </p>
              }
              @if (store.exceptions().length > 0) {
                <div class="impact-table-wrap" tabindex="0">
                  <table class="impact-table">
                    <caption>
                      {{ "impact.exceptions.title" | transloco }}
                    </caption>
                    <thead>
                      <tr>
                        <th scope="col">
                          {{ "impact.completed.donation" | transloco }}
                        </th>
                        <th scope="col">
                          {{ "impact.completed.completedAt" | transloco }}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      @for (item of store.exceptions(); track item.donationId) {
                        <tr>
                          <td>
                            <code>{{ item.donationId }}</code>
                          </td>
                          <td>
                            @if (item.completedAt; as completedAt) {
                              <time [attr.datetime]="completedAt">{{
                                completedAt
                              }}</time>
                            } @else {
                              &mdash;
                            }
                          </td>
                        </tr>
                      }
                    </tbody>
                  </table>
                </div>
              }
              @if (store.exceptionsCursor(); as cursor) {
                <button
                  type="button"
                  [disabled]="store.exceptionsLoading()"
                  (click)="store.loadExceptions(cursor)"
                >
                  {{ "impact.loadMore" | transloco }}
                </button>
              }
            </section>

            <section
              class="impact-panel"
              data-testid="impact-audit-panel"
              [attr.aria-busy]="store.auditEventsLoading()"
            >
              <h4>{{ "impact.audit.title" | transloco }}</h4>
              @if (store.auditEventsLoading()) {
                <p role="status">{{ "ui.state.loading.label" | transloco }}</p>
              }
              @if (store.auditEventsError(); as error) {
                <pl-impact-error-notice
                  [error]="error"
                  (retry)="store.loadAuditEvents()"
                />
              }
              @if (
                store.auditEventsLoaded() && store.auditEvents().length === 0
              ) {
                <p class="impact-empty">
                  {{ "impact.audit.empty" | transloco }}
                </p>
              }
              @if (store.auditEvents().length > 0) {
                <div class="impact-table-wrap" tabindex="0">
                  <table class="impact-table">
                    <caption>
                      {{ "impact.audit.title" | transloco }}
                    </caption>
                    <thead>
                      <tr>
                        <th scope="col">
                          {{ "impact.audit.occurredAt" | transloco }}
                        </th>
                        <th scope="col">
                          {{ "impact.audit.actor" | transloco }}
                        </th>
                        <th scope="col">
                          {{ "impact.audit.action" | transloco }}
                        </th>
                        <th scope="col">
                          {{ "impact.audit.resource" | transloco }}
                        </th>
                        <th scope="col">
                          {{ "impact.audit.outcome" | transloco }}
                        </th>
                        <th scope="col">
                          {{ "impact.audit.correlation" | transloco }}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      @for (event of store.auditEvents(); track event.id) {
                        <tr>
                          <td>
                            <time [attr.datetime]="event.occurredAt">{{
                              event.occurredAt
                            }}</time>
                          </td>
                          <td>{{ event.actor }}</td>
                          <td>{{ event.action }}</td>
                          <td>{{ event.resource }}</td>
                          <td>{{ event.outcome }}</td>
                          <td>
                            @if (event.correlationId; as correlationId) {
                              <code>{{ correlationId }}</code>
                            } @else {
                              &mdash;
                            }
                          </td>
                        </tr>
                      }
                    </tbody>
                  </table>
                </div>
              }
              @if (store.auditEventsCursor(); as cursor) {
                <button
                  type="button"
                  [disabled]="store.auditEventsLoading()"
                  (click)="store.loadAuditEvents(cursor)"
                >
                  {{ "impact.loadMore" | transloco }}
                </button>
              }
            </section>
          }
        </section>
      }
    </section>
  `,
  styles: `
    .impact-page {
      display: grid;
      gap: 1.25rem;
      max-width: 72rem;
    }
    .impact-page h2,
    .impact-page h3,
    .impact-page h4 {
      margin: 0;
    }
    .impact-page header p {
      margin: 0.25rem 0 0;
      color: #48564e;
    }
    .impact-filters fieldset {
      border: 1px solid #c8d0ca;
      border-radius: 0.75rem;
      padding: 0.75rem 1rem;
    }
    .impact-filter-fields {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-end;
      gap: 1rem;
    }
    .impact-filter-fields label {
      display: grid;
      gap: 0.3rem;
    }
    .impact-filter-fields input,
    .impact-filter-fields select,
    .impact-page button {
      min-height: 2.5rem;
    }
    .impact-panel {
      display: grid;
      gap: 0.75rem;
      border: 1px solid #c8d0ca;
      border-radius: 0.75rem;
      padding: 1rem;
    }
    .impact-reports {
      display: grid;
      gap: 1rem;
    }
    .impact-audience {
      margin: 0;
      color: #48564e;
    }
    .impact-granularity {
      display: flex;
      align-items: center;
      gap: 0.5rem;
      justify-self: start;
    }
    .impact-empty {
      margin: 0;
      color: #48564e;
    }
    .impact-table-wrap {
      overflow-x: auto;
    }
    .impact-table {
      border-collapse: collapse;
      width: 100%;
    }
    .impact-table caption {
      text-align: start;
      color: #48564e;
      font-size: 0.875rem;
      padding-block-end: 0.5rem;
    }
    .impact-table th,
    .impact-table td {
      border: 1px solid #c8d0ca;
      padding: 0.5rem 0.75rem;
      text-align: start;
      white-space: nowrap;
    }
    .impact-panel button {
      justify-self: start;
    }
    @media (max-width: 40rem) {
      .impact-filter-fields {
        align-items: stretch;
        flex-direction: column;
      }
      .impact-filter-fields label,
      .impact-filter-fields input,
      .impact-filter-fields select {
        width: 100%;
      }
      .impact-granularity {
        flex-direction: column;
        align-items: stretch;
      }
    }
  `,
})
export class ImpactDashboardPage {
  protected readonly store = inject(ImpactStore);
  protected readonly modes = FULFILLMENT_MODES;
  protected readonly granularities = GRANULARITIES;
  protected readonly stageColumns = STAGE_COLUMNS;
  protected readonly unknownBucket = UNKNOWN_GEOGRAPHY_BUCKET;

  constructor() {
    void this.store.loadAll();
  }

  protected apply(event: Event): void {
    event.preventDefault();
    const form = event.target as HTMLFormElement;
    const fromDate =
      (form.elements.namedItem("fromDate") as HTMLInputElement | null)
        ?.value ?? "";
    const toDate =
      (form.elements.namedItem("toDate") as HTMLInputElement | null)?.value ??
      "";
    const mode =
      (form.elements.namedItem("fulfillmentMode") as HTMLSelectElement | null)
        ?.value ?? "";
    void this.store.applyFilters(
      fromDate === "" ? null : fromDate,
      toDate === "" ? null : toDate,
      this.modes.find((candidate) => candidate === mode) ?? null,
    );
  }

  protected changeGranularity(event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    const granularity: Granularity =
      this.granularities.find((candidate) => candidate === value) ?? "day";
    void this.store.setGranularity(granularity);
  }
}
