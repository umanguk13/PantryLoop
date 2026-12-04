import {
  AmqpConsumer,
  AmqpPublisher,
  OutboxRelay,
  connectAmqp,
} from "@pantryloop/backend-common";
import type {
  InboxStore,
  Logger,
  MessagePublisher,
} from "@pantryloop/backend-common";
import { validateEventPayload } from "@pantryloop/contracts";
import type { EventEnvelope } from "@pantryloop/contracts";
import type { ServiceConfig } from "../config/config.ts";
import type { PrismaClient } from "../modules/fulfillment/infrastructure/prisma/generated/client.ts";
import { PrismaOutboxStore } from "../modules/fulfillment/infrastructure/outbox/prisma-outbox-store.ts";

export const CONSUMED_EVENT_TYPES = [
  "ReservationAccepted",
  "PickupDetailsAuthorized",
  "ReservationCancelled",
  "ReservationExpired",
  "OrganizationSuspended",
  "MembershipChanged",
  "DonationPaused",
  "DonationCancelled",
] as const;

// The injected handler owns inbox insertion in the same transaction as its effects.
const transactionalInbox: InboxStore = {
  tryRecord: () => Promise.resolve(true),
  forget: () => Promise.resolve(),
};

export function createConsumedEventHandler(
  consume: (event: EventEnvelope) => Promise<void>,
): (event: EventEnvelope) => Promise<void> {
  return async (event) => {
    if (
      !(CONSUMED_EVENT_TYPES as readonly string[]).includes(event.eventType) ||
      event.schemaVersion !== 1 ||
      !validateEventPayload(event.eventType, event.schemaVersion, event.payload)
        .valid
    ) {
      throw new Error("Invalid or unsupported fulfillment input event");
    }
    await consume(event);
  };
}

type Connection = Awaited<ReturnType<typeof connectAmqp>>;

export function createFulfillmentConsumer(options: {
  readonly connection: Connection;
  readonly publisher: MessagePublisher;
  readonly logger: Logger;
  readonly consume: (event: EventEnvelope) => Promise<void>;
  readonly maxAttempts?: number;
  readonly backoffMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
}): AmqpConsumer {
  return new AmqpConsumer({
    connection: options.connection,
    publisher: options.publisher,
    consumer: "fulfillment-service",
    queue: "fulfillment.events",
    inboxStore: transactionalInbox,
    logger: options.logger,
    handler: createConsumedEventHandler(options.consume),
    ...(options.maxAttempts === undefined
      ? {}
      : { maxAttempts: options.maxAttempts }),
    ...(options.backoffMs === undefined
      ? {}
      : { backoffMs: options.backoffMs }),
    ...(options.sleep === undefined ? {} : { sleep: options.sleep }),
  });
}
interface MessagingOptions {
  readonly config: ServiceConfig;
  readonly logger: Logger;
  readonly prisma: PrismaClient;
  readonly consume: (event: EventEnvelope) => Promise<void>;
}

export function createMessagingRuntime(options: MessagingOptions): {
  start(): Promise<void>;
  stop(): Promise<void>;
} {
  let stopping = true;
  let connection: Connection | undefined;
  let publisher: AmqpPublisher | undefined;
  let consumer: AmqpConsumer | undefined;
  let relayTask: Promise<void> | undefined;
  let reconnectTimer: NodeJS.Timeout | undefined;
  let attempt: Promise<void> | undefined;
  let teardownTask: Promise<void> | undefined;
  const wait = (ms: number) =>
    new Promise<void>((resolve) => setTimeout(resolve, ms));

  function teardown(): Promise<void> {
    if (teardownTask) return teardownTask;
    const oldConsumer = consumer,
      oldPublisher = publisher,
      oldConnection = connection,
      oldRelay = relayTask;
    consumer = undefined;
    publisher = undefined;
    connection = undefined;
    relayTask = undefined;
    teardownTask = (async () => {
      await oldConsumer?.stop().catch(() => undefined);
      await oldRelay;
      await oldPublisher?.close().catch(() => undefined);
      await oldConnection?.close().catch(() => undefined);
    })().finally(() => {
      teardownTask = undefined;
    });
    return teardownTask;
  }
  function schedule(): void {
    if (stopping || reconnectTimer) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined;
      attempt = connect();
    }, 5000);
    reconnectTimer.unref();
  }
  async function connect(): Promise<void> {
    if (stopping || !options.config.RABBITMQ_URL) return;
    try {
      const current = await connectAmqp(options.config.RABBITMQ_URL);
      connection = current;
      current.on("error", () =>
        options.logger.warn("rabbitmq connection error", {}),
      );
      current.on("close", () => {
        if (stopping || connection !== current) return;
        void teardown().then(schedule);
      });
      if (stopping) {
        await teardown();
        return;
      }
      publisher = await AmqpPublisher.create(current);
      consumer = createFulfillmentConsumer({
        connection: current,
        publisher,
        logger: options.logger,
        consume: options.consume,
      });
      await consumer.start();
      if (stopping) {
        await teardown();
        return;
      }
      const relay = new OutboxRelay({
        store: new PrismaOutboxStore(options.prisma),
        publisher,
      });
      relayTask = (async () => {
        while (!stopping && connection === current) {
          try {
            const result = await relay.relayOnce();
            if (result.failed || result.published === 0) await wait(1000);
          } catch (error) {
            options.logger.warn("outbox relay poll failed", {
              error: error instanceof Error ? error.name : "unknown",
            });
            await wait(1000);
          }
        }
      })();
      options.logger.info("messaging started", { queue: "fulfillment.events" });
    } catch (error) {
      options.logger.warn("messaging start failed, will retry", {
        error: error instanceof Error ? error.name : "unknown",
      });
      await teardown();
      schedule();
    }
  }
  return {
    async start() {
      if (!stopping) return;
      stopping = false;
      attempt = connect();
      await attempt;
    },
    async stop() {
      stopping = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = undefined;
      await attempt;
      await teardown();
    },
  };
}
