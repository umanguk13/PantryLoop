/**
 * Shell stylesheet (Requirements 7.1, 7.5, 7.6). Kept as a plain string so the Shell component and
 * the real-browser layout harness (`e2e/`) use the same CSS. Only `--pl-*` tokens are used.
 *
 * Media-query widths repeat `SHELL_LAYOUT_BREAKPOINTS` (CSS cannot read custom properties) and a
 * test keeps both in step.
 *
 * Layouts: compact is a bottom bar, medium (600px) a side rail, expanded (900px) a side navigation
 * and large (1200px) a wider side navigation. Content reflows, so `main` never needs horizontal
 * scrolling at 320 CSS px or at 200% zoom (a 640px window at 200% is a 320 CSS px layout).
 *
 * Safe areas: `--pl-safe-area-<side>` is set by `ShellViewportService` from the platform
 * `WINDOW_INFO` port only when an adapter reports a non-zero inset. Otherwise the CSS `env()`
 * value is used, and 0 when neither exists.
 *
 * Focus not obscured (WCAG 2.4.11): in the compact layout the bottom bar is sticky. The service
 * measures it and sets `scroll-padding-block-end` on the root, so the browser scrolls a focused
 * element above the bar.
 */
export const SHELL_STYLES = `
    :host {
      --pl-shell-safe-top: var(--pl-safe-area-top, env(safe-area-inset-top, 0px));
      --pl-shell-safe-right: var(
        --pl-safe-area-right,
        env(safe-area-inset-right, 0px)
      );
      --pl-shell-safe-bottom: var(
        --pl-safe-area-bottom,
        env(safe-area-inset-bottom, 0px)
      );
      --pl-shell-safe-left: var(
        --pl-safe-area-left,
        env(safe-area-inset-left, 0px)
      );
      display: block;
      color: var(--pl-color-text);
      background: var(--pl-color-surface-alt);
      font-family: var(--pl-font-family-base);
      font-size: var(--pl-font-size-md);
      line-height: var(--pl-line-height-base);
    }

    /* Skip link: first focusable element, visible only while focused. */
    .pl-shell__skip {
      position: absolute;
      inset-block-start: var(--pl-space-2);
      inset-inline-start: var(--pl-space-2);
      z-index: var(--pl-z-index-overlay);
      min-block-size: 24px;
      padding: var(--pl-space-2) var(--pl-space-4);
      color: var(--pl-color-on-primary);
      background: var(--pl-color-primary);
      border-radius: var(--pl-radius-sm);
      transform: translateY(-300%);
    }
    .pl-shell__skip:focus-visible {
      transform: none;
      outline: 2px solid var(--pl-color-focus-ring);
      outline-offset: 2px;
    }

    /* Compact (below the medium breakpoint): bottom bar. */
    .pl-shell {
      display: grid;
      min-block-size: 100dvh;
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: auto 1fr auto auto;
      grid-template-areas:
        "header"
        "main"
        "footer"
        "nav";
      background: var(--pl-color-surface-alt);
    }
    .pl-shell__header {
      grid-area: header;
      min-inline-size: 0;
      padding-block-start: var(--pl-shell-safe-top);
      padding-inline: var(--pl-shell-safe-left) var(--pl-shell-safe-right);
      border-block-end: 1px solid var(--pl-color-border-subtle);
      background: var(--pl-color-surface);
      box-shadow: var(--pl-elevation-1);
    }
    .pl-shell__bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: var(--pl-space-2) var(--pl-space-4);
      padding: var(--pl-space-2) var(--pl-space-4);
      margin-inline: auto;
      max-inline-size: 100rem;
    }
    .pl-shell__brand {
      display: inline-flex;
      align-items: center;
      min-block-size: 24px;
      color: var(--pl-color-primary);
      font-size: var(--pl-font-size-lg);
      font-weight: var(--pl-font-weight-bold);
      text-decoration: none;
    }
    .pl-shell__actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--pl-space-2) var(--pl-space-4);
      min-inline-size: 0;
    }
    .pl-shell__notifications {
      color: var(--pl-color-text-muted);
      font-size: var(--pl-font-size-sm);
    }
    .pl-shell__language {
      display: inline-flex;
      align-items: center;
      gap: var(--pl-space-2);
    }
    .pl-shell__language-select {
      min-block-size: 24px;
      max-inline-size: 100%;
      padding: var(--pl-space-1) var(--pl-space-2);
      color: var(--pl-color-text);
      background: var(--pl-color-surface);
      border: 1px solid var(--pl-color-border);
      border-radius: var(--pl-radius-sm);
      font: inherit;
    }

    .pl-shell__nav {
      grid-area: nav;
      position: sticky;
      inset-block-end: 0;
      z-index: var(--pl-z-index-sticky);
      min-inline-size: 0;
      overflow-x: auto;
      padding-block-end: var(--pl-shell-safe-bottom);
      padding-inline: var(--pl-shell-safe-left) var(--pl-shell-safe-right);
      background: var(--pl-color-surface);
      border-block-start: 1px solid var(--pl-color-border-subtle);
      box-shadow: var(--pl-elevation-1);
    }
    .pl-shell__nav-list {
      display: flex;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .pl-shell__nav-item {
      flex: 1 1 0;
      min-inline-size: 4.5rem;
    }
    .pl-shell__nav-link {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: var(--pl-space-1);
      min-block-size: 24px;
      padding: var(--pl-space-2);
      color: var(--pl-color-text);
      font-size: var(--pl-font-size-xs);
      text-align: center;
      text-decoration: none;
      overflow-wrap: anywhere;
      border-radius: var(--pl-radius-md);
    }
    .pl-shell__nav-link:hover {
      background: var(--pl-color-surface-alt);
    }
    .pl-shell__nav-link--active {
      color: var(--pl-color-primary);
      font-weight: var(--pl-font-weight-bold);
      box-shadow: inset 0 -3px 0 var(--pl-color-primary);
      background: var(--pl-color-surface-alt);
    }
    .pl-shell__icon {
      flex: none;
      inline-size: 1.5rem;
      block-size: 1.5rem;
      border: 2px solid currentcolor;
      border-radius: var(--pl-radius-sm);
    }

    .pl-shell__main {
      grid-area: main;
      min-inline-size: 0;
      box-sizing: border-box;
      inline-size: 100%;
      max-inline-size: 88rem;
      margin: var(--pl-space-4) auto;
      padding: var(--pl-space-4);
      padding-inline: max(var(--pl-space-4), var(--pl-shell-safe-left))
        max(var(--pl-space-4), var(--pl-shell-safe-right));
      overflow-wrap: anywhere;
      background: var(--pl-color-surface);
      border: 1px solid var(--pl-color-border-subtle);
      border-radius: var(--pl-radius-lg);
      box-shadow: var(--pl-elevation-1);
    }
    .pl-shell__heading {
      margin: 0 0 var(--pl-space-4);
      font-size: var(--pl-font-size-xl);
      line-height: var(--pl-line-height-tight);
    }
    .pl-shell__loading {
      margin: 0 0 var(--pl-space-4);
      color: var(--pl-color-text-muted);
    }
    .pl-shell__footer {
      grid-area: footer;
      min-inline-size: 0;
      padding: var(--pl-space-3) var(--pl-space-4);
      padding-inline: max(var(--pl-space-4), var(--pl-shell-safe-left))
        max(var(--pl-space-4), var(--pl-shell-safe-right));
      color: var(--pl-color-text-muted);
      font-size: var(--pl-font-size-sm);
      border-block-start: 1px solid var(--pl-color-border-subtle);
      background: var(--pl-color-surface-alt);
    }

    /* Visible focus for every interactive shell element. */
    .pl-shell a:focus-visible,
    .pl-shell select:focus-visible,
    .pl-shell__main:focus-visible,
    .pl-shell__heading:focus-visible {
      outline: 2px solid var(--pl-color-focus-ring);
      outline-offset: 2px;
    }

    .pl-shell__live {
      position: absolute;
      inline-size: 1px;
      block-size: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }

    /* Medium (breakpoint sm, 600px): side rail with icons over short labels. */
    @media (min-width: 600px) {
      .pl-shell {
        grid-template-columns: 5.5rem minmax(0, 1fr);
        grid-template-rows: auto 1fr auto;
        grid-template-areas:
          "header header"
          "nav main"
          "nav footer";
      }
      .pl-shell__nav {
        position: sticky;
        inset-block-start: 0;
        inset-block-end: auto;
        align-self: start;
        overflow-x: visible;
        padding-inline: var(--pl-shell-safe-left) 0;
        border-block-start: 0;
        border-inline-end: 1px solid var(--pl-color-border-subtle);
        background: var(--pl-color-surface);
        box-shadow: none;
      }
      .pl-shell__nav-list {
        flex-direction: column;
      }
      .pl-shell__nav-item {
        flex: none;
        min-inline-size: 0;
      }
      /* The rail already clears the left inset. */
      .pl-shell__main,
      .pl-shell__footer {
        padding-inline: var(--pl-space-4)
          max(var(--pl-space-4), var(--pl-shell-safe-right));
      }
    }

    /* Expanded (breakpoint md, 900px): side navigation with icon beside label. */
    @media (min-width: 900px) {
      .pl-shell {
        grid-template-columns: 14rem minmax(0, 1fr);
      }
      .pl-shell__nav-link {
        flex-direction: row;
        gap: var(--pl-space-3);
        padding: var(--pl-space-3) var(--pl-space-4);
        font-size: var(--pl-font-size-md);
        text-align: start;
      }
      .pl-shell__nav-link--active {
        box-shadow: inset 3px 0 0 var(--pl-color-primary);
      }
      .pl-shell__main {
        padding-block: var(--pl-space-5);
        padding-inline: var(--pl-space-5)
          max(var(--pl-space-5), var(--pl-shell-safe-right));
      }
    }

    /* Large (breakpoint lg, 1200px): wider side navigation and roomier content. */
    @media (min-width: 1200px) {
      .pl-shell {
        grid-template-columns: 16rem minmax(0, 1fr);
      }
      .pl-shell__main {
        padding-block: var(--pl-space-6);
        padding-inline: var(--pl-space-6)
          max(var(--pl-space-6), var(--pl-shell-safe-right));
      }
    }

    @media (prefers-reduced-motion: no-preference) {
      .pl-shell__skip {
        transition: transform var(--pl-motion-duration-fast)
          var(--pl-motion-easing-standard);
      }
    }
`;
