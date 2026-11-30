import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import fc from "fast-check";
import {
  AUTH_ENDPOINT_PATHS,
  CAPACITOR_REFRESH_CREDENTIAL_KEY,
  CapacitorKeychainSessionStrategy,
  type AuthTransport,
  type AuthTransportRequest,
} from "./index.ts";
import {
  FakeSecureStorage,
  MOCK_VALID_EMAIL,
  MOCK_VALID_PASSWORD,
  createMockGateway,
  type MockGateway,
} from "@pantryloop/frontend/shared/testing";

function gatewayTransport(
  gateway: MockGateway,
): AuthTransport & { readonly sent: AuthTransportRequest[] } {
  const sent: AuthTransportRequest[] = [];
  return {
    sent,
    async send(request) {
      sent.push(request);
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
const stored = (s: FakeSecureStorage) =>
  s.get(CAPACITOR_REFRESH_CREDENTIAL_KEY);

function setup(level: "os-keystore" | "memory-only" | "none" = "os-keystore") {
  const gateway = createMockGateway();
  const transport = gatewayTransport(gateway);
  const storage = new FakeSecureStorage(level);
  const strategy = new CapacitorKeychainSessionStrategy(transport, storage);
  return { gateway, transport, storage, strategy };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("CapacitorKeychainSessionStrategy against the mock gateway (body mode)", () => {
  test("signIn returns a grant without the refresh credential and stores it in secure storage", async () => {
    const { strategy, storage } = setup();
    const result = await strategy.signIn(credentials);
    expect(result).toEqual({
      ok: true,
      grant: {
        accessToken: "fixture-access-token",
        expiresAt: "2025-01-01T01:00:00.000Z",
      },
    });
    expect(JSON.stringify(result)).not.toMatch(/refresh/i);
    expect(await stored(storage)).toEqual({
      status: "ok",
      value: "fixture-refresh-token",
    });
    expect(await strategy.securityLevel()).toBe("osKeystore");
  });

  test("wrong password maps to INVALID_CREDENTIALS and stores nothing", async () => {
    const { strategy, storage } = setup();
    expect(await strategy.signIn({ ...credentials, password: "x" })).toEqual({
      ok: false,
      code: "INVALID_CREDENTIALS",
    });
    expect(await stored(storage)).toEqual({ status: "ok", value: null });
  });

  test("renew presents the stored credential in the body and stores the rotated one", async () => {
    const { strategy, storage, transport } = setup();
    await strategy.signIn(credentials);
    const renewed = await strategy.renew();
    expect(renewed.ok && renewed.grant.accessToken).toBe(
      "fixture-access-token-2",
    );
    expect(transport.sent[1]?.body).toEqual({
      refreshToken: "fixture-refresh-token",
    });
    expect(await stored(storage)).toEqual({
      status: "ok",
      value: "fixture-refresh-token-2",
    });
  });

  test("restore after relaunch reads the credential from secure storage", async () => {
    const { gateway, storage } = setup();
    await storage.set(
      CAPACITOR_REFRESH_CREDENTIAL_KEY,
      "fixture-refresh-token",
    );
    const relaunched = new CapacitorKeychainSessionStrategy(
      gatewayTransport(gateway),
      storage,
    );
    const restored = await relaunched.restore();
    expect(restored.ok && restored.grant.accessToken).toBe(
      "fixture-access-token-2",
    );
  });

  test("restore with nothing stored is NO_SESSION and calls no endpoint", async () => {
    const { strategy, transport } = setup();
    expect(await strategy.restore()).toEqual({ ok: false, code: "NO_SESSION" });
    expect(await strategy.renew()).toEqual({ ok: false, code: "NO_SESSION" });
    expect(transport.sent).toEqual([]);
  });

  test("a rejected refresh clears the credential; restore maps it to NO_SESSION", async () => {
    const { gateway, strategy, storage } = setup();
    await strategy.signIn(credentials);
    gateway.failNext("UNAUTHENTICATED");
    expect(await strategy.renew()).toEqual({
      ok: false,
      code: "REFRESH_REJECTED",
    });
    expect(await stored(storage)).toEqual({ status: "ok", value: null });
    await storage.set(CAPACITOR_REFRESH_CREDENTIAL_KEY, "old");
    const again = new CapacitorKeychainSessionStrategy(
      gatewayTransport(gateway),
      storage,
    );
    gateway.failNext("UNAUTHENTICATED");
    expect(await again.restore()).toEqual({ ok: false, code: "NO_SESSION" });
    expect(await stored(storage)).toEqual({ status: "ok", value: null });
  });

  test("a 401 with details.reason REFRESH_REUSED is REFRESH_REUSED", async () => {
    const storage = new FakeSecureStorage("os-keystore");
    await storage.set(CAPACITOR_REFRESH_CREDENTIAL_KEY, "r");
    const strategy = new CapacitorKeychainSessionStrategy(
      {
        send: async () => ({
          status: 401,
          body: {
            error: {
              code: "UNAUTHENTICATED",
              details: { reason: "REFRESH_REUSED" },
            },
          },
        }),
      },
      storage,
    );
    expect(await strategy.renew()).toEqual({
      ok: false,
      code: "REFRESH_REUSED",
    });
  });

  test.each([
    "UPSTREAM_UNAVAILABLE",
    "UPSTREAM_TIMEOUT",
    "AUTH_PROVIDER_UNAVAILABLE",
  ] as const)("%s keeps the credential (NETWORK_ERROR)", async (code) => {
    const { gateway, strategy, storage } = setup();
    await strategy.signIn(credentials);
    gateway.failNext(code);
    expect(await strategy.renew()).toEqual({
      ok: false,
      code: "NETWORK_ERROR",
    });
    expect(await stored(storage)).toEqual({
      status: "ok",
      value: "fixture-refresh-token",
    });
  });

  test("a transport rejection is NETWORK_ERROR and keeps the credential", async () => {
    const storage = new FakeSecureStorage("os-keystore");
    await storage.set(CAPACITOR_REFRESH_CREDENTIAL_KEY, "r");
    const strategy = new CapacitorKeychainSessionStrategy(
      { send: () => Promise.reject(new Error("offline")) },
      storage,
    );
    expect(await strategy.signIn(credentials)).toEqual({
      ok: false,
      code: "NETWORK_ERROR",
    });
    expect(await strategy.renew()).toEqual({
      ok: false,
      code: "NETWORK_ERROR",
    });
    expect(await stored(storage)).toEqual({ status: "ok", value: "r" });
  });

  test("a success body without a refresh credential is UNEXPECTED and changes nothing stored", async () => {
    const storage = new FakeSecureStorage("os-keystore");
    await storage.set(CAPACITOR_REFRESH_CREDENTIAL_KEY, "r");
    const strategy = new CapacitorKeychainSessionStrategy(
      {
        send: async () => ({
          status: 200,
          body: { accessToken: "a", expiresAt: "2025-01-01T01:00:00.000Z" },
        }),
      },
      storage,
    );
    expect(await strategy.renew()).toEqual({ ok: false, code: "UNEXPECTED" });
    expect(await stored(storage)).toEqual({ status: "ok", value: "r" });
  });

  test("signOut calls logout with the credential, clears storage, and never rejects", async () => {
    const { strategy, storage, transport } = setup();
    await strategy.signIn(credentials);
    await strategy.signOut();
    const last = transport.sent.at(-1);
    expect(last?.path).toBe(AUTH_ENDPOINT_PATHS.logout);
    expect(last?.body).toEqual({ refreshToken: "fixture-refresh-token" });
    expect(await stored(storage)).toEqual({ status: "ok", value: null });

    const failing = new FakeSecureStorage("os-keystore");
    await failing.set(CAPACITOR_REFRESH_CREDENTIAL_KEY, "r");
    const offline = new CapacitorKeychainSessionStrategy(
      { send: () => Promise.reject(new Error("offline")) },
      failing,
    );
    await expect(offline.signOut()).resolves.toBeUndefined();
    expect(await stored(failing)).toEqual({ status: "ok", value: null });
  });

  test("clearCredentials removes the stored credential without calling the Gateway", async () => {
    const { strategy, storage, transport } = setup();
    await strategy.signIn(credentials);
    transport.sent.length = 0;
    await strategy.clearCredentials();
    expect(transport.sent).toEqual([]);
    expect(await stored(storage)).toEqual({ status: "ok", value: null });
    expect(await strategy.renew()).toEqual({ ok: false, code: "NO_SESSION" });
  });

  test("every request is a body-mode auth call: capacitor header, credentials omitted, auth paths only", async () => {
    const { strategy, transport } = setup();
    await strategy.signIn(credentials);
    await strategy.renew();
    await strategy.restore();
    await strategy.signOut();
    const allowed = new Set<string>(Object.values(AUTH_ENDPOINT_PATHS));
    for (const request of transport.sent) {
      expect(allowed.has(request.path)).toBe(true);
      expect(request.credentials).toBe("omit");
      expect(request.headers).toEqual({ "X-Client-Platform": "capacitor" });
    }
  });
});

describe("protection level", () => {
  test.each(["memory-only", "none"] as const)(
    "with %s storage nothing is persisted, the session works in memory, level is memoryOnly",
    async (level) => {
      const { strategy, storage } = setup(level);
      const signedIn = await strategy.signIn(credentials);
      expect(signedIn.ok).toBe(true);
      expect(await strategy.securityLevel()).toBe("memoryOnly");
      expect((await strategy.renew()).ok).toBe(true);
      // Nothing reached storage, even though the fake would have accepted a write.
      const get = await stored(storage);
      expect(get.status === "ok" ? get.value : null).toBeNull();
    },
  );

  test("a failing keystore write drops the level to memoryOnly and keeps the session", async () => {
    const storage = new FakeSecureStorage("os-keystore");
    vi.spyOn(storage, "set").mockResolvedValue({
      status: "unavailable",
      reason: "failed",
    });
    const strategy = new CapacitorKeychainSessionStrategy(
      gatewayTransport(createMockGateway()),
      storage,
    );
    expect((await strategy.signIn(credentials)).ok).toBe(true);
    expect(await strategy.securityLevel()).toBe("memoryOnly");
    expect((await strategy.renew()).ok).toBe(true);
  });

  test("the strategy suspends renewal in the background", () => {
    expect(setup().strategy.suspendsRenewalInBackground).toBe(true);
    expect(setup().strategy.kind).toBe("capacitor-keychain");
  });
});

describe("no JavaScript-accessible web storage (Requirement 16.3)", () => {
  test("runtime: no web storage, cookie or IndexedDB access during any operation", async () => {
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
    const cookieGet = vi.spyOn(document, "cookie", "get");
    const cookieSet = vi.spyOn(document, "cookie", "set");

    const { strategy } = setup();
    await strategy.signIn(credentials);
    await strategy.restore();
    await strategy.renew();
    await strategy.securityLevel();
    await strategy.clearCredentials();
    await strategy.signOut();

    expect(touched).toEqual([]);
    expect(cookieGet).not.toHaveBeenCalled();
    expect(cookieSet).not.toHaveBeenCalled();
    cookieGet.mockRestore();
    cookieSet.mockRestore();
  });

  test("source: no @capacitor imports, web storage, cookies or Preferences in code", () => {
    const file = resolve(process.cwd(), "src", "capacitor-session-strategy.ts");
    const code = readFileSync(file, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    for (const forbidden of [
      "document.cookie",
      "localStorage",
      "sessionStorage",
      "indexedDB",
      "@capacitor/",
      "@aparajita/",
      "@supabase/",
      "Preferences",
    ]) {
      expect(code).not.toContain(forbidden);
    }
  });

  test("property: no operation sequence sends a request outside the auth paths or with credentials included", async () => {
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
          const { strategy, transport } = setup();
          for (const op of sequence) {
            if (op === "signIn") await strategy.signIn(credentials);
            else await strategy[op]();
          }
          const allowed = new Set<string>(Object.values(AUTH_ENDPOINT_PATHS));
          return transport.sent.every(
            (r) => allowed.has(r.path) && r.credentials === "omit",
          );
        },
      ),
      { numRuns: 30 },
    );
  });
});
