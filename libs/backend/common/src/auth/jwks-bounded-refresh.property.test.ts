/**
 * Property test for bounded JWKS refresh (PL-002 task 26.2, Amendment A1).
 *
 * Property 28: JWKS refresh is bounded. Validates R61, R6, R7.
 *
 * Uses the kid-keyed cache that backs JwksAuthProvider, with an injected clock
 * and a controllable key source. No real time or network is involved.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import fc from "fast-check";
import { createJwksCache, type JwksKeyEntry } from "./jwks-cache.ts";

const NUM_RUNS = 100;
const TTL_SECONDS = 600;

interface Harness {
  readonly cache: ReturnType<typeof createJwksCache<string>>;
  readonly published: Set<string>;
  clock: number;
}

function makeHarness(intervalSeconds: number, startMs: number): Harness {
  const published = new Set<string>(["k0"]);
  const state = { clock: startMs };
  const cache = createJwksCache<string>({
    ttlSeconds: TTL_SECONDS,
    minRefreshIntervalSeconds: intervalSeconds,
    now: () => state.clock,
    fetchKeys: async (): Promise<ReadonlyArray<JwksKeyEntry<string>>> =>
      [...published].map((kid) => ({ kid, key: `key-${kid}` })),
  });
  return {
    cache,
    published,
    get clock() {
      return state.clock;
    },
    set clock(value: number) {
      state.clock = value;
    },
  };
}

const interval = fc.integer({ min: 1, max: 300 });
const step = fc.record({
  deltaMs: fc.integer({ min: 0, max: 400_000 }),
  kid: fc.oneof(
    fc.constant("k0"),
    fc.stringMatching(/^[a-z0-9]{1,6}$/).map((s) => `unknown-${s}`),
  ),
});

describe("Property 28: JWKS refresh is bounded", () => {
  it("fetches never exceed ceil(elapsed / interval) + 1 for any unknown-kid sequence", async () => {
    // **Validates: Requirements 61, 6, 7**
    await fc.assert(
      fc.asyncProperty(
        interval,
        fc.array(step, { minLength: 1, maxLength: 60 }),
        async (intervalSeconds, steps) => {
          const start = 1_000_000;
          const h = makeHarness(intervalSeconds, start);
          for (const { deltaMs, kid } of steps) {
            h.clock += deltaMs;
            await h.cache.getKey(kid);
          }
          const elapsedMs = h.clock - start;
          const bound = Math.ceil(elapsedMs / (intervalSeconds * 1000)) + 1;
          assert.ok(
            h.cache.fetchCount <= bound,
            `fetches ${h.cache.fetchCount} exceeded bound ${bound}`,
          );
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it("concurrent misses share one fetch", async () => {
    // **Validates: Requirements 61**
    await fc.assert(
      fc.asyncProperty(
        interval,
        fc.array(fc.string({ minLength: 1, maxLength: 8 }), {
          minLength: 2,
          maxLength: 30,
        }),
        async (intervalSeconds, kids) => {
          let release: () => void = () => undefined;
          const gate = new Promise<void>((resolve) => {
            release = resolve;
          });
          let clock = 5_000;
          const cache = createJwksCache<string>({
            ttlSeconds: TTL_SECONDS,
            minRefreshIntervalSeconds: intervalSeconds,
            now: () => clock,
            fetchKeys: async () => {
              await gate;
              return [{ kid: "k0", key: "key-k0" }];
            },
          });
          const pending = kids.map((kid) => cache.getKey(kid));
          clock += 1;
          release();
          await Promise.all(pending);
          assert.equal(cache.fetchCount, 1);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it("a rotated key is picked up after at most one interval", async () => {
    // **Validates: Requirements 6, 61**
    await fc.assert(
      fc.asyncProperty(
        interval,
        fc.integer({ min: 0, max: 600_000 }),
        fc.array(fc.integer({ min: 0, max: 50_000 }), { maxLength: 20 }),
        async (intervalSeconds, publishDelayMs, noiseDeltas) => {
          const intervalMs = intervalSeconds * 1000;
          const h = makeHarness(intervalSeconds, 2_000_000);
          assert.equal(await h.cache.getKey("k0"), "key-k0");

          // Publish a new key, then keep probing with unknown kids (noise).
          h.clock += publishDelayMs;
          const publishedAt = h.clock;
          h.published.add("rotated");
          for (const d of noiseDeltas) {
            h.clock += d;
            const got = await h.cache.getKey("rotated");
            if (got !== undefined) break;
            await h.cache.getKey("noise");
          }

          // At most one interval after publication, the key must resolve.
          h.clock = Math.max(h.clock, publishedAt + intervalMs);
          assert.equal(await h.cache.getKey("rotated"), "key-rotated");
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
