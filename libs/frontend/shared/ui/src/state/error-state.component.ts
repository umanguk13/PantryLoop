import {
  ChangeDetectionStrategy,
  Component,
  EventEmitter,
  Input,
  Output,
  inject,
} from "@angular/core";
import type { ApiError } from "@pantryloop/frontend/shared/models";
import { ButtonComponent } from "../button/button.component.ts";
import { StateLayoutComponent } from "./state-layout.component.ts";
import type { StateVariant } from "./state-layout.component.ts";
import { UI_TRANSLATE } from "./ui-translate.ts";

// Keys are passed through constants and `error.i18nKey`, so the key checker cannot see them.
// The Error_Normalizer emits `ui.errors.<ApiErrorKind>` for every kind.
// i18n-used: ui.state.error.title, ui.state.retry
// i18n-used: ui.errors.unauthenticated, ui.errors.tokenExpired, ui.errors.forbidden, ui.errors.organizationSuspended
// i18n-used: ui.errors.notFound, ui.errors.validation, ui.errors.badRequest, ui.errors.internal, ui.errors.rateLimited
// i18n-used: ui.errors.payloadTooLarge, ui.errors.upstreamUnavailable, ui.errors.upstreamTimeout
// i18n-used: ui.errors.authProviderUnavailable, ui.errors.network, ui.errors.timeout, ui.errors.cancelled
// i18n-used: ui.errors.contract, ui.errors.unknown
export const ERROR_TITLE_KEY = "ui.state.error.title";
export const RETRY_LABEL_KEY = "ui.state.retry";

/**
 * Error state for an `ApiError`. The message comes only from `error.i18nKey`.
 * The server message, status, code, details and correlation ID are never rendered.
 */
@Component({
  selector: "pl-error-state",
  standalone: true,
  imports: [StateLayoutComponent, ButtonComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <pl-state-layout
      regionRole="alert"
      [variant]="variant"
      [headingLevel]="headingLevel"
      [title]="translate(titleKey)"
      [description]="translate(error.i18nKey)"
    >
      @if (error.retryable) {
        <pl-button variant="secondary" (click)="retry.emit()">{{
          translate(retryLabelKey)
        }}</pl-button>
      }
      <ng-content />
    </pl-state-layout>
  `,
})
export class ErrorStateComponent {
  @Input({ required: true }) error!: ApiError;
  @Input() titleKey: string = ERROR_TITLE_KEY;
  @Input() retryLabelKey: string = RETRY_LABEL_KEY;
  @Input() variant: StateVariant = "card";
  @Input() headingLevel = 2;
  /** Emitted when the user activates retry. Shown only when `error.retryable` is true. */
  @Output() readonly retry = new EventEmitter<void>();

  protected readonly translate = inject(UI_TRANSLATE);
}
