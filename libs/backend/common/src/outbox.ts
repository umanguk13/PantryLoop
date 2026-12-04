import { amqpCorrelationHeaders } from "./correlation.ts";
import { assertValidEvent } from "./messaging.ts";
import type {
  MessagePublisher,
  Outbox,
  OutboxStore,
  Transaction,
} from "./messaging.ts";
import type { EventEnvelope } from "@pantryloop/contracts";

/** Headers stored with the row and sent to the broker. */
export function outboxHeaders(event: EventEnvelope): Record<string, string> {
  return amqpCorrelationHeaders(event.correlationId);
}

/** Validates the event and adds it to the outbox inside the given transaction. */
export async function addToOutbox(
  outbox: Outbox,
  tx: Transaction,
  event: unknown,
): Promise<void> {
  assertValidEvent(event);
  await outbox.add(tx, event);
}

export interface RelayOptions {
  store: OutboxStore;
  publisher: MessagePublisher;
  batchSize?: number;
  now?: () => Date;
}

export interface RelayResult {
  published: number;
  failed: boolean;
}

/**
 * Publishes unsent rows in order and marks each sent after the broker accepts
 * it. Stops at the first failure and leaves that row unsent for the next poll
 * (at-least-once delivery, consumers dedupe through the inbox).
 */
export class OutboxRelay {
  private readonly store: OutboxStore;
  private readonly publisher: MessagePublisher;
  private readonly batchSize: number;
  private readonly now: () => Date;

  constructor(options: RelayOptions) {
    this.store = options.store;
    this.publisher = options.publisher;
    this.batchSize = options.batchSize ?? 50;
    this.now = options.now ?? (() => new Date());
  }

  async relayOnce(): Promise<RelayResult> {
    const rows = await this.store.fetchUnsent(this.batchSize);
    let published = 0;
    for (const row of rows) {
      try {
        await this.publisher.publish(row.event, row.headers);
      } catch {
        return { published, failed: true };
      }
      await this.store.markSent(row.event.eventId, this.now());
      published += 1;
    }
    return { published, failed: false };
  }
}
