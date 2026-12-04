/**
 * Idempotency payload hashing (FR-009, FR-010).
 *
 * Same mechanism as PL-003: the request payload is normalized to a canonical JSON form and hashed
 * with SHA-256. Equal payloads (ignoring key order, absent fields and Unicode composition) give the
 * same hash, so a repeat with the same `(userId, key)` replays; a different hash is a key reuse.
 * Pure: no framework or ORM imports.
 */
import { createHash } from "node:crypto";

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

/** SHA-256 (hex) of the canonical form of the payload. */
export function hashPayload(payload: unknown): string {
  return createHash("sha256")
    .update(canonicalize(payload), "utf8")
    .digest("hex");
}
