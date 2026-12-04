import {
  ChangeDetectionStrategy,
  Component,
  Input,
} from "@angular/core";
import { TranslocoPipe } from "@jsverse/transloco";
import {
  OUTCOME_KEYS,
  type ImpactSummary,
  type QuantityStages,
} from "./impact-api.ts";

/**
 * Funnel stage columns, in pipeline order. The verified rescued quantity is `verifiedCompleted`
 * only; the other stages are shown as separate figures and are never merged or summed.
 */
export const STAGE_COLUMNS = [
  "listed",
  "reserved",
  "handedOver",
  "partnerCollected",
  "delivered",
  "recipientConfirmed",
  "verifiedCompleted",
] as const satisfies readonly (keyof QuantityStages)[];
export type StageColumn = (typeof STAGE_COLUMNS)[number];

// i18n-used: impact.funnel.listed, impact.funnel.reserved, impact.funnel.handedOver, impact.funnel.partnerCollected, impact.funnel.delivered, impact.funnel.recipientConfirmed, impact.funnel.verifiedCompleted
// i18n-used: impact.outcome.PENDING, impact.outcome.COMPLETED, impact.outcome.UNRECONCILED, impact.outcome.ENDED_WITHOUT_COMPLETION
/**
 * Verified totals, outcome counts and estimates for one summary-shaped payload. Quantity amounts
 * are decimal strings rendered as-is, one row per unit code; different units are never combined.
 * Estimates are always visually labelled as estimates with their assumption version.
 */
@Component({
  selector: "pl-impact-summary-panel",
  standalone: true,
  imports: [TranslocoPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="impact-summary">
      <dl class="impact-stats">
        <div class="impact-stat">
          <dt>{{ "impact.completedCount" | transloco }}</dt>
          <dd>{{ summary.completedDonationCount }}</dd>
        </div>
        @for (outcome of outcomeKeys; track outcome) {
          <div class="impact-stat">
            <dt>{{ "impact.outcome." + outcome | transloco }}</dt>
            <dd>{{ summary.outcomes[outcome] }}</dd>
          </div>
        }
      </dl>

      @if (summary.quantities.length === 0) {
        <p class="impact-empty">{{ "impact.funnel.empty" | transloco }}</p>
      } @else {
        <div class="impact-table-wrap" tabindex="0">
          <table class="impact-table">
            <caption>
              {{ "impact.funnel.caption" | transloco }}
            </caption>
            <thead>
              <tr>
                <th scope="col">{{ "impact.funnel.unit" | transloco }}</th>
                @for (column of stageColumns; track column) {
                  <th
                    scope="col"
                    [class.impact-verified]="column === 'verifiedCompleted'"
                  >
                    {{ "impact.funnel." + column | transloco }}
                  </th>
                }
              </tr>
            </thead>
            <tbody>
              @for (row of summary.quantities; track row.unitCode) {
                <tr>
                  <th scope="row">{{ row.unitCode }}</th>
                  @for (column of stageColumns; track column) {
                    <td
                      [class.impact-verified]="column === 'verifiedCompleted'"
                    >
                      {{ row[column] }}
                    </td>
                  }
                </tr>
              }
            </tbody>
          </table>
        </div>
      }

      <div class="impact-estimates">
        <p class="impact-section-label">
          {{ "impact.estimates.title" | transloco }}
        </p>
        @if (summary.estimates.length === 0) {
          <p class="impact-empty">{{ "impact.estimates.none" | transloco }}</p>
        } @else {
          <ul class="impact-estimate-list">
            @for (estimate of summary.estimates; track $index) {
              <li>
                <span class="impact-estimate-badge">{{
                  "impact.estimates.badge"
                    | transloco: { version: estimate.assumptionVersion }
                }}</span>
                <span class="impact-estimate-value">{{ estimate.value }}</span>
                <code>{{ estimate.estimateType }}</code>
              </li>
            }
          </ul>
        }
      </div>
    </div>
  `,
  styles: `
    .impact-summary {
      display: grid;
      gap: 1rem;
    }
    .impact-stats {
      display: flex;
      flex-wrap: wrap;
      gap: 0.75rem;
      margin: 0;
    }
    .impact-stat {
      min-width: 8rem;
      border: 1px solid #c8d0ca;
      border-radius: 0.75rem;
      padding: 0.75rem;
    }
    .impact-stat dt {
      color: #48564e;
      font-size: 0.875rem;
    }
    .impact-stat dd {
      margin: 0.25rem 0 0;
      font-size: 1.25rem;
      font-weight: 700;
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
    .impact-table .impact-verified {
      background: #e9f3ee;
      font-weight: 700;
    }
    .impact-empty {
      margin: 0;
      color: #48564e;
    }
    .impact-section-label {
      margin: 0 0 0.5rem;
      font-weight: 700;
    }
    .impact-estimate-list {
      display: grid;
      gap: 0.5rem;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .impact-estimate-list li {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.5rem;
    }
    .impact-estimate-badge {
      border: 1px solid #8a6d1a;
      border-radius: 1rem;
      padding: 0.1rem 0.6rem;
      background: #fdf4dd;
      color: #5c4a12;
      font-size: 0.8125rem;
      white-space: nowrap;
    }
    .impact-estimate-value {
      font-weight: 700;
    }
  `,
})
export class ImpactSummaryPanel {
  protected readonly stageColumns = STAGE_COLUMNS;
  protected readonly outcomeKeys = OUTCOME_KEYS;
  @Input({ required: true }) summary!: ImpactSummary;
}
