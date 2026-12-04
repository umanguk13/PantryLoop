/**
 * PL-002 task 25.3 (R59, R64, A44): broker outage leaves client responses unchanged
 * and /ready degraded. /ready HTTP combinations for JWKS, Redis, RabbitMQ and
 * Organization Service.
 */
import assert from "node:assert/strict";
import type { Server } from "node:http";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { describe, test } from "node:test";
import { TestAuthProvider, loadConfig } from "@pantryloop/backend-common";
import type { DependencyCheck, Logger } from "@pantryloop/backend-common";
import { createApp } from "../src/app.ts";
import { BrokerAuditPublisher } from "../src/audit/audit-publisher.ts";
import { serviceConfigSchema } from "../src/config/config.ts";
import { rabbitmqDependencyCheck } from "../src/observability/dependency-checks.ts";
import { createObservability } from "../src/observability/observability.ts";

const config = loadConfig(serviceConfigSchema, {
  SERVICE_NAME: "api-gateway",
  PORT: "3000",
  NODE_ENV: "test",
  LOG_LEVEL: "silent",
});

interface LogLine {
  message: string;
  fields: unknown;
}

function capturingLogger(lines: LogLine[]): Logger {
  const log = (message: string, fields?: unknown): void => {
    lines.push({ message, fields });
  };
  return {
    debug: log,
    info: log,
    warn: log,
    error: log,
    child: () => capturingLogger(lines),
  } as unknown as Logger;
}

async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

const dep = (
  name: string,
  critical: boolean,
  up: boolean,
): DependencyCheck => ({
  name,
  critical,
  check: () => Promise.resolve(up),
});

interface ReadyBody {
  status: string;
  service: string;
  checks: Record<string, string>;
}

async function withServer(
  checks: DependencyCheck[],
  run: (url: string) => Promise<void>,
  extra: Partial<Parameters<typeof createApp>[0]> = {},
): Promise<void> {
  const { logger, metrics } = createObservability(config);
  const app = createApp({
    config,
    logger,
    metrics,
    checks,
    isShuttingDown: () => false,
    authProvider: await TestAuthProvider.create(),
    ...extra,
  });
  const server = await new Promise<Server>((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  try {
    const { port } = server.address() as AddressInfo;
    await run(`http://127.0.0.1:${port}`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe("/ready combinations over JWKS, Redis, RabbitMQ, Organization Service", () => {
  for (let mask = 0; mask < 16; mask += 1) {
    const jwks = (mask & 1) !== 0;
    const org = (mask & 2) !== 0;
    const redis = (mask & 4) !== 0;
    const rabbit = (mask & 8) !== 0;
    const expectedStatus =
      !jwks || !org ? "fail" : redis && rabbit ? "ok" : "degraded";
    const label = `jwks=${jwks ? "up" : "down"} org=${org ? "up" : "down"} redis=${redis ? "up" : "down"} rabbitmq=${rabbit ? "up" : "down"} => ${expectedStatus}`;
    test(label, async () => {
      await withServer(
        [
          dep("jwks", true, jwks),
          dep("organization-service", true, org),
          dep("redis", false, redis),
          dep("rabbitmq", false, rabbit),
        ],
        async (url) => {
          const res = await fetch(`${url}/ready`);
          assert.equal(res.status, expectedStatus === "fail" ? 503 : 200);
          const body = (await res.json()) as ReadyBody;
          assert.equal(body.status, expectedStatus);
          assert.equal(body.checks["jwks"], jwks ? "up" : "down");
          assert.equal(
            body.checks["organization-service"],
            org ? "up" : "down",
          );
          assert.equal(body.checks["redis"], redis ? "up" : "down");
          assert.equal(body.checks["rabbitmq"], rabbit ? "up" : "down");
        },
      );
    });
  }
});

describe("A44: broker unreachable", () => {
  test("client request is still answered, /ready is degraded, failed publication is logged without payload", async () => {
    const lines: LogLine[] = [];
    const brokerPort = await closedPort();
    const publisher = new BrokerAuditPublisher({
      connect: () => Promise.reject(new Error("ECONNREFUSED")),
      logger: capturingLogger(lines),
      maxAttempts: 2,
      baseDelayMs: 1,
      sleep: () => Promise.resolve(),
    });
    const rabbit = rabbitmqDependencyCheck(
      `amqp://u:p@127.0.0.1:${brokerPort}`,
    );
    assert.ok(rabbit);
    try {
      await withServer(
        [
          dep("jwks", true, true),
          dep("organization-service", true, true),
          rabbit,
        ],
        async (url) => {
          // Sensitive request that is rejected and audited. The answer is unchanged.
          const res = await fetch(`${url}/api/v1/ai/suggest`, {
            headers: { authorization: "Bearer not-a-token" },
          });
          assert.equal(res.status, 401);
          const body = (await res.json()) as { error: { code: string } };
          assert.equal(body.error.code, "UNAUTHENTICATED");

          await publisher.close(); // drain background retries

          const ready = await fetch(`${url}/ready`);
          assert.equal(ready.status, 200);
          const report = (await ready.json()) as ReadyBody;
          assert.equal(report.status, "degraded");
          assert.equal(report.checks["rabbitmq"], "down");
          assert.equal(report.checks["jwks"], "up");
          assert.equal(report.checks["organization-service"], "up");
        },
        { auditPublisher: publisher },
      );
    } finally {
      await publisher.close();
    }
    const dropped = lines.filter((l) => l.message === "audit.publish_dropped");
    assert.ok(dropped.length >= 1, "a failed publication is logged");
    const logged = JSON.stringify(lines);
    assert.ok(!logged.includes("/api/v1/ai/suggest"));
    assert.ok(!logged.includes("not-a-token"));
    assert.ok(!logged.includes("actorUserId"));
  });

  test("a healthy broker leaves /ready ok", async () => {
    await withServer(
      [
        dep("jwks", true, true),
        dep("organization-service", true, true),
        dep("redis", false, true),
        dep("rabbitmq", false, true),
      ],
      async (url) => {
        const res = await fetch(`${url}/ready`);
        assert.equal(res.status, 200);
        assert.equal(((await res.json()) as ReadyBody).status, "ok");
      },
    );
  });
});
