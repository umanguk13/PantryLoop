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
import type { MatchingUnitOfWork } from "../modules/matching/infrastructure/prisma/repositories.ts";
import type { ConsumerRetryPolicy } from "./consumer-retry.ts";
import { createMatchingEventHandler } from "./matching-event-handler.ts";
import { RelayRunner } from "./relay-runner.ts";

/** The broker connection type of the PL-000 messaging mechanism. */
type ChannelModel = Awaited<ReturnType<typeof connectAmqp>>;

/** Inbox consumer key of this service. The handlers claim `(eventId, consumer)` on their own transaction. */
export const MATCHING_CONSUMER_NAME = "matching-service";

export interface MatchingMessagingOptions {
  readonly rabbitmqUrl: string;
  readonly uow: MatchingUnitOfWork;
  readonly logger: Logger;
  /** `MATCHING_EVENTS_QUEUE`. Declared by `infrastructure/rabbitmq/definitions.json`. */
  readonly queue: string;
  /** Technical retry settings. Defaults to `DEFAULT_CONSUMER_RETRY_POLICY`. */
  readonly retry?: ConsumerRetryPolicy;
  /**
   * Outbox rows to publish (`AuditEventRecorded`, EVT-004). Absent: the runtime only consumes, as before.
   * The relay shares this runtime's broker connection and stops with it.
   */
  readonly outboxStore?: OutboxStore;
  /** `MATCHING_EVENTS_EXCHANGE`. The relay publishes here. Defaults to the shared events exchange. */
  readonly exchange?: string;
  readonly relayPollIntervalMs?: number;
  readonly reconnectDelayMs?: number;
  /** Replaces the broker connection in tests. */
  readonly connect?: (url: string) => Promise<ChannelModel>;
  /** Replaces the retry sleep in tests. */
  readonly sleep?: (ms: number) => Promise<void>;
}

/**
 * Inbox store for `AmqpConsumer` when the handlers own the inbox write. It records nothing: the handler claims
 * `(eventId, consumer)` in `matching.inbox` in the same transaction as the projection write, and a store that
 * recorded first would make that claim look like a duplicate.
 */
const transactionalInboxStore: InboxStore = {
  tryRecord: () => Promise.resolve(true),
  forget: () => Promise.resolve(),
};

/** Matching emits only `AuditEventRecorded`, and only through the outbox (EVT-004). `emit` is never used. */
const noDirectPublisher: MessagePublisher = {
  publish: () =>
    Promise.reject(
      new Error("matching-service publishes events through the outbox only"),
    ),
};

/**
 * Options for the consumer runtime from the validated service config (`MATCHING_EVENTS_QUEUE`,
 * `RABBITMQ_URL`). Returns undefined when `RABBITMQ_URL` is not set, so the HTTP API can start without a broker.
 */
export function messagingOptionsFromConfig(
  config: ServiceConfig,
  deps: Pick<MatchingMessagingOptions, "uow" | "logger" | "outboxStore">,
): MatchingMessagingOptions | undefined {
  if (config.RABBITMQ_URL === undefined) return undefined;
  return {
    rabbitmqUrl: config.RABBITMQ_URL,
    queue: config.MATCHING_EVENTS_QUEUE,
    exchange: config.MATCHING_EVENTS_EXCHANGE,
    uow: deps.uow,
    logger: deps.logger,
    ...(deps.outboxStore === undefined
      ? {}
      : { outboxStore: deps.outboxStore }),
  };
}

/**
 * Consumer of the `matching.events` queue over one RabbitMQ connection (tasks 7.1 to 7.3). The broker is not
 * required for the HTTP API: when it is unreachable the runtime keeps retrying in the background.
 * `stop()` drains the consumer and closes the connection.
 *
 * The `AmqpConsumer` runs with one attempt per delivery. The handlers do their own bounded retry
 * (`withBoundedRetry`) and skip it for schema-invalid events, so a failure that reaches the consumer is final:
 * it is rejected without requeue and the dead-letter exchange routes it to `matching.events.dlq`.
 *
 * With `outboxStore` set, the runtime also relays the outbox (`AuditEventRecorded`) over the same connection.
 * `src/composition.ts` builds it, `src/server.ts` calls `start()` and `stop()` on shutdown.
 */
export class MatchingMessagingRuntime {
  private readonly options: MatchingMessagingOptions;
  private stopping = false;
  private connection: ChannelModel | undefined;
  private consumer: AmqpConsumer | undefined;
  private publisher: AmqpPublisher | undefined;
  private runner: RelayRunner | undefined;
  private timer: NodeJS.Timeout | undefined;
  private attempt: Promise<void> | undefined;

  constructor(options: MatchingMessagingOptions) {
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
      // A broker error must never crash the process. The close handler reconnects.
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
        consumer: MATCHING_CONSUMER_NAME,
        queue: this.options.queue,
        inboxStore: transactionalInboxStore,
        publisher: noDirectPublisher,
        logger,
        handler: createMatchingEventHandler({
          uow: this.options.uow,
          logger,
          retry: {
            ...(this.options.retry === undefined
              ? {}
              : { policy: this.options.retry }),
            ...(this.options.sleep === undefined
              ? {}
              : { sleep: this.options.sleep }),
          },
        }),
        // Retries live in the handlers (see the class comment).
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
