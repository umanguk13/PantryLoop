// PL-006 task 11.1 (EVT-001, EVT-004, EVT-006): the outbox relay of matching-service through the real local
// RabbitMQ and PostgreSQL containers. An audited action writes `AuditEventRecorded` to `matching.outbox` in the
// same transaction. The relay of `MatchingMessagingRuntime` then publishes it, with the `correlationId` header,
// and marks the row published.
//
// Broker objects are isolated: one exchange and two queues with a per-run random suffix, deleted at the end.
// Nothing is published to the shared `pantryloop.events` exchange. The suite skips, with a reason, when the
// local broker is not reachable.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import {
  CORRELATION_ID_AMQP_HEADER,
  connectAmqp,
  createLogger,
} from "@pantryloop/backend-common";
import {
  validateEventEnvelope,
  validateEventPayload,
} from "@pantryloop/contracts";
import type { EventEnvelope } from "@pantryloop/contracts";
import { contractPayloadRegistry } from "../../src/composition.ts";
import { MatchingMessagingRuntime } from "../../src/messaging/runtime.ts";
import { PrismaOutboxStore } from "../../src/modules/matching/infrastructure/outbox/prisma-outbox-store.ts";
import { createMatchingRuntime } from "../../src/modules/matching/infrastructure/prisma/runtime.ts";
import { database, host, port } from "../helpers/db.ts";
import {
  TEST_RESOURCE_PREFIX,
  createHarness,
  type Harness,
} from "../helpers/runtime.ts";

const rabbitUser = process.env["RABBITMQ_DEFAULT_USER"] ?? "pantryloop";
const rabbitPassword =
  process.env["RABBITMQ_DEFAULT_PASS"] ?? "local-dev-only-change-me";
const rabbitPort = process.env["RABBITMQ_PORT"] ?? "5672";
const RABBITMQ_URL =
  process.env["RABBITMQ_URL"] ??
  `amqp://${encodeURIComponent(rabbitUser)}:${encodeURIComponent(rabbitPassword)}@127.0.0.1:${rabbitPort}`;
assert.ok(
  /@(127\.0\.0\.1|localhost)[:/]/.test(RABBITMQ_URL),
  "this suite runs against the local Compose RabbitMQ only",
);

type ChannelModel = Awaited<ReturnType<typeof connectAmqp>>;
type ConfirmChannel = Awaited<ReturnType<ChannelModel["createConfirmChannel"]>>;

async function probeBroker(): Promise<ChannelModel | string> {
  try {
    return await Promise.race([
      connectAmqp(RABBITMQ_URL),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("timeout")), 3000),
      ),
    ]);
  } catch {
    return "local RabbitMQ is not reachable (start the Compose project pantryloop-n1)";
  }
}
const probe = await probeBroker();
const SKIP = typeof probe === "string" ? probe : false;

const RUN = randomUUID().slice(0, 8);
const EXCHANGE = `it111.${RUN}.events`;
const CONSUMER_QUEUE = `it111.${RUN}.matching.events`;
const PROBE_QUEUE = `it111.${RUN}.probe`;
const CORRELATION = `it111-${RUN}-relay`;

let h: Harness;
let connection: ChannelModel;
let admin: ConfirmChannel;
let runtime: MatchingMessagingRuntime;
let disconnect: () => Promise<void>;
let uow: ReturnType<typeof createMatchingRuntime>["unitOfWork"];

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

async function eventually<T>(
  what: string,
  probeFn: () => T | undefined | Promise<T | undefined>,
  timeoutMs = 15_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await probeFn();
    if (value !== undefined) return value;
    await sleep(40);
  }
  throw new Error(`timed out waiting for ${what}`);
}

before(async () => {
  if (SKIP !== false) return;
  connection = probe as ChannelModel;
  h = await createHarness();
  admin = await connection.createConfirmChannel();
  await admin.assertExchange(EXCHANGE, "topic", { durable: true });
  await admin.assertQueue(CONSUMER_QUEUE, { durable: true });
  await admin.assertQueue(PROBE_QUEUE, { durable: true });
  await admin.bindQueue(PROBE_QUEUE, EXCHANGE, "AuditEventRecorded");
  const password =
    process.env["MATCHING_RT_PASSWORD"] ?? "local-dev-only-rt-change-me";
  const matching = createMatchingRuntime({
    databaseUrl: `postgresql://matching_rt:${encodeURIComponent(password)}@${host}:${String(port)}/${database}?schema=matching`,
    schemas: contractPayloadRegistry(),
  });
  uow = matching.unitOfWork;
  disconnect = () => matching.prisma.$disconnect();
  runtime = new MatchingMessagingRuntime({
    rabbitmqUrl: RABBITMQ_URL,
    uow,
    logger: createLogger({
      service: "matching-service",
      level: "error",
      write: () => undefined,
    }),
    queue: CONSUMER_QUEUE,
    exchange: EXCHANGE,
    outboxStore: new PrismaOutboxStore(matching.prisma),
    relayPollIntervalMs: 50,
  });
  runtime.start();
});

after(async () => {
  if (SKIP !== false) return;
  try {
    await runtime.stop();
    await admin.deleteQueue(CONSUMER_QUEUE);
    await admin.deleteQueue(PROBE_QUEUE);
    await admin.deleteExchange(EXCHANGE);
    await admin.close();
    await connection.close();
  } finally {
    try {
      await disconnect();
    } finally {
      await h.cleanup();
    }
  }
});

describe("outbox relay (EVT-001, EVT-004, EVT-006)", { skip: SKIP }, () => {
  test("an audited action is published as AuditEventRecorded with the correlationId header and marked published", async () => {
    const resource = `${TEST_RESOURCE_PREFIX}relay:${randomUUID()}`;
    await uow.run((ctx) =>
      ctx.audit.record({
        actor: `${TEST_RESOURCE_PREFIX}relay-actor`,
        action: "PROJECTION_REBUILD_REQUESTED",
        resource,
        outcome: "STARTED",
        correlationId: CORRELATION,
        metadata: { projectionKind: "donation" },
      }),
    );
    const stored = await h.mig.query(
      `SELECT o.event_id::text AS event_id FROM matching.outbox o
         JOIN matching.audit_event a ON a.id::text = o.payload->>'aggregateId'
        WHERE a.resource = $1`,
      [resource],
    );
    assert.equal(stored.rowCount, 1);
    const eventId = String(stored.rows[0]?.["event_id"]);

    const message = await eventually("the published event", async () => {
      const got = await admin.get(PROBE_QUEUE, { noAck: true });
      if (got === false) return undefined;
      const body = JSON.parse(got.content.toString("utf8")) as EventEnvelope;
      return body.eventId === eventId ? { got, body } : undefined;
    });
    assert.equal(message.body.eventType, "AuditEventRecorded");
    assert.equal(message.body.producer, "matching-service");
    assert.equal(message.body.correlationId, CORRELATION);
    assert.equal(
      (message.got.properties.headers as Record<string, unknown>)[
        CORRELATION_ID_AMQP_HEADER
      ],
      CORRELATION,
    );
    assert.deepEqual(validateEventEnvelope(message.body), { valid: true });
    assert.deepEqual(
      validateEventPayload(
        message.body.eventType,
        message.body.schemaVersion,
        message.body.payload,
      ),
      { valid: true },
    );

    const published = await eventually("the row marked published", async () => {
      const row = await h.mig.query(
        `SELECT published_at FROM matching.outbox WHERE event_id = $1::uuid`,
        [eventId],
      );
      return row.rows[0]?.["published_at"] == null ? undefined : true;
    });
    assert.equal(published, true);
  });

  test("stop ends the relay: a row written afterwards stays unpublished", async () => {
    await runtime.stop();
    const resource = `${TEST_RESOURCE_PREFIX}relay-after:${randomUUID()}`;
    await uow.run((ctx) =>
      ctx.audit.record({
        actor: `${TEST_RESOURCE_PREFIX}relay-actor`,
        action: "PROJECTION_REBUILD_REQUESTED",
        resource,
        outcome: "STARTED",
        correlationId: CORRELATION,
        metadata: { projectionKind: "organization" },
      }),
    );
    await sleep(400);
    const row = await h.mig.query(
      `SELECT o.published_at FROM matching.outbox o
         JOIN matching.audit_event a ON a.id::text = o.payload->>'aggregateId'
        WHERE a.resource = $1`,
      [resource],
    );
    assert.equal(row.rowCount, 1);
    assert.equal(row.rows[0]?.["published_at"], null);
  });
});
