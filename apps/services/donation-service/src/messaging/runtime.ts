import {
  AmqpConsumer,
  AmqpPublisher,
  OutboxRelay,
  connectAmqp,
} from "@pantryloop/backend-common";
import type {
  Logger,
  MessagePublisher,
  OutboxStore,
} from "@pantryloop/backend-common";
import type { ConsumerDeps } from "../modules/donation/application/consumer-common.ts";
import {
  createDonationEventHandler,
  transactionalInboxStore,
} from "./consumers.ts";
import { RelayRunner } from "./relay-runner.ts";

/** The broker connection type of the PL-000 messaging mechanism. */
type ChannelModel = Awaited<ReturnType<typeof connectAmqp>>;

/** Queue of this service in `infrastructure/rabbitmq/definitions.json`. */
export const DONATION_EVENTS_QUEUE = "donation.events";
export const DONATION_CONSUMER_NAME = "donation-service";

export interface MessagingRuntimeOptions {
  readonly rabbitmqUrl: string;
  readonly outboxStore: OutboxStore;
  readonly consumerDeps: ConsumerDeps;
  readonly logger: Logger;
  readonly reconnectDelayMs?: number;
  readonly relayPollIntervalMs?: number;
  /** Consumed queue. Defaults to `donation.events`. Tests use an isolated queue. */
  readonly queue?: string;
  /** Exchange events are published to. Defaults to the shared events exchange. Tests use an isolated one. */
  readonly exchange?: string;
  /** Replaces the broker connection in tests. */
  readonly connect?: (url: string) => Promise<ChannelModel>;
}

/**
 * Outbox relay and inbox consumer over one RabbitMQ connection. The broker is not required for the HTTP API:
 * when it is unreachable the runtime keeps retrying in the background and the outbox keeps its rows, so no
 * event is lost (EVT-001, EVT-002). `stop()` ends the relay, drains the consumer and closes the connection.
 */
export class MessagingRuntime {
  private readonly options: MessagingRuntimeOptions;
  private stopping = false;
  private connection: ChannelModel | undefined;
  private publisher: AmqpPublisher | undefined;
  private consumer: AmqpConsumer | undefined;
  private runner: RelayRunner | undefined;
  private timer: NodeJS.Timeout | undefined;
  private attempt: Promise<void> | undefined;

  constructor(options: MessagingRuntimeOptions) {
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
      this.consumer = new AmqpConsumer({
        connection,
        consumer: DONATION_CONSUMER_NAME,
        queue: this.options.queue ?? DONATION_EVENTS_QUEUE,
        // The handlers write the inbox row on their own transaction (see consumers.ts).
        inboxStore: transactionalInboxStore,
        publisher,
        logger,
        handler: createDonationEventHandler(this.options.consumerDeps),
      });
      await this.consumer.start();
      logger.info("messaging started", { queue: DONATION_EVENTS_QUEUE });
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
