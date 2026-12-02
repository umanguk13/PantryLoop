/**
 * Idempotency store (FR-009, FR-010, NFR-006).
 *
 * Records are keyed by `(userId, key)` and hold a SHA-256 hash of the normalized request payload
 * (`domain/idempotency.ts`) plus the stored response. Use inside the unit of work so the record commits
 * with the state change:
 *
 *   const check = await store.check(userId, key, body);
 *   if (check.kind === "replay") return check.response;   // no new write (FR-009)
 *   ...state change, audit, outbox...
 *   await store.save(userId, key, check.payloadHash, 201, responseBody);
 *
 * A repeat with a different payload throws `IDEMPOTENCY_KEY_REUSED` (FR-010). Two concurrent first uses
 * collide on the primary key; the loser fails its transaction and, once retried, sees a replay.
 */
import { hashPayload } from "../../domain/idempotency.ts";
import {
  idempotencyKeyRequired,
  idempotencyKeyReused,
} from "../../presentation/errors.ts";
import type { ReservationTx } from "../prisma/client.ts";

export const MAX_IDEMPOTENCY_KEY_LENGTH = 255;

export interface StoredResponse {
  readonly status: number;
  readonly body: unknown;
}

export type IdempotencyCheck =
  | { readonly kind: "new"; readonly payloadHash: string }
  | {
      readonly kind: "replay";
      readonly payloadHash: string;
      readonly response: StoredResponse;
    };

export interface IdempotencyStore {
  check(
    userId: string,
    key: string,
    payload: unknown,
  ): Promise<IdempotencyCheck>;
  save(
    userId: string,
    key: string,
    payloadHash: string,
    responseStatus: number,
    responseBody: unknown,
  ): Promise<void>;
}

export interface IdempotencyRecordRow {
  readonly payloadHash: string;
  readonly responseStatus: number;
  readonly responseBody: unknown;
}

/** Minimal Prisma surface used by the store, so tests can supply a fake. */
export interface IdempotencyDb {
  readonly idempotencyRecord: {
    findUnique(args: {
      where: { key_userId: { key: string; userId: string } };
    }): Promise<IdempotencyRecordRow | null>;
    create(args: {
      data: {
        userId: string;
        key: string;
        payloadHash: string;
        responseStatus: number;
        // JSON value; the generated client's `InputJsonValue` accepts it.
        responseBody: string | number | boolean | object;
      };
    }): Promise<unknown>;
  };
}

function assertKey(key: string): void {
  if (key.trim().length === 0 || key.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
    throw idempotencyKeyRequired();
  }
}

export class PrismaIdempotencyStore implements IdempotencyStore {
  private readonly db: IdempotencyDb;

  constructor(db: IdempotencyDb) {
    this.db = db;
  }

  async check(
    userId: string,
    key: string,
    payload: unknown,
  ): Promise<IdempotencyCheck> {
    assertKey(key);
    const payloadHash = hashPayload(payload);
    const existing = await this.db.idempotencyRecord.findUnique({
      where: { key_userId: { key, userId } },
    });
    if (existing === null) return { kind: "new", payloadHash };
    if (existing.payloadHash !== payloadHash) throw idempotencyKeyReused();
    return {
      kind: "replay",
      payloadHash,
      response: {
        status: existing.responseStatus,
        body: existing.responseBody,
      },
    };
  }

  async save(
    userId: string,
    key: string,
    payloadHash: string,
    responseStatus: number,
    responseBody: unknown,
  ): Promise<void> {
    assertKey(key);
    await this.db.idempotencyRecord.create({
      data: {
        userId,
        key,
        payloadHash,
        responseStatus,
        // Stored responses are plain JSON view models built by the use case.
        responseBody: (responseBody ?? {}) as object,
      },
    });
  }
}

/** Factory shaped for use inside a unit-of-work callback: `createIdempotencyStore(ctx.tx)`. */
export function createIdempotencyStore(tx: ReservationTx): IdempotencyStore {
  return new PrismaIdempotencyStore(tx);
}
