import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import type { OutboxRow } from "@pantryloop/backend-common";
import { RelayRunner } from "../src/messaging/relay-runner.ts";
import { MessagingRuntime } from "../src/messaging/runtime.ts";
import { HttpAccountContextProvider } from "../src/modules/donation/infrastructure/organization-context/http-account-context-provider.ts";
import { createServiceTokenProvider } from "../src/modules/donation/infrastructure/organization-context/service-token-provider.ts";
import { PrismaOutboxStore } from "../src/modules/donation/infrastructure/outbox/prisma-outbox-store.ts";

const pem = generateKeyPairSync("ec", {
  namedCurve: "P-256",
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});

const silent = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child() {
    return this;
  },
};

function claimsOf(token: string): Record<string, unknown> {
  return JSON.parse(
    Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"),
  ) as Record<string, unknown>;
}

test("service token carries caller, audience, scopes and a short expiry, and is cached", async () => {
  let clock = 1_000_000;
  const provider = createServiceTokenProvider({
    privateKeyPem: pem.privateKey,
    audience: "organization-service",
    scopes: ["organization:read-membership"],
    ttlSeconds: 60,
    refreshMarginSeconds: 10,
    now: () => clock,
  });
  const first = await provider();
  const claims = claimsOf(first);
  assert.equal(claims["caller"], "donation-service");
  assert.equal(claims["audience"], "organization-service");
  assert.deepEqual(claims["scopes"], ["organization:read-membership"]);
  assert.equal(claims["expiresAt"], Math.floor(clock / 1000) + 60);
  assert.equal(await provider(), first);
  clock += 55_000;
  assert.notEqual(await provider(), first);
});

test("account provider reads the snapshot and ignores memberships", async () => {
  let called = "";
  const provider = new HttpAccountContextProvider({
    baseUrl: "http://org.invalid/",
    getServiceToken: () => Promise.resolve("token-value"),
    fetchImpl: ((url: string) => {
      called = url;
      return Promise.resolve(
        Response.json({
          accountStatus: "ACTIVE",
          platformRoles: ["PLATFORM_ADMIN"],
          memberships: [{ organizationId: "x" }],
        }),
      );
    }) as unknown as typeof fetch,
  });
  const context = await provider.getAccountContext("user/1");
  assert.deepEqual(context, {
    accountStatus: "ACTIVE",
    platformRoles: ["PLATFORM_ADMIN"],
  });
  assert.equal(
    called,
    "http://org.invalid/internal/v1/users/user%2F1/membership-snapshot",
  );
});

test("account provider fails closed on a bad status or body", async () => {
  for (const response of [
    new Response("{}", { status: 500 }),
    Response.json({ accountStatus: "WEIRD", platformRoles: [] }),
  ]) {
    const provider = new HttpAccountContextProvider({
      baseUrl: "http://org.invalid",
      getServiceToken: () => Promise.resolve("t"),
      fetchImpl: (() => Promise.resolve(response)) as unknown as typeof fetch,
    });
    await assert.rejects(provider.getAccountContext("u"), {
      code: "UPSTREAM_UNAVAILABLE",
    });
  }
});

test("outbox store maps rows to relay rows and marks them sent", async () => {
  const queries: string[] = [];
  const created = new Date("2030-01-01T00:00:00Z");
  const store = new PrismaOutboxStore({
    $queryRaw: ((strings: TemplateStringsArray) => {
      queries.push(strings.join("?"));
      return Promise.resolve([
        {
          event_id: "e1",
          payload: { eventId: "e1", eventType: "DonationPaused" },
          headers: { correlationId: "c1", ignored: 5 },
          created_at: created,
          published_at: null,
        },
      ]);
    }) as never,
  });
  const rows: OutboxRow[] = await store.fetchUnsent(10);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0]?.headers, { correlationId: "c1" });
  assert.equal(rows[0]?.sentAt, null);
  await store.markSent("e1", created);
  assert.match(queries[0] ?? "", /published_at" IS NULL/);
  assert.match(queries[1] ?? "", /UPDATE "donation"."outbox"/);
});

test("relay runner polls until stopped and survives errors", async () => {
  let polls = 0;
  const runner = new RelayRunner({
    relay: {
      relayOnce: () => {
        polls += 1;
        return polls === 1
          ? Promise.reject(new Error("db down"))
          : Promise.resolve({ published: 0, failed: false });
      },
    },
    logger: silent,
    pollIntervalMs: 5,
  });
  runner.start();
  await new Promise((resolve) => setTimeout(resolve, 60));
  await runner.stop();
  const after = polls;
  assert.ok(after >= 2, `expected a retry after the error, polls=${after}`);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(polls, after);
});

test("messaging runtime keeps retrying an unreachable broker and stops cleanly", async () => {
  let attempts = 0;
  const runtime = new MessagingRuntime({
    rabbitmqUrl: "amqp://broker.invalid",
    outboxStore: {
      fetchUnsent: () => Promise.resolve([]),
      markSent: () => Promise.resolve(),
    },
    consumerDeps: { uow: {} as never },
    logger: silent,
    reconnectDelayMs: 5,
    connect: () => {
      attempts += 1;
      return Promise.reject(new Error("refused"));
    },
  });
  runtime.start();
  await new Promise((resolve) => setTimeout(resolve, 60));
  await runtime.stop();
  const after = attempts;
  assert.ok(after >= 2, `expected reconnect attempts, got ${after}`);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(attempts, after);
});
