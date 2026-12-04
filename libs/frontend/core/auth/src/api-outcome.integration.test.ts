import "@angular/compiler";
import { Injector, inject } from "@angular/core";
import { createApplication } from "@angular/platform-browser";
import { Router, provideRouter } from "@angular/router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  API_ACCESS_TOKEN_SOURCE,
  API_CLIENT,
  API_CLIENT_PLATFORM,
  API_OUTCOME_BUS,
  API_REQUEST_CONTEXT,
  API_RUNTIME_CONFIG,
  API_TOKEN_REFRESHER,
  API_WRITE_BLOCKER,
  createSubmission,
  idempotencyExempt,
  provideApiClient,
  type ApiClient,
  type ApiOutcome,
} from "@pantryloop/frontend/core/api";
import { isApiError } from "@pantryloop/frontend/shared/models";
import {
  ERROR_FIXTURES,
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
  OUTCOME_HANDLER,
  ReturnRouteStore,
  SESSION_STRATEGY,
  WebCookieSessionStrategy,
  provideApiOutcomeBinding,
  provideAuthTokenRefresher,
  provideOutcomeHandler,
  provideWriteBlocker,
  type AuthTransport,
  type SessionEvent,
} from "./index.ts";

// Validates: Requirements 17.3, 17.4, 17.5, 17.6
// Real DefaultAuthAdapter + real ApiClient (HttpClient on fetch) + real router over the shared mock
// gateway. core/api is imported by this test file only; production core/auth code never imports it.

const BASE = "https://api.pantryloop.example";
const NOW = Date.parse("2025-01-01T00:00:00.000Z");
const FIRST_TOKEN = "fixture-access-token";

interface FetchCall {
  readonly method: string;
  readonly path: string;
}

let gateway: MockGateway;
let calls: FetchCall[];
let expiredTokens: Set<string>;
let destroy: (() => void) | undefined;

beforeEach(() => {
  gateway = createMockGateway();
  calls = [];
  expiredTokens = new Set();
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
      calls.push({ method, path });
      const bearer = headers["authorization"]?.replace(/^Bearer\s+/, "");
      const reply =
        bearer !== undefined && expiredTokens.has(bearer)
          ? ERROR_FIXTURES.TOKEN_EXPIRED.response
          : gateway.handle({ method, path, headers, body });
      return new Response(
        reply.body === undefined ? null : JSON.stringify(reply.body),
        {
          status: reply.status,
          headers: {
            "content-type": "application/json",
            "x-correlation-id": "gw-corr-1",
          },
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

const strategyTransport = (): AuthTransport => ({
  async send(request) {
    const response = gateway.handle({
      method: request.method,
      path: request.path,
      headers: request.headers,
      ...(request.body === undefined ? {} : { body: request.body }),
    });
    return { status: response.status, body: response.body };
  },
});

async function compose(options: { login?: boolean } = {}) {
  const app = await createApplication({
    providers: [
      provideRouter([{ path: "**", children: [] }]),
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
      provideOutcomeHandler(),
      provideApiOutcomeBinding(API_OUTCOME_BUS),
      provideWriteBlocker(API_WRITE_BLOCKER),
    ],
  });
  const adapter = app.injector.get(AUTH_ADAPTER) as DefaultAuthAdapter;
  destroy = () => {
    adapter.dispose();
    app.destroy();
  };
  const client: ApiClient = app.injector.get(API_CLIENT);
  const router = app.injector.get(Router);
  const handler = app.injector.get(OUTCOME_HANDLER);
  const returnRoute = app.injector.get(ReturnRouteStore);
  const events: SessionEvent[] = [];
  adapter.sessionEvents.subscribe((e) => events.push(e));
  const outcomes: ApiOutcome[] = [];
  app.injector.get(API_OUTCOME_BUS).outcomes.subscribe((o) => outcomes.push(o));
  if (options.login !== false) {
    expect(
      await adapter.login({
        email: MOCK_VALID_EMAIL,
        password: MOCK_VALID_PASSWORD,
      }),
    ).toEqual({ ok: true });
    expect(adapter.currentState).toBe("authenticated");
  }
  calls.length = 0;
  return { adapter, client, router, handler, returnRoute, events, outcomes };
}

const settle = (p: Promise<unknown>): Promise<unknown> =>
  p.then(
    (v) => v,
    (e: unknown) => e,
  );
const kindOf = (e: unknown): string | undefined =>
  isApiError(e) ? e.kind : undefined;

describe("401 UNAUTHENTICATED (Requirement 17.3)", () => {
  test("from a protected endpoint: ends the session, remembers the route and navigates to login", async () => {
    const { adapter, client, router, returnRoute, events, handler } =
      await compose();
    await router.navigateByUrl("/ngo/donations");
    gateway.failNext("UNAUTHENTICATED");
    expect(kindOf(await settle(client.get("/me")))).toBe("unauthenticated");
    await vi.waitFor(() => expect(router.url).toBe("/login"));
    expect(adapter.currentState).toBe("unauthenticated");
    expect(await adapter.getAccessToken()).toBeNull();
    expect(events).toContainEqual({
      type: "sessionEnded",
      reason: "unauthenticatedResponse",
    });
    expect(returnRoute.route()).toBe("/ngo/donations");
    expect(handler.forbidden()).toBeNull();
  });

  test("a failed refresh ends the session once and still lands on login", async () => {
    const { adapter, client, router, events } = await compose();
    expiredTokens.add(FIRST_TOKEN);
    gateway.failNext("UNAUTHENTICATED"); // consumed by the refresh call
    const error = await settle(client.get("/me"));
    expect(kindOf(error)).toBe("unauthenticated");
    await vi.waitFor(() => expect(router.url).toBe("/login"));
    expect(adapter.currentState).toBe("unauthenticated");
    expect(events.filter((e) => e.type === "sessionEnded")).toHaveLength(1);
  });

  test("a refreshed and replayed request publishes no outcome", async () => {
    const { client, outcomes, router } = await compose();
    expiredTokens.add(FIRST_TOKEN);
    expect((await client.get("/me")).status).toBe(200);
    expect(outcomes).toEqual([]);
    expect(router.url).toBe("/");
  });

  test("from /auth/session: the login form gets the error, nothing navigates, nothing is published", async () => {
    const { adapter, client, router, outcomes, returnRoute } = await compose({
      login: false,
    });
    await router.navigateByUrl("/login");
    const error = await settle(
      client.post(
        "/auth/session",
        { email: MOCK_VALID_EMAIL, password: "wrong" },
        idempotencyExempt("auth endpoints take no key"),
      ),
    );
    expect(kindOf(error)).toBe("unauthenticated");
    expect(outcomes).toEqual([]);
    expect(router.url).toBe("/login");
    expect(adapter.currentState).toBe("initializing");
    expect(returnRoute.route()).toBeNull();
  });
});

describe("403 FORBIDDEN (Requirement 17.4)", () => {
  test("renders in place: state set, session kept, no redirect", async () => {
    const { adapter, client, router, handler, events } = await compose();
    await router.navigateByUrl("/ngo/reservations/123");
    gateway.failNext("FORBIDDEN");
    expect(kindOf(await settle(client.get("/reservations/123")))).toBe(
      "forbidden",
    );
    expect(handler.forbidden()).toEqual({
      correlationId: "fixture-correlation-id",
    });
    expect(router.url).toBe("/ngo/reservations/123");
    expect(adapter.currentState).toBe("authenticated");
    expect(events.some((e) => e.type === "sessionEnded")).toBe(false);
    expect(handler.writesBlocked()).toBe(false);
  });
});

describe("403 ORGANIZATION_SUSPENDED (Requirement 17.5)", () => {
  test("sets the suspended state and blocks further writes locally, reads still go out", async () => {
    const { adapter, client, router, handler } = await compose();
    await router.navigateByUrl("/ngo/reservations");
    gateway.failNext("ORGANIZATION_SUSPENDED");
    expect(
      kindOf(
        await settle(
          client.post(
            "/reservations",
            { donationId: "d-1" },
            createSubmission(),
          ),
        ),
      ),
    ).toBe("organizationSuspended");
    expect(handler.organizationSuspended()).toBe(true);
    expect(handler.writesBlocked()).toBe(true);
    expect(router.url).toBe("/ngo/reservations");
    expect(adapter.currentState).toBe("authenticated");

    calls.length = 0;
    const blocked = await settle(
      client.post("/reservations", { donationId: "d-2" }, createSubmission()),
    );
    expect(kindOf(blocked)).toBe("organizationSuspended");
    expect(calls).toEqual([]); // rejected locally: nothing sent
    expect((await client.get("/me")).status).toBe(200);
    expect(calls).toEqual([{ method: "GET", path: "/api/v1/me" }]);
  });

  test("ending the session lifts the block", async () => {
    const { adapter, client, handler } = await compose();
    gateway.failNext("ORGANIZATION_SUSPENDED");
    await settle(
      client.post("/reservations", { donationId: "d-1" }, createSubmission()),
    );
    expect(handler.writesBlocked()).toBe(true);
    await adapter.logout(); // an auth endpoint: never blocked
    expect(handler.writesBlocked()).toBe(false);
    expect(handler.organizationSuspended()).toBe(false);
  });
});

describe("503 AUTH_PROVIDER_UNAVAILABLE (Requirement 17.6)", () => {
  test("keeps the session and shows a retryable state without signing out", async () => {
    const { adapter, client, router, handler, events } = await compose();
    await router.navigateByUrl("/ngo/donations");
    gateway.failNext("AUTH_PROVIDER_UNAVAILABLE");
    // A POST: a GET would be retried by the retry interceptor and succeed on the second attempt.
    const error = await settle(
      client.post("/reservations", { donationId: "d-1" }, createSubmission()),
    );
    expect(kindOf(error)).toBe("authProviderUnavailable");
    expect(isApiError(error) && error.retryable).toBe(true);
    expect(handler.serviceUnavailable()).toEqual({
      correlationId: "fixture-correlation-id",
    });
    expect(adapter.currentState).toBe("authenticated");
    expect(await adapter.getAccessToken()).toBe(FIRST_TOKEN);
    expect(router.url).toBe("/ngo/donations");
    expect(events.some((e) => e.type === "sessionEnded")).toBe(false);

    handler.clearServiceUnavailable(); // the user's retry
    expect((await client.get("/me")).status).toBe(200);
    expect(handler.serviceUnavailable()).toBeNull();
  });
});
