import type { EventEnvelope } from "@pantryloop/contracts";

/**
 * One transaction wrapper for every donation write (EVT-001, NFR-006, NFR-011).
 * This file imports no generated Prisma code, so retry and context logic is unit-tested with fakes.
 * The real Prisma client is adapted in `client.ts`.
 */

/** Tagged-template SQL access inside a transaction (the part of a Prisma transaction client used here). */
export interface SqlTransaction {
  $queryRaw<T = unknown>(
    query: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<T>;
}

export type IsolationLevel =
  "ReadCommitted" | "RepeatableRead" | "Serializable";

export interface TransactionOptions {
  isolationLevel?: IsolationLevel;
  maxWait?: number;
  timeout?: number;
}

/** What the unit of work needs from the database client: Prisma's interactive `$transaction`. */
export interface TransactionalClient<Tx extends SqlTransaction> {
  $transaction<T>(
    work: (tx: Tx) => Promise<T>,
    options?: TransactionOptions,
  ): Promise<T>;
}

/** Minimal audit port. The audit writer (task 4.3) implements it with a per-action metadata allowlist. */
export interface AuditEntry {
  readonly actor: string;
  readonly action: string;
  readonly resource: string;
  readonly outcome: string;
  readonly correlationId?: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}
export interface AuditWriterPort {
  record(entry: AuditEntry): Promise<void>;
}

/** Minimal outbox port. The outbox writer (task 4.3) validates the payload and inserts in this transaction. */
export interface OutboxWriterPort {
  add(event: EventEnvelope): Promise<void>;
}

/** Everything a use case receives inside one transaction. `R` is the repository set (task 4.2). */
export interface UnitOfWorkContext<
  R,
  Tx extends SqlTransaction = SqlTransaction,
> {
  readonly tx: Tx;
  readonly repositories: R;
  readonly audit: AuditWriterPort;
  readonly outbox: OutboxWriterPort;
  /** Runs `callback` once after a successful commit. Discarded if this attempt rolls back or is retried. */
  onCommit(callback: () => void): void;
  /** `SELECT ... FOR UPDATE` on one donation in this transaction (NFR-011). */
  lockDonation(donationId: string): Promise<LockedDonation | null>;
}

/** Builds the transaction-bound collaborators. Each runs on the same `tx`, so all writes share one commit. */
export interface UnitOfWorkFactories<R, Tx extends SqlTransaction> {
  repositories(tx: Tx): R;
  audit(tx: Tx): AuditWriterPort;
  outbox(tx: Tx): OutboxWriterPort;
}

export interface RetryPolicy {
  /** Total attempts including the first. Must be 1 or more. */
  readonly maxAttempts: number;
  /** Delay before retry `n` (1-based) is `min(maxDelayMs, baseDelayMs * 2^(n-1))` scaled by jitter. */
  readonly baseDelayMs: number;
  readonly maxDelayMs: number;
}

export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  maxAttempts: 3,
  baseDelayMs: 10,
  maxDelayMs: 200,
};

/** Raised when every attempt hit a serialization failure. Not an AppError: it maps to a generic 500 envelope. */
export class TransactionRetryExhaustedError extends Error {
  readonly attempts: number;
  constructor(attempts: number, cause: unknown) {
    super(
      `Transaction failed after ${attempts} attempts (serialization failure)`,
      {
        cause,
      },
    );
    this.name = "TransactionRetryExhaustedError";
    this.attempts = attempts;
  }
}

/** PostgreSQL SQLSTATE codes retried: serialization_failure and deadlock_detected. */
const RETRYABLE_SQLSTATES: ReadonlySet<string> = new Set(["40001", "40P01"]);
/** Prisma code for "transaction failed due to a write conflict or a deadlock". */
const PRISMA_WRITE_CONFLICT = "P2034";
const MAX_CAUSE_DEPTH = 5;

/** True when `error`, or a cause up to a small depth, is a PostgreSQL serialization failure or deadlock. */
export function isSerializationFailure(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH; depth += 1) {
    if (typeof current !== "object" || current === null) return false;
    const record = current as Record<string, unknown>;
    const meta =
      typeof record["meta"] === "object" && record["meta"] !== null
        ? (record["meta"] as Record<string, unknown>)
        : {};
    const candidates = [
      record["code"],
      record["originalCode"],
      meta["code"],
      meta["driverAdapterError"] !== undefined
        ? (meta["driverAdapterError"] as Record<string, unknown> | null)?.[
            "cause"
          ]
        : undefined,
    ];
    for (const candidate of candidates) {
      if (candidate === PRISMA_WRITE_CONFLICT) return true;
      if (typeof candidate === "string" && RETRYABLE_SQLSTATES.has(candidate)) {
        return true;
      }
      if (typeof candidate === "object" && candidate !== null) {
        const nested = (candidate as Record<string, unknown>)["originalCode"];
        if (typeof nested === "string" && RETRYABLE_SQLSTATES.has(nested)) {
          return true;
        }
      }
    }
    current = record["cause"];
  }
  return false;
}

export interface LockedDonation {
  readonly id: string;
  readonly aggregateVersion: number;
}

/**
 * `SELECT ... FOR UPDATE` on one donation row, inside an existing transaction (NFR-011). Concurrent writers
 * block here until this transaction ends, then see the committed version. Returns null when the row is
 * absent. Only the `donation` aggregate root is lockable: identifiers cannot be bound as parameters, so the
 * table name is fixed in the statement instead of being accepted from callers.
 */
export async function withRowLock<T>(
  tx: SqlTransaction,
  donationId: string,
  work: (locked: LockedDonation | null) => Promise<T>,
): Promise<T> {
  return work(await lockDonationRow(tx, donationId));
}

export async function lockDonationRow(
  tx: SqlTransaction,
  donationId: string,
): Promise<LockedDonation | null> {
  const rows = await tx.$queryRaw<
    { id: string; aggregate_version: number }[]
  >`SELECT id::text AS id, aggregate_version FROM "donation"."donation" WHERE id = ${donationId}::uuid FOR UPDATE`;
  const row = rows[0];
  return row === undefined
    ? null
    : { id: row.id, aggregateVersion: row.aggregate_version };
}

export interface UnitOfWorkOptions<R, Tx extends SqlTransaction> {
  readonly client: TransactionalClient<Tx>;
  readonly factories: UnitOfWorkFactories<R, Tx>;
  readonly retry?: RetryPolicy;
  readonly isolationLevel?: IsolationLevel;
  readonly timeoutMs?: number;
  /** Injected for tests. */
  readonly sleep?: (ms: number) => Promise<void>;
  /** Injected for tests. Returns a number in [0, 1). */
  readonly random?: () => number;
  /** Called when an onCommit callback throws. The commit has already happened, so the error is not rethrown. */
  readonly onCommitCallbackError?: (error: unknown) => void;
}

export class UnitOfWork<R, Tx extends SqlTransaction = SqlTransaction> {
  private readonly retry: RetryPolicy;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;

  private readonly options: UnitOfWorkOptions<R, Tx>;

  constructor(options: UnitOfWorkOptions<R, Tx>) {
    this.options = options;
    const retry = options.retry ?? DEFAULT_RETRY_POLICY;
    if (!Number.isInteger(retry.maxAttempts) || retry.maxAttempts < 1) {
      throw new RangeError("retry.maxAttempts must be an integer of 1 or more");
    }
    this.retry = retry;
    this.sleep =
      options.sleep ??
      ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    this.random = options.random ?? Math.random;
  }

  /**
   * Runs `work` in one transaction. Commits when it resolves and rolls back when it throws. A serialization
   * failure or deadlock re-runs the whole `work` in a fresh transaction, up to `maxAttempts`, so `work` must
   * keep its side effects inside the transaction. Any other error is rethrown at once, unchanged.
   */
  async run<T>(
    work: (ctx: UnitOfWorkContext<R, Tx>) => Promise<T>,
  ): Promise<T> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= this.retry.maxAttempts; attempt += 1) {
      const callbacks: (() => void)[] = [];
      try {
        const result = await this.options.client.$transaction(
          (tx) => work(this.contextFor(tx, callbacks)),
          this.transactionOptions(),
        );
        this.runCommitCallbacks(callbacks);
        return result;
      } catch (error) {
        if (!isSerializationFailure(error)) throw error;
        lastError = error;
        if (attempt < this.retry.maxAttempts) {
          await this.sleep(this.delayBefore(attempt));
        }
      }
    }
    throw new TransactionRetryExhaustedError(this.retry.maxAttempts, lastError);
  }

  private contextFor(
    tx: Tx,
    callbacks: (() => void)[],
  ): UnitOfWorkContext<R, Tx> {
    const { factories } = this.options;
    return {
      tx,
      repositories: factories.repositories(tx),
      audit: factories.audit(tx),
      outbox: factories.outbox(tx),
      onCommit: (callback) => {
        callbacks.push(callback);
      },
      lockDonation: (donationId) => lockDonationRow(tx, donationId),
    };
  }

  private transactionOptions(): TransactionOptions {
    const { isolationLevel, timeoutMs } = this.options;
    return {
      ...(isolationLevel === undefined ? {} : { isolationLevel }),
      ...(timeoutMs === undefined ? {} : { timeout: timeoutMs }),
    };
  }

  private delayBefore(failedAttempt: number): number {
    const { baseDelayMs, maxDelayMs } = this.retry;
    const exponential = Math.min(
      maxDelayMs,
      baseDelayMs * 2 ** (failedAttempt - 1),
    );
    // Full jitter between 50% and 100% of the exponential delay.
    return Math.round(exponential * (0.5 + this.random() / 2));
  }

  private runCommitCallbacks(callbacks: readonly (() => void)[]): void {
    for (const callback of callbacks) {
      try {
        callback();
      } catch (error) {
        this.options.onCommitCallbackError?.(error);
      }
    }
  }
}
