/**
 * PL-002 task 9.7: auth endpoints through the full createApp wiring (R39, R41; A25, A27, A29).
 *
 * The app is built with the real HttpSupabaseAuthClient talking to a scripted fetch, so the
 * provider status mapping (4xx -> 401, network/5xx -> 503) is exercised end to end. Every log
 * line is captured and scanned for password and token values.
 */
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it } from "node:test";
import { createLogger, loadConfig } from "@pantryloop/backend-common";
import { createApp } from "../src/app.ts";
import { HttpSupabaseAuthClient } from "../src/auth/supabase-auth-client.ts";
import { serviceConfigSchema } from "../src/config/config.ts";
import { createObservability } from "../src/observability/observability.ts";

const ORIGIN = "https://app.example.test";
const COOKIE = "pl_refresh_e2e";
const PASSWORD = "Sup3r-Secret-Pw-9137";
const EMAIL = "donor@example.test";
const ACCESS = "access-token-value-AAA111";
const REFRESH_1 = "refresh-token-value-BBB222";
const REFRESH_2 = "refresh-token-value-CCC333";
const BAD_REFRESH = "stale-refresh-value-DDD444";
const BEARER = "bearer-to-sign-out-EEE555";

type Mode = "ok" | "reject" | "outage" | "server-error";

interface Harness {
  readonly base: string;
  readonly logs: string[];
  mode: Mode;
  readonly signedOutWith: string[];
  post(
    path: string,
    body: unknown,
    headers?: Record<string, string>,
  ): Promise<Response>;
}

async function withHarness(run: (h: Harness) => Promise<void>): Promise<void> {
  const config = loadConfig(serviceConfigSchema, {
    SERVICE_NAME: "api-gateway",
    PORT: "3000",
    NODE_ENV: "test",
    LOG_LEVEL: "debug",
    CORS_ALLOWED_ORIGINS: ORIGIN,
    AUTH_REFRESH_COOKIE_NAME: COOKIE,
  });
  const logs: string[] = [];
  const logger = createLogger({
    service: "api-gateway",
    level: "debug",
    write: (line) => logs.push(line),
  });
  const { metrics } = createObservability(config);
  const harness = { mode: "ok" as Mode, signedOutWith: [] as string[] };
  const fetchImpl: typeof fetch = (input, init) => {
    const url = String(input);
    if (harness.mode === "outage") {
      return Promise.reject(
        new TypeError(`connect ECONNREFUSED ${PASSWORD} ${REFRESH_1}`),
      );
    }
    if (harness.mode === "server-error") {
      return Promise.resolve(new Response("boom", { status: 502 }));
    }
    if (harness.mode === "reject") {
      return Promise.resolve(new Response("{}", { status: 400 }));
    }
    if (url.includes("/auth/v1/logout")) {
      const auth = new Headers(init?.headers).get("authorization") ?? "";
      harness.signedOutWith.push(auth.replace(/^Bearer /, ""));
      return Promise.resolve(new Response(null, { status: 204 }));
    }
    const body = JSON.parse(String(init?.body)) as Record<string, string>;
    const refreshIn = body["refresh_token"];
    if (refreshIn !== undefined && refreshIn === BAD_REFRESH) {
      return Promise.resolve(new Response("{}", { status: 400 }));
    }
    const refresh_token = refreshIn === undefined ? REFRESH_1 : REFRESH_2;
    return Promise.resolve(
      Response.json({
        access_token: ACCESS,
        refresh_token,
        expires_in: 3600,
      }),
    );
  };
  const app = createApp({
    config,
    logger,
    metrics,
    checks: [],
    isShuttingDown: () => false,
    supabaseAuthClient: new HttpSupabaseAuthClient({
      supabaseUrl: "https://supabase.example.test",
      anonKey: "anon-key-test",
      fetchImpl,
      logger,
    }),
  });
  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/auth`;
  const h: Harness = {
    base,
    logs,
    get mode() {
      return harness.mode;
    },
    set mode(value: Mode) {
      harness.mode = value;
    },
    signedOutWith: harness.signedOutWith,
    post: (path, body, headers = {}) =>
      fetch(`${base}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: typeof body === "string" ? body : JSON.stringify(body),
      }),
  };
  try {
    await run(h);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

const creds = { email: EMAIL, password: PASSWORD };
const cookieOf = (res: Response): string =>
  (res.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

describe("auth endpoints through createApp", () => {
  it("cookie mode: sign-in, refresh and logout round trip", async () => {
    await withHarness(async (h) => {
      const signIn = await h.post("/session", creds);
      assert.equal(signIn.status, 200);
      assert.equal(signIn.headers.get("cache-control"), "no-store");
      assert.equal(cookieOf(signIn), `${COOKIE}=${REFRESH_1}`);
      const signInBody = (await signIn.json()) as Record<string, unknown>;
      assert.equal(signInBody["accessToken"], ACCESS);
      assert.equal("refreshToken" in signInBody, false);

      const refresh = await h.post(
        "/refresh",
        {},
        { origin: ORIGIN, cookie: cookieOf(signIn) },
      );
      assert.equal(refresh.status, 200);
      assert.equal(refresh.headers.get("cache-control"), "no-store");
      assert.equal(cookieOf(refresh), `${COOKIE}=${REFRESH_2}`);
      assert.equal(
        "refreshToken" in ((await refresh.json()) as Record<string, unknown>),
        false,
      );

      const logout = await h.post(
        "/logout",
        {},
        { origin: ORIGIN, authorization: `Bearer ${BEARER}` },
      );
      assert.equal(logout.status, 204);
      assert.equal(logout.headers.get("cache-control"), "no-store");
      assert.match(logout.headers.get("set-cookie") ?? "", /Max-Age=0/);
      assert.deepEqual(h.signedOutWith, [BEARER]);
    });
  });

  it("body mode: sign-in, refresh and logout round trip with no cookie", async () => {
    await withHarness(async (h) => {
      const platform = { "x-client-platform": "capacitor" };
      const signIn = await h.post("/session", creds, platform);
      assert.equal(signIn.status, 200);
      assert.equal(signIn.headers.get("set-cookie"), null);
      const signInBody = (await signIn.json()) as Record<string, unknown>;
      assert.equal(signInBody["refreshToken"], REFRESH_1);

      const refresh = await h.post(
        "/refresh",
        { refreshToken: REFRESH_1 },
        platform,
      );
      assert.equal(refresh.status, 200);
      assert.equal(refresh.headers.get("cache-control"), "no-store");
      assert.equal(refresh.headers.get("set-cookie"), null);
      assert.equal(
        ((await refresh.json()) as Record<string, unknown>)["refreshToken"],
        REFRESH_2,
      );

      const logout = await h.post(
        "/logout",
        {},
        { ...platform, authorization: `Bearer ${BEARER}` },
      );
      assert.equal(logout.status, 204);
      assert.equal(logout.headers.get("cache-control"), "no-store");
      assert.equal(logout.headers.get("set-cookie"), null);
      assert.deepEqual(h.signedOutWith, [BEARER]);
    });
  });

  it("Supabase rejection gives 401 UNAUTHENTICATED on sign-in and refresh, both modes", async () => {
    await withHarness(async (h) => {
      h.mode = "reject";
      const cases: Array<[string, unknown, Record<string, string>]> = [
        ["/session", creds, {}],
        ["/session", creds, { "x-client-platform": "electron" }],
        [
          "/refresh",
          {},
          { origin: ORIGIN, cookie: `${COOKIE}=${BAD_REFRESH}` },
        ],
        [
          "/refresh",
          { refreshToken: BAD_REFRESH },
          { "x-client-platform": "capacitor" },
        ],
      ];
      for (const [path, body, headers] of cases) {
        const res = await h.post(path, body, headers);
        assert.equal(res.status, 401, path);
        assert.equal(res.headers.get("cache-control"), "no-store");
        assert.equal(res.headers.get("set-cookie"), null);
        assert.match(await res.text(), /UNAUTHENTICATED/);
      }
    });
  });

  it("Supabase outage (network failure or 5xx) gives 503 AUTH_PROVIDER_UNAVAILABLE", async () => {
    await withHarness(async (h) => {
      for (const mode of ["outage", "server-error"] as const) {
        h.mode = mode;
        const responses = [
          await h.post("/session", creds),
          await h.post(
            "/refresh",
            { refreshToken: REFRESH_1 },
            { "x-client-platform": "electron" },
          ),
          await h.post(
            "/logout",
            {},
            { origin: ORIGIN, authorization: `Bearer ${BEARER}` },
          ),
        ];
        for (const res of responses) {
          assert.equal(res.status, 503, mode);
          assert.equal(res.headers.get("cache-control"), "no-store");
          assert.match(await res.text(), /AUTH_PROVIDER_UNAVAILABLE/);
        }
      }
    });
  });

  it("no-store is present on every error response, including app-level ones", async () => {
    await withHarness(async (h) => {
      const responses = await Promise.all([
        h.post("/session", { email: EMAIL }), // validation failure
        h.post("/session", "{not json"), // body parser failure
        h.post("/refresh", {}, { origin: ORIGIN }), // missing cookie
        h.post("/refresh", {}, { origin: "https://evil.example.test" }), // origin
        h.post("/logout", {}), // missing origin, cookie mode
        h.post("/refresh", {}, { "x-client-platform": "electron" }), // body mode, no token
      ]);
      const statuses = responses.map((r) => r.status);
      assert.deepEqual(statuses, [400, 400, 401, 403, 403, 400]);
      for (const res of responses) {
        assert.equal(res.headers.get("cache-control"), "no-store");
      }
    });
  });

  it("no log line contains a password or token value", async () => {
    await withHarness(async (h) => {
      await h.post("/session", creds);
      await h.post("/session", creds, { "x-client-platform": "electron" });
      await h.post("/session", { ...creds, extra: PASSWORD });
      await h.post(
        "/refresh",
        {},
        { origin: ORIGIN, cookie: `${COOKIE}=${REFRESH_1}` },
      );
      await h.post(
        "/refresh",
        { refreshToken: REFRESH_2 },
        { "x-client-platform": "capacitor" },
      );
      await h.post(
        "/logout",
        {},
        { origin: ORIGIN, authorization: `Bearer ${BEARER}` },
      );
      h.mode = "reject";
      await h.post("/session", { ...creds, password: PASSWORD });
      await h.post(
        "/refresh",
        { refreshToken: BAD_REFRESH },
        { "x-client-platform": "capacitor" },
      );
      h.mode = "outage";
      await h.post("/session", creds);
      await h.post(
        "/refresh",
        { refreshToken: REFRESH_1 },
        { "x-client-platform": "capacitor" },
      );
      await h.post(
        "/logout",
        {},
        { origin: ORIGIN, authorization: `Bearer ${BEARER}` },
      );
      h.mode = "server-error";
      await h.post("/session", creds);

      assert.ok(h.logs.length > 0, "expected log lines to scan");
      const all = h.logs.join("\n");
      for (const secret of [
        PASSWORD,
        ACCESS,
        REFRESH_1,
        REFRESH_2,
        BAD_REFRESH,
        BEARER,
        EMAIL,
      ]) {
        assert.ok(!all.includes(secret), `log leaked ${secret}`);
      }
    });
  });
});
