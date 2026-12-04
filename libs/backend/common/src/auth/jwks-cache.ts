/**
 * kid-keyed JWKS cache (PL-002 task 2.1, R6, R7).
 *
 * The cache holds key material as an opaque type `K`. It never inspects it, so it
 * does not depend on any JOSE library. The verifier (task 2.2) supplies a `fetchKeys`
 * function that returns already-imported keys.
 *
 * Behaviour:
 * - A cached, unexpired `kid` is returned without calling `fetchKeys` (R7).
 * - A `kid` that is absent or expired triggers exactly one refresh before the lookup
 *   gives up (R6). Concurrent misses share that single in-flight refresh.
 * - A refresh replaces the whole key set, so keys removed upstream stop being served.
 * - `minRefreshIntervalSeconds` (default 0 = off) limits how often unknown `kid`
 *   values can force a network fetch.
 * - Inside the interval after a failed fetch, with no unexpired key left, `getKey`
 *   rethrows the last fetch error without fetching (provider unavailable, R61).
 * - Fetch failures are not swallowed. `getKey` rejects, so the caller can map the
 *   failure to an "auth provider unavailable" outcome instead of "invalid token".
 */

export interface JwksKeyEntry<K> {
  readonly kid: string;
  readonly key: K;
}

export type JwksFetchKeys<K> = () => Promise<ReadonlyArray<JwksKeyEntry<K>>>;

export interface JwksCacheOptions<K> {
  readonly fetchKeys: JwksFetchKeys<K>;
  /** Lifetime of each cached key, counted from the fetch that produced it. Must be > 0. */
  readonly ttlSeconds: number;
  /** Minimum gap between two fetches. Defaults to 0 (no limit). */
  readonly minRefreshIntervalSeconds?: number;
  /** Clock in epoch milliseconds. Injectable for tests. */
  readonly now?: () => number;
  /** Called once per fetch attempt (success or failure). Test hook for counting calls. */
  readonly onFetch?: (event: JwksFetchEvent) => void;
}

export interface JwksFetchEvent {
  readonly at: number;
  readonly ok: boolean;
  readonly keyCount: number;
}

export interface JwksCache<K> {
  /** Returns the key for `kid`, refreshing once if it is missing or expired. */
  getKey(kid: string): Promise<K | undefined>;
  /** True while at least one cached key has not expired. Used by readiness checks. */
  hasUnexpiredKey(): boolean;
  /** Forces a fetch now (shares an in-flight refresh). Used by readiness probes. */
  refresh(): Promise<void>;
  /** Total number of fetch attempts since creation. */
  readonly fetchCount: number;
}

interface CachedEntry<K> {
  readonly key: K;
  readonly expiresAt: number;
}

export function createJwksCache<K>(options: JwksCacheOptions<K>): JwksCache<K> {
  const { fetchKeys, ttlSeconds, onFetch } = options;
  const now = options.now ?? Date.now;
  const minRefreshMs = (options.minRefreshIntervalSeconds ?? 0) * 1000;
  if (!Number.isFinite(ttlSeconds) || ttlSeconds <= 0) {
    throw new RangeError("ttlSeconds must be a positive number");
  }
  if (!Number.isFinite(minRefreshMs) || minRefreshMs < 0) {
    throw new RangeError("minRefreshIntervalSeconds must be zero or positive");
  }

  let entries = new Map<string, CachedEntry<K>>();
  let inFlight: Promise<void> | undefined;
  let lastFetchAt: number | undefined;
  let fetchCount = 0;
  // Last fetch error, kept until a fetch succeeds. Wrapped so a falsy error still counts.
  let lastFailure: { readonly error: unknown } | undefined;

  const lookup = (kid: string): K | undefined => {
    const entry = entries.get(kid);
    return entry !== undefined && entry.expiresAt > now()
      ? entry.key
      : undefined;
  };

  const anyUnexpired = (): boolean => {
    const t = now();
    for (const entry of entries.values()) {
      if (entry.expiresAt > t) return true;
    }
    return false;
  };

  const doFetch = async (): Promise<void> => {
    const startedAt = now();
    lastFetchAt = startedAt;
    fetchCount += 1;
    let fetched: ReadonlyArray<JwksKeyEntry<K>>;
    try {
      fetched = await fetchKeys();
    } catch (error) {
      lastFailure = { error };
      onFetch?.({ at: startedAt, ok: false, keyCount: 0 });
      throw error;
    }
    lastFailure = undefined;
    const expiresAt = now() + ttlSeconds * 1000;
    const next = new Map<string, CachedEntry<K>>();
    for (const { kid, key } of fetched) {
      next.set(kid, { key, expiresAt });
    }
    entries = next;
    onFetch?.({ at: startedAt, ok: true, keyCount: next.size });
  };

  const refresh = (): Promise<void> => {
    inFlight ??= doFetch().finally(() => {
      inFlight = undefined;
    });
    return inFlight;
  };

  return {
    async getKey(kid) {
      const hit = lookup(kid);
      if (hit !== undefined) return hit;
      if (
        inFlight === undefined &&
        lastFetchAt !== undefined &&
        minRefreshMs > 0 &&
        now() - lastFetchAt < minRefreshMs
      ) {
        // Inside the interval no fetch happens. If the last fetch failed and no
        // unexpired key remains, the key source is down: report that (provider
        // unavailable) instead of a misleading "unknown key".
        if (lastFailure !== undefined && !anyUnexpired()) {
          throw lastFailure.error;
        }
        return undefined;
      }
      await refresh();
      return lookup(kid);
    },
    hasUnexpiredKey: anyUnexpired,
    refresh,
    get fetchCount() {
      return fetchCount;
    },
  };
}
