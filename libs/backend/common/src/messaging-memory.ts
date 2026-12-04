import type { EventEnvelope } from "@pantryloop/contracts";
import { outboxHeaders } from "./outbox.ts";
import { assertValidEvent } from "./messaging.ts";
import type {
  InboxStore,
  MessagePublisher,
  Outbox,
  OutboxRow,
  OutboxStore,
  Transaction,
  UnitOfWork,
} from "./messaging.ts";

/** In-memory unit of work. Commit callbacks run only if the work resolves. */
export class InMemoryUnitOfWork implements UnitOfWork {
  async run<T>(work: (tx: Transaction) => Promise<T>): Promise<T> {
    const callbacks: (() => void)[] = [];
    const tx: Transaction = { onCommit: (cb) => void callbacks.push(cb) };
    const value = await work(tx);
    for (const cb of callbacks) cb();
    return value;
  }
}

/** In-memory outbox. Rows become visible only after the transaction commits. */
export class InMemoryOutbox implements Outbox, OutboxStore {
  private rows: OutboxRow[] = [];

  async add(tx: Transaction, event: EventEnvelope): Promise<void> {
    assertValidEvent(event);
    const row: OutboxRow = {
      event,
      headers: outboxHeaders(event),
      createdAt: new Date(),
      sentAt: null,
    };
    tx.onCommit(() => void this.rows.push(row));
    return Promise.resolve();
  }

  fetchUnsent(limit: number): Promise<OutboxRow[]> {
    return Promise.resolve(
      this.rows.filter((r) => r.sentAt === null).slice(0, limit),
    );
  }

  markSent(eventId: string, sentAt: Date): Promise<void> {
    this.rows = this.rows.map((r) =>
      r.event.eventId === eventId ? { ...r, sentAt } : r,
    );
    return Promise.resolve();
  }

  all(): readonly OutboxRow[] {
    return this.rows;
  }
}

/** In-memory inbox store with a unique key on (eventId, consumer). */
export class InMemoryInboxStore implements InboxStore {
  private readonly keys = new Map<string, Date>();

  tryRecord(eventId: string, consumer: string, at: Date): Promise<boolean> {
    const key = `${consumer}\u0000${eventId}`;
    if (this.keys.has(key)) return Promise.resolve(false);
    this.keys.set(key, at);
    return Promise.resolve(true);
  }

  forget(eventId: string, consumer: string): Promise<void> {
    this.keys.delete(`${consumer}\u0000${eventId}`);
    return Promise.resolve();
  }

  size(): number {
    return this.keys.size;
  }
}

export interface PublishedMessage {
  readonly event: EventEnvelope;
  readonly headers: Readonly<Record<string, string>>;
}

/** Records published messages. Set `failNext` to simulate a broker outage. */
export class InMemoryPublisher implements MessagePublisher {
  readonly published: PublishedMessage[] = [];
  failNext = false;

  publish(
    event: EventEnvelope,
    headers: Readonly<Record<string, string>>,
  ): Promise<void> {
    if (this.failNext) {
      this.failNext = false;
      return Promise.reject(new Error("broker unavailable"));
    }
    this.published.push({ event, headers });
    return Promise.resolve();
  }
}
