/**
 * Property 22: Route resolution is deterministic and precedence-correct (PL-002 A1, task 20.3).
 * resolveRoute returns at most one entry; that entry lists the method, matches the path and has
 * the most literal segments among all matching entries; ADR-0002 `pickup-details` paths resolve
 * to fulfillment-service, never to the reservations prefix entry; no match resolves to nothing.
 *
 * **Validates: Requirements 44, 45, 14**
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import fc from "fast-check";
import {
  ROUTE_REGISTRY,
  resolveRoute,
} from "../src/authorization/route-registry.ts";
import type { RouteEntry } from "../src/authorization/route-registry.ts";

const NUM_RUNS = 200;

// Independent oracle: does `entry` match method and path? Written without reusing the module.
const segs = (p: string): string[] => p.split("/").filter((s) => s !== "");
const isParam = (s: string): boolean => s.startsWith("{") && s.endsWith("}");

function oracleMatches(e: RouteEntry, method: string, path: string): boolean {
  if (e.methods !== "ALL" && !e.methods.includes(method as never)) return false;
  const p = segs(path);
  let pat = segs(e.pattern);
  const tail = pat[pat.length - 1] === "**";
  if (tail) pat = pat.slice(0, -1);
  if (tail ? p.length < pat.length : p.length !== pat.length) return false;
  return pat.every((s, i) => isParam(s) || s === p[i]);
}

const literalCount = (e: RouteEntry): number =>
  segs(e.pattern).filter((s) => s !== "**" && !isParam(s)).length;

// Generators.
const token = fc.stringMatching(/^[A-Za-z0-9_-]{1,12}$/);
const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];
const method = fc.constantFrom(...METHODS);
const oddMethod = fc.constantFrom(
  "TRACE",
  "CONNECT",
  "get",
  "post",
  "",
  "PROPFIND",
);

/** A path derived from a registry pattern: params filled, tail extended, optional mutation. */
const registryPath = fc
  .tuple(
    fc.constantFrom(...ROUTE_REGISTRY),
    fc.array(token, { minLength: 1, maxLength: 12 }),
    fc.array(token, { minLength: 0, maxLength: 3 }),
    fc.boolean(),
  )
  .map(([entry, fills, extra, slash]) => {
    let i = 0;
    const out: string[] = [];
    for (const s of segs(entry.pattern)) {
      if (s === "**") out.push(...extra);
      else if (isParam(s)) out.push(fills[i++ % fills.length] ?? "x");
      else out.push(s);
    }
    return `/${out.join("/")}${slash ? "/" : ""}`;
  });

/** Registry-like literals mixed with random tokens: dense in near-misses. */
const LITERALS = [
  "api",
  "v1",
  "organizations",
  "donations",
  "reservations",
  "fulfillments",
  "delivery-tasks",
  "pickup-details",
  "pickup-location",
  "images",
  "access",
  "marketplace",
  "matches",
  "admin",
  "ai",
  "me",
  "auth",
  "preferences",
  "notifications",
  "read-all",
  "invitations",
  "accept",
  "contacts",
];
const mixedPath = fc
  .array(fc.oneof(fc.constantFrom(...LITERALS), token), {
    minLength: 0,
    maxLength: 7,
  })
  .map((parts) => `/${parts.join("/")}`);

const anyPath = fc.oneof(registryPath, mixedPath);

describe("route resolution property (Property 22, R44, R45, R14)", () => {
  test("deterministic, at most one entry, matches, and has the most literal segments", () => {
    fc.assert(
      fc.property(method, anyPath, (m, path) => {
        const first = resolveRoute(m, path);
        const second = resolveRoute(m, path);
        assert.equal(first, second);

        const matching = ROUTE_REGISTRY.filter((e) =>
          oracleMatches(e, m, path),
        );
        if (first === undefined) {
          assert.equal(matching.length, 0, `${m} ${path} should have resolved`);
          return;
        }
        assert.ok(
          matching.includes(first),
          `${m} ${path} resolved to a non-matching entry`,
        );
        const max = Math.max(...matching.map(literalCount));
        assert.equal(literalCount(first), max);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  test("ADR-0002: reservations/{id}/pickup-details resolves to fulfillment-service (RT-21)", () => {
    fc.assert(
      fc.property(token, fc.boolean(), (id, slash) => {
        const entry = resolveRoute(
          "GET",
          `/api/v1/reservations/${id}/pickup-details${slash ? "/" : ""}`,
        );
        assert.ok(entry);
        assert.equal(entry.owner, "fulfillment-service");
        assert.equal(entry.id, "RT-21");
        assert.notEqual(entry.id, "RT-19");
      }),
      { numRuns: NUM_RUNS },
    );
  });

  test("a method or path with no entry resolves to nothing", () => {
    fc.assert(
      // A method no entry lists can only resolve to an entry that accepts every method.
      fc.property(oddMethod, registryPath, (m, path) => {
        const entry = resolveRoute(m, path);
        if (entry !== undefined) assert.equal(entry.methods, "ALL");
        assert.equal(
          entry === undefined,
          !ROUTE_REGISTRY.some((e) => oracleMatches(e, m, path)),
        );
      }),
      { numRuns: NUM_RUNS },
    );
    fc.assert(
      fc.property(
        method,
        fc.constantFrom(
          "",
          "/api",
          "/api/v2/donations",
          "/internal/v1/donations",
          "/health",
        ),
        fc.array(token, { maxLength: 3 }),
        (m, base, rest) => {
          // None of these bases sit under /api/v1, so no entry may match.
          const path = [base, ...rest].join("/") || "/";
          assert.equal(resolveRoute(m, path), undefined);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  test("an empty registry resolves everything to nothing", () => {
    fc.assert(
      fc.property(method, anyPath, (m, path) => {
        assert.equal(resolveRoute(m, path, []), undefined);
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
