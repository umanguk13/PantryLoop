import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import fc from "fast-check";
import {
  AUTH_ENDPOINT_PATHS,
  WebCookieSessionStrategy,
  type AuthTransport,
  type AuthTransportRequest,
} from "./index.ts";
import {
  MOCK_VALID_EMAIL,
  MOCK_VALID_PASSWORD,
  createMockGateway,
  type MockGateway,
  type StableErrorCode,
} from "@pantryloop/frontend/shared/testing";

interface Recorded {
  readonly request: AuthTransportRequest;
}

function gatewayTransport(
  gateway: MockGateway,
): AuthTransport & { readonly sent: Recorded[] } {
  const sent: Recorded[] = [];
  return {
    sent,
    async send(request) {
      sent.push({ request });
      const response = gateway.handle({
        method: request.method,
        path: request.path,
        headers: request.headers,
        ...(request.body === undefined ? {} : { body: request.body }),
      });
      return { status: response.status, body: response.body };
    },
  };
}

const credentials = { email: MOCK_VALID_EMAIL, password: MOCK_VALID_PASSWORD };

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("WebCookieSessionStrategy against the mock gateway (cookie mode)", () => {
  test("signIn returns a grant with only accessToken and expiresAt", async () => {
    const gateway = createMockGateway();
    const strategy = new WebCookieSessionStrategy(gatewayTransport(gateway));
    const result = await strategy.signIn(credentials);
    expect(result).toEqual({
      ok: true,
      grant: {
        accessToken: "fixture-access-token",
        expiresAt: "2025-01-01T01:00:00.000Z",
      },
    });
  });

  test("wrong password maps to INVALID_CREDENTIALS", async () => {
    const strategy = new WebCookieSessionStrategy(
      gatewayTransport(createMockGateway()),
    );
    expect(await strategy.signIn({ ...credentials, password: "nope" })).toEqual(
      {
        ok: false,
        code: "INVALID_CREDENTIALS",
      },
    );
  });

  test("renew and restore return a rotated access token with an empty request body", async () => {
    const transport = gatewayTransport(createMockGateway());
    const strategy = new WebCookieSessionStrategy(transport);
    const renewed = await strategy.renew();
    expect(renewed.ok && renewed.grant.accessToken).toBe(
      "fixture-access-token-2",
    );
    const restored = await strategy.restore();
    expect(restored.ok).toBe(true);
    for (const { request } of transport.sent)
      expect(request.body).toBeUndefined();
  });

  test("a refresh token in a response body is never exposed", async () => {
    const strategy = new WebCookieSessionStrategy({
      send: async () => ({
        status: 200,
        body: {
          accessToken: "a",
          tokenType: "Bearer",
          expiresAt: "2025-01-01T01:00:00.000Z",
          refreshToken: "must-not-leak",
        },
      }),
    });
    const result = await strategy.signIn(credentials);
    expect(JSON.stringify(result)).not.toContain("must-not-leak");
    expect(result.ok && Object.keys(result.grant).sort()).toEqual([
      "accessToken",
      "expiresAt",
    ]);
  });

  test("the cookie-mode gateway body carries no refresh token", async () => {
    const gateway = createMockGateway();
    const strategy = new WebCookieSessionStrategy(gatewayTransport(gateway));
    const result = await strategy.signIn(credentials);
    expect(JSON.stringify(result)).not.toMatch(/refresh/i);
  });

  test("signOut posts to logout, resolves, and never rejects on failure", async () => {
    const gateway = createMockGateway();
    const transport = gatewayTransport(gateway);
    await new WebCookieSessionStrategy(transport).signOut();
    expect(transport.sent.map((s) => s.request.path)).toEqual([
      AUTH_ENDPOINT_PATHS.logout,
    ]);
    await expect(
      new WebCookieSessionStrategy({
        send: () => Promise.reject(new Error("offline")),
      }).signOut(),
    ).resolves.toBeUndefined();
  });

  test("clearCredentials resolves and securityLevel is httpOnlyCookie", async () => {
    const strategy = new WebCookieSessionStrategy(
      gatewayTransport(createMockGateway()),
    );
    await expect(strategy.clearCredentials()).resolves.toBeUndefined();
    expect(await strategy.securityLevel()).toBe("httpOnlyCookie");
    expect(strategy.kind).toBe("web-cookie");
    expect(strategy.suspendsRenewalInBackground).toBe(false);
  });
});

describe("failure codes", () => {
  test("a 401 on refresh is REFRESH_REJECTED, and on restore NO_SESSION", async () => {
    const gateway = createMockGateway();
    const strategy = new WebCookieSessionStrategy(gatewayTransport(gateway));
    gateway.failNext("UNAUTHENTICATED");
    expect(await strategy.renew()).toEqual({
      ok: false,
      code: "REFRESH_REJECTED",
    });
    gateway.failNext("UNAUTHENTICATED");
    expect(await strategy.restore()).toEqual({ ok: false, code: "NO_SESSION" });
  });

  test("a 401 carrying details.reason REFRESH_REUSED is REFRESH_REUSED", async () => {
    const strategy = new WebCookieSessionStrategy({
      send: async () => ({
        status: 401,
        body: {
          error: {
            code: "UNAUTHENTICATED",
            details: { reason: "REFRESH_REUSED" },
          },
        },
      }),
    });
    expect(await strategy.renew()).toEqual({
      ok: false,
      code: "REFRESH_REUSED",
    });
  });

  test("a transport rejection is NETWORK_ERROR on every operation", async () => {
    const strategy = new WebCookieSessionStrategy({
      send: () => Promise.reject(new Error("x")),
    });
    expect(await strategy.signIn(credentials)).toEqual({
      ok: false,
      code: "NETWORK_ERROR",
    });
    expect(await strategy.renew()).toEqual({
      ok: false,
      code: "NETWORK_ERROR",
    });
    expect(await strategy.restore()).toEqual({
      ok: false,
      code: "NETWORK_ERROR",
    });
  });

  test.each<StableErrorCode>([
    "UPSTREAM_UNAVAILABLE",
    "UPSTREAM_TIMEOUT",
    "AUTH_PROVIDER_UNAVAILABLE",
  ])("%s keeps the credential (NETWORK_ERROR)", async (code) => {
    const gateway = createMockGateway();
    const strategy = new WebCookieSessionStrategy(gatewayTransport(gateway));
    gateway.failNext(code);
    expect(await strategy.renew()).toEqual({
      ok: false,
      code: "NETWORK_ERROR",
    });
  });

  test("other failures and malformed success bodies are UNEXPECTED", async () => {
    const gateway = createMockGateway();
    const strategy = new WebCookieSessionStrategy(gatewayTransport(gateway));
    gateway.failNext("RATE_LIMITED");
    expect(await strategy.renew()).toEqual({ ok: false, code: "UNEXPECTED" });
    const malformed = new WebCookieSessionStrategy({
      send: async () => ({ status: 200, body: {} }),
    });
    expect(await malformed.renew()).toEqual({ ok: false, code: "UNEXPECTED" });
  });
});

describe("credentialed calls and header scope (Requirement 18.6)", () => {
  test("every call goes to one of the three auth paths with credentials include and platform web", async () => {
    const gateway = createMockGateway();
    const transport = gatewayTransport(gateway);
    const strategy = new WebCookieSessionStrategy(transport);
    await strategy.signIn(credentials);
    await strategy.renew();
    await strategy.restore();
    await strategy.signOut();
    const allowed = new Set<string>(Object.values(AUTH_ENDPOINT_PATHS));
    expect(new Set(transport.sent.map((s) => s.request.path))).toEqual(allowed);
    for (const { request } of transport.sent) {
      expect(allowed.has(request.path)).toBe(true);
      expect(request.credentials).toBe("include");
      expect(request.headers).toEqual({ "X-Client-Platform": "web" });
    }
  });

  test("property: no sequence of operations ever sends a request outside the auth paths", async () => {
    const ops = [
      "signIn",
      "renew",
      "restore",
      "signOut",
      "clearCredentials",
    ] as const;
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.constantFrom(...ops), { maxLength: 12 }),
        async (sequence) => {
          const transport = gatewayTransport(createMockGateway());
          const strategy = new WebCookieSessionStrategy(transport);
          for (const op of sequence) {
            if (op === "signIn") await strategy.signIn(credentials);
            else await strategy[op]();
          }
          const allowed = new Set<string>(Object.values(AUTH_ENDPOINT_PATHS));
          return transport.sent.every(
            ({ request }) =>
              allowed.has(request.path) && request.credentials === "include",
          );
        },
      ),
      { numRuns: 30 },
    );
  });
});

describe("no JavaScript-accessible credential storage (Requirements 16.1, 16.2)", () => {
  test("runtime: no storage, cookie or IndexedDB access during any operation", async () => {
    const touched: string[] = [];
    const trap = (name: string): object =>
      new Proxy(
        {},
        {
          get(_t, prop) {
            touched.push(`${name}.${String(prop)}`);
            return undefined;
          },
          set(_t, prop) {
            touched.push(`${name}.${String(prop)}=`);
            return true;
          },
        },
      );
    vi.stubGlobal("localStorage", trap("localStorage"));
    vi.stubGlobal("sessionStorage", trap("sessionStorage"));
    vi.stubGlobal("indexedDB", trap("indexedDB"));
    const cookieSpy = vi.spyOn(document, "cookie", "get");
    const cookieSetSpy = vi.spyOn(document, "cookie", "set");

    const strategy = new WebCookieSessionStrategy(
      gatewayTransport(createMockGateway()),
    );
    await strategy.signIn(credentials);
    await strategy.restore();
    await strategy.renew();
    await strategy.securityLevel();
    await strategy.clearCredentials();
    await strategy.signOut();

    expect(touched).toEqual([]);
    expect(cookieSpy).not.toHaveBeenCalled();
    expect(cookieSetSpy).not.toHaveBeenCalled();
    cookieSpy.mockRestore();
    cookieSetSpy.mockRestore();
  });

  test("source: the strategy file has no storage, cookie or Supabase references in code", () => {
    const file = resolve(process.cwd(), "src", "web-session-strategy.ts");
    const code = readFileSync(file, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    for (const forbidden of [
      "document.cookie",
      "localStorage",
      "sessionStorage",
      "indexedDB",
      "@supabase/",
      "@capacitor/",
    ]) {
      expect(code).not.toContain(forbidden);
    }
  });
});
