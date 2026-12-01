/**
 * Unit of work (EVT-001, NFR-006).
 *
 * One transaction per use case. `run` opens a Prisma interactive transaction and hands the callback
 * a context with the tenant-scoped repositories, the audit writer and the outbox writer, all bound
 * to that transaction. State change, history, audit row, idempotency record and Outbox rows commit
 * or roll back together. Callbacks registered with `tx.onCommit` run only after a successful commit.
 *
 * A serialization failure or deadlock is retried a bounded number of times with the whole callback
 * re-run on a fresh transaction, then surfaces as `UnitOfWorkUnavailableError`, which presentation
 * maps to `UPSTREAM_UNAVAILABLE`. Use case callbacks must therefore be free of side effects outside
 * the transaction (use `tx.onCommit` for those).
 *
 * The repositories (task 4.2), audit writer and outbox writer (task 4.3) are injected as factories
 * so this module depends only on the ports declared below.
 */
import type {
  Transaction,
  UnitOfWork as CommonUnitOfWork,
} from "@pantryloop/backend-common";
import type { EventEnvelope } from "@pantryloop/contracts";
import { Prisma } from "../../../../generated/prisma/client.ts";
import type { PrismaClient } from "./client.ts";

/** The Prisma client bound to one open transaction. */
export type PrismaTransactionClient = Prisma.TransactionClient;

/** Transaction handle given to writers: the PL-000 `Transaction` plus the Prisma client of this transaction. */
export interface PrismaTransaction extends Transaction {
  readonly client: PrismaTransactionClient;
}

/** An audit record request. Metadata is built from a per-action allowlist by the writer (SEC-008). */
export interface AuditRecordInput {
  readonly actor: string;
  readonly action: string;
  readonly resource: string;
  readonly outcome: string;
  readonly correlationId?: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

/** Port implemented by `infrastructure/audit/audit-writer.ts` (task 4.3). */
export interface AuditWriter {
  record(input: AuditRecordInput): Promise<void>;
}

/** Port implemented by `infrastructure/outbox/outbox-writer.ts` (task 4.3). Validates, then inserts. */
export interface OutboxWriter {
  add(event: EventEnvelope): Promise<void>;
}

/** What a use case receives inside a transaction. `R` is the repository set built in task 4.2. */
export interface UnitOfWorkContext<R> {
  readonly repositories: R;
  readonly audit: AuditWriter;
  readonly outbox: OutboxWriter;
  readonly tx: Transaction;
}

/** Builders that bind repositories and writers to one transaction. */
export interface UnitOfWorkFactories<R> {
  readonly createRepositories: (tx: PrismaTransaction) => R;
  readonly createAuditWriter: (
    tx: PrismaTransaction,
    outbox: OutboxWriter,
  ) => AuditWriter;
  readonly createOutboxWriter: (tx: PrismaTransaction) => OutboxWriter;
}

export interface OrganizationUnitOfWork<R> {
  run<T>(work: (context: UnitOfWorkContext<R>) => Promise<T>): Promise<T>;
  /** Same transaction semantics, shaped for PL-000 code that only needs `Transaction` (e.g. `Outbox.add`). */
  asCommonUnitOfWork(): CommonUnitOfWork;
}

export type IsolationLevel =
  "ReadCommitted" | "RepeatableRead" | "Serializable";

export interface UnitOfWorkOptions {
  /** Total attempts including the first. Default 5. Clamped to 1..10. */
  readonly maxAttempts?: number;
  /** Base delay in ms for jittered exponential backoff between attempts. Default 25. */
  readonly retryBaseDelayMs?: number;
  /** Default Serializable: conflicting writers fail and are retried instead of corrupting state. */
  readonly isolationLevel?: IsolationLevel;
  /** Max wait for a connection from the pool, ms. Default 5000. */
  readonly maxWaitMs?: number;
  /** Max transaction duration, ms. Default 10000. */
  readonly timeoutMs?: number;
  /** Injectable for tests. */
  readonly sleep?: (ms: number) => Promise<void>;
  readonly random?: () => number;
}

/** Retries exhausted, or the database was unavailable. Maps to UPSTREAM_UNAVAILABLE. */
export class UnitOfWorkUnavailableError extends Error {
  public readonly attempts: number;
  public constructor(attempts: number) {
    super("Transaction could not be completed after bounded retries");
    this.name = "UnitOfWorkUnavailableError";
    this.attempts = attempts;
  }
}

const DEFAULT_MAX_ATTEMPTS = 5;
const MAX_ATTEMPTS_CEILING = 10;
/** PostgreSQL SQLSTATE codes: serialization_failure and deadlock_detected. */
const RETRYABLE_SQLSTATES: ReadonlySet<string> = new Set(["40001", "40P01"]);
/** Prisma: "Transaction failed due to a write conflict or a deadlock". */
const PRISMA_WRITE_CONFLICT = "P2034";

function readString(value: unknown, key: string): string | undefined {
  if (typeof value === "object" && value !== null && key in value) {
    const field = (value as Record<string, unknown>)[key];
    return typeof field === "string" ? field : undefined;
  }
  return undefined;
}

/** True for serialization failures and deadlocks, however the driver adapter wraps them. */
export function isRetryableTransactionError(error: unknown): boolean {
  let current: unknown = error;
  for (
    let depth = 0;
    depth < 5 && current !== undefined && current !== null;
    depth += 1
  ) {
    const code = readString(current, "code");
    if (
      code !== undefined &&
      (code === PRISMA_WRITE_CONFLICT || RETRYABLE_SQLSTATES.has(code))
    ) {
      return true;
    }
    // Driver adapter errors: meta.driverAdapterError.cause.{originalCode|kind}
    const meta = (current as { meta?: unknown }).meta;
    const adapterError = (meta as { driverAdapterError?: unknown } | undefined)
      ?.driverAdapterError;
    const cause = (adapterError as { cause?: unknown } | undefined)?.cause;
    const originalCode = readString(cause, "originalCode");
    if (originalCode !== undefined && RETRYABLE_SQLSTATES.has(originalCode)) {
      return true;
    }
    const kind = readString(cause, "kind");
    if (kind === "TransactionWriteConflict") {
      return true;
    }
    // Raw DriverAdapterError: the error's own `cause` carries { originalCode, kind }.
    const ownOriginalCode = readString(current, "originalCode");
    if (
      ownOriginalCode !== undefined &&
      RETRYABLE_SQLSTATES.has(ownOriginalCode)
    ) {
      return true;
    }
    if (readString(current, "kind") === "TransactionWriteConflict") {
      return true;
    }
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export class PrismaUnitOfWork<R> implements OrganizationUnitOfWork<R> {
  private readonly client: PrismaClient;
  private readonly factories: UnitOfWorkFactories<R>;
  private readonly maxAttempts: number;
  private readonly baseDelayMs: number;
  private readonly isolationLevel: IsolationLevel;
  private readonly maxWaitMs: number;
  private readonly timeoutMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;

  public constructor(
    client: PrismaClient,
    factories: UnitOfWorkFactories<R>,
    options: UnitOfWorkOptions = {},
  ) {
    this.client = client;
    this.factories = factories;
    this.maxAttempts = Math.min(
      MAX_ATTEMPTS_CEILING,
      Math.max(1, Math.trunc(options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS)),
    );
    this.baseDelayMs = Math.max(0, options.retryBaseDelayMs ?? 25);
    this.isolationLevel = options.isolationLevel ?? "Serializable";
    this.maxWaitMs = options.maxWaitMs ?? 5000;
    this.timeoutMs = options.timeoutMs ?? 10000;
    this.sleep = options.sleep ?? defaultSleep;
    this.random = options.random ?? Math.random;
  }

  public async run<T>(
    work: (context: UnitOfWorkContext<R>) => Promise<T>,
  ): Promise<T> {
    for (let attempt = 1; ; attempt += 1) {
      const commitCallbacks: Array<() => void> = [];
      try {
        const result = await this.client.$transaction(
          async (prismaTx) => {
            const tx: PrismaTransaction = {
              client: prismaTx,
              onCommit: (callback) => {
                commitCallbacks.push(callback);
              },
            };
            const outbox = this.factories.createOutboxWriter(tx);
            const context: UnitOfWorkContext<R> = {
              repositories: this.factories.createRepositories(tx),
              audit: this.factories.createAuditWriter(tx, outbox),
              outbox,
              tx,
            };
            return work(context);
          },
          {
            isolationLevel:
              Prisma.TransactionIsolationLevel[this.isolationLevel],
            maxWait: this.maxWaitMs,
            timeout: this.timeoutMs,
          },
        );
        // Committed. A failing callback must not turn a committed write into an error.
        for (const callback of commitCallbacks) {
          try {
            callback();
          } catch {
            // Post-commit hooks are best effort; the Outbox relay is the delivery guarantee.
          }
        }
        return result;
      } catch (error) {
        if (!isRetryableTransactionError(error)) {
          throw error;
        }
        if (attempt >= this.maxAttempts) {
          throw new UnitOfWorkUnavailableError(attempt);
        }
        const backoff = this.baseDelayMs * 2 ** (attempt - 1);
        await this.sleep(Math.round(backoff * (0.5 + this.random() / 2)));
      }
    }
  }

  public asCommonUnitOfWork(): CommonUnitOfWork {
    return {
      run: <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
        this.run((context) => work(context.tx)),
    };
  }
}

export function createUnitOfWork<R>(
  client: PrismaClient,
  factories: UnitOfWorkFactories<R>,
  options?: UnitOfWorkOptions,
): OrganizationUnitOfWork<R> {
  return new PrismaUnitOfWork(client, factories, options);
}
