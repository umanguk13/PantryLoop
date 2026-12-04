/**
 * PL-002 task 9.6. Property 21: Refresh credential delivery is mode- and presentation-bound.
 *
 * **Validates: Requirements 35, 36, 37**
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
import fc from "fast-check";
import {
  FakeSupabaseAuthClient,
  type SupabaseSession,
} from "../src/auth/supabase-auth-client.ts";
import { authRoutes } from "../src/routes/auth.ts";

const ORIGIN = "https://app.example.test";
const COOKIE = "pl_refresh_prop";
const NUM_RUNS = 100;

/** Counts every provider contact so "before Supabase is contacted" is observable. */
class CountingAuthClient extends FakeSupabaseAuthClient {
  calls = 0;
  override signIn(email: string, password: string): Promise<SupabaseSession> {
    this.calls += 1;
    return super.signIn(email, password);
  }
  override refresh(refreshToken: string): Promise<SupabaseSession> {
    this.calls += 1;
    return super.refresh(refreshToken);
  }
  override signOut(accessToken: string): Promise<void> {
    this.calls += 1;
    return super.signOut(accessToken);
  }
}

const BODY_PLATFORMS = ["capacitor", "electron"] as const;
/** Undefined means the header is missing. */
const platformArb: fc.Arbitrary<string | undefined> = fc.oneof(
  fc.constantFrom<string | undefined>(
    undefined,
    "web",
    "capacitor",
    "electron",
  ),
  fc
    .stringMatching(/^[a-zA-Z0-9_-]{1,16}$/)
    .filter(
      (s) => !(BODY_PLATFORMS as readonly string[]).includes(s.toLowerCase()),
    ),
);
const isBodyMode = (p: string | undefined): boolean =>
  p !== undefined && (BODY_PLATFORMS as readonly string[]).includes(p);

const badOriginArb: fc.Arbitrary<string | undefined> = fc.oneof(
  fc.constant(undefined),
  fc.constantFrom(
    `${ORIGIN}/`,
    ORIGIN.toUpperCase(),
    "http://app.example.test",
    `${ORIGIN}:8443`,
    "null",
    "*",
  ),
  fc.stringMatching(/^https:\/\/[a-z]{1,10}\.example\.org$/).map((s) => s),
);

describe("Property 21: refresh credential delivery", () => {
  let server: Server;
  let base = "";
  const supabase = new CountingAuthClient({
    users: { "u@example.test": "pw-secret" },
  });
  const creds = { email: "u@example.test", password: "pw-secret" };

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
    headers: Record<string, string | undefined> = {},
  ): Promise<Response> => {
    const h: Record<string, string> = { "content-type": "application/json" };
    for (const [k, v] of Object.entries(headers)) if (v !== undefined) h[k] = v;
    return fetch(`${base}${path}`, {
      method: "POST",
      headers: h,
      body: JSON.stringify(body),
    });
  };

  const signIn = async (
    platform: string | undefined,
  ): Promise<{ res: Response; body: Record<string, unknown> }> => {
    const res = await post("/session", creds, {
      "x-client-platform": platform,
    });
    return { res, body: (await res.json()) as Record<string, unknown> };
  };

  const cookiePair = (res: Response): string =>
    (res.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

  it("sign-in returns the refresh credential in the body only in body mode", async () => {
    await fc.assert(
      fc.asyncProperty(platformArb, async (platform) => {
        const { res, body } = await signIn(platform);
        assert.equal(res.status, 200);
        if (isBodyMode(platform)) {
          assert.equal(typeof body["refreshToken"], "string");
          assert.equal(res.headers.get("set-cookie"), null);
        } else {
          assert.equal("refreshToken" in body, false);
          assert.match(
            res.headers.get("set-cookie") ?? "",
            new RegExp(`^${COOKIE}=fake-refresh-`),
          );
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("refresh presented in the body is returned in the body only in body mode", async () => {
    await fc.assert(
      fc.asyncProperty(
        platformArb,
        fc.option(fc.constant(ORIGIN), { nil: undefined }),
        async (platform, origin) => {
          const { body: first } = await signIn("electron");
          const refreshToken = first["refreshToken"] as string;
          const res = await post(
            "/refresh",
            { refreshToken },
            { "x-client-platform": platform, origin },
          );
          const body = (await res.json()) as Record<string, unknown>;
          if (isBodyMode(platform)) {
            assert.equal(res.status, 200);
            assert.equal(typeof body["refreshToken"], "string");
            assert.notEqual(body["refreshToken"], refreshToken);
            assert.equal(res.headers.get("set-cookie"), null);
          } else {
            // Cookie mode never accepts a body credential and never echoes one.
            assert.ok(res.status >= 400);
            assert.equal("refreshToken" in body, false);
          }
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it("a credential presented by cookie never appears in a body, whatever the platform header", async () => {
    await fc.assert(
      fc.asyncProperty(platformArb, async (platform) => {
        const { res: signed } = await signIn(undefined);
        const cookie = cookiePair(signed);
        const res = await post(
          "/refresh",
          {},
          { cookie, origin: ORIGIN, "x-client-platform": platform },
        );
        const body = (await res.json()) as Record<string, unknown>;
        assert.equal("refreshToken" in body, false);
        assert.equal(res.headers.get("cache-control"), "no-store");
        if (isBodyMode(platform)) {
          // Body mode ignores the cookie and requires a body credential.
          assert.equal(res.status, 400);
        } else {
          assert.equal(res.status, 200);
          assert.match(res.headers.get("set-cookie") ?? "", /HttpOnly/);
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("cookie-mode refresh and logout need an exact allowlisted Origin, else 403 before Supabase", async () => {
    const cookiePlatformArb = platformArb.filter((p) => !isBodyMode(p));
    await fc.assert(
      fc.asyncProperty(
        cookiePlatformArb,
        badOriginArb,
        async (platform, origin) => {
          const callsBefore = supabase.calls;
          const refresh = await post(
            "/refresh",
            {},
            {
              cookie: `${COOKIE}=fake-refresh-1`,
              origin,
              "x-client-platform": platform,
            },
          );
          assert.equal(refresh.status, 403);
          assert.equal(refresh.headers.get("cache-control"), "no-store");
          assert.equal(
            "refreshToken" in ((await refresh.json()) as object),
            false,
          );
          const logout = await post(
            "/logout",
            {},
            {
              authorization: "Bearer tok",
              origin,
              "x-client-platform": platform,
            },
          );
          assert.equal(logout.status, 403);
          assert.equal(logout.headers.get("set-cookie"), null);
          assert.equal(supabase.calls, callsBefore);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
