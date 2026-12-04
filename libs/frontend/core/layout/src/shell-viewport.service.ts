import { DOCUMENT } from "@angular/common";
import { DestroyRef, Injectable, inject } from "@angular/core";
import { WINDOW_INFO } from "@pantryloop/frontend/core/platform";
import { SHELL_LAYOUT_BREAKPOINTS } from "./shell-layout.ts";
import {
  applySafeAreaInsets,
  clearSafeAreaInsets,
  observeBottomNavigation,
} from "./viewport-insets.ts";

/**
 * Applies platform window facts to CSS custom properties on the document root (Requirement 7.6):
 * `--pl-safe-area-top|right|bottom|left` from the optional `WINDOW_INFO` port, and the compact
 * bottom-bar height with `scroll-padding-block-end` (Requirement 7.5, focus not obscured). The
 * Shell stylesheet reads the variables, so no feature code branches on the platform.
 *
 * Without the port (or when it reports 0 for a side) the variable is absent and the stylesheet uses
 * `env(safe-area-inset-*)`. `start` is idempotent; everything is undone when the root injector is
 * destroyed.
 */
// @no-session-data: viewport size only
@Injectable({ providedIn: "root" })
export class ShellViewportService {
  private readonly windowInfo = inject(WINDOW_INFO, { optional: true });
  private readonly document = inject(DOCUMENT);
  private readonly cleanups: (() => void)[] = [];
  private started = false;

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.cleanups.splice(0).forEach((cleanup) => {
        cleanup();
      });
    });
  }

  /** Starts publishing insets. `navigation` is the Shell's `nav` element. */
  start(navigation: HTMLElement): void {
    if (this.started) return;
    this.started = true;
    const root = this.document.documentElement;
    const view = this.document.defaultView;

    const port = this.windowInfo;
    if (port !== null) {
      applySafeAreaInsets(root, port.getInfo().safeArea);
      const off = port.onChange((info) => {
        applySafeAreaInsets(root, info.safeArea);
      });
      this.cleanups.push(() => {
        off();
        clearSafeAreaInsets(root);
      });
    }
    if (view !== null) {
      this.cleanups.push(
        observeBottomNavigation(
          navigation,
          root,
          view,
          SHELL_LAYOUT_BREAKPOINTS.medium,
        ),
      );
    }
  }
}
