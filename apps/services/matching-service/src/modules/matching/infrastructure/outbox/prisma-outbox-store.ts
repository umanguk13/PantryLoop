import type { EventEnvelope } from "@pantryloop/contracts";
import type { OutboxRow, OutboxStore } from "@pantryloop/backend-common";
import type { SqlTransaction } from "../prisma/unit-of-work.ts";

/** Query access outside a transaction (the part of the Prisma client the store uses). */
export type SqlClient = SqlTransaction;

interface OutboxRecord {
  event_id: string;
  payload: unknown;
  headers: unknown;
  created_at: Date;
  published_at: Date | null;
}

function toHeaders(value: unknown): Record<string, string> {
  const result: Record<string, string> = {};
  if (typeof value !== "object" || value === null) return result;
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "string") result[key] = item;
  }
  return result;
}

/**
 * Read side of the transactional outbox for the PL-000 relay (EVT-001, EVT-004). Reads and marks rows of
 * `matching.outbox` as the runtime role. Rows are returned oldest first, so the relay publishes in order.
 * The stored `payload` is the whole event envelope, republished unchanged.
 */
export class PrismaOutboxStore implements OutboxStore {
  private readonly client: SqlClient;

  constructor(client: SqlClient) {
    this.client = client;
  }

  async fetchUnsent(limit: number): Promise<OutboxRow[]> {
    const rows = await this.client.$queryRaw<
      OutboxRecord[]
    >`SELECT "event_id"::text AS "event_id", "payload", "headers", "created_at", "published_at"
        FROM "matching"."outbox"
       WHERE "published_at" IS NULL
       ORDER BY "created_at" ASC, "event_id" ASC
       LIMIT ${limit}`;
    return rows.map((row) => ({
      event: row.payload as EventEnvelope,
      headers: toHeaders(row.headers),
      createdAt: row.created_at,
      sentAt: row.published_at,
    }));
  }

  async markSent(eventId: string, sentAt: Date): Promise<void> {
    await this.client.$queryRaw`UPDATE "matching"."outbox"
         SET "published_at" = ${sentAt.toISOString()}::timestamptz
       WHERE "event_id" = ${eventId}::uuid AND "published_at" IS NULL
       RETURNING "event_id"::text AS "event_id"`;
  }
}
