/**
 * PL-002 task 3.3 (R33, A4, A30): the user-token middleware mounted in a throwaway
 * Express app with the real error handler and a TestAuthProvider. Every service
 * re-validates the user token itself, so a direct call without the Gateway is covered.
 */
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import express from "express";
import { correlationIdMiddleware } from "../correlation.ts";
import { errorHandler } from "../errors.ts";
import { createLogger } from "../logger.ts";
import {
  AuthProviderUnavailableError,
  TestAuthProvider,
} from "./auth-provider.ts";
import type {
  AuthFailure,
  AuthProvider,
  VerifiedIdentity,
} from "./auth-provider.ts";
import { identityOf, userTokenMiddleware } from "./user-token-middleware.ts";

interface Envelope {
  error: { code: string; message: string; correlationId?: string };
}

describe("userTokenMiddleware in an Express app", () => {
  let provider: TestAuthProvider;
  let calls = 0;
  let server: Server;
  let base = "";

  before(async () => {
    provider = await TestAuthProvider.create();
    const counting: AuthProvider = {
      verifyAccessToken: (
        token: string,
      ): Promise<VerifiedIdentity | AuthFailure> => {
        calls += 1;
        return provider.verifyAccessToken(token);
      },
    };
    const app = express();
    app.use(correlationIdMiddleware());
    app.get("/protected", userTokenMiddleware(counting), (_req, res) => {
      res.json({ userId: identityOf(res)?.userId });
    });
    app.use(errorHandler(createLogger({ service: "test", level: "silent" })));
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(() => {
    server.close();
  });

  async function get(headers: Record<string, string> = {}) {
    const response = await fetch(`${base}/protected`, { headers });
    return {
      status: response.status,
      body: (await response.json()) as Record<string, unknown>,
    };
  }

  it("lets a valid token through and exposes the identity", async () => {
    const token = await provider.issueToken({ sub: "user-42" });
    const { status, body } = await get({ authorization: `Bearer ${token}` });
    assert.equal(status, 200);
    assert.equal(body["userId"], "user-42");
  });

  it("answers 401 UNAUTHENTICATED for a missing header and never calls the provider", async () => {
    const before = calls;
    const { status, body } = await get();
    assert.equal(status, 401);
    assert.equal((body as unknown as Envelope).error.code, "UNAUTHENTICATED");
    assert.equal(calls, before);
  });

  it("answers 401 TOKEN_EXPIRED for an expired token", async () => {
    const token = await provider.issueToken({
      expiresAt: Math.floor(Date.now() / 1000) - 3600,
    });
    const { status, body } = await get({ authorization: `Bearer ${token}` });
    assert.equal(status, 401);
    assert.equal((body as unknown as Envelope).error.code, "TOKEN_EXPIRED");
  });

  it("answers 401 UNAUTHENTICATED for a wrong-role token", async () => {
    const token = await provider.issueToken({ role: "anon" });
    const { status, body } = await get({ authorization: `Bearer ${token}` });
    assert.equal(status, 401);
    assert.equal((body as unknown as Envelope).error.code, "UNAUTHENTICATED");
  });

  it("re-validates directly without the Gateway and ignores forged gateway identity headers", async () => {
    const forged = {
      "x-user-id": "attacker",
      "x-gateway-verified": "true",
      "x-correlation-id": "direct-call-1",
    };
    const noToken = await get(forged);
    assert.equal(noToken.status, 401);
    assert.equal(
      (noToken.body as unknown as Envelope).error.code,
      "UNAUTHENTICATED",
    );
    assert.equal(
      (noToken.body as unknown as Envelope).error.correlationId,
      "direct-call-1",
    );

    const token = await provider.issueToken({ sub: "real-user" });
    const ok = await get({ ...forged, authorization: `Bearer ${token}` });
    assert.equal(ok.status, 200);
    assert.equal(ok.body["userId"], "real-user");
  });

  it("does not echo the token in an error response", async () => {
    const { body } = await get({ authorization: "Bearer not.a.jwt" });
    assert.equal(JSON.stringify(body).includes("not.a.jwt"), false);
  });

  it("answers 503 AUTH_PROVIDER_UNAVAILABLE when JWKS fails and nothing is cached", async () => {
    const failing = await TestAuthProvider.create();
    const token = await failing.issueToken();
    failing.failJwks();
    const app = express();
    app.get("/p", userTokenMiddleware(failing), (_req, res) => {
      res.json({});
    });
    app.use(errorHandler(createLogger({ service: "test", level: "silent" })));
    const local = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => local.once("listening", resolve));
    try {
      const port = (local.address() as AddressInfo).port;
      const response = await fetch(`http://127.0.0.1:${port}/p`, {
        headers: { authorization: `Bearer ${token}` },
      });
      const body = (await response.json()) as Envelope;
      assert.equal(response.status, 503);
      assert.equal(body.error.code, "AUTH_PROVIDER_UNAVAILABLE");
    } finally {
      local.close();
    }
  });

  it("maps a provider throwing AuthProviderUnavailableError to 503", async () => {
    const throwing: AuthProvider = {
      verifyAccessToken: () =>
        Promise.reject(new AuthProviderUnavailableError()),
    };
    const app = express();
    app.get("/p", userTokenMiddleware(throwing), (_req, res) => {
      res.json({});
    });
    app.use(errorHandler(createLogger({ service: "test", level: "silent" })));
    const local = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => local.once("listening", resolve));
    try {
      const port = (local.address() as AddressInfo).port;
      const response = await fetch(`http://127.0.0.1:${port}/p`, {
        headers: { authorization: "Bearer x" },
      });
      assert.equal(response.status, 503);
    } finally {
      local.close();
    }
  });
});
