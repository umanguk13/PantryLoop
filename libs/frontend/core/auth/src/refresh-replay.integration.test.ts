import "@angular/compiler";
import { Injector, inject } from "@angular/core";
import { createApplication } from "@angular/platform-browser";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  API_ACCESS_TOKEN_SOURCE,
  API_CLIENT,
  API_CLIENT_PLATFORM,
  API_REQUEST_CONTEXT,
  API_RUNTIME_CONFIG,
  API_TOKEN_REFRESHER,
  createSubmission,
  idempotencyExempt,
  provideApiClient,
  type ApiClient,
} from "@pantryloop/frontend/core/api";
import { isApiError } from "@pantryloop/frontend/shared/models";
import {
  ERROR_FIXTURES,
  FIXTURE_ORG_ID_NGO,
  MOCK_VALID_EMAIL,
  MOCK_VALID_PASSWORD,
  createMockGateway,
  type MockGateway,
} from "@pantryloop/frontend/shared/testing";
import {
  ApiAuthContextSource,
  AUTH_ADAPTER,
  AUTH_CONFIG,
  AUTH_CONTEXT_SOURCE,
  DefaultAuthAdapter,
  SESSION_STRATEGY,
  WebCookieSessionStrategy,
  provideAuthTokenRefresher,
  type AuthTransport,
  type AuthTransportRequest,
  type SessionEvent,
} from "./index.ts";

// Validates: Requirements 16.6, 16.7, 20.5
// Real DefaultAuthAdapter + real ApiClient (HttpClient on fetch) over the shared mock gateway.
// core/api is imported by this test file only; production core/auth code never imports it.

const BASE = "https://api.pantryloop.example";
const NOW = Date.parse("2025-01-01T00:00:00.000Z");
const FIRST_TOKEN = "fixture-access-token";
const SECOND_TOKEN = "fixture-access-token-2";

interface FetchCall {
  readonly method: string;
  readonly path: string;
  readonly headers: Record<string, string>;
}

let gateway: MockGateway;
let calls: FetchCall[];
let strategyCalls: AuthTransportRequest[];
/** Bearer tokens the Gateway answers with TOKEN_EXPIRED. `"*"` rejects every token. */
let expiredTokens: Set<string>;
/** Paths answered with TOKEN_EXPIRED whatever the token. */
let expiredPaths: Set<string>;
let rejectRefresh: boolean;
let destroy: (() => void) | undefined;

beforeEach(() => {
  gateway = createMockGateway();
  calls = [];
  strategyCalls = [];
  expiredTokens = new Set();
  expiredPaths = new Set();
  rejectRefresh = false;
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      const path = new URL(url).pathname;
      const headers: Record<string, string> = {};
      new Headers(init?.headers).forEach((value, name) => {
        headers[name] = value;
      });
      const method = init?.method ?? "GET";
      const body =
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as unknown)
          : undefined;
      calls.push({ method, path, headers });
      const bearer = headers["authorization"]?.replace(/^Bearer\s+/, "");
      const expired =
        expiredPaths.has(path) ||
        (bearer !== undefined &&
          (expiredTokens.has("*") || expiredTokens.has(bearer)));
      const reply = expired
        ? ERROR_FIXTURES.TOKEN_EXPIRED.response
        : gateway.handle({ method, path, headers, body });
      return new Response(
        reply.body === undefined ? null : JSON.stringify(reply.body),
        {
          status: reply.status,
          headers: { "content-type": "application/json" },
        },
      );
    },
  );
});

afterEach(() => {
  destroy?.();
  destroy = undefined;
  vi.unstubAllGlobals();
});

/** The strategy's own transport to the auth endpoints, straight onto the mock gateway. */
const strategyTransport = (): AuthTransport => ({
  async send(request) {
    strategyCalls.push(request);
    if (rejectRefresh && request.path.endsWith("/auth/refresh")) {
      return {
        status: 401,
        body: ERROR_FIXTURES.UNAUTHENTICATED.response.body,
      };
    }
    const response = gateway.handle({
      method: request.method,
      path: request.path,
      headers: request.headers,
      ...(request.body === undefined ? {} : { body: request.body }),
    });
    return { status: response.status, body: response.body };
  },
});

const refreshCount = (): number =>
  strategyCalls.filter((r) => r.path.endsWith("/auth/refresh")).length;

/**
 * The composition root, as the app writes it. The circle core/auth -> core/api -> core/auth is
 * closed by injection: the adapter gets its context source from the client lazily (a direct
 * `inject(API_CLIENT)` there would be a DI cycle), and the client gets the token source and the
 * refresher from the adapter.
 */
async function compose() {
  const app = await createApplication({
    providers: [
      provideApiClient(),
      { provide: API_RUNTIME_CONFIG, useValue: { apiBaseUrl: BASE } },
      {
        provide: API_REQUEST_CONTEXT,
        useValue: {
          getActiveOrganizationId: () => null,
          getLocale: () => "en",
        },
      },
      { provide: API_CLIENT_PLATFORM, useValue: "web" },
      {
        provide: SESSION_STRATEGY,
        useFactory: () => new WebCookieSessionStrategy(strategyTransport()),
      },
      {
        provide: AUTH_CONFIG,
        useValue: {
          refreshSafetyMarginSeconds: 60,
          refreshRetryDelaySeconds: 30,
        },
      },
      {
        provide: AUTH_CONTEXT_SOURCE,
        useFactory: () => {
          const injector = inject(Injector);
          return new ApiAuthContextSource({
            api: {
              get: (path) => injector.get(API_CLIENT).get(path),
              post: (path, body, idempotency) =>
                injector.get(API_CLIENT).post(path, body, idempotency),
            },
            newSubmission: () => createSubmission(),
          });
        },
      },
      {
        provide: AUTH_ADAPTER,
        useFactory: () =>
          new DefaultAuthAdapter({
            strategy: inject(SESSION_STRATEGY),
            config: inject(AUTH_CONFIG),
            contextSource: inject(AUTH_CONTEXT_SOURCE),
            now: () => NOW,
          }),
      },
      {
        provide: API_ACCESS_TOKEN_SOURCE,
        useFactory: () => inject(AUTH_ADAPTER),
      },
      provideAuthTokenRefresher(API_TOKEN_REFRESHER),
    ],
  });
  destroy = () => {
    (app.injector.get(AUTH_ADAPTER) as DefaultAuthAdapter).dispose();
    app.destroy();
  };
  const adapter = app.injector.get(AUTH_ADAPTER) as DefaultAuthAdapter;
  const client: ApiClient = app.injector.get(API_CLIENT);
  const events: SessionEvent[] = [];
  adapter.sessionEvents.subscribe((e) => events.push(e));
  const login = await adapter.login({
    email: MOCK_VALID_EMAIL,
    password: MOCK_VALID_PASSWORD,
  });
  expect(login).toEqual({ ok: true });
  expect(adapter.currentState).toBe("authenticated");
  calls.length = 0; // only count what the test does
  strategyCalls.length = 0;
  return { adapter, client, events };
}

const settle = (p: Promise<unknown>): Promise<unknown> =>
  p.then(
    (v) => v,
    (e: unknown) => e,
  );

describe("refresh and replay: DefaultAuthAdapter + ApiClient over the mock gateway", () => {
  test("concurrent TOKEN_EXPIRED responses cause exactly one refresh and every request is replayed with the new token", async () => {
    const { client, adapter } = await compose();
    expiredTokens.add(FIRST_TOKEN);
    const results = await Promise.all(
      [1, 2, 3].map((n) => client.get("/me", { query: { n } })),
    );
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(refreshCount()).toBe(1);
    const meCalls = calls.filter((c) => c.path === "/api/v1/me");
    expect(meCalls).toHaveLength(6);
    expect(
      meCalls.filter(
        (c) => c.headers["authorization"] === `Bearer ${FIRST_TOKEN}`,
      ),
    ).toHaveLength(3);
    expect(
      meCalls.filter(
        (c) => c.headers["authorization"] === `Bearer ${SECOND_TOKEN}`,
      ),
    ).toHaveLength(3);
    expect(adapter.currentState).toBe("authenticated");
  });

  test("the replay of a mutating call keeps the Idempotency-Key and the correlation id", async () => {
    const { client } = await compose();
    expiredTokens.add(FIRST_TOKEN);
    const response = await client.post(
      "/me/active-organization",
      { organizationId: FIXTURE_ORG_ID_NGO },
      createSubmission(),
    );
    expect(response.status).toBe(200);
    const posts = calls.filter(
      (c) => c.method === "POST" && c.path === "/api/v1/me/active-organization",
    );
    expect(posts).toHaveLength(2);
    expect(posts[0]?.headers["idempotency-key"]).toBeTruthy();
    expect(posts[1]?.headers["idempotency-key"]).toBe(
      posts[0]?.headers["idempotency-key"],
    );
    expect(posts[1]?.headers["x-correlation-id"]).toBe(
      posts[0]?.headers["x-correlation-id"],
    );
    expect(posts[0]?.headers["authorization"]).toBe(`Bearer ${FIRST_TOKEN}`);
    expect(posts[1]?.headers["authorization"]).toBe(`Bearer ${SECOND_TOKEN}`);
    expect(refreshCount()).toBe(1);
  });

  test("a rejected refresh ends the session through the adapter and surfaces unauthenticated, without a replay", async () => {
    const { client, adapter, events } = await compose();
    expiredTokens.add(FIRST_TOKEN);
    rejectRefresh = true;
    const error = await settle(client.get("/me"));
    expect(isApiError(error) && error.kind).toBe("unauthenticated");
    expect(calls.filter((c) => c.path === "/api/v1/me")).toHaveLength(1);
    expect(refreshCount()).toBe(1);
    expect(adapter.currentState).toBe("unauthenticated");
    expect(await adapter.getAccessToken()).toBeNull();
    expect(events).toContainEqual({
      type: "sessionEnded",
      reason: "refreshFailed",
    });
  });

  test("an auth endpoint answering TOKEN_EXPIRED is surfaced: no refresh, no replay", async () => {
    const { client } = await compose();
    expiredPaths.add("/api/v1/auth/session");
    const error = await settle(
      client.post(
        "/auth/session",
        { email: MOCK_VALID_EMAIL, password: MOCK_VALID_PASSWORD },
        idempotencyExempt("auth endpoints take no key"),
      ),
    );
    expect(isApiError(error) && error.kind).toBe("tokenExpired");
    expect(refreshCount()).toBe(0);
    expect(calls.filter((c) => c.path === "/api/v1/auth/session")).toHaveLength(
      1,
    );
  });

  test("never loops: a Gateway that keeps answering TOKEN_EXPIRED gets one refresh and one replay", async () => {
    const { client, adapter } = await compose();
    expiredTokens.add("*");
    const error = await settle(client.get("/me"));
    expect(isApiError(error) && error.kind).toBe("tokenExpired");
    expect(refreshCount()).toBe(1);
    expect(calls.filter((c) => c.path === "/api/v1/me")).toHaveLength(2);
    expect(adapter.currentState).toBe("authenticated");
  });
});
