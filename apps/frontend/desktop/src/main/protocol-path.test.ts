import fc from "fast-check";
import { relative, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { resolveProtocolPath } from "./protocol-path.ts";

const ROOT = resolve("/pkg/app");

describe("protocol path resolver (Requirement 26.2)", () => {
  it("resolves a file inside the root", () => {
    const r = resolveProtocolPath(ROOT, "app://pantryloop/assets/logo.svg");
    expect(r).toEqual({
      ok: true,
      filePath: resolve(ROOT, "assets", "logo.svg"),
    });
  });

  it("serves index.html for / and extensionless routes", () => {
    const index = resolve(ROOT, "index.html");
    expect(resolveProtocolPath(ROOT, "app://pantryloop/")).toEqual({
      ok: true,
      filePath: index,
    });
    expect(
      resolveProtocolPath(ROOT, "app://pantryloop/donor/listings"),
    ).toEqual({
      ok: true,
      filePath: index,
    });
  });

  it.each([
    ["https://pantryloop/index.html", "WRONG_ORIGIN"],
    ["app://evil/index.html", "WRONG_ORIGIN"],
    ["not a url", "INVALID_URL"],
    ["app://pantryloop/%E0%A4%A", "INVALID_ENCODING"],
    ["app://pantryloop/%2e%2e%2fsecret.txt", "PATH_TRAVERSAL"],
    ["app://pantryloop/..%5Csecret.txt", "FORBIDDEN_CHARACTER"],
    ["app://pantryloop/a%00.js", "FORBIDDEN_CHARACTER"],
    ["app://pantryloop/C:/Windows/win.ini", "FORBIDDEN_CHARACTER"],
  ])("rejects %s", (url, reason) => {
    expect(resolveProtocolPath(ROOT, url)).toEqual({ ok: false, reason });
  });

  it("confines dot-segments that the URL parser collapses to the root", () => {
    for (const url of [
      "app://pantryloop/%2e%2e/secret.txt",
      "app://pantryloop/a/%2E%2E/%2E%2E/secret.txt",
      "app://pantryloop/../../secret.txt",
    ]) {
      expect(resolveProtocolPath(ROOT, url)).toEqual({
        ok: true,
        filePath: resolve(ROOT, "secret.txt"),
      });
    }
  });

  it("never resolves outside the root for arbitrary paths (property)", () => {
    const segment = fc.oneof(
      fc.constantFrom(
        "..",
        ".",
        "%2e%2e",
        "%2E",
        "%2f",
        "%5c",
        "a",
        "b.js",
        "C:",
        "%00",
      ),
      fc.string({ maxLength: 8 }).map(encodeURIComponent),
    );
    fc.assert(
      fc.property(fc.array(segment, { maxLength: 8 }), (segments) => {
        const r = resolveProtocolPath(
          ROOT,
          `app://pantryloop/${segments.join("/")}`,
        );
        if (r.ok) {
          const rel = relative(ROOT, r.filePath);
          expect(rel.startsWith("..")).toBe(false);
          expect(rel.split(sep)).not.toContain("..");
        }
      }),
      { numRuns: 500 },
    );
  });
});
