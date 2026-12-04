import type { Logger } from "@pantryloop/backend-common";
import type { EventEnvelope } from "@pantryloop/contracts";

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
export interface OutboxWriterPort {
  add(event: EventEnvelope): Promise<void>;
}
export interface TransactionOptions {
  isolationLevel: "Serializable";
  timeout?: number;
}
export interface TransactionalClient<Tx> {
  $transaction<T>(
    work: (tx: Tx) => Promise<T>,
    options: TransactionOptions,
  ): Promise<T>;
}
export interface UnitOfWorkContext<R, Tx> {
  readonly tx: Tx;
  readonly repositories: R;
  readonly audit: AuditWriterPort;
  readonly outbox: OutboxWriterPort;
}
interface UnitOfWorkOptions<R, Tx> {
  readonly client: TransactionalClient<Tx>;
  readonly factories: {
    repositories(tx: Tx): R;
    audit(tx: Tx): AuditWriterPort;
    outbox(tx: Tx): OutboxWriterPort;
  };
  readonly logger: Pick<Logger, "warn">;
  readonly maxAttempts?: number;
  readonly timeoutMs?: number;
  readonly sleep?: (milliseconds: number) => Promise<void>;
}

export function isSerializationFailure(error: unknown): boolean {
  const seen = new Set<object>();
  const visit = (value: unknown, depth: number): boolean => {
    if (
      depth > 5 ||
      value === null ||
      typeof value !== "object" ||
      seen.has(value)
    )
      return false;
    seen.add(value);
    const record = value as Record<string, unknown>;
    if (
      [record["code"], record["originalCode"]].some(
        (code) => code === "P2034" || code === "40001" || code === "40P01",
      )
    )
      return true;
    return ["cause", "meta", "driverAdapterError"].some((key) =>
      visit(record[key], depth + 1),
    );
  };
  return visit(error, 0);
}

export class UnitOfWork<R, Tx> {
  private readonly options: UnitOfWorkOptions<R, Tx>;
  private readonly maxAttempts: number;
  private readonly sleep: (milliseconds: number) => Promise<void>;

  constructor(options: UnitOfWorkOptions<R, Tx>) {
    this.options = options;
    this.maxAttempts = options.maxAttempts ?? 3;
    if (
      !Number.isSafeInteger(this.maxAttempts) ||
      this.maxAttempts < 1 ||
      this.maxAttempts > 10
    ) {
      throw new RangeError("maxAttempts must be between 1 and 10.");
    }
    this.sleep =
      options.sleep ??
      ((milliseconds) =>
        new Promise((resolve) => setTimeout(resolve, milliseconds)));
  }

  async run<T>(
    work: (context: UnitOfWorkContext<R, Tx>) => Promise<T>,
  ): Promise<T> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.options.client.$transaction(
          async (tx) =>
            work({
              tx,
              repositories: this.options.factories.repositories(tx),
              audit: this.options.factories.audit(tx),
              outbox: this.options.factories.outbox(tx),
            }),
          {
            isolationLevel: "Serializable",
            ...(this.options.timeoutMs === undefined
              ? {}
              : { timeout: this.options.timeoutMs }),
          },
        );
      } catch (error) {
        if (!isSerializationFailure(error) || attempt >= this.maxAttempts)
          throw error;
        this.options.logger.warn(
          "Retrying fulfillment transaction after a write conflict",
          { attempt },
        );
        await this.sleep(Math.min(200, 10 * 2 ** (attempt - 1)));
      }
    }
  }
}
