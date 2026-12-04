/**
 * Gateway audit publisher (PL-002 task 25.1; R59, R28, A44).
 *
 * `BrokerAuditPublisher` implements the `AuditPublisher` port from audit-emitter.ts. It wraps an
 * `AuditEventDraft` in the shared event envelope and publishes it through the common
 * `MessagePublisher` port (the RabbitMQ adapter is `AmqpPublisher` in @pantryloop/backend-common).
 *
 * - Best effort. `publish()` returns synchronously and never throws. Delivery runs in the
 *   background with a bounded queue, a bounded number of attempts, a per-attempt timeout and
 *   exponential backoff. It can never delay or change the client response.
 * - `correlationId` is set in the envelope and as the `correlationId` AMQP message header.
 * - The payload is redacted before it is wrapped. On failure only the error name, event id and
 *   attempt count are logged, never the event or payload.
 * - No broker, no connection, or an unreachable broker means events are dropped after the retry
 *   budget. The gateway owns no storage (OD-8), so there is nothing to replay from.
 *
 * PENDING (PL-011 CR-CON-1): `libs/contracts/events/AuditEventRecorded.v1.schema.json` does not
 * exist, so the payload is checked only by the local `AuditPayload` type and the generic envelope
 * schema. `AUDIT_PAYLOAD_SCHEMA_CHECK` records that status.
 *
 * Producer: the envelope schema `producer` enum has no `api-gateway`. The envelope is built with
 * `api-gateway` as the producer (the truthful value). Because the enum is unchanged, the local
 * envelope check validates the envelope with a stand-in producer and verifies the real producer
 * separately. A broker adapter that validates the full envelope (`AmqpPublisher` does) rejects
 * these events until CR-CON-1 adds `api-gateway` to the enum. Rejections are dropped after
 * retries, without effect on the client.
 */
import { randomUUID } from "node:crypto";
import {
  AmqpPublisher,
  amqpCorrelationHeaders,
  connectAmqp,
  redact,
} from "@pantryloop/backend-common";
import type { Logger, MessagePublisher } from "@pantryloop/backend-common";
import { validateEventEnvelope } from "@pantryloop/contracts";
import type { EventEnvelope } from "@pantryloop/contracts";
import { LogAuditPublisher } from "./audit-emitter.ts";
import type { AuditEventDraft, AuditPublisher } from "./audit-emitter.ts";

export const AUDIT_PRODUCER = "api-gateway";
/** Status of the payload schema check. Flip when AuditEventRecorded.v1.schema.json lands. */
export const AUDIT_PAYLOAD_SCHEMA_CHECK = "pending-PL-011-CR-CON-1";
/** A producer value the current envelope enum accepts. Used only for the local envelope check. */
const ENVELOPE_CHECK_PRODUCER = "organization-service";

export interface BrokerAuditPublisherOptions {
  /** Returns a ready broker publisher. Called again after a failed attempt. */
  readonly connect: () => Promise<MessagePublisher>;
  readonly logger?: Logger;
  /** Total delivery attempts per event. Default 3. */
  readonly maxAttempts?: number;
  /** Delay before retry n is baseDelayMs * 2^(n-1). Default 500. */
  readonly baseDelayMs?: number;
  /** Per-attempt timeout (connect plus publish). Default 3000. */
  readonly attemptTimeoutMs?: number;
  /** Events waiting or in flight. Further events are dropped. Default 100. */
  readonly maxPending?: number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly newEventId?: () => string;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms).unref();
  });

/** Builds and checks the envelope. Returns undefined when the draft is not publishable. */
export function buildAuditEnvelope(
  draft: AuditEventDraft,
  eventId: string,
): EventEnvelope | undefined {
  const envelope: EventEnvelope = {
    eventId,
    eventType: draft.eventType,
    schemaVersion: draft.schemaVersion,
    occurredAt: draft.payload.occurredAt,
    correlationId: draft.correlationId,
    causationId: null,
    producer: AUDIT_PRODUCER,
    aggregateId: draft.aggregateId,
    // Single redaction gate for the payload leaving the process.
    payload: redact(draft.payload) as unknown as Record<string, unknown>,
  };
  const check = validateEventEnvelope({
    ...envelope,
    producer: ENVELOPE_CHECK_PRODUCER,
  });
  return check.valid ? envelope : undefined;
}

export class BrokerAuditPublisher implements AuditPublisher {
  private readonly options: BrokerAuditPublisherOptions;
  private broker: Promise<MessagePublisher> | undefined;
  private readonly inFlight = new Set<Promise<void>>();
  private closed = false;

  constructor(options: BrokerAuditPublisherOptions) {
    this.options = options;
  }

  /** Fire and forget. Never throws and never returns a promise the caller must await. */
  publish(draft: AuditEventDraft): void {
    try {
      if (this.closed) return;
      if (this.inFlight.size >= (this.options.maxPending ?? 100)) {
        this.warn("audit.publish_dropped", { reason: "queue_full" });
        return;
      }
      const eventId = (this.options.newEventId ?? randomUUID)();
      const envelope = buildAuditEnvelope(draft, eventId);
      if (envelope === undefined) {
        this.warn("audit.publish_dropped", {
          reason: "invalid_envelope",
          eventId,
        });
        return;
      }
      const work: Promise<void> = this.deliver(envelope).finally(() => {
        this.inFlight.delete(work);
      });
      this.inFlight.add(work);
    } catch (error) {
      this.warn("audit.publish_failed", { error: errorName(error) });
    }
  }

  /** Waits for in-flight deliveries (bounded by the retry budget). For shutdown and tests. */
  async close(): Promise<void> {
    this.closed = true;
    await Promise.allSettled([...this.inFlight]);
  }

  private async deliver(envelope: EventEnvelope): Promise<void> {
    const maxAttempts = Math.max(1, this.options.maxAttempts ?? 3);
    const base = this.options.baseDelayMs ?? 500;
    const sleep = this.options.sleep ?? defaultSleep;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        await this.attempt(envelope);
        return;
      } catch (error) {
        this.broker = undefined; // reconnect on the next attempt
        const final = attempt === maxAttempts;
        // Never log the envelope or payload.
        this.warn(final ? "audit.publish_dropped" : "audit.publish_retry", {
          eventId: envelope.eventId,
          attempt,
          error: errorName(error),
        });
        if (final) return;
        await sleep(base * 2 ** (attempt - 1));
      }
    }
  }

  private async attempt(envelope: EventEnvelope): Promise<void> {
    const timeoutMs = this.options.attemptTimeoutMs ?? 3000;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error("AuditPublishTimeout"));
      }, timeoutMs);
      timer.unref();
    });
    try {
      await Promise.race([
        (async () => {
          this.broker ??= this.options.connect();
          const broker = await this.broker;
          await broker.publish(
            envelope,
            amqpCorrelationHeaders(envelope.correlationId),
          );
        })(),
        timeout,
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private warn(message: string, fields: Record<string, unknown>): void {
    try {
      this.options.logger?.warn(message, fields);
    } catch {
      // logging must never affect the caller
    }
  }
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "unknown";
}

/**
 * RabbitMQ-backed publisher. Connects lazily on the first event, so a broker that is down at
 * startup or later does not block or crash the gateway.
 */
export function createRabbitAuditPublisher(
  rabbitmqUrl: string,
  logger: Logger,
): BrokerAuditPublisher {
  let previous: Awaited<ReturnType<typeof connectAmqp>> | undefined;
  return new BrokerAuditPublisher({
    logger,
    connect: async () => {
      // A reconnect follows a failure, so drop the old connection first.
      await previous?.close().catch(() => undefined);
      previous = undefined;
      const connection = await connectAmqp(rabbitmqUrl);
      // Without a listener an AMQP connection error would crash the process.
      connection.on("error", () => undefined);
      previous = connection;
      return AmqpPublisher.create(connection);
    },
  });
}

/** RabbitMQ when `RABBITMQ_URL` is set, otherwise the log fallback. */
export function createAuditPublisher(
  rabbitmqUrl: string | undefined,
  logger: Logger,
): AuditPublisher {
  return rabbitmqUrl
    ? createRabbitAuditPublisher(rabbitmqUrl, logger)
    : new LogAuditPublisher(logger);
}
