// Shared Inbox guard (task 5.1, EVT-001, FR-001, FR-002, AC-005). The Inbox row and
// the projection update of `work` share one transaction, so a redelivered eventId is
// a guaranteed no-op and a failed `work` leaves no Inbox row behind for a retry.
import { Prisma } from "../prisma/generated/client.ts";
import type { PrismaClient } from "../prisma/generated/client.ts";
import type { ImpactTx } from "../prisma/client.ts";

export const INBOX_CONSUMER = "impact-service";

export async function withInboxGuard<T>(
  client: PrismaClient,
  eventId: string,
  consumer: string,
  work: (tx: ImpactTx) => Promise<T>,
): Promise<T | "ALREADY_PROCESSED"> {
  return client.$transaction(async (tx) => {
    try {
      await tx.inbox.create({ data: { eventId, consumer } });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        return "ALREADY_PROCESSED";
      }
      throw error;
    }
    return work(tx);
  });
}
