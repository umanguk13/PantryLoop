// Validates: Requirements 18.5, 18.6
import {
  AUTH_ENDPOINT_PATHS,
  WebCookieSessionStrategy,
  type AuthTransportRequest,
} from "@pantryloop/frontend/core/auth";
import { describe, expect, test } from "vitest";
import { createFetchAuthTransport } from "./fetch-auth-transport.ts";

interface Captured {
  url: string;
  init: RequestInit;
}

function transportWith(
  respond: () => Response | Promise<Response>,
  apiBaseUrl = "https://api.example.test",
): {
  send: ReturnType<typeof createFetchAuthTransport>["send"];
  calls: Captured[];
} {
  const calls: Captured[] = [];
  const transport = createFetchAuthTransport({
    apiBaseUrl,
    newCorrelationId: () => "corr-1",
    fetch: (url, init) => {
      calls.push({ url: String(url), init: init ?? {} });
      return Promise.resolve(respond());
    },
  });
  return { send: (r) => transport.send(r), calls };
}

const sessionRequest: AuthTransportRequest = {
  method: "POST",
  path: AUTH_ENDPOINT_PATHS.session,
  headers: { "X-Client-Platform": "web" },
  body: { email: "a@example.test", password: "pw" },
  credentials: "include",
};

describe("createFetchAuthTransport", () => {
  test("posts JSON to the API origin with the credentials mode the strategy chose", async () => {
    const { send, calls } = transportWith(
      () => new Response(JSON.stringify({ accessToken: "t" }), { status: 200 }),
    );
    const response = await send(sessionRequest);
    expect(response).toEqual({ status: 200, body: { accessToken: "t" } });
    const [call] = calls;
    expect(call?.url).toBe("https://api.example.test/api/v1/auth/session");
    expect(call?.init.credentials).toBe("include");
    expect(call?.init.cache).toBe("no-store");
    expect(call?.init.redirect).toBe("error");
    expect(call?.init.method).toBe("POST");
    expect(call?.init.body).toBe(JSON.stringify(sessionRequest.body));
    expect(call?.init.headers).toMatchObject({
      "X-Client-Platform": "web",
      "Content-Type": "application/json",
      "x-correlation-id": "corr-1",
    });
  });

  test("keeps a base URL path prefix and sends no body or content type without a body", async () => {
    const { send, calls } = transportWith(
      () => new Response(null, { status: 204 }),
      "https://host.example.test/gateway/",
    );
    const response = await send({
      method: "POST",
      path: AUTH_ENDPOINT_PATHS.refresh,
      headers: {},
      credentials: "include",
    });
    expect(response).toEqual({ status: 204 });
    expect(calls[0]?.url).toBe(
      "https://host.example.test/gateway/api/v1/auth/refresh",
    );
    expect(calls[0]?.init.body).toBeUndefined();
    expect(calls[0]?.init.headers).not.toHaveProperty("Content-Type");
  });

  test("resolves for an error status and tolerates a body that is not JSON", async () => {
    const { send } = transportWith(
      () => new Response("<html>bad gateway</html>", { status: 502 }),
    );
    expect(await send(sessionRequest)).toEqual({ status: 502 });
  });

  test("rejects when no response arrives, and refuses a path that is not an auth endpoint", async () => {
    const failing = transportWith(() =>
      Promise.reject(new TypeError("offline")),
    );
    await expect(failing.send(sessionRequest)).rejects.toThrow("offline");
    const other = transportWith(() => new Response(null, { status: 200 }));
    await expect(
      other.send({
        ...sessionRequest,
        path: "/api/v1/me" as AuthTransportRequest["path"],
      }),
    ).rejects.toThrow();
    expect(other.calls).toHaveLength(0);
  });

  test("rejects an unusable API base URL", async () => {
    for (const bad of [
      "not a url",
      "ftp://x.example.test",
      "https://u:p@x.example.test",
    ]) {
      const { send, calls } = transportWith(() => new Response(null), bad);
      await expect(send(sessionRequest)).rejects.toThrow();
      expect(calls).toHaveLength(0);
    }
  });

  test("the web strategy signs in through it and keeps the refresh token out of the grant", async () => {
    const { send } = transportWith(
      () =>
        new Response(
          JSON.stringify({
            accessToken: "access",
            expiresAt: "2030-01-01T00:00:00Z",
            refreshToken: "must-not-leak",
          }),
          { status: 200 },
        ),
    );
    const strategy = new WebCookieSessionStrategy({ send });
    const result = await strategy.signIn({
      email: "a@example.test",
      password: "pw",
    });
    expect(result).toEqual({
      ok: true,
      grant: { accessToken: "access", expiresAt: "2030-01-01T00:00:00Z" },
    });
  });
});
