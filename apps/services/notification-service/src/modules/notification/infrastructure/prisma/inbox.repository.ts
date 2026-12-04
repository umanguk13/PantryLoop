// Idempotent consumer inbox (FR-001, FR-002): one row per (eventId, consumer).
import { Prisma } from "./generated/client.ts";
import type { NotificationTx } from "./client.ts";

export const INBOX_CONSUMER = "notification-service";

export class InboxRepository {
  private readonly tx: NotificationTx;

  constructor(tx: NotificationTx) {
    this.tx = tx;
  }

  /** True when this delivery is the first; false for a duplicate (FR-002). */
  async tryRecord(eventId: string): Promise<boolean> {
    try {
      await this.tx.inbox.create({
        data: { eventId, consumer: INBOX_CONSUMER },
      });
      return true;
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        return false;
      }
      throw error;
    }
  }
}
