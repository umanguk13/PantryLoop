import { Injectable, computed, inject, type Signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { NavigationEnd, Router } from "@angular/router";
import { sessionScopedSignal } from "@pantryloop/frontend/core/auth";

/** What the user may see. The correlation ID is the only value in it (Requirements 8.1, 8.7). */
export interface ErrorNotice {
  readonly correlationId: string;
}

/**
 * In-memory state of the route-outlet error notice (Requirement 8.6).
 *
 * Angular has no error boundary, so the Shell swaps its router outlet for the notice while this
 * service holds one. The notice is cleared on the next successful navigation. The retry URL is the
 * current router URL and never leaves memory: nothing is put in the address bar, storage or history.
 */
// @holds-session-data: the retry URL may name an organization resource, so it is cleared with the session
@Injectable({ providedIn: "root" })
export class ErrorNoticeService {
  private readonly router = inject(Router);
  private readonly state = sessionScopedSignal<{
    readonly correlationId: string;
    readonly retryUrl: string;
  } | null>(null, "error-notice");

  /** The notice to render, or `null` when the route outlet is shown. */
  readonly notice: Signal<ErrorNotice | null> = computed(() => {
    const current = this.state();
    return current === null ? null : { correlationId: current.correlationId };
  });

  constructor() {
    this.router.events.pipe(takeUntilDestroyed()).subscribe((event) => {
      if (event instanceof NavigationEnd) this.clear();
    });
  }

  show(correlationId: string, retryUrl: string): void {
    this.state.set({ correlationId, retryUrl });
  }

  clear(): void {
    this.state.set(null);
  }

  /**
   * Navigates to the same route again. The notice stays until that navigation succeeds, so a
   * second failure shows a new notice rather than a blank page.
   */
  async retry(): Promise<void> {
    const current = this.state();
    if (current === null) return;
    try {
      await this.router.navigateByUrl(current.retryUrl, {
        onSameUrlNavigation: "reload",
      });
    } catch {
      // The navigation error handler has already shown a new notice.
    }
  }
}
