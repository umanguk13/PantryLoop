import {
  ChangeDetectionStrategy,
  Component,
  EventEmitter,
  Input,
  Output,
} from "@angular/core";
import { TranslocoPipe } from "@jsverse/transloco";
import type { ApiError } from "@pantryloop/frontend/shared/models";
import { POLICY_NOT_CONFIGURED_CODE } from "./impact-api.ts";

/** Error state for one impact data panel, with a retry action. */
@Component({
  selector: "pl-impact-error-notice",
  standalone: true,
  imports: [TranslocoPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="impact-error" role="alert">
      <p>
        {{
          error.code === policyNotConfiguredCode
            ? ("impact.policyNotConfigured" | transloco)
            : (error.i18nKey | transloco)
        }}
      </p>
      <code>{{ error.code }}</code>
      @if (error.correlationId; as correlationId) {
        <p>
          {{ "ui.state.error.supportReference" | transloco }}:
          {{ correlationId }}
        </p>
      }
      <button type="button" (click)="retry.emit()">
        {{ "impact.retry" | transloco }}
      </button>
    </div>
  `,
  styles: `
    .impact-error {
      border-inline-start: 0.25rem solid #a52b20;
      padding: 0.5rem 1rem;
      background: #fff3f1;
    }
    .impact-error button {
      min-height: 2.5rem;
    }
  `,
})
export class ImpactErrorNotice {
  protected readonly policyNotConfiguredCode = POLICY_NOT_CONFIGURED_CODE;
  @Input({ required: true }) error!: ApiError;
  @Output() readonly retry = new EventEmitter<void>();
}
