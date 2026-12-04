// Validates: Requirements 7.5, 7.6
import { describe, expect, test, vi } from "vitest";
import { SHELL_LAYOUT_BREAKPOINTS } from "./shell-layout.ts";
import { SHELL_STYLES } from "./shell-styles.ts";
import {
  NAV_BLOCK_SIZE_PROPERTY,
  applyNavigationInset,
  applySafeAreaInsets,
  observeBottomNavigation,
} from "./viewport-insets.ts";

describe("applySafeAreaInsets", () => {
  test("sets px values for positive insets and removes the others", () => {
    const root = document.createElement("div");
    applySafeAreaInsets(root, { top: 44, right: 0, bottom: 34.567, left: -1 });
    expect(root.style.getPropertyValue("--pl-safe-area-top")).toBe("44px");
    expect(root.style.getPropertyValue("--pl-safe-area-bottom")).toBe(
      "34.57px",
    );
    expect(root.style.getPropertyValue("--pl-safe-area-right")).toBe("");
    expect(root.style.getPropertyValue("--pl-safe-area-left")).toBe("");
  });

  test("ignores non-finite values and clears a previous inset", () => {
    const root = document.createElement("div");
    applySafeAreaInsets(root, { top: 10, right: 0, bottom: 0, left: 0 });
    applySafeAreaInsets(root, {
      top: Number.NaN,
      right: 0,
      bottom: 0,
      left: 0,
    });
    expect(root.style.getPropertyValue("--pl-safe-area-top")).toBe("");
  });
});

describe("applyNavigationInset", () => {
  test("sets the bar height and scroll padding, and removes both for null", () => {
    const root = document.createElement("div");
    applyNavigationInset(root, 56);
    expect(root.style.getPropertyValue(NAV_BLOCK_SIZE_PROPERTY)).toBe("56px");
    expect(root.style.getPropertyValue("scroll-padding-block-end")).toBe(
      `var(${NAV_BLOCK_SIZE_PROPERTY})`,
    );
    applyNavigationInset(root, null);
    expect(root.style.getPropertyValue(NAV_BLOCK_SIZE_PROPERTY)).toBe("");
    expect(root.style.getPropertyValue("scroll-padding-block-end")).toBe("");
  });
});

describe("observeBottomNavigation", () => {
  test("publishes the height below the medium breakpoint only and cleans up", () => {
    const nav = document.createElement("nav");
    nav.getBoundingClientRect = () => ({ height: 60 }) as DOMRect;
    const root = document.createElement("div");
    let matches = false;
    let listener: () => void = () => undefined;
    const query = {
      get matches() {
        return matches;
      },
      addEventListener: (_: string, l: () => void) => {
        listener = l;
      },
      removeEventListener: vi.fn(),
    };
    const matchMedia = vi.fn(() => query as unknown as MediaQueryList);
    const stop = observeBottomNavigation(
      nav,
      root,
      { matchMedia },
      SHELL_LAYOUT_BREAKPOINTS.medium,
    );
    expect(matchMedia).toHaveBeenCalledWith(
      `(min-width: ${SHELL_LAYOUT_BREAKPOINTS.medium}px)`,
    );
    expect(root.style.getPropertyValue(NAV_BLOCK_SIZE_PROPERTY)).toBe("60px");
    matches = true;
    listener();
    expect(root.style.getPropertyValue(NAV_BLOCK_SIZE_PROPERTY)).toBe("");
    stop();
    expect(query.removeEventListener).toHaveBeenCalled();
  });
});

describe("SHELL_STYLES", () => {
  test("media queries equal the layout breakpoints and safe-area variables fall back to env()", () => {
    const widths = Array.from(
      SHELL_STYLES.matchAll(/@media \(min-width:\s*(\d+)px\)/g),
      (m) => Number(m[1]),
    );
    expect(widths).toEqual(Object.values(SHELL_LAYOUT_BREAKPOINTS));
    for (const side of ["top", "right", "bottom", "left"]) {
      expect(SHELL_STYLES).toContain(`--pl-safe-area-${side},`);
      expect(SHELL_STYLES).toContain(`env(safe-area-inset-${side}, 0px)`);
    }
  });
});
