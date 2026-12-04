// Consumer runtime of the `impact.events` queue (task 16.1 messaging part), mirroring
// the matching-service pattern: one RabbitMQ connection, background reconnect, the
// outbox relay for AuditEventRecorded over the same connection, and handler-owned
// transactional inbox deduplication. The broker is optional for the HTTP API.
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
  OutboxStore,
} from "@pantryloop/backend-common";
import type { ServiceConfig } from "../config/config.ts";
import type { PrismaClient } from "../modules/impact/infrastructure/prisma/generated/client.ts";
import { createImpactEventHandler } from "./impact-event-handler.ts";
import type { ConsumerRetryPolicy } from "./impact-event-handler.ts";
import { RelayRunner } from "./relay-runner.ts";

type ChannelModel = Awaited<ReturnType<typeof connectAmqp>>;

export const IMPACT_CONSUMER_NAME = "impact-service";

export interface ImpactMessagingOptions {
  readonly rabbitmqUrl: string;
  readonly client: PrismaClient;
  readonly logger: Logger;
  readonly queue: string;
  readonly retry?: ConsumerRetryPolicy;
  readonly outboxStore?: OutboxStore;
  readonly exchange?: string;
  readonly relayPollIntervalMs?: number;
  readonly reconnectDelayMs?: number;
  readonly connect?: (url: string) => Promise<ChannelModel>;
  readonly sleep?: (ms: number) => Promise<void>;
}

/** The handler claims (eventId, consumer) in impact.inbox transactionally. */
const transactionalInboxStore: InboxStore = {
  tryRecord: () => Promise.resolve(true),
  forget: () => Promise.resolve(),
};

const noDirectPublisher: MessagePublisher = {
  publish: () =>
    Promise.reject(
      new Error("impact-service publishes events through the outbox only"),
    ),
};

export function messagingOptionsFromConfig(
  config: ServiceConfig,
  deps: Pick<ImpactMessagingOptions, "client" | "logger" | "outboxStore">,
): ImpactMessagingOptions | undefined {
  if (config.RABBITMQ_URL === undefined) return undefined;
  return {
    rabbitmqUrl: config.RABBITMQ_URL,
    queue: config.IMPACT_EVENTS_QUEUE,
    exchange: config.IMPACT_EVENTS_EXCHANGE,
    client: deps.client,
    logger: deps.logger,
    ...(deps.outboxStore === undefined
      ? {}
      : { outboxStore: deps.outboxStore }),
  };
}

/** Relay poll loop shared with matching-service: see relay-runner.ts. */

export class ImpactMessagingRuntime {
  private readonly options: ImpactMessagingOptions;
  private stopping = false;
  private connection: ChannelModel | undefined;
  private consumer: AmqpConsumer | undefined;
  private publisher: AmqpPublisher | undefined;
  private runner: RelayRunner | undefined;
  private timer: NodeJS.Timeout | undefined;
  private attempt: Promise<void> | undefined;

  constructor(options: ImpactMessagingOptions) {
    this.options = options;
  }

  /** Starts connecting in the background. Never rejects. */
  start(): void {
    this.stopping = false;
    this.attempt = this.connectOnce();
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.timer !== undefined) clearTimeout(this.timer);
    await this.attempt;
    await this.teardown();
  }

  private async connectOnce(): Promise<void> {
    const { logger } = this.options;
    try {
      const connect = this.options.connect ?? connectAmqp;
      const connection = await connect(this.options.rabbitmqUrl);
      connection.on("error", () => {
        logger.warn("rabbitmq connection error", {});
      });
      connection.on("close", () => {
        if (this.stopping) return;
        logger.warn("rabbitmq connection closed", {});
        void this.teardown().then(() => {
          this.scheduleReconnect();
        });
      });
      this.connection = connection;
      if (this.options.outboxStore !== undefined) {
        const publisher = await AmqpPublisher.create(
          connection,
          this.options.exchange,
        );
        this.publisher = publisher;
        this.runner = new RelayRunner({
          relay: new OutboxRelay({
            store: this.options.outboxStore,
            publisher: publisher as MessagePublisher,
          }),
          logger,
          ...(this.options.relayPollIntervalMs !== undefined && {
            pollIntervalMs: this.options.relayPollIntervalMs,
          }),
        });
        this.runner.start();
      }
      this.consumer = new AmqpConsumer({
        connection,
        consumer: IMPACT_CONSUMER_NAME,
        queue: this.options.queue,
        inboxStore: transactionalInboxStore,
        publisher: noDirectPublisher,
        logger,
        handler: createImpactEventHandler({
          client: this.options.client,
          consumer: IMPACT_CONSUMER_NAME,
          logger,
          ...(this.options.retry === undefined
            ? {}
            : { retry: this.options.retry }),
          ...(this.options.sleep === undefined
            ? {}
            : { sleep: this.options.sleep }),
        }),
        // Retries live in the handler (see impact-event-handler.ts).
        maxAttempts: 1,
      });
      await this.consumer.start();
      logger.info("messaging started", { queue: this.options.queue });
    } catch (error) {
      logger.warn("messaging start failed, will retry", {
        error: error instanceof Error ? error.name : "unknown",
      });
      await this.teardown();
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.stopping) return;
    this.timer = setTimeout(() => {
      this.attempt = this.connectOnce();
    }, this.options.reconnectDelayMs ?? 5000);
    this.timer.unref();
  }

  private async teardown(): Promise<void> {
    const { runner, consumer, publisher, connection } = this;
    this.runner = undefined;
    this.consumer = undefined;
    this.publisher = undefined;
    this.connection = undefined;
    await runner?.stop().catch(() => undefined);
    await consumer?.stop().catch(() => undefined);
    await publisher?.close().catch(() => undefined);
    await connection?.close().catch(() => undefined);
  }
}
