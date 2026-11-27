import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { EventEnvelope } from "@pantryloop/contracts";
import {
  CORRELATION_ID_AMQP_HEADER,
  getCorrelationId,
  Inbox,
  InMemoryInboxStore,
  InMemoryOutbox,
  InMemoryPublisher,
  InMemoryUnitOfWork,
  OutboxRelay,
  addToOutbox,
} from "./index.ts";

function makeEvent(overrides: Partial<EventEnvelope> = {}): EventEnvelope {
  return {
    eventId: randomUUID(),
    eventType: "DonationReserved",
    schemaVersion: 1,
    occurredAt: new Date().toISOString(),
    correlationId: "corr-123",
    causationId: null,
    producer: "reservation-service",
    aggregateId: "res-1",
    payload: { quantity: 5 },
    ...overrides,
  };
}

function setup() {
  const uow = new InMemoryUnitOfWork();
  const outbox = new InMemoryOutbox();
  const publisher = new InMemoryPublisher();
  const relay = new OutboxRelay({ store: outbox, publisher, batchSize: 10 });
  return { uow, outbox, publisher, relay };
}

test("outbox event is published once after commit, with the correlation header, and marked sent", async () => {
  const { uow, outbox, publisher, relay } = setup();
  const event = makeEvent();
  await uow.run(async (tx) => {
    await addToOutbox(outbox, tx, event);
    // Not visible to the relay before commit.
    assert.equal((await outbox.fetchUnsent(10)).length, 0);
  });
  assert.deepEqual(await relay.relayOnce(), { published: 1, failed: false });
  assert.deepEqual(await relay.relayOnce(), { published: 0, failed: false });
  assert.equal(publisher.published.length, 1);
  assert.equal(
    publisher.published[0]?.headers[CORRELATION_ID_AMQP_HEADER],
    "corr-123",
  );
  assert.notEqual(outbox.all()[0]?.sentAt, null);
});

test("rollback publishes nothing", async () => {
  const { uow, outbox, publisher, relay } = setup();
  await assert.rejects(
    uow.run(async (tx) => {
      await addToOutbox(outbox, tx, makeEvent());
      throw new Error("state change failed");
    }),
    /state change failed/,
  );
  assert.equal(outbox.all().length, 0);
  assert.deepEqual(await relay.relayOnce(), { published: 0, failed: false });
  assert.equal(publisher.published.length, 0);
});

test("broker failure leaves the row unsent and the next poll publishes it", async () => {
  const { uow, outbox, publisher, relay } = setup();
  await uow.run((tx) => addToOutbox(outbox, tx, makeEvent()));
  publisher.failNext = true;
  assert.deepEqual(await relay.relayOnce(), { published: 0, failed: true });
  assert.equal((await outbox.fetchUnsent(10)).length, 1);
  assert.deepEqual(await relay.relayOnce(), { published: 1, failed: false });
});

test("outbox rejects events that break the envelope or carry private data", async () => {
  const { uow, outbox } = setup();
  await assert.rejects(
    uow.run((tx) => addToOutbox(outbox, tx, makeEvent({ eventType: "bad" }))),
    { code: "EVENT_INVALID" },
  );
  await assert.rejects(
    uow.run((tx) =>
      addToOutbox(outbox, tx, makeEvent({ payload: { pickupAddress: "x" } })),
    ),
    { code: "EVENT_INVALID" },
  );
  assert.equal(outbox.all().length, 0);
});

test("inbox rejects a duplicate eventId for the same consumer only", async () => {
  const store = new InMemoryInboxStore();
  const a = new Inbox({ store, consumer: "donation-service" });
  const b = new Inbox({ store, consumer: "impact-service" });
  const event = makeEvent();
  let calls = 0;
  const handler = async (): Promise<void> => {
    calls += 1;
    await Promise.resolve();
  };
  assert.equal(await a.process(event, handler), "processed");
  assert.equal(await a.process(event, handler), "duplicate");
  assert.equal(await b.process(event, handler), "processed");
  assert.equal(calls, 2);
});

test("inbox handler sees the event correlation id, and a failed handler can be retried", async () => {
  const store = new InMemoryInboxStore();
  const inbox = new Inbox({ store, consumer: "donation-service" });
  const event = makeEvent({ correlationId: "corr-xyz" });
  let seen: string | undefined;
  await assert.rejects(
    inbox.process(event, () => Promise.reject(new Error("fail"))),
    /fail/,
  );
  assert.equal(store.size(), 0);
  assert.equal(
    await inbox.process(event, () => {
      seen = getCorrelationId();
      return Promise.resolve();
    }),
    "processed",
  );
  assert.equal(seen, "corr-xyz");
});

test("inbox rejects an invalid event without recording it", async () => {
  const store = new InMemoryInboxStore();
  const inbox = new Inbox({ store, consumer: "c" });
  await assert.rejects(
    inbox.process({ eventId: "nope" }, () => Promise.resolve()),
    {
      code: "EVENT_INVALID",
    },
  );
  assert.equal(store.size(), 0);
});
