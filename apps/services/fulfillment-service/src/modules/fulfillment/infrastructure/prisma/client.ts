import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient, type Prisma } from "./generated/client.ts";
import type { TransactionalClient } from "./unit-of-work.ts";

export type FulfillmentTx = Prisma.TransactionClient;

export class RuntimeConnectionError extends Error {
  constructor() {
    super(
      "FULFILLMENT_DATABASE_URL must use PostgreSQL with role fulfillment_rt and schema fulfillment.",
    );
    this.name = "RuntimeConnectionError";
  }
}

export function parseRuntimeConnection(value: string): {
  connectionString: string;
  schema: string;
} {
  let url: URL;
  try {
    url = new URL(value);
    if (decodeURIComponent(url.username) !== "fulfillment_rt")
      throw new RuntimeConnectionError();
  } catch (error) {
    if (error instanceof TypeError || error instanceof URIError)
      throw new RuntimeConnectionError();
    throw error;
  }
  if (
    !["postgresql:", "postgres:"].includes(url.protocol) ||
    (url.searchParams.get("schema") ?? "fulfillment") !== "fulfillment"
  )
    throw new RuntimeConnectionError();
  url.searchParams.delete("schema");
  return { connectionString: url.toString(), schema: "fulfillment" };
}

export function createPrismaClient(options: {
  readonly databaseUrl: string;
}): PrismaClient {
  const { connectionString, schema } = parseRuntimeConnection(
    options.databaseUrl,
  );
  return new PrismaClient({
    adapter: new PrismaPg({ connectionString }, { schema }),
  });
}

export function asTransactionalClient(
  prisma: PrismaClient,
): TransactionalClient<FulfillmentTx> {
  return {
    $transaction: (work, options) =>
      prisma.$transaction((tx) => work(tx), options),
  };
}
