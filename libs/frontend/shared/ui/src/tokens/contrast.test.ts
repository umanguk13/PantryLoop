import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Requirement 9.7: automated contrast-ratio check over every foreground/background token pair
 * for the light and dark themes. Forced-colors uses system colors and is excluded.
 * Thresholds: text >= 4.5:1, large text and interface components >= 3:1.
 */

const dir = dirname(fileURLToPath(import.meta.url));
const tokensCss = readFileSync(resolve(dir, "tokens.css"), "utf8");
const themeCss = readFileSync(resolve(dir, "theme.css"), "utf8");

type Kind = "text" | "large" | "ui";
interface Pair {
  readonly name: string;
  readonly fg: string;
  readonly bg: string;
  readonly kind: Kind;
}

const THRESHOLD: Record<Kind, number> = { text: 4.5, large: 3, ui: 3 };

/** Explicit pair table. Every entry is checked in both themes. */
const PAIRS: readonly Pair[] = [
  { name: "body text on surface", fg: "text", bg: "surface", kind: "text" },
  {
    name: "body text on surface-alt",
    fg: "text",
    bg: "surface-alt",
    kind: "text",
  },
  {
    name: "on-surface on surface",
    fg: "on-surface",
    bg: "surface",
    kind: "text",
  },
  {
    name: "on-surface on surface-alt",
    fg: "on-surface",
    bg: "surface-alt",
    kind: "text",
  },
  {
    name: "muted text on surface",
    fg: "text-muted",
    bg: "surface",
    kind: "text",
  },
  {
    name: "muted text on surface-alt",
    fg: "text-muted",
    bg: "surface-alt",
    kind: "text",
  },
  {
    name: "inverse text on text",
    fg: "text-inverse",
    bg: "text",
    kind: "text",
  },
  {
    name: "on-primary on primary",
    fg: "on-primary",
    bg: "primary",
    kind: "text",
  },
  {
    name: "on-primary on primary-hover",
    fg: "on-primary",
    bg: "primary-hover",
    kind: "text",
  },
  { name: "on-error on error", fg: "on-error", bg: "error", kind: "text" },
  { name: "error text on surface", fg: "error", bg: "surface", kind: "text" },
  {
    name: "success text on surface",
    fg: "success",
    bg: "surface",
    kind: "text",
  },
  {
    name: "warning text on surface",
    fg: "warning",
    bg: "surface",
    kind: "text",
  },
  { name: "info text on surface", fg: "info", bg: "surface", kind: "text" },
  {
    name: "error text on surface-alt",
    fg: "error",
    bg: "surface-alt",
    kind: "text",
  },
  {
    name: "success text on surface-alt",
    fg: "success",
    bg: "surface-alt",
    kind: "text",
  },
  {
    name: "warning text on surface-alt",
    fg: "warning",
    bg: "surface-alt",
    kind: "text",
  },
  {
    name: "info text on surface-alt",
    fg: "info",
    bg: "surface-alt",
    kind: "text",
  },
  {
    name: "disabled text on disabled surface",
    fg: "disabled",
    bg: "disabled-surface",
    kind: "large",
  },
  {
    name: "large heading on surface",
    fg: "text",
    bg: "surface",
    kind: "large",
  },
  {
    name: "control border on surface",
    fg: "border",
    bg: "surface",
    kind: "ui",
  },
  {
    name: "control border on surface-alt",
    fg: "border",
    bg: "surface-alt",
    kind: "ui",
  },
  {
    name: "focus ring on surface",
    fg: "focus-ring",
    bg: "surface",
    kind: "ui",
  },
  {
    name: "focus ring on surface-alt",
    fg: "focus-ring",
    bg: "surface-alt",
    kind: "ui",
  },
  {
    name: "primary control on surface",
    fg: "primary",
    bg: "surface",
    kind: "ui",
  },
  {
    name: "primary control on surface-alt",
    fg: "primary",
    bg: "surface-alt",
    kind: "ui",
  },
  {
    name: "error indicator on surface",
    fg: "error",
    bg: "surface",
    kind: "ui",
  },
  {
    name: "success indicator on surface",
    fg: "success",
    bg: "surface",
    kind: "ui",
  },
  {
    name: "warning indicator on surface",
    fg: "warning",
    bg: "surface",
    kind: "ui",
  },
  { name: "info indicator on surface", fg: "info", bg: "surface", kind: "ui" },
];

/** Color tokens that are intentionally not part of any pair. */
const EXEMPT: Readonly<Record<string, string>> = {
  "border-subtle":
    "decorative divider, not required to identify a component (WCAG 1.4.11)",
  scrim:
    "translucent overlay; resulting contrast depends on content beneath it",
  shadow: "translucent decoration; never carries information",
};

function block(css: string, selector: string): string {
  const start = css.indexOf(selector);
  if (start < 0) throw new Error(`selector not found: ${selector}`);
  const open = css.indexOf("{", start);
  const close = css.indexOf("}", open);
  return css.slice(open + 1, close);
}

function colorTokens(body: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const m of body.matchAll(/--pl-color-([a-z-]+):\s*([^;]+);/g)) {
    map.set(m[1] as string, (m[2] as string).trim());
  }
  return map;
}

const light = colorTokens(block(tokensCss, ":root {"));
const dark = colorTokens(block(themeCss, ':root[data-theme="dark"]'));
const themes: ReadonlyArray<readonly [string, Map<string, string>]> = [
  ["light", light],
  ["dark", new Map([...light, ...dark])],
];

function channel(v: number): number {
  const s = v / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) throw new Error(`opaque #rrggbb color expected, got "${hex}"`);
  const n = parseInt(m[1] as string, 16);
  return (
    0.2126 * channel((n >> 16) & 255) +
    0.7152 * channel((n >> 8) & 255) +
    0.0722 * channel(n & 255)
  );
}

function ratio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [
    number,
    number,
  ];
  return (hi + 0.05) / (lo + 0.05);
}

function value(theme: Map<string, string>, token: string): string {
  const v = theme.get(token);
  if (v === undefined) throw new Error(`token --pl-color-${token} missing`);
  return v;
}

describe("contrast ratios (Requirement 9.7)", () => {
  for (const [themeName, theme] of themes) {
    describe(`${themeName} theme`, () => {
      it.each(PAIRS.map((p) => [p.name, p] as const))("%s", (_n, p) => {
        const r = ratio(value(theme, p.fg), value(theme, p.bg));
        expect(
          r,
          `${p.fg} (${value(theme, p.fg)}) on ${p.bg} (${value(theme, p.bg)}) = ${r.toFixed(2)}`,
        ).toBeGreaterThanOrEqual(THRESHOLD[p.kind]);
      });
    });
  }

  it("dark theme overrides every light color token, so pairs never mix themes", () => {
    for (const token of light.keys()) {
      expect(dark.has(token), `dark theme missing --pl-color-${token}`).toBe(
        true,
      );
    }
  });

  it("the prefers-color-scheme dark block matches the explicit dark theme", () => {
    const media = colorTokens(block(themeCss, ":root:not([data-theme])"));
    expect([...media.entries()].sort()).toEqual([...dark.entries()].sort());
  });
});

describe("contrast pair coverage", () => {
  const used = new Set(PAIRS.flatMap((p) => [p.fg, p.bg]));

  it("every --pl-color-* token is in at least one pair or explicitly exempted", () => {
    const uncovered = [...light.keys()].filter(
      (t) => !used.has(t) && !(t in EXEMPT),
    );
    expect(uncovered).toEqual([]);
  });

  it("every pair and exemption refers to an existing token, and exemptions are not also paired", () => {
    for (const p of PAIRS) {
      expect(light.has(p.fg), p.fg).toBe(true);
      expect(light.has(p.bg), p.bg).toBe(true);
    }
    for (const t of Object.keys(EXEMPT)) {
      expect(light.has(t), t).toBe(true);
      expect(used.has(t), `${t} is exempt but paired`).toBe(false);
    }
  });
});
