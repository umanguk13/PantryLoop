import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { BREAKPOINTS, TOKEN_PREFIX, token } from "./tokens.ts";

const here = dirname(fileURLToPath(import.meta.url));
const frontendRoot = resolve(here, "../../../.."); // libs/frontend
const tokensCss = readFileSync(resolve(here, "tokens.css"), "utf8");

const defined = new Set(
  [...tokensCss.matchAll(/^\s*(--pl-[\w-]+)\s*:/gm)].map((m) => m[1] as string),
);

const NAMED_COLORS = [
  "white",
  "black",
  "red",
  "green",
  "blue",
  "yellow",
  "orange",
  "purple",
  "pink",
  "gray",
  "grey",
  "silver",
  "maroon",
  "navy",
  "teal",
  "lime",
  "aqua",
  "fuchsia",
  "olive",
  "brown",
  "gold",
  "cyan",
  "magenta",
];
const COLOR_FUNCTION =
  /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix)\(/i;
const HEX = /#[0-9a-f]{3,8}\b/i;
const NAMED = new RegExp(
  `(?:^|[\\s,(])(?:${NAMED_COLORS.join("|")})(?=$|[\\s,;)])`,
  "i",
);

/** Returns the declaration values in a stylesheet that contain a literal color. */
export function findLiteralColors(css: string): string[] {
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const hits: string[] = [];
  for (const m of stripped.matchAll(/([\w-]+)\s*:\s*([^;{}]+)(?=[;}]|$)/g)) {
    const prop = m[1] as string;
    const value = (m[2] as string).trim();
    if (prop.startsWith("--") && !value) continue;
    const withoutVars = value.replace(/var\([^)]*\)/g, "");
    const colorProp =
      /color|background|border|outline|fill|stroke|shadow|caret|accent/i.test(
        prop,
      ) || prop.startsWith("--");
    if (
      HEX.test(withoutVars) ||
      COLOR_FUNCTION.test(withoutVars) ||
      (colorProp && NAMED.test(withoutVars))
    ) {
      hits.push(`${prop}: ${value}`);
    }
  }
  return hits;
}

/** Collects stylesheet text from .css/.scss files and inline `styles` of components, excluding token files. */
function componentStylesheets(
  dir: string,
  out: { file: string; css: string }[] = [],
) {
  for (const name of readdirSync(dir)) {
    if (["node_modules", "coverage", "dist", "fonts"].includes(name)) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      componentStylesheets(full, out);
      continue;
    }
    const rel = relative(frontendRoot, full).split("\\").join("/");
    if (/shared\/ui\/src\/tokens\//.test(rel)) continue;
    if (/\.(css|scss)$/.test(name))
      out.push({ file: rel, css: readFileSync(full, "utf8") });
    else if (/\.ts$/.test(name) && !/\.test\.ts$/.test(name)) {
      const source = readFileSync(full, "utf8");
      for (const m of source.matchAll(/styles\s*:\s*\[?\s*`([^`]*)`/g)) {
        out.push({ file: rel, css: m[1] as string });
      }
    }
  }
  return out;
}

describe("Design_Tokens (Requirement 9.1)", () => {
  it("uses --pl- as the canonical prefix", () => {
    expect(TOKEN_PREFIX).toBe("--pl-");
    expect(token("space-1")).toBe("var(--pl-space-1)");
    expect([...defined].every((n) => n.startsWith(TOKEN_PREFIX))).toBe(true);
  });

  it.each([
    "color",
    "space",
    "font-family",
    "font-size",
    "radius",
    "elevation",
    "motion",
    "z-index",
    "breakpoint",
  ])("defines %s tokens", (category) => {
    expect([...defined].some((n) => n.startsWith(`--pl-${category}-`))).toBe(
      true,
    );
  });

  it("provides the names the forms library already uses", () => {
    for (const name of [
      "--pl-space-1",
      "--pl-color-text",
      "--pl-color-text-muted",
      "--pl-color-error",
      "--pl-font-weight-medium",
    ]) {
      expect(defined.has(name), name).toBe(true);
    }
  });

  it("keeps TypeScript breakpoints equal to the CSS breakpoint tokens", () => {
    for (const [name, px] of Object.entries(BREAKPOINTS)) {
      expect(tokensCss).toContain(`--pl-breakpoint-${name}: ${px}px;`);
    }
  });

  it("only references tokens that are defined", () => {
    const missing: string[] = [];
    for (const { file, css } of componentStylesheets(frontendRoot)) {
      for (const m of css.matchAll(/var\(\s*(--pl-[\w-]+)/g)) {
        if (!defined.has(m[1] as string)) missing.push(`${file}: ${m[1]}`);
      }
    }
    expect(missing).toEqual([]);
  });
});

describe("placeholder brand manifest (Requirement 9.6)", () => {
  interface Entry {
    name: string;
    kind: string;
    status: string;
    plannedTask?: string | null;
  }
  const manifest = JSON.parse(
    readFileSync(resolve(here, "brand-placeholders.json"), "utf8"),
  ) as { description: string; tokens: Entry[]; assets: Entry[] };
  const themeCss = readFileSync(resolve(here, "theme.css"), "utf8");
  const brandTokens = [...defined].filter((n) =>
    /^--pl-(color|brand)-/.test(n),
  );
  const themeBrandTokens = [
    ...themeCss.matchAll(/^\s*(--pl-(?:color|brand)-[\w-]+)\s*:/gm),
  ].map((m) => m[1] as string);

  it("lists every brand-related token and marks it placeholder", () => {
    const byName = new Map(manifest.tokens.map((t) => [t.name, t]));
    for (const name of [...brandTokens, ...themeBrandTokens]) {
      expect(byName.get(name)?.status, name).toBe("placeholder");
    }
  });

  it("lists no token that is not defined in tokens.css", () => {
    expect(
      manifest.tokens.map((t) => t.name).filter((n) => !defined.has(n)),
    ).toEqual([]);
  });

  it("covers logo and icon-set tokens and assets, all placeholder", () => {
    const kinds = new Set(
      [...manifest.tokens, ...manifest.assets].map((e) => e.kind),
    );
    expect(kinds.has("logo")).toBe(true);
    expect(kinds.has("icon-set")).toBe(true);
    expect(kinds.has("palette")).toBe(true);
    expect(manifest.assets.every((a) => a.status === "placeholder")).toBe(true);
  });

  it("notes that task 31.1 adds the web manifest icons", () => {
    expect(manifest.description).toContain("31.1");
    expect(
      manifest.assets
        .filter((a) => a.kind === "web-manifest-icon")
        .every((a) => a.plannedTask === "31.1"),
    ).toBe(true);
  });

  it("carries explicit PLACEHOLDER markers in tokens.css and theme.css", () => {
    expect(tokensCss).toMatch(/PLACEHOLDER palette/);
    expect(tokensCss).toMatch(/PLACEHOLDER logo/);
    expect(tokensCss).toMatch(/PLACEHOLDER icon set/);
    expect(tokensCss).toContain("brand-placeholders.json");
    expect(themeCss).toMatch(/PLACEHOLDER/);
    expect(themeCss).toContain("brand-placeholders.json");
  });
});

describe("no literal color outside token files (Requirement 9.1)", () => {
  it("detects literal colors in sample stylesheets", () => {
    expect(findLiteralColors(".a { color: #fff; }")).toHaveLength(1);
    expect(
      findLiteralColors(".a { background: rgb(0 0 0 / 0.5); }"),
    ).toHaveLength(1);
    expect(findLiteralColors(".a { border: 1px solid red; }")).toHaveLength(1);
    expect(
      findLiteralColors(".a { color: var(--pl-color-text, #000); }"),
    ).toHaveLength(0);
    expect(
      findLiteralColors(
        ".a { color: var(--pl-color-text); background: transparent; }",
      ),
    ).toHaveLength(0);
    expect(findLiteralColors("/* #fff */ .a { margin: 0; }")).toHaveLength(0);
  });

  it("token files are the only place with literal colors", () => {
    expect(findLiteralColors(tokensCss).length).toBeGreaterThan(0);
    expect(
      findLiteralColors(
        readFileSync(resolve(here, "material-bridge.css"), "utf8"),
      ),
    ).toEqual([]);
    expect(
      findLiteralColors(readFileSync(resolve(here, "../styles.css"), "utf8")),
    ).toEqual([]);
  });

  it("no component stylesheet in libs/frontend contains a literal color", () => {
    const sheets = componentStylesheets(frontendRoot);
    expect(sheets.length).toBeGreaterThan(0);
    const offenders = sheets.flatMap(({ file, css }) =>
      findLiteralColors(css).map((h) => `${file}: ${h}`),
    );
    expect(offenders).toEqual([]);
  });
});
