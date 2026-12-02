import type { ReservationTx } from "./client.ts";

/**
 * Inbox of consumed events (FR-022, EVT-004). Runs on the unit-of-work transaction, so the inbox row
 * commits or rolls back together with the event's effect. The primary key is `(event_id, consumer)`.
 *
 * Not a reservation-owned query surface: it holds event ids only, no tenant data.
 */
export interface InboxPort {
  /**
   * Records `eventId` for `consumer`. Returns true when this call recorded it (first delivery) and
   * false when it was already recorded (replay). Never throws on a duplicate, so the surrounding
   * transaction stays usable.
   */
  tryRecord(eventId: string, consumer: string): Promise<boolean>;
}

export class PrismaInboxStore implements InboxPort {
  private readonly tx: ReservationTx;

  constructor(tx: ReservationTx) {
    this.tx = tx;
  }

  async tryRecord(eventId: string, consumer: string): Promise<boolean> {
    const result = await this.tx.inbox.createMany({
      data: [{ eventId, consumer }],
      skipDuplicates: true,
    });
    return result.count === 1;
  }
}
