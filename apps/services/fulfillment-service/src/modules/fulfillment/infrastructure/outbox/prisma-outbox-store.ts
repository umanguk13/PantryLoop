import type { OutboxRow, OutboxStore } from "@pantryloop/backend-common";
import type { EventEnvelope } from "@pantryloop/contracts";
import type { FulfillmentTx } from "../prisma/client.ts";

export class PrismaOutboxStore implements OutboxStore {
  private readonly client: FulfillmentTx;
  constructor(client: FulfillmentTx) {
    this.client = client;
  }

  async fetchUnsent(limit: number): Promise<OutboxRow[]> {
    const rows = await this.client.outbox.findMany({
      where: { publishedAt: null },
      orderBy: [{ createdAt: "asc" }, { eventId: "asc" }],
      take: limit,
    });
    return rows.map((row) => ({
      event: row.payload as unknown as EventEnvelope,
      headers: Object.fromEntries(
        Object.entries(
          row.headers &&
            typeof row.headers === "object" &&
            !Array.isArray(row.headers)
            ? row.headers
            : {},
        ).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        ),
      ),
      createdAt: row.createdAt,
      sentAt: row.publishedAt,
    }));
  }

  async markSent(eventId: string, sentAt: Date): Promise<void> {
    await this.client.outbox.updateMany({
      where: { eventId, publishedAt: null },
      data: { publishedAt: sentAt },
    });
  }
}
