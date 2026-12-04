// Outbox read side for the PL-000 relay (EVT-003/EVT-004): impact.outbox rows of
// AuditEventRecorded, oldest first, republished unchanged.
import type { EventEnvelope } from "@pantryloop/contracts";
import type { OutboxRow, OutboxStore } from "@pantryloop/backend-common";
import type { PrismaClient } from "./generated/client.ts";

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

export class PrismaOutboxStore implements OutboxStore {
  private readonly client: PrismaClient;

  constructor(client: PrismaClient) {
    this.client = client;
  }

  async fetchUnsent(limit: number): Promise<OutboxRow[]> {
    const rows = await this.client.$queryRaw<
      OutboxRecord[]
    >`SELECT "event_id"::text AS "event_id", "payload", "headers", "created_at", "published_at"
        FROM "impact"."outbox"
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
    await this.client.$queryRaw`UPDATE "impact"."outbox"
         SET "published_at" = ${sentAt.toISOString()}::timestamptz
       WHERE "event_id" = ${eventId}::uuid AND "published_at" IS NULL
       RETURNING "event_id"::text AS "event_id"`;
  }
}
