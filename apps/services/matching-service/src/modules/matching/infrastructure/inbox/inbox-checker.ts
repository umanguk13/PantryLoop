import type { InboxPort, SqlTransaction } from "../prisma/unit-of-work.ts";

/**
 * Idempotent-consumer inbox (FR-005, EVT-003, NFR-006). One row per `(event_id, consumer)` in
 * `matching.inbox`. It runs on the unit-of-work transaction, so the inbox row and the projection write
 * commit or roll back together: a failed projection write leaves no inbox row and the redelivery retries it.
 */

/** The `consumer` value of every event this service handles (design.md, data models). */
export const MATCHING_INBOX_CONSUMER = "matching-service";

export class InboxChecker implements InboxPort {
  private readonly tx: SqlTransaction;

  constructor(tx: SqlTransaction) {
    this.tx = tx;
  }

  async hasProcessed(eventId: string, consumer: string): Promise<boolean> {
    const rows = await this.tx.$queryRaw<{ found: number }[]>`
      SELECT 1 AS "found" FROM "matching"."inbox"
       WHERE "event_id" = ${eventId}::uuid AND "consumer" = ${consumer}`;
    return rows.length > 0;
  }

  /**
   * Inserts the row, or does nothing when it exists. The primary key `(event_id, consumer)` makes this safe
   * under concurrent redelivery: exactly one transaction gets true, the other waits for it and gets false.
   */
  async claim(eventId: string, consumer: string): Promise<boolean> {
    const rows = await this.tx.$queryRaw<{ event_id: string }[]>`
      INSERT INTO "matching"."inbox" ("event_id", "consumer")
      VALUES (${eventId}::uuid, ${consumer})
      ON CONFLICT ("event_id", "consumer") DO NOTHING
      RETURNING "event_id"::text AS "event_id"`;
    return rows.length > 0;
  }
}
