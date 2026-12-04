import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "./generated/client.ts";
import type {
  TransactionOptions,
  TransactionalClient,
} from "./unit-of-work.ts";
import type { DonationTx } from "./tenant-guard.ts";

/** The only database role the running service may use (DO-002). */
export const RUNTIME_ROLE = "donation_rt";
/** The only schema the running service may use (DO-002). */
export const SERVICE_SCHEMA = "donation";

/** Thrown at startup when the connection is not the runtime role connection. Never carries the URL. */
export class RuntimeConnectionError extends Error {
  constructor(reason: string) {
    super(`Invalid donation runtime database connection: ${reason}`);
    this.name = "RuntimeConnectionError";
  }
}

export interface RuntimeConnection {
  /** Connection string without the Prisma-only `schema` parameter. Contains credentials, never log it. */
  readonly connectionString: string;
  readonly schema: string;
}

/**
 * Validates `DONATION_DATABASE_URL` and refuses anything but role `donation_rt` on schema `donation`.
 * The migration role (`donation_mig`) and DDL-capable roles can never be used by the running service.
 */
export function parseRuntimeConnection(url: string): RuntimeConnection {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new RuntimeConnectionError("the URL is not valid");
  }
  if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") {
    throw new RuntimeConnectionError("the URL must use the postgresql scheme");
  }
  if (decodeURIComponent(parsed.username) !== RUNTIME_ROLE) {
    throw new RuntimeConnectionError(
      `the role must be ${RUNTIME_ROLE} (the runtime role)`,
    );
  }
  const schema = parsed.searchParams.get("schema") ?? SERVICE_SCHEMA;
  if (schema !== SERVICE_SCHEMA) {
    throw new RuntimeConnectionError(`the schema must be ${SERVICE_SCHEMA}`);
  }
  parsed.searchParams.delete("schema");
  return { connectionString: parsed.toString(), schema };
}

export interface PrismaClientOptions {
  /** `DONATION_DATABASE_URL`. */
  readonly databaseUrl: string;
}

/** Creates the Prisma client over the PostgreSQL driver adapter, runtime role only. */
export function createPrismaClient(options: PrismaClientOptions): PrismaClient {
  const { connectionString, schema } = parseRuntimeConnection(
    options.databaseUrl,
  );
  const adapter = new PrismaPg({ connectionString }, { schema });
  return new PrismaClient({ adapter });
}

/**
 * Narrows the Prisma client to what the unit of work needs. The cast is confined here: the generated
 * `$transaction` is an overloaded generic, the unit of work only uses the interactive form.
 */
export function asTransactionalClient(
  prisma: PrismaClient,
): TransactionalClient<DonationTx> {
  return {
    $transaction: <T>(
      work: (tx: DonationTx) => Promise<T>,
      options?: TransactionOptions,
    ): Promise<T> => prisma.$transaction((tx) => work(tx), options),
  };
}
