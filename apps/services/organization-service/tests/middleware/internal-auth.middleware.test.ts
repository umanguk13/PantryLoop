import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import {
  errorHandler,
  InMemoryServiceIdentityVerifier,
  type Logger,
} from "@pantryloop/backend-common";
import express from "express";
import {
  createInternalAuth,
  ORGANIZATION_SERVICE_AUDIENCE,
  requireInternalAudience,
} from "../../src/modules/organization/presentation/middleware/internal-auth.middleware.ts";

const NOW = 1_000_000;
const SCOPE = "organization:read-membership";
const noop = () => undefined;
const logger = {
  info: noop,
  warn: noop,
  error: noop,
  debug: noop,
  child: () => logger,
} as unknown as Logger;

function setup() {
  const verifier = new InMemoryServiceIdentityVerifier(() => NOW);
  verifier.issue("good", {
    caller: "fulfillment-service",
    audience: ORGANIZATION_SERVICE_AUDIENCE,
    scopes: [SCOPE],
    expiresAt: NOW + 60_000,
  });
  verifier.issue("wrong-aud", {
    caller: "fulfillment-service",
    audience: "inventory-service",
    scopes: [SCOPE],
    expiresAt: NOW + 60_000,
  });
  verifier.issue("no-scope", {
    caller: "fulfillment-service",
    audience: ORGANIZATION_SERVICE_AUDIENCE,
    scopes: ["other:scope"],
    expiresAt: NOW + 60_000,
  });
  verifier.issue("expired", {
    caller: "fulfillment-service",
    audience: ORGANIZATION_SERVICE_AUDIENCE,
    scopes: [SCOPE],
    expiresAt: NOW - 1,
  });
  const app = express();
  const internal = express.Router();
  internal.use(requireInternalAudience(verifier));
  internal.get(
    "/memberships",
    createInternalAuth(verifier)(SCOPE),
    (_req, res) => {
      res.json({ ok: true });
    },
  );
  app.use("/internal/v1", internal);
  app.use(errorHandler(logger));
  return app;
}

async function call(token?: string): Promise<{ status: number; body: string }> {
  const app = setup();
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, () => {
      resolve(s);
    });
  });
  try {
    const { port } = server.address() as AddressInfo;
    const res = await fetch(
      `http://127.0.0.1:${port}/internal/v1/memberships`,
      {
        headers:
          token === undefined ? {} : { authorization: `Bearer ${token}` },
      },
    );
    return { status: res.status, body: await res.text() };
  } finally {
    server.close();
  }
}

test("a token with the right audience and scope passes", async () => {
  const res = await call("good");
  assert.equal(res.status, 200);
});

test("no token is rejected with 401", async () => {
  assert.equal((await call()).status, 401);
});

test("a user token (not a known service token) is rejected", async () => {
  const res = await call("eyJ.user.jwt");
  assert.equal(res.status, 401);
  assert.ok(!res.body.includes('"ok":true'));
});

test("an expired token is rejected with 401", async () => {
  assert.equal((await call("expired")).status, 401);
});

test("a wrong-audience token is rejected with 403", async () => {
  assert.equal((await call("wrong-aud")).status, 403);
});

test("a token missing the route scope is rejected with 403", async () => {
  assert.equal((await call("no-scope")).status, 403);
});

test("a route cannot be wired without a scope", () => {
  const verifier = new InMemoryServiceIdentityVerifier();
  const factory = createInternalAuth(verifier) as (
    ...scopes: string[]
  ) => unknown;
  assert.throws(() => factory(), RangeError);
  assert.throws(() => factory(" "), RangeError);
});
