/**
 * Property test for the gateway CORS allowlist (PL-002 task 5.2).
 *
 * Feature: pl-002-api-gateway-auth-authorization
 * Property 15: CORS allowlist is exact, never reflective
 *
 * For any Origin value, Access-Control-Allow-Origin is that exact value and
 * Access-Control-Allow-Credentials is "true" if and only if the origin is in the
 * configured allowlist. Both are omitted otherwise. `Vary: Origin` is always set.
 *
 * **Validates: Requirements 23, 37, 38**
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Request, Response } from "express";
import fc from "fast-check";
import { cors, parseAllowedOrigins } from "../src/middleware/cors.ts";

const NUM_RUNS = 150;

interface Outcome {
  headers: Map<string, string>;
  vary: string[];
  nextCalled: boolean;
  status: number | undefined;
}

function run(
  allowlist: readonly string[],
  origin: string | undefined,
  method: string,
): Outcome {
  const outcome: Outcome = {
    headers: new Map(),
    vary: [],
    nextCalled: false,
    status: undefined,
  };
  const req = {
    method,
    header: (name: string): string | undefined =>
      name.toLowerCase() === "origin" ? origin : undefined,
  } as unknown as Request;
  const res = {
    vary(field: string) {
      outcome.vary.push(field);
      return res;
    },
    setHeader(name: string, value: string) {
      outcome.headers.set(name.toLowerCase(), value);
      return res;
    },
    status(code: number) {
      outcome.status = code;
      return res;
    },
    end() {
      return res;
    },
  } as unknown as Response;
  cors(allowlist)(req, res, () => {
    outcome.nextCalled = true;
  });
  return outcome;
}

const hostArb = fc
  .array(fc.constantFrom(..."abcdefghijklmnopqrstuvwxyz0123456789"), {
    minLength: 1,
    maxLength: 10,
  })
  .map((chars) => chars.join(""));

const originArb = fc
  .tuple(
    fc.constantFrom("http", "https"),
    hostArb,
    fc.constantFrom("com", "org", "in"),
    fc.option(fc.integer({ min: 1025, max: 65535 }), { nil: undefined }),
  )
  .map(
    ([scheme, host, tld, port]) =>
      `${scheme}://${host}.${tld}${port === undefined ? "" : `:${port}`}`,
  );

const allowlistArb = fc.array(originArb, { minLength: 0, maxLength: 5 });

/** Origins that are near misses of an allowlist entry, plus arbitrary junk. */
function probeArb(allowlist: readonly string[]): fc.Arbitrary<string> {
  const near = allowlist.length
    ? fc
        .tuple(
          fc.constantFrom(...allowlist),
          fc.constantFrom(
            (o: string) => o, // exact
            (o: string) => `${o}/`,
            (o: string) => o.toUpperCase(),
            (o: string) => `${o}.evil.com`,
            (o: string) => o.replace("://", "://sub."),
            (o: string) => `${o} `,
            (o: string) => `${o}:1`,
            (o: string) =>
              o.replace(/^https?/, (s) => (s === "http" ? "https" : "http")),
          ),
        )
        .map(([o, f]) => f(o))
    : fc.constant("https://none.example");
  return fc.oneof(
    near,
    originArb,
    fc.constantFrom("null", "*", "", "https://*.example.com"),
    fc.string({ maxLength: 40 }),
  );
}

describe("Property 15: CORS allowlist is exact, never reflective (R23, R37, R38)", () => {
  it("sets ACAO/ACAC to the exact origin iff allowlisted, omits otherwise, always Vary: Origin", () => {
    fc.assert(
      fc.property(
        allowlistArb.chain((list) =>
          fc.tuple(
            fc.constant(list),
            probeArb(list),
            fc.constantFrom("GET", "POST", "OPTIONS"),
          ),
        ),
        ([list, probe, method]) => {
          const normalized = parseAllowedOrigins(list);
          const expected = normalized.has(probe);
          const out = run(list, probe, method);
          const acao = out.headers.get("access-control-allow-origin");
          const acac = out.headers.get("access-control-allow-credentials");

          if (expected) {
            assert.equal(acao, probe);
            assert.equal(acac, "true");
          } else {
            assert.equal(acao, undefined);
            assert.equal(acac, undefined);
            assert.equal(
              out.headers.has("access-control-allow-methods"),
              false,
            );
          }
          assert.notEqual(acao, "*");
          assert.ok(out.vary.includes("Origin"));
          assert.equal(out.nextCalled, method !== "OPTIONS");
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it("omits CORS headers and still sets Vary: Origin when no Origin header is sent", () => {
    fc.assert(
      fc.property(allowlistArb, (list) => {
        const out = run(list, undefined, "GET");
        assert.equal(out.headers.has("access-control-allow-origin"), false);
        assert.equal(
          out.headers.has("access-control-allow-credentials"),
          false,
        );
        assert.ok(out.vary.includes("Origin"));
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("never allows any origin when the allowlist contains wildcards only", () => {
    fc.assert(
      fc.property(originArb, (probe) => {
        const out = run(["*", "https://*.example.com"], probe, "GET");
        assert.equal(out.headers.has("access-control-allow-origin"), false);
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
