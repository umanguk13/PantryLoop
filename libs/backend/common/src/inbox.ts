import { runWithCorrelationId } from "./correlation.ts";
import { assertValidEvent } from "./messaging.ts";
import type { InboxResult, InboxStore } from "./messaging.ts";
import type { EventEnvelope } from "@pantryloop/contracts";

export interface InboxOptions {
  store: InboxStore;
  consumer: string;
  now?: () => Date;
}

/**
 * Consumer-side idempotency. Records (eventId, consumer) before running the
 * handler. A duplicate is skipped. If the handler throws, the record is
 * removed so a retry can run it again, and the error is rethrown.
 */
export class Inbox {
  private readonly store: InboxStore;
  private readonly consumer: string;
  private readonly now: () => Date;

  constructor(options: InboxOptions) {
    this.store = options.store;
    this.consumer = options.consumer;
    this.now = options.now ?? (() => new Date());
  }

  async process(
    event: unknown,
    handler: (event: EventEnvelope) => Promise<void>,
  ): Promise<InboxResult> {
    assertValidEvent(event);
    const isNew = await this.store.tryRecord(
      event.eventId,
      this.consumer,
      this.now(),
    );
    if (!isNew) return "duplicate";
    try {
      await runWithCorrelationId(event.correlationId, () => handler(event));
    } catch (error) {
      await this.store.forget(event.eventId, this.consumer);
      throw error;
    }
    return "processed";
  }
}
