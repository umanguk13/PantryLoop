import assert from "node:assert/strict";
import { test } from "node:test";
import {
  correlationIdMiddleware,
  createLogger,
  errorHandler,
  InMemoryServiceIdentityVerifier,
} from "@pantryloop/backend-common";
import express from "express";
import {
  createInternalAuth,
  INTERNAL_SCOPES,
  looksLikeUserToken,
} from "../src/modules/donation/presentation/middleware/internal-auth.middleware.ts";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";

const NOW = 1_000;
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
const userToken = `${b64({ alg: "HS256" })}.${b64({ sub: "u1", aud: "authenticated", role: "authenticated" })}.sig`;

function build() {
  const verifier = new InMemoryServiceIdentityVerifier(() => NOW);
  const base = {
    caller: "reservation-service",
    audience: "donation-service",
    scopes: [INTERNAL_SCOPES.read],
    expiresAt: 5_000,
  };
  verifier.issue("good", base);
  verifier.issue("other-aud", { ...base, audience: "organization-service" });
  verifier.issue("no-scope", { ...base, scopes: [] });
  verifier.issue("expired", { ...base, expiresAt: 500 });
  const auth = createInternalAuth({ verifier });
  const logger = createLogger({
    service: "donation-service",
    level: "error",
    write: () => undefined,
  });
  const app = express();
  app.use(correlationIdMiddleware());
  app.get(
    "/internal/v1/ping",
    auth.requireScopes(INTERNAL_SCOPES.read),
    (_req, res) => {
      res.json({ secret: "data" });
    },
  );
  app.use(errorHandler(logger));
  return app;
}

async function call(headers: Record<string, string>) {
  const app = build();
  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  try {
    const { port } = server.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${port}/internal/v1/ping`, {
      headers,
    });
    const text = await res.text();
    return { status: res.status, text };
  } finally {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
}

const bearer = (t: string) => ({ authorization: `Bearer ${t}` });

test("valid service token with audience and scope passes", async () => {
  const r = await call(bearer("good"));
  assert.equal(r.status, 200);
});

test("user token on an internal route gives 403 FORBIDDEN and no data", async () => {
  const r = await call(bearer(userToken));
  assert.equal(r.status, 403);
  assert.match(r.text, /FORBIDDEN/);
  assert.doesNotMatch(r.text, /secret/);
});

test("wrong audience and missing scope give 403 FORBIDDEN", async () => {
  for (const t of ["other-aud", "no-scope"]) {
    const r = await call(bearer(t));
    assert.equal(r.status, 403, t);
    assert.match(r.text, /FORBIDDEN/);
    assert.doesNotMatch(r.text, /secret/);
  }
});

test("missing, expired and unknown tokens give 401 UNAUTHENTICATED", async () => {
  for (const h of [{}, bearer("expired"), bearer("garbage")]) {
    const r = await call(h);
    assert.equal(r.status, 401);
    assert.match(r.text, /UNAUTHENTICATED/);
    assert.doesNotMatch(r.text, /secret/);
  }
});

test("looksLikeUserToken ignores service-shaped and non-JWT tokens", () => {
  assert.equal(looksLikeUserToken(userToken), true);
  assert.equal(looksLikeUserToken("good"), false);
  assert.equal(
    looksLikeUserToken(
      `${b64({})}.${b64({ caller: "x", aud: "authenticated" })}.s`,
    ),
    false,
  );
  assert.equal(looksLikeUserToken("a.%%%.c"), false);
});
