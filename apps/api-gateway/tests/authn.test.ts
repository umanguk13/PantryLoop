/**
 * PL-002 task 3.3 (R33, A4, A30): the gateway authn wrapper in a throwaway Express app.
 */
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import {
  TestAuthProvider,
  createLogger,
  errorHandler,
  identityOf,
} from "@pantryloop/backend-common";
import type {
  AuthFailure,
  AuthProvider,
  VerifiedIdentity,
} from "@pantryloop/backend-common";
import express from "express";
import { authn } from "../src/middleware/authn.ts";

interface Envelope {
  error: { code: string };
}

describe("gateway authn", () => {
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
    app.use(
      authn(counting, {
        requiresAuth: (req) => !req.path.startsWith("/public"),
      }),
    );
    app.get("/private", (_req, res) => {
      res.json({ userId: (res.locals["identity"] as VerifiedIdentity).userId });
    });
    app.get("/public", (_req, res) => {
      res.json({ identity: identityOf(res) ?? null });
    });
    app.use(errorHandler(createLogger({ service: "test", level: "silent" })));
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(() => {
    server.close();
  });

  const get = async (path: string, authorization?: string) => {
    const response = await fetch(`${base}${path}`, {
      headers: authorization === undefined ? {} : { authorization },
    });
    return {
      status: response.status,
      body: (await response.json()) as Envelope,
    };
  };

  it("attaches the identity for a valid token", async () => {
    const token = await provider.issueToken({ sub: "u-1" });
    const r = await get("/private", `Bearer ${token}`);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { userId: "u-1" } as unknown as Envelope);
  });

  it("returns 401 UNAUTHENTICATED without calling the provider when the header is missing", async () => {
    const before = calls;
    const r = await get("/private");
    assert.equal(r.status, 401);
    assert.equal(r.body.error.code, "UNAUTHENTICATED");
    assert.equal(calls, before);
  });

  it("returns 401 TOKEN_EXPIRED for an expired token", async () => {
    const token = await provider.issueToken({
      expiresAt: Math.floor(Date.now() / 1000) - 3600,
    });
    const r = await get("/private", `Bearer ${token}`);
    assert.equal(r.status, 401);
    assert.equal(r.body.error.code, "TOKEN_EXPIRED");
  });

  it("returns 401 UNAUTHENTICATED for a wrong-role token", async () => {
    const token = await provider.issueToken({ role: "anon" });
    const r = await get("/private", `Bearer ${token}`);
    assert.equal(r.status, 401);
    assert.equal(r.body.error.code, "UNAUTHENTICATED");
  });

  it("skips verification for public routes", async () => {
    const before = calls;
    const r = await get("/public");
    assert.equal(r.status, 200);
    assert.equal(calls, before);
  });
});
