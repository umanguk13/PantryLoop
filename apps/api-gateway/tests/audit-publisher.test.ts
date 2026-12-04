/**
 * PL-002 task 25.1 (R59, R28, A44): best-effort audit publisher.
 */
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, test } from "node:test";
import {
  InMemoryPublisher,
  TestAuthProvider,
  loadConfig,
} from "@pantryloop/backend-common";
import type { Logger, MessagePublisher } from "@pantryloop/backend-common";
import { createApp } from "../src/app.ts";
import type { AuditEventDraft } from "../src/audit/audit-emitter.ts";
import { LogAuditPublisher } from "../src/audit/audit-emitter.ts";
import {
  AUDIT_PAYLOAD_SCHEMA_CHECK,
  BrokerAuditPublisher,
  buildAuditEnvelope,
  createAuditPublisher,
} from "../src/audit/audit-publisher.ts";
import { serviceConfigSchema } from "../src/config/config.ts";
import { createObservability } from "../src/observability/observability.ts";

const CORRELATION = "corr-audit-1";

const draft: AuditEventDraft = {
  eventType: "AuditEventRecorded",
  schemaVersion: 1,
  aggregateId: "00000000-0000-4000-8000-0000000000cc",
  correlationId: CORRELATION,
  payload: {
    action: "ADMIN_ACTION",
    outcome: "ALLOWED",
    actorUserId: "00000000-0000-4000-8000-0000000000cc",
    method: "GET",
    path: "/api/v1/audit/events",
    routeClass: "general",
    correlationId: CORRELATION,
    occurredAt: "2026-01-01T00:00:00.000Z",
  },
};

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

const noSleep = (): Promise<void> => Promise.resolve();

describe("BrokerAuditPublisher", () => {
  test("publishes an envelope with the correlationId as header and field", async () => {
    const broker = new InMemoryPublisher();
    const publisher = new BrokerAuditPublisher({
      connect: () => Promise.resolve(broker),
      sleep: noSleep,
    });
    publisher.publish(draft);
    await publisher.close();
    assert.equal(broker.published.length, 1);
    const message = broker.published[0];
    assert.ok(message);
    assert.equal(message.headers["correlationId"], CORRELATION);
    assert.equal(message.event.correlationId, CORRELATION);
    assert.equal(message.event.eventType, "AuditEventRecorded");
    assert.equal(message.event.producer, "api-gateway");
    assert.equal(message.event.causationId, null);
  });

  test("retries a bounded number of times and then drops without logging the payload", async () => {
    let calls = 0;
    const delays: number[] = [];
    const lines: LogLine[] = [];
    const broker: MessagePublisher = {
      publish: () => {
        calls += 1;
        return Promise.reject(new Error("broker down"));
      },
    };
    const publisher = new BrokerAuditPublisher({
      connect: () => Promise.resolve(broker),
      logger: capturingLogger(lines),
      maxAttempts: 3,
      baseDelayMs: 10,
      sleep: (ms) => {
        delays.push(ms);
        return Promise.resolve();
      },
    });
    publisher.publish(draft);
    await publisher.close();
    assert.equal(calls, 3);
    assert.deepEqual(delays, [10, 20]);
    assert.equal(lines.at(-1)?.message, "audit.publish_dropped");
    const logged = JSON.stringify(lines);
    assert.ok(!logged.includes("/api/v1/audit/events"));
    assert.ok(!logged.includes("actorUserId"));
  });

  test("recovers when the broker returns on a later attempt", async () => {
    const broker = new InMemoryPublisher();
    broker.failNext = true;
    const publisher = new BrokerAuditPublisher({
      connect: () => Promise.resolve(broker),
      sleep: noSleep,
    });
    publisher.publish(draft);
    await publisher.close();
    assert.equal(broker.published.length, 1);
  });

  test("a hanging connect times out and does not block publish()", async () => {
    const publisher = new BrokerAuditPublisher({
      connect: () => new Promise<MessagePublisher>(() => undefined),
      attemptTimeoutMs: 5,
      maxAttempts: 2,
      sleep: noSleep,
    });
    publisher.publish(draft); // returns immediately
    await publisher.close();
  });

  test("drops events when the pending queue is full", async () => {
    const lines: LogLine[] = [];
    const publisher = new BrokerAuditPublisher({
      connect: () => new Promise<MessagePublisher>(() => undefined),
      logger: capturingLogger(lines),
      attemptTimeoutMs: 5,
      maxAttempts: 1,
      maxPending: 1,
    });
    publisher.publish(draft);
    publisher.publish(draft);
    assert.ok(lines.some((l) => l.message === "audit.publish_dropped"));
    await publisher.close();
  });

  test("redacts private data from the payload", () => {
    const envelope = buildAuditEnvelope(
      {
        ...draft,
        payload: {
          ...draft.payload,
          // A forbidden key must not survive. Cast: the type has no such field.
          ...({ authorization: "Bearer secret-token" } as object),
        },
      },
      "00000000-0000-4000-8000-000000000001",
    );
    assert.ok(!JSON.stringify(envelope).includes("secret-token"));
  });

  test("records that the payload schema check is pending", () => {
    assert.equal(AUDIT_PAYLOAD_SCHEMA_CHECK, "pending-PL-011-CR-CON-1");
  });
});

describe("createAuditPublisher", () => {
  test("falls back to the log publisher when RABBITMQ_URL is unset", () => {
    const publisher = createAuditPublisher(undefined, capturingLogger([]));
    assert.ok(publisher instanceof LogAuditPublisher);
  });

  test("returns a broker publisher when RABBITMQ_URL is set (no connection yet)", () => {
    const publisher = createAuditPublisher(
      "amqp://127.0.0.1:1",
      capturingLogger([]),
    );
    assert.ok(publisher instanceof BrokerAuditPublisher);
  });
});

describe("gateway response with an unreachable broker", () => {
  test("a sensitive 401 is unchanged and fast", async () => {
    const config = loadConfig(serviceConfigSchema, {
      SERVICE_NAME: "api-gateway",
      PORT: "3000",
      NODE_ENV: "test",
      LOG_LEVEL: "silent",
    });
    const { logger, metrics } = createObservability(config);
    const publisher = new BrokerAuditPublisher({
      connect: () => Promise.reject(new Error("ECONNREFUSED")),
      sleep: noSleep,
    });
    const app = createApp({
      config,
      logger,
      metrics,
      checks: [],
      isShuttingDown: () => false,
      authProvider: await TestAuthProvider.create(),
      auditPublisher: publisher,
    });
    const server = await new Promise<Server>((resolve) => {
      const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
    });
    try {
      const { port } = server.address() as AddressInfo;
      const res = await fetch(`http://127.0.0.1:${port}/api/v1/ai/suggest`, {
        headers: { authorization: "Bearer not-a-token" },
      });
      assert.equal(res.status, 401);
      const body = (await res.json()) as { error: { code: string } };
      assert.equal(body.error.code, "UNAUTHENTICATED");
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await publisher.close();
    }
  });
});
