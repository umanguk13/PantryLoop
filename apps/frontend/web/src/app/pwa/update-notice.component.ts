import {
  ChangeDetectionStrategy,
  Component,
  inject,
  type Signal,
} from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { TranslocoService } from "@jsverse/transloco";
import { catchError, of } from "rxjs";
import { AppUpdateService } from "./app-update.service.ts";

/**
 * Non-blocking update notice and unrecoverable-state reload prompt (Requirements 22.3, 22.4).
 *
 * It sits in the Shell banner slot, so it never covers the page or traps focus. The `status` live
 * region is always in the DOM, so added text is announced politely. The notice has no timer: the
 * update is applied only on the button or after sign-out.
 *
 * i18n-used: shell.updateAvailable, shell.updateReload, shell.updateUnsavedInput
 * i18n-used: shell.unrecoverableMessage, shell.unrecoverableReload
 */
@Component({
  selector: "pl-update-notice",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="pl-update-notice" role="status" aria-live="polite">
      @if (updates.unrecoverable()) {
        <span>{{ unrecoverableMessage() }}</span>
        <button type="button" (click)="updates.reloadNow()">
          {{ unrecoverableReload() }}
        </button>
      } @else if (updates.updateReady()) {
        <span>{{ updateAvailable() }}</span>
        <button type="button" (click)="apply()">
          {{ updateReload() }}
        </button>
        @if (updates.blockedByUnsavedInput()) {
          <span>{{ updateUnsavedInput() }}</span>
        }
      }
    </div>
  `,
  styles: `
    :host {
      display: block;
    }
    .pl-update-notice:empty {
      display: none;
    }
    .pl-update-notice {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--pl-space-2);
      padding: var(--pl-space-2) var(--pl-space-4);
      color: var(--pl-color-text);
      background: var(--pl-color-surface-alt);
      border-block-start: 1px solid var(--pl-color-border);
      font-size: var(--pl-font-size-sm);
    }
  `,
})
export class UpdateNoticeComponent {
  protected readonly updates = inject(AppUpdateService);
  private readonly transloco = inject(TranslocoService);

  protected readonly updateAvailable = this.label("updateAvailable");
  protected readonly updateReload = this.label("updateReload");
  protected readonly updateUnsavedInput = this.label("updateUnsavedInput");
  protected readonly unrecoverableMessage = this.label("unrecoverableMessage");
  protected readonly unrecoverableReload = this.label("unrecoverableReload");
  constructor() {
    this.updates.start();
  }

  private label(key: string): Signal<string> {
    return toSignal(
      this.transloco
        .selectTranslate(key, {}, { scope: "shell" })
        .pipe(catchError(() => of(`shell.${key}`))),
      { initialValue: "" },
    );
  }
  protected apply(): void {
    void this.updates.applyUpdate();
  }
}
