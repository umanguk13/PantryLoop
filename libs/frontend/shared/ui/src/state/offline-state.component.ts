import {
  ChangeDetectionStrategy,
  Component,
  EventEmitter,
  Input,
  Output,
  inject,
} from "@angular/core";
import { ButtonComponent } from "../button/button.component.ts";
import { StateLayoutComponent } from "./state-layout.component.ts";
import type { StateVariant } from "./state-layout.component.ts";
import { UI_TRANSLATE } from "./ui-translate.ts";
import { RETRY_LABEL_KEY } from "./error-state.component.ts";

// i18n-used: ui.state.offline.title, ui.state.offline.description
export const OFFLINE_TITLE_KEY = "ui.state.offline.title";
export const OFFLINE_DESCRIPTION_KEY = "ui.state.offline.description";

/** Offline state. The retry button appears only when a consumer listens for `retry`. */
@Component({
  selector: "pl-offline-state",
  standalone: true,
  imports: [StateLayoutComponent, ButtonComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <pl-state-layout
      regionRole="status"
      [variant]="variant"
      [headingLevel]="headingLevel"
      [title]="translate(titleKey)"
      [description]="translate(descriptionKey)"
    >
      @if (showRetry) {
        <pl-button variant="secondary" (click)="retry.emit()">{{
          translate(retryLabelKey)
        }}</pl-button>
      }
      <ng-content />
    </pl-state-layout>
  `,
})
export class OfflineStateComponent {
  @Input() titleKey: string = OFFLINE_TITLE_KEY;
  @Input() descriptionKey: string = OFFLINE_DESCRIPTION_KEY;
  @Input() retryLabelKey: string = RETRY_LABEL_KEY;
  @Input() showRetry = false;
  @Input() variant: StateVariant = "card";
  @Input() headingLevel = 2;
  @Output() readonly retry = new EventEmitter<void>();

  protected readonly translate = inject(UI_TRANSLATE);
}
