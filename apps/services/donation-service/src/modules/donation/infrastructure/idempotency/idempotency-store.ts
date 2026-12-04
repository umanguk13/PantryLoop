import { createHash } from "node:crypto";
import { idempotencyKeyReused } from "../../presentation/errors.ts";
import type { SqlTransaction } from "../prisma/unit-of-work.ts";

/**
 * Idempotency store (FR-003, FR-004, NFR-006). Records are keyed by `(donorOrganizationId, key)` in
 * `donation_idempotency_record` and carry a SHA-256 hash of the normalized request payload.
 *
 * Use inside the unit-of-work transaction: `lookup` takes a transaction-scoped advisory lock on the key, so a
 * concurrent request with the same key waits for the first one to commit and then replays its response.
 */

/** Canonical JSON: object keys sorted, `undefined` object members dropped. Array order is kept. */
export function canonicalize(value: unknown): string {
  if (value === null) return "null";
  switch (typeof value) {
    case "string":
    case "boolean":
      return JSON.stringify(value);
    case "number":
      if (!Number.isFinite(value)) {
        throw new TypeError("Payload contains a non-finite number");
      }
      // Normalizes -0 to 0 as well.
      return JSON.stringify(Object.is(value, -0) ? 0 : value);
    case "object": {
      if (Array.isArray(value)) {
        return `[${value
          .map((item) => (item === undefined ? "null" : canonicalize(item)))
          .join(",")}]`;
      }
      if (value instanceof Date) return JSON.stringify(value.toISOString());
      const record = value as Record<string, unknown>;
      const members = Object.keys(record)
        .filter((key) => record[key] !== undefined)
        .sort()
        .map((key) => `${JSON.stringify(key)}:${canonicalize(record[key])}`);
      return `{${members.join(",")}}`;
    }
    default:
      throw new TypeError(`Payload contains an unsupported ${typeof value}`);
  }
}

/** Hex SHA-256 of the canonical JSON of `payload`. Equal for payloads that differ only in key order. */
export function hashPayload(payload: unknown): string {
  return createHash("sha256")
    .update(canonicalize(payload), "utf8")
    .digest("hex");
}

export interface IdempotencyIdentity {
  readonly donorOrganizationId: string;
  readonly userId: string;
  readonly key: string;
}

export interface IdempotentResponse {
  readonly status: number;
  readonly body: unknown;
}

export type IdempotencyLookup =
  | { readonly outcome: "MISS" }
  | { readonly outcome: "REPLAY"; readonly response: IdempotentResponse };

interface StoredRecord {
  user_id: string;
  payload_hash: string;
  response_status: number;
  response_body: unknown;
}

export class IdempotencyStore {
  private readonly tx: SqlTransaction;

  constructor(tx: SqlTransaction) {
    this.tx = tx;
  }

  /**
   * Returns REPLAY with the stored response for an identical repeat, MISS when the key is new. Throws
   * `IDEMPOTENCY_KEY_REUSED` (422) when the key exists with a different payload or for a different user.
   */
  async lookup(
    identity: IdempotencyIdentity,
    payload: unknown,
  ): Promise<IdempotencyLookup> {
    const { donorOrganizationId, key } = identity;
    // pg_advisory_xact_lock returns void, which Prisma cannot deserialize, so select a constant instead.
    await this.tx
      .$queryRaw`SELECT 1 AS "locked" FROM (SELECT pg_advisory_xact_lock(hashtextextended(${`donation-idempotency:${donorOrganizationId}:${key}`}, 0))) AS "lock"`;
    const rows = await this.tx.$queryRaw<
      StoredRecord[]
    >`SELECT "user_id", "payload_hash", "response_status", "response_body"
      FROM "donation"."donation_idempotency_record"
      WHERE "donor_organization_id" = ${donorOrganizationId}::uuid AND "key" = ${key}`;
    const row = rows[0];
    if (row === undefined) return { outcome: "MISS" };
    if (
      row.user_id !== identity.userId ||
      row.payload_hash !== hashPayload(payload)
    ) {
      throw idempotencyKeyReused();
    }
    return {
      outcome: "REPLAY",
      response: { status: row.response_status, body: row.response_body },
    };
  }

  /** Stores the response in the same transaction as the write. Returns false when the key already existed. */
  async save(
    identity: IdempotencyIdentity,
    payload: unknown,
    response: IdempotentResponse,
  ): Promise<boolean> {
    const rows = await this.tx.$queryRaw<
      { key: string }[]
    >`INSERT INTO "donation"."donation_idempotency_record" ("key", "user_id", "donor_organization_id", "payload_hash", "response_status", "response_body")
      VALUES (${identity.key}, ${identity.userId}, ${identity.donorOrganizationId}::uuid, ${hashPayload(payload)}, ${response.status}::int, ${JSON.stringify(response.body)}::jsonb)
      ON CONFLICT ("donor_organization_id", "key") DO NOTHING
      RETURNING "key"`;
    return rows.length === 1;
  }

  /**
   * Runs `work` once per key. A repeat with an identical payload returns the stored response and does not
   * call `work`, so no second donation, history row, audit event or outbox event is written.
   */
  async execute(
    identity: IdempotencyIdentity,
    payload: unknown,
    work: () => Promise<IdempotentResponse>,
  ): Promise<{ response: IdempotentResponse; replayed: boolean }> {
    const found = await this.lookup(identity, payload);
    if (found.outcome === "REPLAY") {
      return { response: found.response, replayed: true };
    }
    const response = await work();
    await this.save(identity, payload, response);
    return { response, replayed: false };
  }
}
