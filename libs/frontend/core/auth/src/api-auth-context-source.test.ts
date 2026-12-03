import "@angular/compiler";
import { createApplication } from "@angular/platform-browser";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import fc from "fast-check";
import {
  API_ACCESS_TOKEN_SOURCE,
  API_CLIENT,
  API_CLIENT_PLATFORM,
  API_REQUEST_CONTEXT,
  API_RETRY_CONFIG,
  API_RUNTIME_CONFIG,
  createSubmission,
  provideApiClient,
} from "@pantryloop/frontend/core/api";
import {
  ERROR_FIXTURES,
  FIXTURE_ORG_ID_DONOR,
  FIXTURE_ORG_ID_NGO,
  FIXTURE_USER_ID,
  MOCK_VALID_EMAIL,
  MOCK_VALID_PASSWORD,
  SUCCESS_FIXTURES,
  createMockGateway,
  type MeResponseBody,
  type MockGateway,
} from "@pantryloop/frontend/shared/testing";
import type { RequestContext } from "@pantryloop/frontend/shared/models";
import {
  ApiAuthContextSource,
  DefaultAuthAdapter,
  WebCookieSessionStrategy,
  parseMeBody,
  type AuthConfig,
  type AuthTransport,
  type AuthTransportRequest,
} from "./index.ts";

// Validates: Requirements 15.3, 15.7, 21.5
// The real ApiClient runs over HttpClient (fetch backend) against the shared mock gateway.

const BASE = "https://api.pantryloop.example";
const CONFIG: AuthConfig = {
  refreshSafetyMarginSeconds: 60,
  refreshRetryDelaySeconds: 30,
};
const ME = SUCCESS_FIXTURES.meSingleMembership.response.body as MeResponseBody;
const ME_CONTEXT: RequestContext = {
  userId: FIXTURE_USER_ID,
  memberships: ME.memberships,
  activeOrganizationId: FIXTURE_ORG_ID_DONOR,
};

test("keeps only the authoritative platform-admin role without manufacturing memberships", () => {
  expect(
    parseMeBody({
      userId: "synthetic-admin",
      memberships: [],
      activeOrganizationId: null,
      platformRoles: ["PLATFORM_ADMIN"],
    }),
  ).toEqual({
    userId: "synthetic-admin",
    memberships: [],
    platformRoles: ["PLATFORM_ADMIN"],
  });
  expect(
    parseMeBody({
      userId: "synthetic-staff",
      memberships: [],
      platformRoles: ["DONOR_ADMIN", "UNKNOWN"],
    }),
  ).toEqual({ userId: "synthetic-staff", memberships: [] });
});

interface FetchCall {
  readonly method: string;
  readonly path: string;
  readonly headers: Record<string, string>;
  readonly body: unknown;
}

let gateway: MockGateway;
let calls: FetchCall[];
/** Paths for which fetch rejects as if the network were down. */
let offlinePaths: Set<string>;
/** Replaces the gateway reply for one path. */
let overrides: Map<string, { status: number; body: unknown }>;

beforeEach(() => {
  gateway = createMockGateway();
  calls = [];
  offlinePaths = new Set();
  overrides = new Map();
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
      const body =
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as unknown)
          : undefined;
      calls.push({ method: init?.method ?? "GET", path, headers, body });
      if (offlinePaths.has(path)) throw new TypeError("offline");
      const forced = overrides.get(path);
      const reply =
        forced ??
        gateway.handle({ method: init?.method ?? "GET", path, headers, body });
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
  vi.unstubAllGlobals();
});

/** A real ApiClient. The token source reads from `tokenOf`, as the app wires it to the adapter. */
async function sourceFor(
  tokenOf: () => Promise<string | null> = async () => "tok-1",
) {
  const app = await createApplication({
    providers: [
      provideApiClient(),
      // Zero backoff so the retry interceptor that provideApiClient() registers does not slow tests.
      {
        provide: API_RETRY_CONFIG,
        useValue: {
          maxAttempts: 2,
          baseDelayMs: 0,
          maxDelayMs: 0,
          maxRetryAfterMs: 0,
        },
      },
      { provide: API_RUNTIME_CONFIG, useValue: { apiBaseUrl: BASE } },
      {
        provide: API_ACCESS_TOKEN_SOURCE,
        useValue: { getAccessToken: tokenOf },
      },
      {
        provide: API_REQUEST_CONTEXT,
        useValue: {
          getActiveOrganizationId: () => null,
          getLocale: () => "en",
        },
      },
      { provide: API_CLIENT_PLATFORM, useValue: "web" },
    ],
  });
  const api = app.injector.get(API_CLIENT);
  return new ApiAuthContextSource({
    api,
    newSubmission: () => createSubmission(),
  });
}

/** Strategy transport straight onto the mock gateway (the auth endpoints). */
function strategyTransport(): AuthTransport & {
  readonly sent: AuthTransportRequest[];
} {
  const transport = {
    sent: [] as AuthTransportRequest[],
    async send(request: AuthTransportRequest) {
      transport.sent.push(request);
      const response = gateway.handle({
        method: request.method,
        path: request.path,
        headers: request.headers,
        ...(request.body === undefined ? {} : { body: request.body }),
      });
      return { status: response.status, body: response.body };
    },
  };
  return transport;
}

describe("parseMeBody (TEMPORARY wire shape to RequestContext)", () => {
  test("maps the fixture body and turns a null active organization into an absent one", () => {
    expect(parseMeBody(ME)).toEqual(ME_CONTEXT);
    const multi = SUCCESS_FIXTURES.meMultipleMembershipsUnresolved.response
      .body as MeResponseBody;
    const parsed = parseMeBody(multi);
    expect(parsed?.memberships).toHaveLength(2);
    expect(parsed).not.toHaveProperty("activeOrganizationId");
  });

  test("ignores unknown fields and drops memberships it cannot parse", () => {
    const parsed = parseMeBody({
      ...ME,
      provider: "supabase",
      extra: { secret: "x" },
      memberships: [
        { ...ME.memberships[0], phone: "+910000000000" },
        {
          ...ME.memberships[0],
          organizationId: "org-bad-role",
          role: "SUPER_ADMIN",
        },
        { organizationId: "org-missing-fields" },
        "nope",
      ],
    });
    expect(parsed).toEqual(ME_CONTEXT);
    expect(JSON.stringify(parsed)).not.toContain("phone");
  });

  test("an active organization that is not a parsed membership is dropped", () => {
    expect(
      parseMeBody({ ...ME, activeOrganizationId: "someone-elses-org" }),
    ).not.toHaveProperty("activeOrganizationId");
  });

  test("a wrong structure is rejected", () => {
    for (const body of [
      null,
      undefined,
      "me",
      42,
      [],
      {},
      { userId: "", memberships: [] },
      { userId: "u", memberships: "x" },
    ]) {
      expect(parseMeBody(body)).toBeUndefined();
    }
  });

  test("property: never throws, and the active organization is always one of the memberships", () => {
    fc.assert(
      fc.property(fc.anything(), (body) => {
        const parsed = parseMeBody(body);
        return (
          parsed === undefined ||
          parsed.activeOrganizationId === undefined ||
          parsed.memberships.some(
            (m) => m.organizationId === parsed.activeOrganizationId,
          )
        );
      }),
      { numRuns: 200 },
    );
  });
});

describe("ApiAuthContextSource over the real ApiClient", () => {
  test("load: GET /api/v1/me with the bearer token, returns the mapped context", async () => {
    const source = await sourceFor();
    expect(await source.load()).toEqual({ ok: true, context: ME_CONTEXT });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ method: "GET", path: "/api/v1/me" });
    expect(calls[0]?.headers["authorization"]).toBe("Bearer tok-1");
  });

  test("switchOrganization: POST with a fresh Idempotency-Key per switch, returns the updated context", async () => {
    const source = await sourceFor();
    const first = await source.switchOrganization(
      "ignored",
      FIXTURE_ORG_ID_NGO,
    );
    const second = await source.switchOrganization(
      "ignored",
      FIXTURE_ORG_ID_NGO,
    );
    for (const result of [first, second]) {
      expect(result.ok).toBe(true);
      if (result.ok)
        expect(result.context.activeOrganizationId).toBe(FIXTURE_ORG_ID_NGO);
    }
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({
      method: "POST",
      path: "/api/v1/me/active-organization",
      body: { organizationId: FIXTURE_ORG_ID_NGO },
    });
    const keys = calls.map((c) => c.headers["idempotency-key"]);
    expect(keys[0]).toBeTruthy();
    expect(keys[0]).not.toBe(keys[1]);
  });

  test("switchOrganization to a non-member organization is FORBIDDEN", async () => {
    const source = await sourceFor();
    expect(await source.switchOrganization("ignored", "not-a-member")).toEqual({
      ok: false,
      code: "FORBIDDEN",
    });
  });

  test("a 200 that names a different active organization than requested is not a switch", async () => {
    overrides.set("/api/v1/me/active-organization", {
      status: 200,
      body: { ...ME, activeOrganizationId: FIXTURE_ORG_ID_DONOR },
    });
    const source = await sourceFor();
    expect(
      await source.switchOrganization("ignored", FIXTURE_ORG_ID_NGO),
    ).toEqual({ ok: false, code: "FORBIDDEN" });
  });

  test.each([
    ["UNAUTHENTICATED", "UNAUTHENTICATED"],
    ["TOKEN_EXPIRED", "UNAUTHENTICATED"],
    ["FORBIDDEN", "FORBIDDEN"],
    ["UPSTREAM_UNAVAILABLE", "NETWORK_ERROR"],
    ["UPSTREAM_TIMEOUT", "NETWORK_ERROR"],
    ["AUTH_PROVIDER_UNAVAILABLE", "NETWORK_ERROR"],
    ["INTERNAL_ERROR", "NETWORK_ERROR"],
    ["NOT_FOUND", "UNEXPECTED"],
  ] as const)("gateway error %s maps to %s", async (gatewayCode, expected) => {
    const source = await sourceFor();
    // Persistent, not `failNext`: `provideApiClient()` retries GET on 502/503/504 (task 19.14), so a
    // one-shot failure would be retried away. TOKEN_EXPIRED is not refreshed here (no refresher bound).
    const { status, body } = ERROR_FIXTURES[gatewayCode].response;
    overrides.set("/api/v1/me", { status, body });
    expect(await source.load()).toEqual({ ok: false, code: expected });
  });

  test("a network failure is NETWORK_ERROR and a malformed body is INVALID_RESPONSE", async () => {
    const source = await sourceFor();
    offlinePaths.add("/api/v1/me");
    expect(await source.load()).toEqual({ ok: false, code: "NETWORK_ERROR" });
    offlinePaths.clear();
    overrides.set("/api/v1/me", { status: 200, body: { memberships: [] } });
    expect(await source.load()).toEqual({
      ok: false,
      code: "INVALID_RESPONSE",
    });
  });

  test("no token means no request: UNAUTHENTICATED", async () => {
    const source = await sourceFor(async () => null);
    expect(await source.load()).toEqual({ ok: false, code: "UNAUTHENTICATED" });
    expect(calls).toHaveLength(0);
  });
});

describe("DefaultAuthAdapter.restoreSession with the real ApiClient (Requirements 15.3, 15.7)", () => {
  async function restoreSetup() {
    const transport = strategyTransport();
    const holder: { adapter?: DefaultAuthAdapter } = {};
    const source = await sourceFor(async () =>
      holder.adapter === undefined ? null : holder.adapter.getAccessToken(),
    );
    const adapter = new DefaultAuthAdapter({
      strategy: new WebCookieSessionStrategy(transport),
      config: CONFIG,
      contextSource: source,
    });
    holder.adapter = adapter;
    return { adapter, transport };
  }

  test("refresh cookie accepted: /me is loaded with the restored token and the session is authenticated", async () => {
    const { adapter, transport } = await restoreSetup();
    const contexts: (RequestContext | null)[] = [];
    adapter.context.subscribe((c) => contexts.push(c));
    expect(await adapter.restoreSession()).toEqual({ ok: true });
    expect(adapter.currentState).toBe("authenticated");
    expect(contexts.at(-1)).toEqual(ME_CONTEXT);
    expect(transport.sent.map((r) => r.path)).toEqual(["/api/v1/auth/refresh"]);
    expect(calls.at(-1)?.headers["authorization"]).toBe(
      `Bearer ${await adapter.getAccessToken()}`,
    );
    expect(await adapter.getAccessToken()).toMatch(/^fixture-access-token/);
    adapter.dispose();
  });

  test("REFRESH_REJECTED: unauthenticated, /me is never called", async () => {
    const { adapter } = await restoreSetup();
    gateway.failNext("UNAUTHENTICATED");
    expect(await adapter.restoreSession()).toEqual({
      ok: false,
      code: "NO_SESSION",
    });
    expect(adapter.currentState).toBe("unauthenticated");
    expect(calls).toHaveLength(0);
    adapter.dispose();
  });

  test("/me unreachable after a good refresh: credential kept (no logout), reauthRequired, retry succeeds", async () => {
    const { adapter, transport } = await restoreSetup();
    offlinePaths.add("/api/v1/me");
    expect(await adapter.restoreSession()).toEqual({
      ok: false,
      code: "NETWORK_ERROR",
    });
    expect(adapter.currentState).toBe("reauthRequired");
    expect(transport.sent.some((r) => r.path === "/api/v1/auth/logout")).toBe(
      false,
    );
    expect(await adapter.getAccessToken()).toBeNull();

    offlinePaths.clear();
    expect(await adapter.restoreSession()).toEqual({ ok: true });
    expect(adapter.currentState).toBe("authenticated");
    adapter.dispose();
  });

  test("/me rejects the new token: the half-open session is signed out and ends unauthenticated", async () => {
    const { adapter, transport } = await restoreSetup();
    overrides.set("/api/v1/me", {
      status: 401,
      body: {
        error: { code: "UNAUTHENTICATED", message: "x", correlationId: "c" },
      },
    });
    expect(await adapter.restoreSession()).toEqual({
      ok: false,
      code: "UNAUTHENTICATED",
    });
    expect(adapter.currentState).toBe("unauthenticated");
    expect(transport.sent.some((r) => r.path === "/api/v1/auth/logout")).toBe(
      true,
    );
    adapter.dispose();
  });

  test("login through the same wiring loads /me", async () => {
    const { adapter } = await restoreSetup();
    expect(
      await adapter.login({
        email: MOCK_VALID_EMAIL,
        password: MOCK_VALID_PASSWORD,
      }),
    ).toEqual({ ok: true });
    expect(adapter.currentState).toBe("authenticated");
    adapter.dispose();
  });
});
