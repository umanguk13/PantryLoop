// PL-001 task 28.3, Requirements 4.3 and 4.4: build-time environments hold only the four
// non-deployment flags, and no API base URL or URL-like value.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { environment as development } from "./environment.ts";
import { environment as production } from "./environment.production.ts";
import { environment as productionNative } from "./environment.production-native.ts";

// The `test` target runs with the project directory (apps/frontend/web) as cwd.
const dir = join(process.cwd(), "src", "environments") + "/";
const ALLOWED = [
  "devToolsEnabled",
  "platformTarget",
  "production",
  "serviceWorkerEnabled",
];

describe("build environments", () => {
  test.each([
    ["development", development],
    ["production", production],
    ["production-native", productionNative],
  ])("%s exposes only the non-deployment flags", (_name, env) => {
    expect(Object.keys(env).sort()).toEqual(ALLOWED);
    for (const value of Object.values(env)) {
      expect(
        typeof value === "boolean" ||
          ["web", "capacitor", "electron"].includes(String(value)),
      ).toBe(true);
    }
  });

  test("no environment source contains an apiBaseUrl-like key or URL", () => {
    const files = readdirSync(dir).filter(
      (f) => /^environment.*\.ts$/.test(f) && !f.endsWith(".test.ts"),
    );
    expect(files.length).toBeGreaterThanOrEqual(4);
    for (const f of files) {
      // Comments may explain the rule; only code is checked.
      const text = readFileSync(dir + f, "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/\/\/.*$/gm, "");
      expect(text, f).not.toMatch(
        /api|base.?url|endpoint|https?:|supabase|gateway/i,
      );
    }
  });

  test("service worker is enabled on web production only; dev tools only in development", () => {
    expect(development).toMatchObject({
      serviceWorkerEnabled: false,
      devToolsEnabled: true,
      production: false,
    });
    expect(production).toMatchObject({
      serviceWorkerEnabled: true,
      devToolsEnabled: false,
      platformTarget: "web",
    });
    expect(productionNative).toMatchObject({
      serviceWorkerEnabled: false,
      devToolsEnabled: false,
    });
  });
});
