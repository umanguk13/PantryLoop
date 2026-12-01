import type { EventEnvelope } from "@pantryloop/contracts";
import amqplib from "amqplib";
import type { ConfirmChannel, ChannelModel, ConsumeMessage } from "amqplib";
import {
  amqpCorrelationHeaders,
  extractAmqpCorrelationId,
  runWithCorrelationId,
} from "./correlation.ts";
import { Inbox } from "./inbox.ts";
import type { Logger } from "./logger.ts";
import { assertValidEvent } from "./messaging.ts";
import type { InboxStore, MessagePublisher } from "./messaging.ts";

/** Topic exchange for all domain events. Routing key is the eventType. */
export const EVENTS_EXCHANGE = "pantryloop.events";
/** Direct dead-letter exchange. Routing key is the source queue name. */
export const DEAD_LETTER_EXCHANGE = "pantryloop.events.dlx";

export async function connectAmqp(url: string): Promise<ChannelModel> {
  return amqplib.connect(url);
}

/**
 * Publishes events to the topic exchange with publisher confirms. Sets the
 * `correlationId` header, a persistent delivery mode and messageId=eventId.
 * The exchange must already exist (created from definitions.json).
 */
export class AmqpPublisher implements MessagePublisher {
  private readonly channel: ConfirmChannel;
  private readonly exchange: string;
  private constructor(channel: ConfirmChannel, exchange: string) {
    this.channel = channel;
    this.exchange = exchange;
  }

  /** `exchange` defaults to the shared events exchange. Tests pass an isolated one. */
  static async create(
    connection: ChannelModel,
    exchange: string = EVENTS_EXCHANGE,
  ): Promise<AmqpPublisher> {
    return new AmqpPublisher(await connection.createConfirmChannel(), exchange);
  }

  async publish(
    event: EventEnvelope,
    headers: Readonly<Record<string, string>>,
  ): Promise<void> {
    assertValidEvent(event);
    await new Promise<void>((resolve, reject) => {
      this.channel.publish(
        this.exchange,
        event.eventType,
        Buffer.from(JSON.stringify(event), "utf8"),
        {
          persistent: true,
          contentType: "application/json",
          messageId: event.eventId,
          type: event.eventType,
          headers: { ...headers },
        },
        (err) => (err ? reject(err) : resolve()),
      );
    });
  }

  async close(): Promise<void> {
    await this.channel.close();
  }
}

/** A new event as a handler describes it. The adapter fills the rest. */
export type DraftEvent = Pick<
  EventEnvelope,
  "eventType" | "aggregateId" | "payload"
> &
  Partial<Pick<EventEnvelope, "schemaVersion">>;

export interface HandlerContext {
  /** Id read from the message header (or generated when it was missing). */
  readonly correlationId: string;
  /** 1-based delivery attempt within this consumer's retry loop. */
  readonly attempt: number;
  /** Publishes a follow-up event with the same correlation ID and causationId = incoming eventId. */
  emit(draft: DraftEvent): Promise<EventEnvelope>;
}

export interface AmqpConsumerOptions {
  readonly connection: ChannelModel;
  /** Service name. Also the inbox consumer key and the producer of emitted events. */
  readonly consumer: string;
  readonly queue: string;
  readonly inboxStore: InboxStore;
  readonly publisher: MessagePublisher;
  readonly logger: Logger;
  readonly handler: (
    event: EventEnvelope,
    ctx: HandlerContext,
  ) => Promise<void>;
  /** Total handler attempts before dead-lettering. Default 3. */
  readonly maxAttempts?: number;
  /** Base delay in ms. Delay before attempt n+1 is base * 2^(n-1). Default 200. */
  readonly backoffMs?: number;
  readonly prefetch?: number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly newEventId?: () => string;
  readonly now?: () => Date;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Queue consumer. For each message it reads the `correlationId` header into
 * the logger context, validates the envelope, dedupes through the inbox, runs
 * the handler with bounded retries and exponential backoff, and acks.
 * Invalid messages and exhausted retries are rejected without requeue, so the
 * queue's dead-letter exchange routes them to the dead-letter queue.
 *
 * Retries run in-process on the delivery (the message stays unacked), so the
 * broker redelivers it if this process dies mid-retry.
 */
export class AmqpConsumer {
  private channel: ConfirmChannel | undefined;
  private consumerTag: string | undefined;
  private readonly inbox: Inbox;
  private readonly inFlight = new Set<Promise<void>>();

  private readonly options: AmqpConsumerOptions;

  constructor(options: AmqpConsumerOptions) {
    this.options = options;
    this.inbox = new Inbox({
      store: options.inboxStore,
      consumer: options.consumer,
      ...(options.now ? { now: options.now } : {}),
    });
  }

  async start(): Promise<void> {
    const channel = await this.options.connection.createConfirmChannel();
    this.channel = channel;
    await channel.prefetch(this.options.prefetch ?? 10);
    const ok = await channel.consume(
      this.options.queue,
      (msg) => {
        if (msg === null) return;
        const work = this.handleMessage(channel, msg).finally(() =>
          this.inFlight.delete(work),
        );
        this.inFlight.add(work);
      },
      { noAck: false },
    );
    this.consumerTag = ok.consumerTag;
  }

  /** Stops taking messages, lets in-flight ones finish, closes the channel. */
  async stop(): Promise<void> {
    if (!this.channel) return;
    if (this.consumerTag) await this.channel.cancel(this.consumerTag);
    await Promise.allSettled([...this.inFlight]);
    await this.channel.close();
    this.channel = undefined;
  }

  private async handleMessage(
    channel: ConfirmChannel,
    msg: ConsumeMessage,
  ): Promise<void> {
    const { correlationId, generated } = extractAmqpCorrelationId(
      msg.properties.headers as Record<string, unknown> | undefined,
    );
    const { logger, queue } = this.options;
    await runWithCorrelationId(correlationId, async () => {
      if (generated) {
        logger.warn("amqp message had no valid correlationId header", {
          queue,
        });
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(msg.content.toString("utf8"));
        assertValidEvent(parsed);
      } catch {
        logger.error("invalid message dead-lettered", { queue });
        channel.nack(msg, false, false);
        return;
      }
      const event = parsed;
      logger.info("event received", {
        queue,
        eventId: event.eventId,
        eventType: event.eventType,
      });
      const maxAttempts = Math.max(1, this.options.maxAttempts ?? 3);
      const base = this.options.backoffMs ?? 200;
      const sleep = this.options.sleep ?? defaultSleep;
      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        try {
          const result = await this.inbox.process(event, (e) =>
            // Inbox sets the context to the envelope id. Re-assert the header id.
            runWithCorrelationId(correlationId, () =>
              this.options.handler(e, this.context(e, correlationId, attempt)),
            ),
          );
          logger.info(
            result === "duplicate"
              ? "duplicate event skipped"
              : "event processed",
            { queue, eventId: event.eventId },
          );
          channel.ack(msg);
          return;
        } catch (error) {
          const final = attempt === maxAttempts;
          logger.warn(
            final
              ? "retries exhausted, dead-lettering"
              : "handler failed, retrying",
            {
              queue,
              eventId: event.eventId,
              attempt,
              // Message only. Never log the payload.
              error: error instanceof Error ? error.name : "unknown",
            },
          );
          if (final) {
            channel.nack(msg, false, false);
            return;
          }
          await sleep(base * 2 ** (attempt - 1));
        }
      }
    });
  }

  private context(
    incoming: EventEnvelope,
    correlationId: string,
    attempt: number,
  ): HandlerContext {
    const { options } = this;
    return {
      correlationId,
      attempt,
      emit: async (draft) => {
        const event: EventEnvelope = {
          eventId: (options.newEventId ?? (() => crypto.randomUUID()))(),
          eventType: draft.eventType,
          schemaVersion: draft.schemaVersion ?? 1,
          occurredAt: (options.now ?? (() => new Date()))().toISOString(),
          correlationId,
          causationId: incoming.eventId,
          producer: options.consumer,
          aggregateId: draft.aggregateId,
          payload: draft.payload,
        };
        assertValidEvent(event);
        await options.publisher.publish(
          event,
          amqpCorrelationHeaders(correlationId),
        );
        return event;
      },
    };
  }
}
