import {
  AmqpConsumer,
  AmqpPublisher,
  OutboxRelay,
  connectAmqp,
} from "@pantryloop/backend-common";
import type { Logger, OutboxStore } from "@pantryloop/backend-common";
import type { ServiceConfig } from "../config/config.ts";
import type { ReservationRepositories } from "../modules/reservation/infrastructure/prisma/repositories.ts";
import type { ReservationTx } from "../modules/reservation/infrastructure/prisma/client.ts";
import type { UnitOfWork } from "../modules/reservation/infrastructure/prisma/unit-of-work.ts";
import { createReservationConsumer } from "./consumers/reservation-rejected.consumer.ts";

type ChannelModel = Awaited<ReturnType<typeof connectAmqp>>;

export interface ReservationMessagingRuntime {
  start(): void;
  stop(): Promise<void>;
}

interface MessagingOptions {
  readonly rabbitmqUrl: string;
  readonly uow: UnitOfWork<ReservationRepositories, ReservationTx>;
  readonly outboxStore: OutboxStore;
  readonly logger: Logger;
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Starts the rejection/projection consumer and the transactional outbox relay when RabbitMQ is configured. */
export class ReservationAmqpRuntime implements ReservationMessagingRuntime {
  private readonly options: MessagingOptions;
  private stopping = false;
  private connection: ChannelModel | undefined;
  private consumer: AmqpConsumer | undefined;
  private publisher: AmqpPublisher | undefined;
  private relayTask: Promise<void> | undefined;
  private reconnectTimer: NodeJS.Timeout | undefined;
  private connectionAttempt: Promise<void> | undefined;

  constructor(options: MessagingOptions) {
    this.options = options;
  }

  start(): void {
    this.stopping = false;
    this.connectionAttempt = this.connectOnce();
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.reconnectTimer !== undefined) clearTimeout(this.reconnectTimer);
    await this.connectionAttempt;
    await this.teardown();
  }

  private async connectOnce(): Promise<void> {
    const { logger } = this.options;
    try {
      const connection = await connectAmqp(this.options.rabbitmqUrl);
      connection.on("error", () =>
        logger.warn("rabbitmq connection error", {}),
      );
      connection.on("close", () => {
        if (this.stopping) return;
        logger.warn("rabbitmq connection closed", {});
        void this.teardown().then(() => this.scheduleReconnect());
      });
      this.connection = connection;
      const publisher = await AmqpPublisher.create(connection);
      this.publisher = publisher;
      this.consumer = createReservationConsumer({
        connection,
        publisher,
        uow: this.options.uow,
        logger,
      });
      await this.consumer.start();
      this.relayTask = this.runRelay(
        new OutboxRelay({
          store: this.options.outboxStore,
          publisher,
        }),
      );
      logger.info("messaging started", { queue: "reservation.events" });
    } catch (error) {
      logger.warn("messaging start failed, will retry", {
        error: error instanceof Error ? error.name : "unknown",
      });
      await this.teardown();
      this.scheduleReconnect();
    }
  }

  private async runRelay(relay: OutboxRelay): Promise<void> {
    while (!this.stopping && this.connection !== undefined) {
      try {
        const result = await relay.relayOnce();
        if (result.failed || result.published === 0) await wait(1000);
      } catch (error) {
        this.options.logger.warn("outbox relay poll failed", {
          error: error instanceof Error ? error.name : "unknown",
        });
        await wait(1000);
      }
    }
  }

  private scheduleReconnect(): void {
    if (this.stopping) return;
    this.reconnectTimer = setTimeout(() => {
      this.connectionAttempt = this.connectOnce();
    }, 5000);
    this.reconnectTimer.unref();
  }

  private async teardown(): Promise<void> {
    const { relayTask, consumer, publisher, connection } = this;
    this.relayTask = undefined;
    this.consumer = undefined;
    this.publisher = undefined;
    this.connection = undefined;
    await consumer?.stop().catch(() => undefined);
    await publisher?.close().catch(() => undefined);
    await connection?.close().catch(() => undefined);
    await relayTask;
  }
}

export function messagingFromConfig(
  config: ServiceConfig,
  deps: Omit<MessagingOptions, "rabbitmqUrl">,
): ReservationMessagingRuntime | undefined {
  if (config.RABBITMQ_URL === undefined) return undefined;
  return new ReservationAmqpRuntime({
    ...deps,
    rabbitmqUrl: config.RABBITMQ_URL,
  });
}
