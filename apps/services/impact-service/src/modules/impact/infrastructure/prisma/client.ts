import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "./generated/client.ts";
import type { Prisma } from "./generated/client.ts";

export type ImpactTx = Prisma.TransactionClient;

export function parseRuntimeConnection(url: string): {
  connectionString: string;
  schema: string;
} {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("Invalid impact runtime database connection.");
  }
  if (
    !["postgresql:", "postgres:"].includes(parsed.protocol) ||
    decodeURIComponent(parsed.username) !== "impact_rt"
  ) {
    throw new Error("Impact database must use the impact_rt role.");
  }
  const schema = parsed.searchParams.get("schema") ?? "impact";
  if (schema !== "impact") {
    throw new Error("Impact database must use the impact schema.");
  }
  parsed.searchParams.delete("schema");
  return { connectionString: parsed.toString(), schema };
}

export function createPrismaClient(databaseUrl: string): PrismaClient {
  const { connectionString, schema } = parseRuntimeConnection(databaseUrl);
  return new PrismaClient({
    adapter: new PrismaPg({ connectionString }, { schema }),
  });
}
