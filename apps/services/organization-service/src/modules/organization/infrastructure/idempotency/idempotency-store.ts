/**
 * Idempotency store (FR-003, FR-004, NFR-006).
 *
 * Records are keyed by `(userId, key)` and hold a SHA-256 hash of the normalized request payload plus
 * the stored response. Use inside the unit of work so the record commits with the state change:
 *
 *   const check = await store.check(userId, key, body);
 *   if (check.kind === "replay") return check.response;   // no new write (FR-003)
 *   ...state change...
 *   await store.save(userId, key, check.payloadHash, 201, responseBody);
 *
 * A repeat with a different payload throws `IDEMPOTENCY_KEY_REUSED` (FR-004). Two concurrent first
 * uses collide on the primary key; the loser fails the transaction and, once retried, sees a replay.
 */
import { createHash } from "node:crypto";
import type { Prisma } from "../../../../generated/prisma/client.ts";
import {
  idempotencyKeyRequired,
  idempotencyKeyReused,
} from "../../presentation/errors.ts";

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

/** Minimal Prisma surface used by the store, so tests can supply a fake. */
export interface IdempotencyRecordRow {
  readonly payloadHash: string;
  readonly responseStatus: number;
  readonly responseBody: unknown;
}
export interface IdempotencyDb {
  readonly idempotencyRecord: {
    findUnique(args: {
      where: { userId_key: { userId: string; key: string } };
    }): Promise<IdempotencyRecordRow | null>;
    create(args: {
      data: {
        userId: string;
        key: string;
        payloadHash: string;
        responseStatus: number;
        responseBody: Prisma.InputJsonValue;
      };
    }): Promise<unknown>;
  };
}

/** Canonical JSON: object keys sorted, `undefined` members dropped, strings NFC-normalized. */
export function canonicalize(value: unknown): string {
  const normalize = (node: unknown): unknown => {
    if (typeof node === "string") return node.normalize("NFC");
    if (Array.isArray(node))
      return node.map((item) => (item === undefined ? null : normalize(item)));
    if (node instanceof Date) return node.toISOString();
    if (node !== null && typeof node === "object") {
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(node).sort()) {
        const child = (node as Record<string, unknown>)[key];
        if (child !== undefined) out[key.normalize("NFC")] = normalize(child);
      }
      return out;
    }
    return node;
  };
  return JSON.stringify(normalize(value)) ?? "null";
}

/** SHA-256 (hex) of the canonical form of the payload. Key order and absent fields do not matter. */
export function hashPayload(payload: unknown): string {
  return createHash("sha256")
    .update(canonicalize(payload), "utf8")
    .digest("hex");
}

function assertKey(key: string): void {
  if (key.trim().length === 0 || key.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
    throw idempotencyKeyRequired();
  }
}

export class PrismaIdempotencyStore implements IdempotencyStore {
  private readonly db: IdempotencyDb;

  public constructor(db: IdempotencyDb) {
    this.db = db;
  }

  public async check(
    userId: string,
    key: string,
    payload: unknown,
  ): Promise<IdempotencyCheck> {
    assertKey(key);
    const payloadHash = hashPayload(payload);
    const existing = await this.db.idempotencyRecord.findUnique({
      where: { userId_key: { userId, key } },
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

  public async save(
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
        responseBody: responseBody as Prisma.InputJsonValue,
      },
    });
  }
}
