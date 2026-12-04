import { badRequest } from "@pantryloop/backend-common";
import type { MatchingPolicyCatalogConfig } from "../infrastructure/policy/policy-catalog-port.ts";
import { policyNotConfigured } from "../presentation/errors.ts";

/**
 * Cursor pagination helpers (NFR-007, integration contract section 18). Cursors are opaque base64url
 * strings. A malformed cursor is a client error (400), never a server error.
 */

/**
 * Resolves the page size from the configured engineering limits. A requested limit above the maximum is
 * reduced to the maximum. Unset limits fail the dependent request closed with POLICY_NOT_CONFIGURED.
 */
export function resolvePageLimit(
  requested: number | undefined,
  catalog: MatchingPolicyCatalogConfig,
): number {
  if (
    catalog.listDefaultLimit === undefined ||
    catalog.listMaxLimit === undefined
  ) {
    throw policyNotConfigured();
  }
  return Math.min(requested ?? catalog.listDefaultLimit, catalog.listMaxLimit);
}

export function encodeCursor(parts: readonly string[]): string {
  return Buffer.from(JSON.stringify(parts), "utf8").toString("base64url");
}

/** Decodes a cursor of exactly `size` string parts, or throws VALIDATION_FAILED. */
export function decodeCursor(cursor: string, size: number): string[] {
  try {
    const parsed: unknown = JSON.parse(
      Buffer.from(cursor, "base64url").toString("utf8"),
    );
    if (
      Array.isArray(parsed) &&
      parsed.length === size &&
      parsed.every((part) => typeof part === "string")
    ) {
      return parsed as string[];
    }
  } catch {
    // falls through to the error below
  }
  throw badRequest("The cursor is invalid.");
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isUuid = (value: string): boolean => UUID_PATTERN.test(value);

/** Decodes a `[isoTimestamp, uuid]` keyset cursor. */
export function decodeTimestampIdCursor(cursor: string): {
  readonly at: Date;
  readonly id: string;
} {
  const [iso, id] = decodeCursor(cursor, 2) as [string, string];
  const at = new Date(iso);
  if (Number.isNaN(at.getTime()) || !isUuid(id)) {
    throw badRequest("The cursor is invalid.");
  }
  return { at, id };
}

/** Decodes a `[offset]` cursor used for lists ranked in memory. */
export function decodeOffsetCursor(cursor: string): number {
  const [raw] = decodeCursor(cursor, 1) as [string];
  const offset = Number(raw);
  if (!/^\d{1,9}$/.test(raw) || !Number.isSafeInteger(offset)) {
    throw badRequest("The cursor is invalid.");
  }
  return offset;
}
