import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const dir = resolve(dirname(fileURLToPath(import.meta.url)), "fonts");
const css = readFileSync(resolve(dir, "fonts.css"), "utf8");
const faces = css.split("@font-face").slice(1);

describe("self-hosted fonts (Requirement 13.6)", () => {
  it("contains no http(s) or protocol-relative URLs", () => {
    expect(css).not.toMatch(/https?:\/\//i);
    expect(css).not.toMatch(/url\(\s*['"]?\/\//i);
    expect(css).not.toMatch(/@import/i);
  });

  it.each([
    ["Latin", "noto-sans-latin", "U+0000-00FF"],
    ["Devanagari", "noto-sans-devanagari", "U+0900-097F"],
    ["Gujarati", "noto-sans-gujarati-gujarati", "U+0A80-0AFF"],
  ])("has a unicode-range face for %s", (_script, file, range) => {
    const matching = faces.filter((f) => f.includes(file));
    expect(matching.length).toBeGreaterThan(0);
    for (const face of matching) {
      expect(face).toMatch(/unicode-range:[^;]*/);
      expect(face).toContain(range);
    }
  });

  it("references only existing woff2 files", () => {
    const urls = [...css.matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/g)].map(
      (m) => m[1] as string,
    );
    expect(urls.length).toBeGreaterThan(0);
    for (const u of urls) {
      expect(u.endsWith(".woff2")).toBe(true);
      expect(existsSync(resolve(dir, u)), u).toBe(true);
    }
  });

  it("records licence files", () => {
    expect(existsSync(resolve(dir, "LICENSE-noto-sans.txt"))).toBe(true);
    expect(existsSync(resolve(dir, "LICENSE-noto-sans-gujarati.txt"))).toBe(
      true,
    );
  });
});
