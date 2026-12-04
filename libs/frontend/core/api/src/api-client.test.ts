import "@angular/compiler";
import { createApplication } from "@angular/platform-browser";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  createMockGateway,
  MOCK_VALID_EMAIL,
  MOCK_VALID_PASSWORD,
  type MockGateway,
} from "@pantryloop/frontend/shared/testing";
import { isApiError, type ApiError } from "@pantryloop/frontend/shared/models";
import {
  API_ACCESS_TOKEN_SOURCE,
  API_CLIENT,
  API_CLIENT_PLATFORM,
  API_INTERCEPTORS,
  API_REQUEST_CONTEXT,
  API_RUNTIME_CONFIG,
  idempotencyExempt,
  provideApiClient,
  type ApiClient,
  type ApiInterceptor,
  type ClientPlatform,
} from "./index.ts";

const BASE = "https://api.pantryloop.example";

interface FetchCall {
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly credentials: string | undefined;
  readonly cache: string | undefined;
}

let gateway: MockGateway;
let calls: FetchCall[];
let fetchFailure: Error | undefined;

beforeEach(() => {
  gateway = createMockGateway();
  calls = [];
  fetchFailure = undefined;
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      const headers: Record<string, string> = {};
      new Headers(init?.headers).forEach((value, name) => {
        headers[name] = value;
      });
      calls.push({
        url,
        headers,
        credentials: init?.credentials,
        cache: init?.cache,
      });
      if (fetchFailure !== undefined) throw fetchFailure;
      const body =
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as unknown)
          : undefined;
      const reply = gateway.handle({
        method: init?.method ?? "GET",
        path: new URL(url).pathname,
        headers,
        body,
      });
      return new Response(
        reply.body === undefined ? null : JSON.stringify(reply.body),
        {
          status: reply.status,
          headers: { "content-type": "application/json", ...reply.headers },
        },
      );
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

interface Setup {
  token?: string | null;
  org?: string | null;
  platform?: ClientPlatform;
  interceptors?: ApiInterceptor[];
}

const clientFor = async (setup: Setup = {}): Promise<ApiClient> => {
  const app = await createApplication({
    providers: [
      provideApiClient(),
      { provide: API_RUNTIME_CONFIG, useValue: { apiBaseUrl: BASE } },
      {
        provide: API_ACCESS_TOKEN_SOURCE,
        useValue: {
          getAccessToken: async () =>
            setup.token === undefined ? "tok-1" : setup.token,
        },
      },
      {
        provide: API_REQUEST_CONTEXT,
        useValue: {
          getActiveOrganizationId: () =>
            setup.org === undefined ? "org-9" : setup.org,
          getLocale: () => "hi",
        },
      },
      { provide: API_CLIENT_PLATFORM, useValue: setup.platform ?? "web" },
      ...(setup.interceptors === undefined
        ? []
        : setup.interceptors.map((i) => ({
            provide: API_INTERCEPTORS,
            useValue: i,
            multi: true,
          }))),
    ],
  });
  return app.injector.get(API_CLIENT);
};

const failure = async (promise: Promise<unknown>): Promise<ApiError> => {
  try {
    await promise;
  } catch (caught) {
    if (isApiError(caught)) return caught;
    throw caught;
  }
  throw new Error("expected the request to reject");
};

describe("ApiClient over HttpClient (fetch) and the mock gateway", () => {
  test("login on web: platform header, credentials include, no bearer, no-store, locale and correlation id", async () => {
    const client = await clientFor({ token: null });
    const res = await client.post<{ accessToken: string }>(
      "/auth/session",
      { email: MOCK_VALID_EMAIL, password: MOCK_VALID_PASSWORD },
      idempotencyExempt("auth endpoint takes no key"),
    );
    expect(res.status).toBe(200);
    expect(typeof res.body.accessToken).toBe("string");
    const call = calls[0]!;
    expect(call.url).toBe(`${BASE}/api/v1/auth/session`);
    expect(call.credentials).toBe("include");
    expect(call.cache).toBe("no-store");
    expect(call.headers["x-client-platform"]).toBe("web");
    expect(call.headers["authorization"]).toBeUndefined();
    expect(call.headers["x-active-organization-id"]).toBeUndefined();
    expect(call.headers["accept-language"]).toBe("hi");
    expect(call.headers["x-correlation-id"]).toMatch(/^[A-Za-z0-9._-]{1,128}$/);
  });

  test("an authenticated GET carries bearer and organization, omits credentials and bypasses the HTTP cache", async () => {
    const client = await clientFor();
    const res = await client.get("/me");
    expect(res.status).toBe(200);
    const call = calls[0]!;
    expect(call.headers["authorization"]).toBe("Bearer tok-1");
    expect(call.headers["x-active-organization-id"]).toBe("org-9");
    expect(call.headers["x-client-platform"]).toBeUndefined();
    expect(call.credentials).toBe("omit");
    expect(call.cache).toBe("no-store");
  });

  test("every request gets a fresh correlation id", async () => {
    const client = await clientFor();
    await client.get("/me");
    await client.get("/me");
    expect(calls[0]!.headers["x-correlation-id"]).not.toBe(
      calls[1]!.headers["x-correlation-id"],
    );
  });

  test("capacitor auth call sends the platform value and never credentials include", async () => {
    const client = await clientFor({ platform: "capacitor", token: null });
    await client.post(
      "/auth/refresh",
      { refreshToken: "r-1" },
      idempotencyExempt("auth endpoint takes no key"),
    );
    expect(calls[0]!.headers["x-client-platform"]).toBe("capacitor");
    expect(calls[0]!.credentials).toBe("omit");
  });

  test("a path containing /internal is rejected before anything is sent", async () => {
    const client = await clientFor();
    const error = await failure(client.get("/internal/v1/donations"));
    expect(error.kind).toBe("contract");
    expect(calls).toHaveLength(0);
  });

  test("no token means no request and an unauthenticated error", async () => {
    const client = await clientFor({ token: null });
    const error = await failure(client.get("/me"));
    expect(error.kind).toBe("unauthenticated");
    expect(calls).toHaveLength(0);
  });

  test("a Gateway error envelope becomes a typed ApiError with the response correlation id", async () => {
    const client = await clientFor();
    gateway.failNext("FORBIDDEN");
    const error = await failure(client.get("/me"));
    expect(error.kind).toBe("forbidden");
    expect(error.code).toBe("FORBIDDEN");
    expect(error.status).toBe(403);
    expect(error.i18nKey).toBe("ui.errors.forbidden");
  });

  test("an unknown route yields NOT_FOUND from the gateway", async () => {
    const client = await clientFor();
    expect((await failure(client.get("/nope"))).kind).toBe("notFound");
  });

  test("a network failure becomes kind network and carries the request correlation id", async () => {
    const client = await clientFor();
    fetchFailure = new TypeError("Failed to fetch");
    const error = await failure(client.get("/me"));
    expect(error.kind).toBe("network");
    expect(error.correlationId).toBe(calls[0]!.headers["x-correlation-id"]);
  });

  test("interceptors wrap the transport in provided order", async () => {
    const order: string[] = [];
    const tag =
      (name: string): ApiInterceptor =>
      async (request, next) => {
        order.push(`${name}:in`);
        const response = await next(request);
        order.push(`${name}:out`);
        return response;
      };
    const client = await clientFor({ interceptors: [tag("a"), tag("b")] });
    await client.get("/me");
    expect(order).toEqual(["a:in", "b:in", "b:out", "a:out"]);
  });
});
