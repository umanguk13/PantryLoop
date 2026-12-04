// PL-006 task 12.3 (FR-008, NFR-004): readiness. PostgreSQL is critical and fails readiness. RabbitMQ and Redis
// are non-critical and report degraded. The PL-000 /health, /ready and /metrics behave the same with the domain
// routers mounted. Dependencies are real TCP listeners (reachable) and closed ports (down).
import assert from "node:assert/strict";
import type { Server } from "node:http";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import {
  InMemoryServiceIdentityVerifier,
  loadConfig,
} from "@pantryloop/backend-common";
import { createApp } from "../../src/app.ts";
import { serviceConfigSchema } from "../../src/config/config.ts";
import { createMatchingRouters } from "../../src/modules/matching/presentation/create-matching-routers.ts";
import { buildDependencyChecks } from "../../src/observability/dependency-checks.ts";
import { createObservability } from "../../src/observability/observability.ts";

function config(env: Record<string, string>) {
  return loadConfig(serviceConfigSchema, {
    SERVICE_NAME: "matching-service",
    PORT: "3003",
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    ...env,
  });
}

/** Routers over inert dependencies: nothing here reaches a database or a broker. */
function inertRouters() {
  const unavailable = (): Promise<never> =>
    Promise.reject(new Error("inert dependency"));
  return createMatchingRouters({
    store: { run: unavailable },
    catalog: {},
    authProvider: { verifyAccessToken: unavailable },
    serviceIdentityVerifier: new InMemoryServiceIdentityVerifier(() => 1_000),
    ngoProjectionReader: { findActiveMembership: unavailable },
    platformAccountReader: { getAccountContext: unavailable },
    rebuildProjection: unavailable,
  });
}

async function listeningPort(): Promise<{ port: number; close: () => void }> {
  const server = createServer();
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  return {
    port: (server.address() as AddressInfo).port,
    close: () => {
      server.close();
    },
  };
}

async function closedPort(): Promise<number> {
  const { port, close } = await listeningPort();
  close();
  return port;
}

async function ready(
  env: Record<string, string>,
  options: { shuttingDown?: boolean; domainRouters?: boolean } = {},
): Promise<{ status: number; body: { status: string; checks: object } }> {
  const cfg = config(env);
  const { logger, metrics } = createObservability(cfg);
  const app = createApp({
    config: cfg,
    logger,
    metrics,
    checks: buildDependencyChecks(cfg),
    isShuttingDown: () => options.shuttingDown ?? false,
    checkTimeoutMs: 500,
    ...(options.domainRouters === false ? {} : { matchingApi: inertRouters() }),
  });
  const server = await new Promise<Server>((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  try {
    const { port } = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${String(port)}/ready`);
    return {
      status: response.status,
      body: (await response.json()) as { status: string; checks: object },
    };
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test("PostgreSQL is a critical dependency and RabbitMQ and Redis are not", () => {
  const checks = buildDependencyChecks(
    config({
      MATCHING_DATABASE_URL: "postgresql://matching_rt:x@127.0.0.1:5432/db",
      RABBITMQ_URL: "amqp://u:p@127.0.0.1:5672",
      REDIS_URL: "redis://127.0.0.1:6379",
    }),
  );
  const critical = Object.fromEntries(
    checks.map((check) => [check.name, check.critical]),
  );
  assert.deepEqual(critical, {
    database: true,
    rabbitmq: false,
    redis: false,
  });
});

test("a dependency whose URL is not configured is left out of readiness", () => {
  assert.deepEqual(buildDependencyChecks(config({})), []);
});

test("all dependencies reachable: 200 ok with the domain routers mounted", async () => {
  const db = await listeningPort();
  const mq = await listeningPort();
  try {
    const result = await ready({
      MATCHING_DATABASE_URL: `postgresql://matching_rt:x@127.0.0.1:${String(db.port)}/db`,
      RABBITMQ_URL: `amqp://u:p@127.0.0.1:${String(mq.port)}`,
    });
    assert.equal(result.status, 200);
    assert.equal(result.body.status, "ok");
    assert.deepEqual(result.body.checks, { database: "up", rabbitmq: "up" });
  } finally {
    db.close();
    mq.close();
  }
});

test("PostgreSQL down: 503 fail", async () => {
  const mq = await listeningPort();
  try {
    const result = await ready({
      MATCHING_DATABASE_URL: `postgresql://matching_rt:x@127.0.0.1:${String(await closedPort())}/db`,
      RABBITMQ_URL: `amqp://u:p@127.0.0.1:${String(mq.port)}`,
    });
    assert.equal(result.status, 503);
    assert.equal(result.body.status, "fail");
    assert.deepEqual(result.body.checks, { database: "down", rabbitmq: "up" });
  } finally {
    mq.close();
  }
});

test("RabbitMQ down: 200 degraded, the service stays ready", async () => {
  const db = await listeningPort();
  try {
    const result = await ready({
      MATCHING_DATABASE_URL: `postgresql://matching_rt:x@127.0.0.1:${String(db.port)}/db`,
      RABBITMQ_URL: `amqp://u:p@127.0.0.1:${String(await closedPort())}`,
    });
    assert.equal(result.status, 200);
    assert.equal(result.body.status, "degraded");
    assert.deepEqual(result.body.checks, { database: "up", rabbitmq: "down" });
  } finally {
    db.close();
  }
});

test("Redis down: 200 degraded", async () => {
  const db = await listeningPort();
  try {
    const result = await ready({
      MATCHING_DATABASE_URL: `postgresql://matching_rt:x@127.0.0.1:${String(db.port)}/db`,
      REDIS_URL: `redis://127.0.0.1:${String(await closedPort())}`,
    });
    assert.equal(result.status, 200);
    assert.equal(result.body.status, "degraded");
  } finally {
    db.close();
  }
});

test("both PostgreSQL and RabbitMQ down: 503 fail (a critical failure wins)", async () => {
  const result = await ready({
    MATCHING_DATABASE_URL: `postgresql://matching_rt:x@127.0.0.1:${String(await closedPort())}/db`,
    RABBITMQ_URL: `amqp://u:p@127.0.0.1:${String(await closedPort())}`,
  });
  assert.equal(result.status, 503);
  assert.equal(result.body.status, "fail");
});

test("a shutdown in progress fails readiness even with every dependency up", async () => {
  const db = await listeningPort();
  try {
    const result = await ready(
      {
        MATCHING_DATABASE_URL: `postgresql://matching_rt:x@127.0.0.1:${String(db.port)}/db`,
      },
      { shuttingDown: true },
    );
    assert.equal(result.status, 503);
    assert.equal(result.body.status, "fail");
  } finally {
    db.close();
  }
});

test("readiness answers the same without the domain routers (PL-000 behavior unchanged)", async () => {
  const db = await listeningPort();
  try {
    const env = {
      MATCHING_DATABASE_URL: `postgresql://matching_rt:x@127.0.0.1:${String(db.port)}/db`,
      RABBITMQ_URL: `amqp://u:p@127.0.0.1:${String(await closedPort())}`,
    };
    const withRouters = await ready(env);
    const without = await ready(env, { domainRouters: false });
    assert.deepEqual(withRouters, without);
  } finally {
    db.close();
  }
});
