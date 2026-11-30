import { ChangeDetectionStrategy, Component, Input } from "@angular/core";
import { MatCard, MatCardContent } from "@angular/material/card";

/** PantryLoop card. Wraps the Material card (OD-F3). Content is projected. */
@Component({
  selector: "pl-card",
  standalone: true,
  imports: [MatCard, MatCardContent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mat-card
      class="pl-card"
      [attr.data-elevated]="elevated"
      appearance="outlined"
    >
      <mat-card-content class="pl-card__content"
        ><ng-content
      /></mat-card-content>
    </mat-card>
  `,
  styles: `
    :host {
      display: block;
    }
    .pl-card {
      background: var(--pl-color-surface);
      color: var(--pl-color-text);
      border-radius: var(--pl-radius-lg);
      box-shadow: var(--pl-elevation-1);
    }
    .pl-card[data-elevated="true"] {
      box-shadow: var(--pl-elevation-2);
    }
    .pl-card__content {
      padding: var(--pl-space-4);
    }
  `,
})
export class CardComponent {
  @Input() elevated = false;
}
