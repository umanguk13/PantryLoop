import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { Subject } from "rxjs";
import type { ApiHttpResponse } from "./api-client.ts";
import {
  abortOnDestroy,
  abortOnNavigation,
  mergeAbortSignals,
} from "./abort-signals.ts";
import { createConcurrencyInterceptor } from "./concurrency-interceptor.ts";
import { createDedupeInterceptor } from "./dedupe-interceptor.ts";
import type { PreparedRequest } from "./request-builder.ts";
import {
  DEFAULT_REQUEST_TIMEOUTS_MS,
  createTimeoutInterceptor,
} from "./timeout-interceptor.ts";

const ok = (tag = "ok"): ApiHttpResponse => ({
  status: 200,
  body: tag,
  headers: {},
});

const req = (over: Partial<PreparedRequest> = {}): PreparedRequest => ({
  method: "GET",
  url: "https://api.example.test/api/v1/donations",
  path: "/donations",
  headers: { Authorization: "Bearer a", "x-correlation-id": "c1" },
  credentials: "omit",
  correlationId: "c1",
  isAuthEndpoint: false,
  hasBearer: true,
  ...over,
});

const settle = async (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    (v) => v,
    (e: unknown) => e,
  );

/** A transport whose requests stay open until released, recording what it received. */
const pendingTransport = () => {
  const calls: PreparedRequest[] = [];
  const resolvers: Array<(r: ApiHttpResponse) => void> = [];
  const handler = (request: PreparedRequest): Promise<ApiHttpResponse> => {
    calls.push(request);
    return new Promise((resolve) => resolvers.push(resolve));
  };
  return { calls, resolvers, handler };
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("timeout interceptor (20.1)", () => {
  test("rejects with kind timeout after the class timeout and aborts the transport", async () => {
    const t = pendingTransport();
    const run = createTimeoutInterceptor({ timeoutsMs: { read: 1000 } })(
      req(),
      t.handler,
    );
    const result = settle(run);
    await vi.advanceTimersByTimeAsync(999);
    expect(t.calls[0]?.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toMatchObject({
      kind: "timeout",
      code: "CLIENT_TIMEOUT",
    });
    expect(t.calls[0]?.signal?.aborted).toBe(true);
  });

  test("uses the write class for POST and the configured value over the default", async () => {
    const t = pendingTransport();
    const result = settle(
      createTimeoutInterceptor({ timeoutsMs: { write: 50 } })(
        req({ method: "POST" }),
        t.handler,
      ),
    );
    await vi.advanceTimersByTimeAsync(50);
    expect(await result).toMatchObject({ kind: "timeout" });
    expect(DEFAULT_REQUEST_TIMEOUTS_MS.write).toBeGreaterThan(50);
  });

  test("an explicit requestClass overrides the method", async () => {
    const t = pendingTransport();
    const result = settle(
      createTimeoutInterceptor({ timeoutsMs: { upload: 10, read: 5000 } })(
        req({ requestClass: "upload" }),
        t.handler,
      ),
    );
    await vi.advanceTimersByTimeAsync(10);
    expect(await result).toMatchObject({ kind: "timeout" });
  });

  test("passes a response through and clears the timer", async () => {
    const response = await createTimeoutInterceptor({
      timeoutsMs: { read: 10 },
    })(req(), () => Promise.resolve(ok()));
    expect(response.body).toBe("ok");
    expect(vi.getTimerCount()).toBe(0);
  });

  test("caller abort rejects with kind cancelled and aborts the transport", async () => {
    const t = pendingTransport();
    const caller = new AbortController();
    const result = settle(
      createTimeoutInterceptor()(req({ signal: caller.signal }), t.handler),
    );
    caller.abort();
    expect(await result).toMatchObject({
      kind: "cancelled",
      code: "CLIENT_CANCELLED",
      retryable: false,
    });
    expect(t.calls[0]?.signal?.aborted).toBe(true);
  });

  test("an already aborted signal sends nothing", async () => {
    const t = pendingTransport();
    const caller = new AbortController();
    caller.abort();
    expect(
      await settle(
        createTimeoutInterceptor()(req({ signal: caller.signal }), t.handler),
      ),
    ).toMatchObject({ kind: "cancelled" });
    expect(t.calls).toHaveLength(0);
  });
});

describe("concurrency interceptor (20.7)", () => {
  test("caps in-flight requests per host and releases in FIFO order", async () => {
    const t = pendingTransport();
    const intercept = createConcurrencyInterceptor({ maxPerHost: 2 });
    const runs = [1, 2, 3].map((n) =>
      intercept(req({ path: `/p${n}` }), t.handler),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(t.calls.map((c) => c.path)).toEqual(["/p1", "/p2"]);
    t.resolvers[0]?.(ok());
    await vi.advanceTimersByTimeAsync(0);
    expect(t.calls.map((c) => c.path)).toEqual(["/p1", "/p2", "/p3"]);
    t.resolvers[1]?.(ok());
    t.resolvers[2]?.(ok());
    await Promise.all(runs);
  });

  test("hosts have separate caps", async () => {
    const t = pendingTransport();
    const intercept = createConcurrencyInterceptor({ maxPerHost: 1 });
    void intercept(req({ url: "https://a.test/api/v1/x" }), t.handler);
    void intercept(req({ url: "https://b.test/api/v1/x" }), t.handler);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.calls).toHaveLength(2);
  });

  test("a failed request frees its slot", async () => {
    const intercept = createConcurrencyInterceptor({ maxPerHost: 1 });
    await settle(intercept(req(), () => Promise.reject(new Error("x"))));
    expect((await intercept(req(), () => Promise.resolve(ok()))).status).toBe(
      200,
    );
  });

  test("a request cancelled while queued leaves the queue unsent", async () => {
    const t = pendingTransport();
    const intercept = createConcurrencyInterceptor({ maxPerHost: 1 });
    void intercept(req({ path: "/first" }), t.handler);
    const caller = new AbortController();
    const queued = settle(
      intercept(req({ path: "/queued", signal: caller.signal }), t.handler),
    );
    const third = intercept(req({ path: "/third" }), t.handler);
    caller.abort();
    expect(await queued).toMatchObject({ kind: "cancelled" });
    t.resolvers[0]?.(ok());
    await vi.advanceTimersByTimeAsync(0);
    expect(t.calls.map((c) => c.path)).toEqual(["/first", "/third"]);
    t.resolvers[1]?.(ok());
    await third;
  });
});

describe("dedupe interceptor (20.7)", () => {
  test("identical in-flight GETs share one transport call", async () => {
    const t = pendingTransport();
    const intercept = createDedupeInterceptor();
    const a = intercept(req(), t.handler);
    const b = intercept(
      req({
        correlationId: "c2",
        headers: { Authorization: "Bearer a", "x-correlation-id": "c2" },
      }),
      t.handler,
    );
    expect(t.calls).toHaveLength(1);
    t.resolvers[0]?.(ok("shared"));
    expect((await a).body).toBe("shared");
    expect((await b).body).toBe("shared");
  });

  test("different user, organization, locale or URL never share", async () => {
    const t = pendingTransport();
    const intercept = createDedupeInterceptor();
    void intercept(req(), t.handler);
    void intercept(
      req({ headers: { Authorization: "Bearer other" } }),
      t.handler,
    );
    void intercept(
      req({
        headers: {
          Authorization: "Bearer a",
          "X-Active-Organization-Id": "org-2",
        },
      }),
      t.handler,
    );
    void intercept(
      req({ headers: { Authorization: "Bearer a", "Accept-Language": "gu" } }),
      t.handler,
    );
    void intercept(
      req({ url: "https://api.example.test/api/v1/donations?x=1" }),
      t.handler,
    );
    expect(t.calls).toHaveLength(5);
  });

  test("never dedupes non-GET requests", async () => {
    const t = pendingTransport();
    const intercept = createDedupeInterceptor();
    void intercept(req({ method: "POST" }), t.handler);
    void intercept(req({ method: "POST" }), t.handler);
    expect(t.calls).toHaveLength(2);
  });

  test("only shares while in flight: a later GET sends again", async () => {
    let n = 0;
    const intercept = createDedupeInterceptor();
    const run = (): Promise<ApiHttpResponse> =>
      intercept(req(), () => Promise.resolve(ok(String(n++))));
    expect((await run()).body).toBe("0");
    expect((await run()).body).toBe("1");
  });

  test("a rejection reaches every sharer and is not cached", async () => {
    const intercept = createDedupeInterceptor();
    let calls = 0;
    const failing = (): Promise<ApiHttpResponse> => {
      calls += 1;
      return Promise.reject(new Error("boom"));
    };
    const [a, b] = [intercept(req(), failing), intercept(req(), failing)];
    expect(await settle(a)).toBeInstanceOf(Error);
    expect(await settle(b)).toBeInstanceOf(Error);
    expect(calls).toBe(1);
    await settle(intercept(req(), failing));
    expect(calls).toBe(2);
  });

  test("one caller aborting leaves the other running; the last abort cancels the transport", async () => {
    const t = pendingTransport();
    const intercept = createDedupeInterceptor();
    const c1 = new AbortController();
    const c2 = new AbortController();
    const a = settle(intercept(req({ signal: c1.signal }), t.handler));
    const b = settle(intercept(req({ signal: c2.signal }), t.handler));
    c1.abort();
    expect(await a).toMatchObject({ kind: "cancelled" });
    expect(t.calls[0]?.signal?.aborted).toBe(false);
    c2.abort();
    expect(await b).toMatchObject({ kind: "cancelled" });
    expect(t.calls[0]?.signal?.aborted).toBe(true);
    void intercept(req(), t.handler);
    expect(t.calls).toHaveLength(2);
  });
});

describe("abort helpers (20.2)", () => {
  test("abortOnDestroy aborts when the owner is destroyed", () => {
    const callbacks: Array<() => void> = [];
    const signal = abortOnDestroy({
      onDestroy: (cb: () => void) => callbacks.push(cb),
    } as never);
    expect(signal.aborted).toBe(false);
    callbacks.forEach((cb) => cb());
    expect(signal.aborted).toBe(true);
  });

  test("abortOnNavigation aborts on the first navigation start", () => {
    const starts = new Subject<unknown>();
    const signal = abortOnNavigation(starts, {
      onDestroy: () => undefined,
    } as never);
    starts.next({});
    expect(signal.aborted).toBe(true);
  });

  test("mergeAbortSignals aborts when any input aborts", () => {
    const a = new AbortController();
    const b = new AbortController();
    const merged = mergeAbortSignals(a.signal, undefined, b.signal);
    expect(merged?.aborted).toBe(false);
    b.abort();
    expect(merged?.aborted).toBe(true);
    expect(mergeAbortSignals(undefined)).toBeUndefined();
  });
});
