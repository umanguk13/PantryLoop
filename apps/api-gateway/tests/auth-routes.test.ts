/**
 * PL-002 task 9.5 unit tests for the auth routes and session cookie helpers
 * (R36, R37, R39, R41). Dedicated property and unit suites are tasks 9.6 and 9.7.
 */
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import {
  correlationIdMiddleware,
  createLogger,
  errorHandler,
} from "@pantryloop/backend-common";
import express from "express";
import {
  readCookie,
  resolveClientPlatform,
} from "../src/auth/session-cookie.ts";
import { FakeSupabaseAuthClient } from "../src/auth/supabase-auth-client.ts";
import { authRoutes } from "../src/routes/auth.ts";

const ORIGIN = "https://app.example.test";
const COOKIE = "pl_refresh_test";

describe("session cookie helpers", () => {
  it("reads a named cookie and ignores malformed pairs", () => {
    assert.equal(readCookie("a=1; b=x%20y; junk", "b"), "x y");
    assert.equal(readCookie("a=1", "b"), undefined);
    assert.equal(readCookie("b=%E0%A4%A", "b"), undefined);
    assert.equal(readCookie(undefined, "b"), undefined);
  });

  it("maps missing or unknown platforms to web", () => {
    assert.equal(resolveClientPlatform(undefined), "web");
    assert.equal(resolveClientPlatform("toaster"), "web");
    assert.equal(resolveClientPlatform("Electron"), "electron");
    assert.equal(resolveClientPlatform("capacitor"), "capacitor");
  });
});

describe("auth routes", () => {
  let server: Server;
  let base = "";
  const supabase = new FakeSupabaseAuthClient({
    users: { "u@example.test": "pw-secret" },
  });

  before(async () => {
    const app = express();
    app.use(correlationIdMiddleware());
    app.use(express.json());
    app.use(
      "/api/v1/auth",
      authRoutes({
        supabase,
        allowedOrigins: ORIGIN,
        cookieName: COOKIE,
        sameSite: "lax",
        secureCookie: true,
      }),
    );
    app.use(errorHandler(createLogger({ service: "test", level: "silent" })));
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/auth`;
  });

  after(() => {
    server.close();
  });

  const post = (
    path: string,
    body: unknown,
    headers: Record<string, string> = {},
  ): Promise<Response> =>
    fetch(`${base}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });

  const creds = { email: "u@example.test", password: "pw-secret" };

  it("web sign-in sets the cookie and keeps the refresh credential out of the body", async () => {
    const res = await post("/session", creds);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    const setCookie = res.headers.get("set-cookie") ?? "";
    assert.match(setCookie, new RegExp(`^${COOKIE}=fake-refresh-`));
    for (const attr of [
      "HttpOnly",
      "Secure",
      "SameSite=Lax",
      "Path=/api/v1/auth",
    ]) {
      assert.ok(setCookie.includes(attr), attr);
    }
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body["tokenType"], "Bearer");
    assert.ok(typeof body["accessToken"] === "string");
    assert.ok(typeof body["expiresAt"] === "string");
    assert.equal("refreshToken" in body, false);
  });

  it("web sign-in claiming electron gets the body credential only because it is a sign-in", async () => {
    const res = await post("/session", creds, {
      "x-client-platform": "electron",
    });
    const body = (await res.json()) as Record<string, unknown>;
    assert.ok(typeof body["refreshToken"] === "string");
    assert.equal(res.headers.get("set-cookie"), null);
  });

  it("cookie refresh never returns the refresh credential in the body, even claiming electron", async () => {
    const signIn = await post("/session", creds);
    const token = (signIn.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    // Claiming electron switches to body mode, which ignores the cookie and needs a body credential.
    const claimed = await post(
      "/refresh",
      {},
      { cookie: token, "x-client-platform": "electron" },
    );
    assert.equal(claimed.status, 400);
    assert.equal(claimed.headers.get("set-cookie"), null);

    const res = await post("/refresh", {}, { origin: ORIGIN, cookie: token });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.match(res.headers.get("set-cookie") ?? "", /HttpOnly/);
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal("refreshToken" in body, false);
  });

  it("body refresh returns the rotated credential", async () => {
    const signIn = await post("/session", creds, {
      "x-client-platform": "capacitor",
    });
    const { refreshToken } = (await signIn.json()) as { refreshToken: string };
    const res = await post(
      "/refresh",
      { refreshToken },
      { "x-client-platform": "capacitor" },
    );
    assert.equal(res.status, 200);
    const body = (await res.json()) as Record<string, unknown>;
    assert.ok(typeof body["refreshToken"] === "string");
    assert.notEqual(body["refreshToken"], refreshToken);
  });

  it("cookie refresh and logout with a missing or unlisted Origin fail 403 before Supabase", async () => {
    const before = supabase.signedOut.length;
    for (const headers of [{}, { origin: "https://evil.example.test" }]) {
      const refresh = await post(
        "/refresh",
        {},
        { cookie: `${COOKIE}=x`, ...headers },
      );
      assert.equal(refresh.status, 403);
      assert.equal(refresh.headers.get("cache-control"), "no-store");
      const logout = await post(
        "/logout",
        {},
        {
          authorization: "Bearer tok",
          ...headers,
        },
      );
      assert.equal(logout.status, 403);
    }
    assert.equal(supabase.signedOut.length, before);
  });

  it("logout clears the cookie and signs out", async () => {
    const res = await post(
      "/logout",
      {},
      {
        origin: ORIGIN,
        authorization: "Bearer tok-1",
      },
    );
    assert.equal(res.status, 204);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.match(res.headers.get("set-cookie") ?? "", /Max-Age=0/);
    assert.ok(supabase.signedOut.includes("tok-1"));
  });

  it("returns VALIDATION_FAILED without echoing values, with no-store", async () => {
    const res = await post("/session", {
      email: "u@example.test",
      password: "",
      extra: "leak-me",
    });
    assert.equal(res.status, 400);
    assert.equal(res.headers.get("cache-control"), "no-store");
    const text = await res.text();
    assert.match(text, /VALIDATION_FAILED/);
    assert.ok(!text.includes("leak-me"));
    assert.ok(!text.includes("u@example.test"));
  });

  it("maps provider rejection to 401 and outage to 503, both no-store", async () => {
    const bad = await post("/session", { ...creds, password: "wrong" });
    assert.equal(bad.status, 401);
    assert.equal(bad.headers.get("cache-control"), "no-store");
    supabase.unavailable = true;
    try {
      const down = await post("/session", creds);
      assert.equal(down.status, 503);
      assert.equal(down.headers.get("cache-control"), "no-store");
      assert.match(await down.text(), /AUTH_PROVIDER_UNAVAILABLE/);
    } finally {
      supabase.unavailable = false;
    }
  });
});
