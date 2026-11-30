import {
  ChangeDetectionStrategy,
  Component,
  Input,
  inject,
} from "@angular/core";
import { StateLayoutComponent } from "./state-layout.component.ts";
import type { StateVariant } from "./state-layout.component.ts";
import { UI_TRANSLATE } from "./ui-translate.ts";

/** Empty state for a successful request with zero items. Text comes from translation keys. */
@Component({
  selector: "pl-empty-state",
  standalone: true,
  imports: [StateLayoutComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <pl-state-layout
      regionRole="region"
      [variant]="variant"
      [headingLevel]="headingLevel"
      [title]="translate(titleKey)"
      [description]="descriptionKey ? translate(descriptionKey) : ''"
    >
      <ng-content />
    </pl-state-layout>
  `,
})
export class EmptyStateComponent {
  @Input({ required: true }) titleKey = "";
  @Input() descriptionKey = "";
  @Input() variant: StateVariant = "card";
  @Input() headingLevel = 2;

  protected readonly translate = inject(UI_TRANSLATE);
}
