import { DOCUMENT } from "@angular/common";
import {
  ChangeDetectionStrategy,
  Component,
  Input,
  inject,
  signal,
} from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { TranslocoService } from "@jsverse/transloco";
import type { ApiError } from "@pantryloop/frontend/shared/models";
import {
  ButtonComponent,
  ErrorStateComponent,
  UI_TRANSLATE,
} from "@pantryloop/frontend/shared/ui";
import { catchError, map, of } from "rxjs";
import { ErrorNoticeService } from "./error-notice.service.ts";

// i18n-used: ui.state.error.supportReference, ui.state.error.copy, ui.state.error.copied
// i18n-used: ui.errors.unknown
export const SUPPORT_REFERENCE_KEY = "ui.state.error.supportReference";
export const COPY_REFERENCE_KEY = "ui.state.error.copy";
export const COPIED_REFERENCE_KEY = "ui.state.error.copied";

/** Fixed, generic error. The failure itself is never described to the user (Requirement 8.7). */
const GENERIC_ERROR: ApiError = {
  kind: "unknown",
  code: "UI_ERROR",
  retryable: true,
  i18nKey: "ui.errors.unknown",
};

/**
 * Generic error notice that replaces the route outlet (Requirements 8.1, 8.6, 8.7).
 * It shows a fixed translated message, a retry action and a support reference that holds only the
 * correlation ID. Messages, stacks and request data are never passed to it.
 */
@Component({
  selector: "pl-error-notice",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ErrorStateComponent, ButtonComponent],
  template: `
    @if (ready()) {
      <pl-error-state
        variant="page"
        [error]="error"
        [headingLevel]="2"
        (retry)="notices.retry()"
      >
        <p class="pl-error-notice__reference">
          <span>{{ translate(supportReferenceKey) }}</span>
          <code class="pl-error-notice__id" data-testid="support-reference">{{
            correlationId
          }}</code>
        </p>
        <pl-button variant="text" (click)="copy()">{{
          translate(copyKey)
        }}</pl-button>
        <span class="pl-error-notice__copied" role="status">{{
          copied() ? translate(copiedKey) : ""
        }}</span>
      </pl-error-state>
    }
  `,
  styles: `
    :host {
      display: block;
    }
    .pl-error-notice__reference {
      margin: 0;
      color: var(--pl-color-text-muted);
      font-size: var(--pl-font-size-md);
      overflow-wrap: anywhere;
    }
    .pl-error-notice__id {
      margin-inline-start: var(--pl-space-2);
      user-select: all;
    }
  `,
})
export class ErrorNoticeComponent {
  @Input({ required: true }) correlationId = "";

  protected readonly error = GENERIC_ERROR;
  protected readonly supportReferenceKey = SUPPORT_REFERENCE_KEY;
  protected readonly copyKey = COPY_REFERENCE_KEY;
  protected readonly copiedKey = COPIED_REFERENCE_KEY;
  protected readonly notices = inject(ErrorNoticeService);
  protected readonly translate = inject(UI_TRANSLATE);
  protected readonly copied = signal(false);
  private readonly document = inject(DOCUMENT);
  private readonly transloco = inject(TranslocoService);

  /**
   * The state components translate synchronously, so they render once the `ui` catalog is loaded.
   * A failed download still renders them, with the keys as text.
   */
  protected readonly ready = toSignal(
    this.transloco
      .selectTranslate("state.error.title", {}, { scope: "ui" })
      .pipe(
        map(() => true),
        catchError(() => of(true)),
      ),
    { initialValue: false },
  );

  /**
   * Copies the correlation ID. There is no clipboard platform port yet, so this uses the
   * browser clipboard through `DOCUMENT` and does nothing where it is missing or refused. The ID
   * stays visible and selectable either way.
   */
  protected async copy(): Promise<void> {
    const clipboard = this.document.defaultView?.navigator?.clipboard;
    if (clipboard === undefined) return;
    try {
      await clipboard.writeText(this.correlationId);
      this.copied.set(true);
    } catch {
      this.copied.set(false);
    }
  }
}
