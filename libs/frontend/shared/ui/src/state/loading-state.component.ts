import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  Input,
  inject,
  signal,
} from "@angular/core";
import { MatProgressSpinner } from "@angular/material/progress-spinner";
import type { OnInit } from "@angular/core";
import type { StateVariant } from "./state-layout.component.ts";
import { UI_TRANSLATE } from "./ui-translate.ts";

/** Default translation key for the loading accessible name and visible label. */
// i18n-used: ui.state.loading.label
export const LOADING_LABEL_KEY = "ui.state.loading.label";
/** Default delay before the indicator appears, in milliseconds. */
export const DEFAULT_LOADING_DELAY_MS = 200;

/**
 * Loading state. The region is `aria-busy` for as long as the component exists.
 * The progress indicator appears only after `delayMs`, so quick requests do not flash.
 */
@Component({
  selector: "pl-loading-state",
  standalone: true,
  imports: [MatProgressSpinner],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="pl-loading"
      role="status"
      aria-busy="true"
      [attr.data-variant]="variant"
      [attr.data-visible]="visible()"
    >
      @if (visible()) {
        <mat-progress-spinner
          class="pl-loading__spinner"
          mode="indeterminate"
          [diameter]="32"
          [attr.aria-label]="label"
        />
        <span class="pl-loading__label">{{ label }}</span>
      }
    </div>
  `,
  styles: `
    :host {
      display: block;
    }
    .pl-loading {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: var(--pl-space-3);
      box-sizing: border-box;
      padding: var(--pl-space-5);
      color: var(--pl-color-text);
      font-family: var(--pl-font-family-base);
    }
    .pl-loading[data-variant="card"] {
      padding: var(--pl-space-4);
      border: 1px solid var(--pl-color-border-subtle);
      border-radius: var(--pl-radius-lg);
      background: var(--pl-color-surface);
    }
    .pl-loading[data-variant="list"] {
      justify-content: flex-start;
      padding: var(--pl-space-3) var(--pl-space-4);
      border-block-end: 1px solid var(--pl-color-border-subtle);
    }
    .pl-loading[data-variant="page"] {
      min-block-size: 50vh;
    }
    .pl-loading__spinner {
      --mdc-circular-progress-active-indicator-color: var(--pl-color-primary);
      --mat-progress-spinner-active-indicator-color: var(--pl-color-primary);
    }
    .pl-loading__label {
      color: var(--pl-color-text-muted);
      font-size: var(--pl-font-size-md);
    }
  `,
})
export class LoadingStateComponent implements OnInit {
  /** Translation key for the accessible name and visible label. */
  @Input() labelKey: string = LOADING_LABEL_KEY;
  /** Milliseconds to wait before the indicator is shown. 0 shows it immediately. */
  @Input() delayMs: number = DEFAULT_LOADING_DELAY_MS;
  @Input() variant: StateVariant = "card";

  protected readonly visible = signal(false);
  private readonly translate = inject(UI_TRANSLATE);
  private readonly destroyRef = inject(DestroyRef);

  protected get label(): string {
    return this.translate(this.labelKey);
  }

  ngOnInit(): void {
    if (!(this.delayMs > 0)) {
      this.visible.set(true);
      return;
    }
    const handle = setTimeout(() => {
      this.visible.set(true);
    }, this.delayMs);
    this.destroyRef.onDestroy(() => {
      clearTimeout(handle);
    });
  }
}
