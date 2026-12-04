import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "./generated/client.ts";
import type { Prisma } from "./generated/client.ts";

export type NotificationTx = Prisma.TransactionClient;

export function parseRuntimeConnection(url: string): {
  connectionString: string;
  schema: string;
} {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("Invalid notification runtime database connection.");
  }
  if (
    !["postgresql:", "postgres:"].includes(parsed.protocol) ||
    decodeURIComponent(parsed.username) !== "notification_rt"
  ) {
    throw new Error("Notification database must use the notification_rt role.");
  }
  const schema = parsed.searchParams.get("schema") ?? "notification";
  if (schema !== "notification") {
    throw new Error("Notification database must use the notification schema.");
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
