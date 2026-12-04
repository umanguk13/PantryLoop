import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getCorrelationId, type Logger } from "@pantryloop/backend-common";
import type { EventEnvelope } from "@pantryloop/contracts";
import {
  createReservationConsumer,
  createReservationEventHandler,
  type ReservationConsumerRepositories,
} from "../src/messaging/consumers/reservation-rejected.consumer.ts";
import {
  UnitOfWork,
  type TransactionalClient,
} from "../src/modules/reservation/infrastructure/prisma/unit-of-work.ts";

const RES_ID = "11111111-1111-4111-8111-111111111111";
const DON_ID = "22222222-2222-4222-8222-222222222222";
const EVT_ID = "33333333-3333-4333-8333-333333333333";

interface World {
  inbox: Set<string>;
  status: string;
  history: number;
  audits: number;
  versions: Map<string, number>;
  failReject: boolean;
}

function newWorld(): World {
  return {
    inbox: new Set(),
    status: "RESERVED",
    history: 0,
    audits: 0,
    versions: new Map(),
    failReject: false,
  };
}

function build(
  world: World,
): UnitOfWork<ReservationConsumerRepositories, null> {
  const client: TransactionalClient<null> = {
    $transaction: async <T>(work: (tx: null) => Promise<T>): Promise<T> => {
      const snap = {
        inbox: new Set(world.inbox),
        status: world.status,
        history: world.history,
        audits: world.audits,
        versions: new Map(world.versions),
      };
      try {
        return await work(null);
      } catch (error) {
        Object.assign(world, snap);
        throw error;
      }
    },
  };
  return new UnitOfWork({
    client,
    factories: {
      repositories: () => ({
        inbox: {
          tryRecord: (eventId, consumer) => {
            const key = `${eventId}|${consumer}`;
            if (world.inbox.has(key)) return Promise.resolve(false);
            world.inbox.add(key);
            return Promise.resolve(true);
          },
        },
        reservations: {
          reject: () => {
            if (world.failReject) return Promise.reject(new Error("db down"));
            if (world.status !== "RESERVED") return Promise.resolve(0);
            world.status = "REJECTED";
            return Promise.resolve(1);
          },
        },
        statusHistory: {
          append: () => {
            world.history += 1;
            return Promise.resolve({} as never);
          },
        },
        checkpoints: {
          getVersion: (id) => Promise.resolve(world.versions.get(id) ?? null),
          saveVersion: (id, v) => {
            world.versions.set(id, v);
            return Promise.resolve();
          },
        },
      }),
      audit: () => ({
        record: () => {
          world.audits += 1;
          return Promise.resolve();
        },
      }),
      outbox: () => ({ add: () => Promise.resolve() }),
    },
  });
}

function event(
  eventType: string,
  payload: Record<string, unknown>,
  eventId = EVT_ID,
): EventEnvelope {
  return {
    eventId,
    eventType,
    schemaVersion: 1,
    occurredAt: "2026-11-26T00:00:00.000Z",
    correlationId: "corr-from-header",
    causationId: null,
    producer: "donation-service",
    aggregateId: DON_ID,
    payload,
  };
}

const rejected = (eventId = EVT_ID) =>
  event(
    "ReservationRejectedByDonation",
    { reservationId: RES_ID, reason: "DONATION_UNAVAILABLE" },
    eventId,
  );

describe("createReservationEventHandler", () => {
  it("AC-011: ReservationRejectedByDonation moves RESERVED to REJECTED", async () => {
    const world = newWorld();
    await createReservationEventHandler(build(world))(rejected());
    assert.equal(world.status, "REJECTED");
    assert.equal(world.history, 1);
    assert.equal(world.audits, 1);
  });

  it("a replayed eventId has no second effect", async () => {
    const world = newWorld();
    const handle = createReservationEventHandler(build(world));
    await handle(rejected());
    await handle(rejected());
    assert.equal(world.history, 1);
    assert.equal(world.audits, 1);
  });

  it("routes a donation projection event to the checkpoint", async () => {
    const world = newWorld();
    await createReservationEventHandler(build(world))(
      event("DonationCancelled", { aggregateVersion: 4 }),
    );
    assert.equal(world.versions.get(DON_ID), 4);
    assert.equal(world.status, "RESERVED");
  });

  it("ignores an unhandled event type", async () => {
    const world = newWorld();
    await createReservationEventHandler(build(world))(
      event("IncidentOpened", {}),
    );
    assert.equal(world.inbox.size, 0);
  });

  it("throws on a malformed payload so the consumer can dead-letter it", async () => {
    const world = newWorld();
    await assert.rejects(
      createReservationEventHandler(build(world))(
        event("ReservationRejectedByDonation", { reservationId: "nope" }),
      ),
      /Invalid ReservationRejectedByDonation event/,
    );
  });
});

// Fake broker: drives the real AmqpConsumer without RabbitMQ.
interface Delivery {
  acked: number;
  nacked: Array<{ requeue: boolean }>;
}

async function deliver(
  world: World,
  body: unknown,
  headers: Record<string, unknown> | undefined,
  maxAttempts = 3,
): Promise<{ result: Delivery; logs: string[]; sleeps: number[] }> {
  const result: Delivery = { acked: 0, nacked: [] };
  const logs: string[] = [];
  const sleeps: number[] = [];
  let onMessage: ((msg: unknown) => void) | undefined;
  const channel = {
    prefetch: () => Promise.resolve(),
    consume: (_q: string, cb: (msg: unknown) => void) => {
      onMessage = cb;
      return Promise.resolve({ consumerTag: "t" });
    },
    cancel: () => Promise.resolve(),
    close: () => Promise.resolve(),
    ack: () => {
      result.acked += 1;
    },
    nack: (_m: unknown, _all: boolean, requeue: boolean) => {
      result.nacked.push({ requeue });
    },
  };
  const logger: Logger = {
    child: () => logger,
    debug: () => undefined,
    info: (msg, fields) => {
      logs.push(`${msg}|${getCorrelationId()}|${JSON.stringify(fields ?? {})}`);
    },
    warn: (msg) => {
      logs.push(`${msg}|${getCorrelationId()}`);
    },
    error: (msg) => {
      logs.push(`${msg}|${getCorrelationId()}`);
    },
  };
  const consumer = createReservationConsumer({
    // Only `createConfirmChannel` is used by the consumer.
    connection: {
      createConfirmChannel: () => Promise.resolve(channel),
    } as never,
    publisher: { publish: () => Promise.resolve() } as never,
    uow: build(world),
    logger,
    maxAttempts,
    sleep: (ms) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
  });
  await consumer.start();
  onMessage?.({
    content: Buffer.from(
      typeof body === "string" ? body : JSON.stringify(body),
    ),
    properties: { headers },
  });
  await consumer.stop();
  return { result, logs, sleeps };
}

describe("createReservationConsumer", () => {
  it("reads the correlationId header into the log context and acks", async () => {
    const world = newWorld();
    const { result, logs } = await deliver(world, rejected(), {
      correlationId: "corr-header-1",
    });
    assert.equal(result.acked, 1);
    assert.equal(world.status, "REJECTED");
    assert.ok(
      logs.some((l) =>
        l.startsWith("reservation rejection consumed|corr-header-1|"),
      ),
    );
  });

  it("retries a failing handler with backoff, then rejects without requeue", async () => {
    const world = newWorld();
    world.failReject = true;
    const { result, sleeps } = await deliver(world, rejected(), {
      correlationId: "c1",
    });
    assert.equal(result.acked, 0);
    assert.deepEqual(result.nacked, [{ requeue: false }]);
    assert.deepEqual(sleeps, [200, 400]);
    assert.equal(world.status, "RESERVED");
  });

  it("dead-letters a poison message (invalid JSON) without running the handler", async () => {
    const world = newWorld();
    const { result } = await deliver(world, "{not json", undefined);
    assert.deepEqual(result.nacked, [{ requeue: false }]);
    assert.equal(world.inbox.size, 0);
  });

  it("dead-letters a malformed payload after bounded retries", async () => {
    const world = newWorld();
    const { result, sleeps } = await deliver(
      world,
      event("ReservationRejectedByDonation", { reservationId: "bad" }),
      { correlationId: "c2" },
    );
    assert.deepEqual(result.nacked, [{ requeue: false }]);
    assert.equal(sleeps.length, 2);
  });
});
