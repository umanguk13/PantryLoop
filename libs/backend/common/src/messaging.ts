import type { EventEnvelope } from "@pantryloop/contracts";
import { validateEventEnvelope } from "@pantryloop/contracts";
import { AppError } from "./errors.ts";

/**
 * A database transaction as seen by the outbox. Real implementations wrap a
 * Prisma transaction. Callbacks run only after a successful commit.
 */
export interface Transaction {
  onCommit(callback: () => void): void;
}

/** Runs work in one transaction. Commits on resolve, rolls back on throw. */
export interface UnitOfWork {
  run<T>(work: (tx: Transaction) => Promise<T>): Promise<T>;
}

/** A stored outbox row. `sentAt` is null until the relay has published it. */
export interface OutboxRow {
  readonly event: EventEnvelope;
  readonly headers: Readonly<Record<string, string>>;
  readonly createdAt: Date;
  readonly sentAt: Date | null;
}

/** Written by domain code in the same transaction as the state change. */
export interface Outbox {
  add(tx: Transaction, event: EventEnvelope): Promise<void>;
}

/** Read and update side used only by the relay. */
export interface OutboxStore {
  fetchUnsent(limit: number): Promise<OutboxRow[]>;
  markSent(eventId: string, sentAt: Date): Promise<void>;
}

/** Broker port. The RabbitMQ adapter is added later. */
export interface MessagePublisher {
  publish(
    event: EventEnvelope,
    headers: Readonly<Record<string, string>>,
  ): Promise<void>;
}

/** Idempotency record keyed by (eventId, consumer). */
export interface InboxStore {
  /** Returns true when newly recorded, false when already recorded. */
  tryRecord(eventId: string, consumer: string, at: Date): Promise<boolean>;
  /** Removes a record so a failed handler can be retried. */
  forget(eventId: string, consumer: string): Promise<void>;
}

export type InboxResult = "processed" | "duplicate";

export const EVENT_INVALID_CODE = "EVENT_INVALID";

/** Throws unless the value is a valid envelope with no private data. */
export function assertValidEvent(
  value: unknown,
): asserts value is EventEnvelope {
  const result = validateEventEnvelope(value);
  if (!result.valid) {
    throw new AppError(500, EVENT_INVALID_CODE, "The event is invalid.", {
      issues: result.errors,
    });
  }
}
