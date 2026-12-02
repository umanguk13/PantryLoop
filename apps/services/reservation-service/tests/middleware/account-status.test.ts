import assert from "node:assert/strict";
import { test } from "node:test";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import {
  AppError,
  correlationIdMiddleware,
  createLogger,
  errorHandler,
  TestAuthProvider,
} from "@pantryloop/backend-common";
import {
  accountContextOf,
  callerAuthentication,
} from "../../src/modules/reservation/presentation/middleware/account-status.middleware.ts";
import type { AccountContext } from "../../src/modules/reservation/presentation/middleware/account-status.middleware.ts";

const USER = "00000000-0000-4000-8000-000000000001";
const ACTIVE: AccountContext = { accountStatus: "ACTIVE", platformRoles: [] };

async function harness() {
  const auth = await TestAuthProvider.create();
  let next: () => Promise<AccountContext> = () => Promise.resolve(ACTIVE);
  const lookups: string[] = [];
  let downstreamReached = 0;
  const logger = createLogger({
    service: "reservation-service",
    level: "error",
    write: () => undefined,
  });
  const app = express();
  app.use(correlationIdMiddleware());
  app.get(
    "/api/v1/probe",
    ...callerAuthentication({
      authProvider: auth,
      accounts: {
        getAccountContext: (userId) => {
          lookups.push(userId);
          return next();
        },
      },
    }),
    (_req, res) => {
      downstreamReached += 1;
      res.json({ secret: "data", account: accountContextOf(res) });
    },
  );
  app.use(errorHandler(logger));
  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const { port } = server.address() as AddressInfo;
  const call = async (headers: Record<string, string>) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/probe`, {
      headers,
    });
    return { status: res.status, text: await res.text() };
  };
  const bearer = async (
    options: Parameters<TestAuthProvider["issueToken"]>[0] = {},
  ) => ({
    authorization: `Bearer ${await auth.issueToken({ sub: USER, ...options })}`,
  });
  return {
    call,
    bearer,
    lookups,
    reached: () => downstreamReached,
    setProvider: (fn: () => Promise<AccountContext>) => {
      next = fn;
    },
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

test("FS-001: missing, malformed and wrong-role tokens give 401 UNAUTHENTICATED and skip the account lookup", async () => {
  const h = await harness();
  try {
    const cases = [
      {},
      { authorization: "Bearer not-a-jwt" },
      await h.bearer({ role: "anon" }),
      await h.bearer({ sub: null }),
    ];
    for (const headers of cases) {
      const r = await h.call(headers);
      assert.equal(r.status, 401, r.text);
      assert.match(r.text, /UNAUTHENTICATED/);
      assert.doesNotMatch(r.text, /secret/);
    }
    assert.deepEqual(h.lookups, []);
    assert.equal(h.reached(), 0);
  } finally {
    await h.close();
  }
});

test("FS-002: an expired token gives 401 TOKEN_EXPIRED", async () => {
  const h = await harness();
  try {
    const r = await h.call(
      await h.bearer({ issuedAt: 1_000, expiresAt: 2_000 }),
    );
    assert.equal(r.status, 401);
    assert.match(r.text, /TOKEN_EXPIRED/);
    assert.deepEqual(h.lookups, []);
  } finally {
    await h.close();
  }
});

test("FS-003: a disabled account gets 403 FORBIDDEN and never reaches later handlers", async () => {
  const h = await harness();
  try {
    h.setProvider(() =>
      Promise.resolve({ accountStatus: "DISABLED", platformRoles: [] }),
    );
    const r = await h.call(await h.bearer());
    assert.equal(r.status, 403);
    assert.match(r.text, /FORBIDDEN/);
    assert.doesNotMatch(r.text, /secret/);
    assert.equal(h.reached(), 0);
  } finally {
    await h.close();
  }
});

test("an active account passes, the lookup uses the verified subject and the context is attached", async () => {
  const h = await harness();
  try {
    h.setProvider(() =>
      Promise.resolve({
        accountStatus: "ACTIVE",
        platformRoles: ["PLATFORM_ADMIN"],
      }),
    );
    const r = await h.call(await h.bearer());
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(h.lookups, [USER]);
    assert.deepEqual(
      (JSON.parse(r.text) as { account: AccountContext }).account,
      { accountStatus: "ACTIVE", platformRoles: ["PLATFORM_ADMIN"] },
    );
  } finally {
    await h.close();
  }
});

test("a provider failure fails closed with 503 UPSTREAM_UNAVAILABLE, sync throw included, and leaks no cause", async () => {
  const h = await harness();
  try {
    h.setProvider(() => Promise.reject(new Error("db password=hunter2")));
    const rejected = await h.call(await h.bearer());
    assert.equal(rejected.status, 503);
    assert.match(rejected.text, /UPSTREAM_UNAVAILABLE/);
    assert.doesNotMatch(rejected.text, /hunter2|secret/);

    h.setProvider(() => {
      throw new Error("boom");
    });
    const thrown = await h.call(await h.bearer());
    assert.equal(thrown.status, 503);
    assert.match(thrown.text, /UPSTREAM_UNAVAILABLE/);
    assert.equal(h.reached(), 0);
  } finally {
    await h.close();
  }
});

test("an AppError from the provider keeps its own code", async () => {
  const h = await harness();
  try {
    h.setProvider(() =>
      Promise.reject(new AppError(503, "UPSTREAM_UNAVAILABLE", "x")),
    );
    const r = await h.call(await h.bearer());
    assert.equal(r.status, 503);
  } finally {
    await h.close();
  }
});
