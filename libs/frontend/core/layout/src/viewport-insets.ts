/**
 * Framework-free helpers that publish viewport facts as CSS custom properties on the document root
 * (Requirements 7.5, 7.6). `ShellViewportService` wires them to Angular and to the platform
 * `WINDOW_INFO` port. Feature code never reads a platform: it only uses the CSS variables.
 */

export interface SafeAreaValues {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

export const SAFE_AREA_PROPERTIES = {
  top: "--pl-safe-area-top",
  right: "--pl-safe-area-right",
  bottom: "--pl-safe-area-bottom",
  left: "--pl-safe-area-left",
} as const;

/** Height of the compact bottom bar, in px. Removed in the other layouts. */
export const NAV_BLOCK_SIZE_PROPERTY = "--pl-shell-nav-block-size";

/** Rounds to 2 decimals. Returns null for anything that is not a finite number above 0. */
function positive(value: number): number | null {
  if (!Number.isFinite(value) || value <= 0) return null;
  return Math.round(value * 100) / 100;
}

/**
 * Sets `--pl-safe-area-<side>` for every side with a positive inset. A side with no inset has the
 * property removed, so the stylesheet falls back to `env(safe-area-inset-<side>)` (web browsers
 * report their insets there, and the web adapter reports 0).
 */
export function applySafeAreaInsets(
  root: HTMLElement,
  safeArea: SafeAreaValues,
): void {
  for (const side of ["top", "right", "bottom", "left"] as const) {
    const px = positive(safeArea[side]);
    if (px === null) root.style.removeProperty(SAFE_AREA_PROPERTIES[side]);
    else root.style.setProperty(SAFE_AREA_PROPERTIES[side], `${px}px`);
  }
}

export function clearSafeAreaInsets(root: HTMLElement): void {
  applySafeAreaInsets(root, { top: 0, right: 0, bottom: 0, left: 0 });
}

/**
 * Sets the bottom-bar height and a matching `scroll-padding-block-end` on the root, so a focused
 * element scrolled into view stays above the sticky bar (WCAG 2.4.11 Focus Not Obscured). `null`
 * (no bottom bar) removes both.
 */
export function applyNavigationInset(
  root: HTMLElement,
  blockSize: number | null,
): void {
  const px = blockSize === null ? null : positive(blockSize);
  if (px === null) {
    root.style.removeProperty(NAV_BLOCK_SIZE_PROPERTY);
    root.style.removeProperty("scroll-padding-block-end");
    return;
  }
  root.style.setProperty(NAV_BLOCK_SIZE_PROPERTY, `${px}px`);
  root.style.setProperty(
    "scroll-padding-block-end",
    `var(${NAV_BLOCK_SIZE_PROPERTY})`,
  );
}

/**
 * Keeps `applyNavigationInset` in step with the navigation: while the viewport is below
 * `mediumMinWidth` (CSS px) the nav is a bottom bar and its measured height is published, and in
 * wider layouts the inset is removed. Re-measures on nav resize (label wrapping, zoom, safe area)
 * and on layout switch. Returns a cleanup function.
 */
export function observeBottomNavigation(
  nav: HTMLElement,
  root: HTMLElement,
  view: Pick<Window, "matchMedia"> & { ResizeObserver?: typeof ResizeObserver },
  mediumMinWidth: number,
): () => void {
  const query =
    typeof view.matchMedia === "function"
      ? view.matchMedia(`(min-width: ${mediumMinWidth}px)`)
      : null;
  const update = (): void => {
    const bottomBar = query !== null && !query.matches;
    applyNavigationInset(
      root,
      bottomBar ? nav.getBoundingClientRect().height : null,
    );
  };
  update();
  query?.addEventListener("change", update);
  const observer =
    typeof view.ResizeObserver === "function"
      ? new view.ResizeObserver(update)
      : null;
  observer?.observe(nav);
  return () => {
    query?.removeEventListener("change", update);
    observer?.disconnect();
    applyNavigationInset(root, null);
  };
}
