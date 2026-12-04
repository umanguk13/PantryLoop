import type { Prisma } from "./generated/client.ts";
import type { IdempotencyRecord } from "./generated/client.ts";
import type { ReservationTx } from "./client.ts";

/**
 * Idempotency record persistence (FR-009, FR-010). Records are owned by the authenticated caller, not
 * by a reservation, so these methods are keyed by `(userId, key)` instead of a ReservationTenantScope.
 * The `userId` must come from the authenticated context, never from the request body.
 */

export type IdempotencyRow = IdempotencyRecord;

export interface NewIdempotencyRecord {
  readonly key: string;
  readonly userId: string;
  readonly payloadHash: string;
  readonly responseStatus: number;
  readonly responseBody: Prisma.InputJsonValue;
}

export class IdempotencyRepository {
  private readonly tx: ReservationTx;

  constructor(tx: ReservationTx) {
    this.tx = tx;
  }

  async find(userId: string, key: string): Promise<IdempotencyRow | null> {
    return this.tx.idempotencyRecord.findUnique({
      where: { key_userId: { key, userId } },
    });
  }

  /** Inserts the record. Returns 1 when stored and 0 when `(userId, key)` already exists (a concurrent replay). */
  async insert(record: NewIdempotencyRecord): Promise<number> {
    const result = await this.tx.idempotencyRecord.createMany({
      data: [record],
      skipDuplicates: true,
    });
    return result.count;
  }
}
