import {
  ChangeDetectionStrategy,
  Component,
  Input,
  inject,
} from "@angular/core";
import { StateLayoutComponent } from "./state-layout.component.ts";
import type { StateVariant } from "./state-layout.component.ts";
import { UI_TRANSLATE } from "./ui-translate.ts";

// i18n-used: ui.state.forbidden.title, ui.state.forbidden.description
export const FORBIDDEN_TITLE_KEY = "ui.state.forbidden.title";
export const FORBIDDEN_DESCRIPTION_KEY = "ui.state.forbidden.description";

/**
 * In-place forbidden state (Requirement 17.4). The default text does not say whether
 * the resource exists.
 */
@Component({
  selector: "pl-forbidden-state",
  standalone: true,
  imports: [StateLayoutComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <pl-state-layout
      regionRole="alert"
      [variant]="variant"
      [headingLevel]="headingLevel"
      [title]="translate(titleKey)"
      [description]="translate(descriptionKey)"
    >
      <ng-content />
    </pl-state-layout>
  `,
})
export class ForbiddenStateComponent {
  @Input() titleKey: string = FORBIDDEN_TITLE_KEY;
  @Input() descriptionKey: string = FORBIDDEN_DESCRIPTION_KEY;
  @Input() variant: StateVariant = "card";
  @Input() headingLevel = 2;

  protected readonly translate = inject(UI_TRANSLATE);
}
