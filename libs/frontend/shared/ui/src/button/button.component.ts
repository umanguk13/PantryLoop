import { NgTemplateOutlet } from "@angular/common";
import { ChangeDetectionStrategy, Component, Input } from "@angular/core";
import { MatButton } from "@angular/material/button";

export type ButtonVariant = "primary" | "secondary" | "text";

/**
 * PantryLoop button. Wraps the Material button (OD-F3) so feature libraries never import the kit.
 * The label is projected content, which callers supply from translation keys.
 */
@Component({
  selector: "pl-button",
  standalone: true,
  imports: [MatButton, NgTemplateOutlet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @switch (variant) {
      @case ("primary") {
        <button
          mat-flat-button
          class="pl-button pl-button--primary"
          [type]="type"
          [disabled]="disabled"
        >
          <ng-container *ngTemplateOutlet="content" />
        </button>
      }
      @case ("secondary") {
        <button
          mat-stroked-button
          class="pl-button pl-button--secondary"
          [type]="type"
          [disabled]="disabled"
        >
          <ng-container *ngTemplateOutlet="content" />
        </button>
      }
      @default {
        <button
          mat-button
          class="pl-button pl-button--text"
          [type]="type"
          [disabled]="disabled"
        >
          <ng-container *ngTemplateOutlet="content" />
        </button>
      }
    }
    <ng-template #content><ng-content /></ng-template>
  `,
  styles: `
    :host {
      display: inline-block;
    }
    .pl-button {
      /* WCAG 2.2 target size minimum (2.5.8): at least 24 by 24 CSS pixels. */
      min-block-size: 24px;
      min-inline-size: 24px;
      font-family: var(--pl-font-family-base);
      font-weight: var(--pl-font-weight-medium);
      border-radius: var(--pl-radius-md);
      transition-duration: var(--pl-motion-duration-base);
      transition-timing-function: var(--pl-motion-easing-standard);
    }
    .pl-button:focus-visible {
      outline: 2px solid var(--pl-color-focus-ring);
      outline-offset: 2px;
    }
    .pl-button--primary {
      --mat-button-filled-container-color: var(--pl-color-primary);
      --mat-button-filled-label-text-color: var(--pl-color-on-primary);
    }
    .pl-button--secondary {
      --mat-button-outlined-label-text-color: var(--pl-color-primary);
      --mat-button-outlined-outline-color: var(--pl-color-border);
    }
    .pl-button--text {
      --mat-button-text-label-text-color: var(--pl-color-primary);
    }
  `,
})
export class ButtonComponent {
  @Input() variant: ButtonVariant = "primary";
  @Input() type: "button" | "submit" | "reset" = "button";
  @Input() disabled = false;
}
