import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import type { EventEnvelope } from "@pantryloop/contracts";
import type { ChannelModel, ConfirmChannel, GetMessage } from "amqplib";
import {
  AmqpConsumer,
  AmqpPublisher,
  connectAmqp,
  CORRELATION_ID_AMQP_HEADER,
  EVENTS_EXCHANGE,
  InMemoryInboxStore,
} from "./index.ts";
import { capturingLogger } from "./test-helpers.ts";

/**
 * Runs against a REAL RabbitMQ that was started with
 * infrastructure/rabbitmq/definitions.json loaded. Set RABBITMQ_URL, for
 * example amqp://guest:guest@127.0.0.1:5672. Without it the suite is skipped.
 */
const url = process.env["RABBITMQ_URL"];
const skip = url
  ? false
  : "RABBITMQ_URL is not set. Start RabbitMQ with infrastructure/rabbitmq/definitions.json and set it to run the real-broker tests.";

const QUEUE = "fulfillment.events";
const DLQ = "fulfillment.events.dlq";
const OUT_QUEUE = "notification.events";

let connection: ChannelModel;
let admin: ConfirmChannel;
let publisher: AmqpPublisher;

function makeEvent(overrides: Partial<EventEnvelope> = {}): EventEnvelope {
  return {
    eventId: randomUUID(),
    eventType: "ReservationAccepted",
    schemaVersion: 1,
    occurredAt: new Date().toISOString(),
    correlationId: "corr-amqp-1",
    causationId: null,
    producer: "reservation-service",
    aggregateId: "res-1",
    payload: { quantity: 5 },
    ...overrides,
  };
}

async function waitForMessage(
  queue: string,
  timeoutMs = 10_000,
  eventType?: string,
): Promise<GetMessage> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const msg = await admin.get(queue, { noAck: true });
    if (
      msg &&
      (eventType === undefined ||
        (JSON.parse(msg.content.toString("utf8")) as EventEnvelope)
          .eventType === eventType)
    ) {
      return msg;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`no message on ${queue} within ${timeoutMs}ms`);
}

before(async () => {
  if (!url) return;
  connection = await connectAmqp(url);
  admin = await connection.createConfirmChannel();
  publisher = await AmqpPublisher.create(connection);
});

after(async () => {
  if (!url) return;
  await publisher.close();
  await admin.close();
  await connection.close();
});

async function purgeAll(): Promise<void> {
  for (const q of [QUEUE, DLQ, OUT_QUEUE]) await admin.purgeQueue(q);
}

test(
  "definitions.json created the exchange, queues and dead-letter queues",
  { skip },
  async () => {
    await admin.checkExchange(EVENTS_EXCHANGE);
    await admin.checkExchange("pantryloop.events.dlx");
    for (const q of [QUEUE, DLQ, OUT_QUEUE]) await admin.checkQueue(q);
  },
);

test(
  "correlation ID header reaches the consumer logs and the emitted event, and duplicates have one effect",
  { skip },
  async () => {
    await purgeAll();
    const { logger, lines } = capturingLogger("fulfillment-service");
    let effects = 0;
    const consumer = new AmqpConsumer({
      connection,
      consumer: "fulfillment-service",
      queue: QUEUE,
      inboxStore: new InMemoryInboxStore(),
      publisher,
      logger,
      handler: async (event, ctx) => {
        effects += 1;
        logger.info("handling", { eventId: event.eventId });
        await ctx.emit({
          eventType: "DeliveryTaskAssigned",
          aggregateId: event.aggregateId,
          payload: { taskRef: "t-1" },
        });
      },
    });
    await consumer.start();
    try {
      const event = makeEvent();
      const headers = { [CORRELATION_ID_AMQP_HEADER]: event.correlationId };
      // Same message delivered twice (at-least-once redelivery).
      await publisher.publish(event, headers);
      await publisher.publish(event, headers);

      const out = await waitForMessage(
        OUT_QUEUE,
        10_000,
        "DeliveryTaskAssigned",
      );
      const emitted = JSON.parse(out.content.toString("utf8")) as EventEnvelope;
      assert.equal(emitted.correlationId, "corr-amqp-1");
      assert.equal(emitted.causationId, event.eventId);
      assert.equal(emitted.producer, "fulfillment-service");
      assert.equal(
        (out.properties.headers as Record<string, unknown>)[
          CORRELATION_ID_AMQP_HEADER
        ],
        "corr-amqp-1",
      );

      // Wait until the duplicate has been seen and skipped.
      const deadline = Date.now() + 10_000;
      while (
        !lines.some((l) => l["msg"] === "duplicate event skipped") &&
        Date.now() < deadline
      ) {
        await new Promise((r) => setTimeout(r, 50));
      }
      assert.ok(lines.some((l) => l["msg"] === "duplicate event skipped"));
      assert.equal(effects, 1);
      // Exactly one emitted event: nothing else of that type is queued.
      while (true) {
        const extra = await admin.get(OUT_QUEUE, { noAck: true });
        if (!extra) break;
        assert.notEqual(
          (JSON.parse(extra.content.toString("utf8")) as EventEnvelope)
            .eventType,
          "DeliveryTaskAssigned",
        );
      }

      for (const msg of ["event received", "handling", "event processed"]) {
        const line = lines.find((l) => l["msg"] === msg);
        assert.equal(line?.["correlationId"], "corr-amqp-1", msg);
      }
    } finally {
      await consumer.stop();
    }
  },
);

test(
  "a poison message and a handler that always fails both reach the dead-letter queue",
  { skip },
  async () => {
    await purgeAll();
    const { logger, lines } = capturingLogger("fulfillment-service");
    let attempts = 0;
    const consumer = new AmqpConsumer({
      connection,
      consumer: "fulfillment-service",
      queue: QUEUE,
      inboxStore: new InMemoryInboxStore(),
      publisher,
      logger,
      maxAttempts: 3,
      backoffMs: 5,
      handler: () => {
        attempts += 1;
        return Promise.reject(new Error("boom"));
      },
    });
    await consumer.start();
    try {
      // 1. Malformed body, published straight to the exchange.
      admin.publish(
        EVENTS_EXCHANGE,
        "ReservationAccepted",
        Buffer.from("not json {", "utf8"),
        {
          persistent: true,
          headers: { [CORRELATION_ID_AMQP_HEADER]: "c-bad" },
        },
      );
      await admin.waitForConfirms();
      const bad = await waitForMessage(DLQ);
      assert.equal(bad.content.toString("utf8"), "not json {");

      // 2. Valid event whose handler fails every time: bounded retries, then DLQ.
      const event = makeEvent({ correlationId: "c-fail" });
      await publisher.publish(event, {
        [CORRELATION_ID_AMQP_HEADER]: "c-fail",
      });
      const dead = await waitForMessage(DLQ);
      const body = JSON.parse(dead.content.toString("utf8")) as EventEnvelope;
      assert.equal(body.eventId, event.eventId);
      assert.equal(attempts, 3);
      assert.ok(
        lines.some((l) => l["msg"] === "retries exhausted, dead-lettering"),
      );
      assert.equal((await admin.checkQueue(QUEUE)).messageCount, 0);
    } finally {
      await consumer.stop();
    }
  },
);
