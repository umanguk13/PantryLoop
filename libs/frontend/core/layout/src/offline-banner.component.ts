import { ChangeDetectionStrategy, Component, inject } from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { TranslocoService } from "@jsverse/transloco";
import { catchError, of } from "rxjs";
import { ConnectivityService } from "./connectivity.service.ts";

/** i18n key (scope `shell`) of the banner text. */
export const OFFLINE_BANNER_KEY = "shell.offlineBanner";

/**
 * Persistent offline banner (Requirement 7.7).
 *
 * Shown while the Platform_Layer `NETWORK_STATUS` port reports no connectivity. It has no dismiss
 * control and disappears only when connectivity returns. The `status` live region is always in the
 * DOM, so the text is announced politely when it is added. Without a `NETWORK_STATUS` provider the
 * banner renders nothing.
 */
@Component({
  selector: "pl-offline-banner",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="pl-offline-banner" role="status" aria-live="polite">
      @if (!online()) {
        <span class="pl-offline-banner__text">{{ text() }}</span>
      }
    </div>
  `,
  styles: `
    :host {
      display: block;
    }
    .pl-offline-banner:empty {
      display: none;
    }
    .pl-offline-banner {
      padding: var(--pl-space-2) var(--pl-space-4);
      color: var(--pl-color-text);
      background: var(--pl-color-surface-alt);
      border-block-start: 1px solid var(--pl-color-border);
      font-size: var(--pl-font-size-sm);
    }
  `,
})
export class OfflineBannerComponent {
  private readonly transloco = inject(TranslocoService);

  /** `true` until the `NETWORK_STATUS` port reports no connectivity. */
  protected readonly online = inject(ConnectivityService).online;

  protected readonly text = toSignal(
    this.transloco
      .selectTranslate("offlineBanner", {}, { scope: "shell" })
      .pipe(catchError(() => of(OFFLINE_BANNER_KEY))),
    { initialValue: "" },
  );
}
