/**
 * Property 23 (PL-002 task 20.4, Amendment A1): path spelling cannot change the route decision.
 *
 * For a request path built from a registry path by inserting dot segments, duplicate slashes,
 * encoded slashes, mixed-case percent-encodings or NUL bytes, the Gateway either rejects it
 * (400, or 404 when `/internal` appears in raw or decoded form) or accepts a spelling whose
 * normalized path is the canonical path, so the policy decision and the forwarded path match.
 *
 * Feature: pl-002-api-gateway-auth-authorization, Property 23
 * **Validates: Requirements R43, R2, R42**
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AppError } from "@pantryloop/backend-common";
import fc from "fast-check";
import {
  ROUTE_REGISTRY,
  resolveRoute,
} from "../src/authorization/route-registry.ts";
import type { HttpMethod } from "../src/authorization/route-registry.ts";
import {
  normalizePath,
  referencesInternal,
} from "../src/middleware/path-normalization.ts";

const NUM_RUNS = 200;

/** Concrete request path for a registry pattern. */
function concrete(pattern: string): string {
  return pattern
    .replaceAll(/\{[^}]+\}/g, "abc123")
    .replace(/\*\*$/, "tail/leaf");
}

const REGISTRY_PATHS = [
  ...new Set(ROUTE_REGISTRY.map((e) => concrete(e.pattern))),
].filter((p) => !p.toLowerCase().includes("internal"));

const registryPath = fc.constantFrom(...REGISTRY_PATHS);

function outcome(path: string): { path?: string; status?: number } {
  try {
    return { path: normalizePath(path) };
  } catch (error) {
    assert.ok(
      error instanceof AppError,
      `non-AppError for ${JSON.stringify(path)}`,
    );
    return { status: error.status };
  }
}

function slashIndexes(path: string): number[] {
  return [...path].flatMap((c, i) => (c === "/" ? [i] : []));
}

/** Dot, duplicate-slash, encoded-slash and NUL variants. Each one must be rejected. */
const hostileVariant = registryPath.chain((path) =>
  fc
    .tuple(
      fc.constantFrom("dot", "dup", "encslash", "nul"),
      fc.nat(),
      fc.constantFrom(".", "..", "%2e", "%2E", "%2e%2e", ".%2E"),
      fc.constantFrom("%2f", "%2F", "%5c", "%5C", "\\"),
      fc.constantFrom("\0", "%00"),
    )
    .map(([kind, n, dot, enc, nul]) => {
      const slashes = slashIndexes(path);
      const at = slashes[n % slashes.length] ?? 0;
      switch (kind) {
        case "dot":
          return path.slice(0, at) + `/${dot}` + path.slice(at);
        case "dup":
          return path.slice(0, at) + "/" + path.slice(at);
        case "encslash":
          return path.slice(0, at) + enc + path.slice(at + 1);
        default:
          return (
            path.slice(0, n % (path.length + 1)) +
            nul +
            path.slice(n % (path.length + 1))
          );
      }
    }),
);

/** Re-spell some alphanumeric characters as percent escapes with random hex case. */
const mixedCaseVariant = registryPath.chain((path) =>
  fc
    .array(fc.tuple(fc.nat(), fc.boolean(), fc.boolean()), {
      minLength: 1,
      maxLength: 6,
    })
    .map((picks) => {
      const chars = [...path];
      for (const [n, upperHigh, upperLow] of picks) {
        const i = n % chars.length;
        const c = chars[i] ?? "";
        if (!/^[A-Za-z0-9]$/.test(c)) continue;
        const hex = c.charCodeAt(0).toString(16).padStart(2, "0");
        const hi = upperHigh ? hex.charAt(0).toUpperCase() : hex.charAt(0);
        const lo = upperLow ? hex.charAt(1).toUpperCase() : hex.charAt(1);
        chars[i] = `%${hi}${lo}`;
      }
      return chars.join("");
    }),
);

/** Spellings of `/internal` in raw, encoded, mixed-case and double-encoded form. */
const internalSpelling = fc.constantFrom(
  "/internal",
  "/INTERNAL",
  "/Internal",
  "/%69nternal",
  "/%49NTERNAL",
  "%2finternal",
  "%2Finternal",
  "/%2569nternal",
  "/internal/v1",
  "/in%74ernal",
  "/%252569nternal",
);

describe("Property 23: path spelling cannot change the route decision", () => {
  it("registry paths are accepted unchanged (baseline)", () => {
    for (const path of REGISTRY_PATHS) {
      assert.equal(normalizePath(path), path);
    }
  });

  it("dot segments, duplicate slashes, encoded slashes and NUL bytes are rejected with 400", () => {
    fc.assert(
      fc.property(hostileVariant, (variant) => {
        const result = outcome(variant);
        assert.equal(
          result.path,
          undefined,
          `accepted ${JSON.stringify(variant)}`,
        );
        assert.equal(result.status, 400, JSON.stringify(variant));
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("mixed-case percent-encodings either normalize to the canonical path or are rejected", () => {
    fc.assert(
      fc.property(mixedCaseVariant, (variant) => {
        const result = outcome(variant);
        if (result.path === undefined) {
          assert.ok(result.status === 400 || result.status === 404);
          return;
        }
        // Accepted: no escape of an unreserved character survives, so the path used for the
        // policy decision is a plain spelling and equals the canonical registry path.
        assert.ok(
          REGISTRY_PATHS.includes(result.path),
          `${variant} -> ${result.path}`,
        );
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("any accepted spelling resolves to the same route as the canonical path", () => {
    const methods: HttpMethod[] = ["GET", "POST", "PUT", "PATCH", "DELETE"];
    fc.assert(
      fc.property(
        fc.oneof(mixedCaseVariant, hostileVariant),
        fc.constantFrom(...methods),
        (variant, method) => {
          const result = outcome(variant);
          if (result.path === undefined) return;
          // The accepted path is what routing sees, and it is already normalized.
          assert.equal(normalizePath(result.path), result.path);
          assert.ok(!result.path.includes("//"));
          assert.ok(
            !result.path.split("/").some((s) => s === "." || s === ".."),
          );
          const canonical = REGISTRY_PATHS.find((p) => p === result.path);
          assert.notEqual(canonical, undefined);
          assert.equal(
            resolveRoute(method, result.path)?.id,
            resolveRoute(method, canonical ?? "")?.id,
          );
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it("any variant that names /internal in raw or decoded form answers 404, before other checks", () => {
    fc.assert(
      fc.property(
        registryPath,
        internalSpelling,
        fc.constantFrom("", "/.", "//", "%00", "\0", "/..", "%2f"),
        fc.boolean(),
        (path, spelling, noise, atStart) => {
          const variant = atStart
            ? `${spelling}${noise}${path}`
            : `${path.slice(0, 7)}${spelling}${noise}${path.slice(7)}`;
          if (!referencesInternal(variant)) return;
          const result = outcome(variant);
          assert.equal(result.path, undefined, JSON.stringify(variant));
          assert.equal(result.status, 404, JSON.stringify(variant));
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it("every internal spelling used by the generator is detected", () => {
    fc.assert(
      fc.property(internalSpelling, registryPath, (spelling, path) => {
        assert.equal(referencesInternal(`${path}${spelling}`), true);
        assert.equal(outcome(`/api/v1${spelling}`).status, 404);
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
