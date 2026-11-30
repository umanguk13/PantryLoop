import "@angular/compiler";
import type { ApiError } from "@pantryloop/frontend/shared/models";
import { createApplication } from "@angular/platform-browser";
import { afterEach, describe, expect, test, vi } from "vitest";
import * as api from "./index.ts";
import type { ApiHttpResponse } from "./api-client.ts";
import type { PreparedRequest } from "./request-builder.ts";
import {
  createRefreshReplayInterceptor,
  type TokenRefresher,
} from "./refresh-replay-interceptor.ts";

// Validates: Requirements 16.6, 20.5

const ok = (tag: string): ApiHttpResponse => ({
  status: 200,
  body: tag,
  headers: {},
});
const apiError = (kind: ApiError["kind"], code: string): ApiError => ({
  kind,
  code,
  i18nKey: `ui.errors.${kind}`,
  status: 401,
  retryable: false,
});
const expired = (): ApiError => apiError("tokenExpired", "TOKEN_EXPIRED");

const request = (over: Partial<PreparedRequest> = {}): PreparedRequest => ({
  method: "POST",
  url: "https://api.test/api/v1/reservations",
  path: "/reservations",
  headers: {
    Authorization: "Bearer old",
    "Idempotency-Key": "key-1",
    "x-correlation-id": "corr-1",
  },
  credentials: "omit",
  correlationId: "corr-1",
  isAuthEndpoint: false,
  hasBearer: true,
  ...over,
});

/** The gateway accepts only the current token. The refresher swaps it after a delay. */
function setup(
  options: { refreshResult?: boolean; stillExpired?: boolean } = {},
) {
  // `token` is what the client holds. The Gateway has already moved on to "new", so "old" is expired.
  const state = {
    token: "old",
    gatewayToken: options.stillExpired === true ? "never" : "new",
    refreshCalls: 0,
    seen: [] as PreparedRequest[],
  };
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const refresher: TokenRefresher = {
    async refresh() {
      state.refreshCalls += 1;
      await gate;
      if (options.refreshResult === false) {
        state.token = "";
        return false;
      }
      state.token = "new";
      return true;
    },
  };
  const next = async (r: PreparedRequest): Promise<ApiHttpResponse> => {
    state.seen.push(r);
    if (r.headers["Authorization"] !== `Bearer ${state.gatewayToken}`)
      throw expired();
    return ok("done");
  };
  const interceptor = createRefreshReplayInterceptor({
    refresher,
    tokens: {
      getAccessToken: async () => (state.token === "" ? null : state.token),
    },
  });
  return { state, interceptor, next, release };
}

const settle = (p: Promise<unknown>): Promise<unknown> =>
  p.then(
    (v) => v,
    (e: unknown) => e,
  );

describe("refresh replay interceptor", () => {
  test("concurrent TOKEN_EXPIRED responses cause exactly one refresh and one replay each", async () => {
    const s = setup();
    const runs = [1, 2, 3].map((n) =>
      s.interceptor(
        request({
          correlationId: `c${n}`,
          headers: { ...request().headers, "x-correlation-id": `c${n}` },
        }),
        s.next,
      ),
    );
    await new Promise((r) => setTimeout(r, 0));
    s.release();
    const results = await Promise.all(runs);
    expect(results.map((r) => r.body)).toEqual(["done", "done", "done"]);
    expect(s.state.refreshCalls).toBe(1);
    // 3 originals + 3 replays.
    expect(s.state.seen).toHaveLength(6);
  });

  test("the replay keeps the Idempotency-Key and correlation context and only swaps the bearer", async () => {
    const s = setup();
    s.release();
    await s.interceptor(request(), s.next);
    const [first, replay] = s.state.seen;
    expect(first?.headers["Authorization"]).toBe("Bearer old");
    expect(replay?.headers["Authorization"]).toBe("Bearer new");
    expect(replay?.headers["Idempotency-Key"]).toBe("key-1");
    expect(replay?.headers["x-correlation-id"]).toBe("corr-1");
    expect(replay?.correlationId).toBe("corr-1");
    expect({ ...replay?.headers, Authorization: "" }).toEqual({
      ...first?.headers,
      Authorization: "",
    });
  });

  test("a late TOKEN_EXPIRED for an already-replaced token replays without another refresh", async () => {
    const s = setup();
    s.release();
    await s.interceptor(request(), s.next);
    expect(s.state.refreshCalls).toBe(1);
    // A request that left with the old token and is rejected after the refresh finished.
    await s.interceptor(request(), s.next);
    expect(s.state.refreshCalls).toBe(1);
  });

  test("a failed refresh surfaces unauthenticated with the correlation id and does not replay", async () => {
    const s = setup({ refreshResult: false });
    s.release();
    const error = await settle(s.interceptor(request(), s.next));
    expect(error).toMatchObject({
      kind: "unauthenticated",
      code: "UNAUTHENTICATED",
      correlationId: "corr-1",
    });
    expect(s.state.seen).toHaveLength(1);
  });

  test("a refresher that rejects counts as a failed refresh", async () => {
    const interceptor = createRefreshReplayInterceptor({
      refresher: { refresh: () => Promise.reject(new Error("boom")) },
      tokens: { getAccessToken: () => "old" },
    });
    const seen: PreparedRequest[] = [];
    const error = await settle(
      interceptor(request(), async (r) => {
        seen.push(r);
        throw expired();
      }),
    );
    expect(error).toMatchObject({ kind: "unauthenticated" });
    expect(seen).toHaveLength(1);
  });

  test("never refreshes or replays auth endpoints or requests without a bearer", async () => {
    for (const over of [
      { isAuthEndpoint: true, path: "/auth/refresh" },
      { hasBearer: false },
    ] as const) {
      const s = setup();
      s.release();
      const error = await settle(s.interceptor(request(over), s.next));
      expect(error).toMatchObject({ kind: "tokenExpired" });
      expect(s.state.refreshCalls).toBe(0);
      expect(s.state.seen).toHaveLength(1);
    }
  });

  test("only TOKEN_EXPIRED triggers a refresh: UNAUTHENTICATED and other errors pass through", async () => {
    for (const kind of ["unauthenticated", "forbidden", "internal"] as const) {
      const s = setup();
      const error = await settle(
        s.interceptor(request(), async () =>
          Promise.reject(apiError(kind, "X")),
        ),
      );
      expect(error).toMatchObject({ kind });
      expect(s.state.refreshCalls).toBe(0);
    }
  });

  test("never loops: a replay that is TOKEN_EXPIRED again is surfaced after one refresh and one replay", async () => {
    const s = setup({ stillExpired: true });
    s.release();
    const error = await settle(s.interceptor(request(), s.next));
    expect(error).toMatchObject({ kind: "tokenExpired" });
    expect(s.state.refreshCalls).toBe(1);
    expect(s.state.seen).toHaveLength(2);
  });

  test("a cancelled request is not refreshed", async () => {
    const s = setup();
    const controller = new AbortController();
    controller.abort();
    const error = await settle(
      s.interceptor(request({ signal: controller.signal }), s.next),
    );
    expect(error).toMatchObject({ kind: "tokenExpired" });
    expect(s.state.refreshCalls).toBe(0);
  });
});

describe("provideApiClient pipeline order (dedupe, refresh replay, retry, concurrency, timeout)", () => {
  type Reply = { status: number; code?: string };

  const compose = async (script: Reply[], refresh: () => Promise<boolean>) => {
    const seen: Array<{
      path: string;
      auth: string | undefined;
      key: string | undefined;
    }> = [];
    let token = "t1";
    let n = 0;
    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.href
              : input.url;
        const headers = new Headers(init?.headers);
        seen.push({
          path: new URL(url).pathname,
          auth: headers.get("authorization") ?? undefined,
          key: headers.get("idempotency-key") ?? undefined,
        });
        const reply = script[Math.min(n, script.length - 1)] as Reply;
        n += 1;
        const body =
          reply.code === undefined
            ? {}
            : { error: { code: reply.code, message: "x" } };
        return new Response(JSON.stringify(body), {
          status: reply.status,
          headers: { "content-type": "application/json" },
        });
      },
    );
    const app = await createApplication({
      providers: [
        api.provideApiClient(),
        {
          provide: api.API_RETRY_CONFIG,
          useValue: {
            maxAttempts: 2,
            baseDelayMs: 0,
            maxDelayMs: 0,
            maxRetryAfterMs: 0,
          },
        },
        {
          provide: api.API_RUNTIME_CONFIG,
          useValue: { apiBaseUrl: "https://api.test" },
        },
        {
          provide: api.API_ACCESS_TOKEN_SOURCE,
          useValue: { getAccessToken: () => token },
        },
        {
          provide: api.API_REQUEST_CONTEXT,
          useValue: {
            getActiveOrganizationId: () => null,
            getLocale: () => "en",
          },
        },
        { provide: api.API_CLIENT_PLATFORM, useValue: "web" },
        {
          provide: api.API_TOKEN_REFRESHER,
          useValue: {
            refresh: async () => {
              const ok = await refresh();
              if (ok) token = "t2";
              return ok;
            },
          },
        },
      ],
    });
    return {
      client: app.injector.get(api.API_CLIENT),
      seen,
      destroy: () => app.destroy(),
    };
  };

  afterEach(() => vi.unstubAllGlobals());

  test("a 503 is retried inside one refresh replay: expired, replay 503, retry 200", async () => {
    let refreshes = 0;
    const s = await compose(
      [
        { status: 401, code: "TOKEN_EXPIRED" },
        { status: 503, code: "UPSTREAM_UNAVAILABLE" },
        { status: 200 },
      ],
      async () => {
        refreshes += 1;
        return true;
      },
    );
    const res = await s.client.get("/donations");
    expect(res.status).toBe(200);
    expect(refreshes).toBe(1);
    expect(s.seen.map((c) => c.auth)).toEqual([
      "Bearer t1",
      "Bearer t2",
      "Bearer t2",
    ]);
    s.destroy();
  });

  test("a mutating replay keeps the Idempotency-Key and is not retried by the retry policy", async () => {
    const s = await compose(
      [
        { status: 401, code: "TOKEN_EXPIRED" },
        { status: 503, code: "UPSTREAM_UNAVAILABLE" },
      ],
      async () => true,
    );
    const submission = api.createSubmission();
    const error = await settle(s.client.post("/reservations", {}, submission));
    expect(error).toMatchObject({ kind: "upstreamUnavailable" });
    expect(s.seen).toHaveLength(2);
    expect(s.seen.map((c) => c.key)).toEqual([submission.key, submission.key]);
    s.destroy();
  });
});
