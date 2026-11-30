import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Requirement 22.1: web app manifest. Placeholder icons are marked per Requirement 9.6 (task 15.3).
const root = resolve(__dirname, "../../../..");
const publicDir = resolve(root, "apps/frontend/web/public");

interface Icon {
  src: string;
  sizes: string;
  type: string;
  purpose?: string;
}
const manifest = JSON.parse(
  readFileSync(resolve(publicDir, "manifest.webmanifest"), "utf8"),
) as Record<string, unknown> & { icons: Icon[] };

describe("web app manifest (Requirement 22.1)", () => {
  it("declares the required members", () => {
    expect(manifest["id"]).toBe("/");
    expect(manifest["name"]).toBe("PantryLoop");
    expect(manifest["short_name"]).toBeTruthy();
    expect(manifest["start_url"]).toBe("/");
    expect(manifest["scope"]).toBe("/");
    expect(manifest["display"]).toBe("standalone");
    expect(manifest["theme_color"]).toMatch(/^#[0-9a-f]{6}$/i);
    expect(manifest["background_color"]).toMatch(/^#[0-9a-f]{6}$/i);
    expect(manifest["lang"]).toBe("en");
  });

  it("has 192px, 512px and maskable PNG icons that exist and are real PNGs", () => {
    const has = (size: string, purpose: string) =>
      manifest.icons.some(
        (i) => i.sizes === size && (i.purpose ?? "any") === purpose,
      );
    expect(has("192x192", "any")).toBe(true);
    expect(has("512x512", "any")).toBe(true);
    expect(has("512x512", "maskable")).toBe(true);
    for (const icon of manifest.icons) {
      const file = resolve(publicDir, icon.src);
      expect(existsSync(file), icon.src).toBe(true);
      const buf = readFileSync(file);
      expect(buf.subarray(1, 4).toString("ascii")).toBe("PNG");
      const size = Number(icon.sizes.split("x")[0]);
      expect(buf.readUInt32BE(16)).toBe(size);
      expect(icon.src).toContain("placeholder");
    }
  });

  it("marks icons as placeholder and registers them in the brand manifest", () => {
    expect(String(manifest["description"])).toContain("PLACEHOLDER");
    const brand = JSON.parse(
      readFileSync(
        resolve(
          root,
          "libs/frontend/shared/ui/src/tokens/brand-placeholders.json",
        ),
        "utf8",
      ),
    ) as { assets: { kind: string; status: string; file?: string }[] };
    const icons = brand.assets.filter((a) => a.kind === "web-manifest-icon");
    expect(icons).toHaveLength(3);
    for (const a of icons) {
      expect(a.status).toBe("placeholder");
      expect(existsSync(resolve(root, a.file ?? "missing"))).toBe(true);
    }
  });

  it("is linked from index.html", () => {
    const html = readFileSync(
      resolve(root, "apps/frontend/web/src/index.html"),
      "utf8",
    );
    expect(html).toContain('rel="manifest" href="manifest.webmanifest"');
  });
});
