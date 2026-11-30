/**
 * Property 18: Readiness aggregation follows dependency criticality.
 * Readiness is "fail" iff JWKS is unreachable and no unexpired cached key exists (critical).
 * Otherwise it is "degraded" when Redis is down, and "ok" when Redis is up.
 *
 * **Validates: Requirements 27**
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  evaluateReadiness,
  JwksAuthProvider,
} from "@pantryloop/backend-common";
import type { DependencyCheck } from "@pantryloop/backend-common";
import fc from "fast-check";
import { jwksDependencyCheck } from "../src/observability/dependency-checks.ts";

const NUM_RUNS = 100;
const TTL_SECONDS = 60;

type CacheState = "none" | "unexpired" | "expired";

/** Builds a real JWKS provider and puts its key cache into the requested state. */
async function setupJwks(
  cache: CacheState,
  reachable: boolean,
): Promise<DependencyCheck> {
  const state = { reachable: true, now: 1_000_000 };
  const provider = new JwksAuthProvider({
    jwksUrl: "http://127.0.0.1:1/jwks",
    issuer: "https://issuer.test",
    audience: "authenticated",
    algorithms: ["ES256"],
    clockSkewSeconds: 0,
    cacheTtlSeconds: TTL_SECONDS,
    minRefreshIntervalSeconds: 0,
    nodeEnv: "test",
    now: () => state.now,
    loadJwks: () =>
      state.reachable
        ? Promise.resolve({
            keys: [{ kty: "EC", crv: "P-256", kid: "k1", x: "x", y: "y" }],
          })
        : Promise.reject(new Error("unreachable")),
  });
  if (cache !== "none") {
    await provider.keyCache.refresh();
    state.now += cache === "unexpired" ? 30_000 : 61_000;
  }
  state.reachable = reachable;
  const check = jwksDependencyCheck(provider);
  assert.ok(check);
  return check;
}

function redisCheck(up: boolean): DependencyCheck {
  return {
    name: "redis",
    critical: false,
    check: () => Promise.resolve(up),
  };
}

describe("Property 18: readiness aggregation follows dependency criticality", () => {
  test("status is fail iff JWKS has no endpoint and no unexpired key; Redis down only degrades", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<CacheState>("none", "unexpired", "expired"),
        fc.boolean(),
        fc.boolean(),
        async (cache, jwksReachable, redisUp) => {
          const jwks = await setupJwks(cache, jwksReachable);
          const report = await evaluateReadiness({
            serviceName: "api-gateway",
            checks: [jwks, redisCheck(redisUp)],
          });
          const jwksFails = !jwksReachable && cache !== "unexpired";
          const expected = jwksFails ? "fail" : redisUp ? "ok" : "degraded";
          assert.equal(report.status, expected);
          assert.equal(report.checks["jwks"], jwksFails ? "down" : "up");
          assert.equal(report.checks["redis"], redisUp ? "up" : "down");
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
