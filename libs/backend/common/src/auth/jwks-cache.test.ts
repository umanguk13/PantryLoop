import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createJwksCache,
  type JwksFetchEvent,
  type JwksKeyEntry,
} from "./jwks-cache.ts";

interface Opaque {
  readonly id: string;
}

function setup(
  initial: string[],
  ttlSeconds = 60,
  minRefreshIntervalSeconds?: number,
) {
  let kids = initial;
  let time = 1_000_000;
  let fail = false;
  let calls = 0;
  const events: JwksFetchEvent[] = [];
  const cache = createJwksCache<Opaque>({
    ttlSeconds,
    ...(minRefreshIntervalSeconds === undefined
      ? {}
      : { minRefreshIntervalSeconds }),
    now: () => time,
    onFetch: (e) => events.push(e),
    fetchKeys: async (): Promise<JwksKeyEntry<Opaque>[]> => {
      calls += 1;
      await Promise.resolve();
      if (fail) throw new Error("jwks down");
      return kids.map((kid) => ({ kid, key: { id: `${kid}-material` } }));
    },
  });
  return {
    cache,
    events,
    calls: () => calls,
    setKids: (k: string[]) => (kids = k),
    advance: (ms: number) => (time += ms),
    setFail: (f: boolean) => (fail = f),
  };
}

test("first lookup fetches once, later hits make no fetch (R7)", async () => {
  const s = setup(["a", "b"]);
  assert.deepEqual(await s.cache.getKey("a"), { id: "a-material" });
  assert.deepEqual(await s.cache.getKey("b"), { id: "b-material" });
  assert.deepEqual(await s.cache.getKey("a"), { id: "a-material" });
  assert.equal(s.calls(), 1);
  assert.equal(s.cache.fetchCount, 1);
  assert.deepEqual(s.events, [{ at: 1_000_000, ok: true, keyCount: 2 }]);
});

test("kid miss refreshes exactly once and picks up a rotated key (R6)", async () => {
  const s = setup(["old"]);
  await s.cache.getKey("old");
  s.setKids(["old", "new"]);
  assert.deepEqual(await s.cache.getKey("new"), { id: "new-material" });
  assert.equal(s.calls(), 2);
});

test("unknown kid after refresh returns undefined with a single refresh", async () => {
  const s = setup(["a"]);
  assert.equal(await s.cache.getKey("nope"), undefined);
  assert.equal(s.calls(), 1);
});

test("expired entries are not served and trigger a refresh", async () => {
  const s = setup(["a"], 10);
  await s.cache.getKey("a");
  assert.equal(s.cache.hasUnexpiredKey(), true);
  s.advance(10_000);
  assert.equal(s.cache.hasUnexpiredKey(), false);
  await s.cache.getKey("a");
  assert.equal(s.calls(), 2);
  assert.equal(s.cache.hasUnexpiredKey(), true);
});

test("a refresh drops keys that were removed upstream", async () => {
  const s = setup(["a", "b"]);
  await s.cache.getKey("a");
  s.setKids(["b"]);
  assert.equal(await s.cache.getKey("a-gone"), undefined);
  assert.equal(await s.cache.getKey("a"), undefined);
});

test("concurrent misses share one in-flight fetch", async () => {
  const s = setup(["a"]);
  const results = await Promise.all([
    s.cache.getKey("a"),
    s.cache.getKey("a"),
    s.cache.getKey("x"),
  ]);
  assert.deepEqual(results, [
    { id: "a-material" },
    { id: "a-material" },
    undefined,
  ]);
  assert.equal(s.calls(), 1);
});

test("fetch failure rejects, is reported to the hook, and does not poison later calls", async () => {
  const s = setup(["a"]);
  s.setFail(true);
  await assert.rejects(s.cache.getKey("a"), /jwks down/);
  assert.deepEqual(s.events, [{ at: 1_000_000, ok: false, keyCount: 0 }]);
  s.setFail(false);
  assert.deepEqual(await s.cache.getKey("a"), { id: "a-material" });
  assert.equal(s.calls(), 2);
});

test("minRefreshIntervalSeconds blocks repeated refreshes for unknown kids", async () => {
  const s = setup(["a"], 60, 30);
  assert.equal(await s.cache.getKey("x"), undefined);
  assert.equal(await s.cache.getKey("y"), undefined);
  assert.equal(s.calls(), 1);
  s.advance(30_000);
  assert.equal(await s.cache.getKey("z"), undefined);
  assert.equal(s.calls(), 2);
});

test("rejects a non-positive ttl", () => {
  assert.throws(
    () => createJwksCache<Opaque>({ ttlSeconds: 0, fetchKeys: async () => [] }),
    RangeError,
  );
});

test("inside the interval after a failed fetch with no unexpired key, getKey rethrows without fetching", async () => {
  const s = setup(["a"], 60, 30);
  s.setFail(true);
  await assert.rejects(s.cache.getKey("a"), /jwks down/);
  await assert.rejects(s.cache.getKey("b"), /jwks down/);
  assert.equal(s.calls(), 1);
  s.setFail(false);
  s.advance(30_000);
  assert.deepEqual(await s.cache.getKey("a"), { id: "a-material" });
  assert.equal(s.calls(), 2);
});
