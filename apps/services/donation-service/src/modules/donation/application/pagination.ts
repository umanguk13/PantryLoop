import { badRequest } from "@pantryloop/backend-common";

/**
 * Cursor pagination helpers (FR-100, FR-104). Cursors are opaque base64url strings. A malformed cursor
 * is a client error, never a server error.
 */

export interface PageLimits {
  readonly defaultLimit: number | undefined;
  readonly maxLimit: number | undefined;
}

/**
 * Resolves the page size from the configured engineering limits. A requested limit above the maximum is
 * reduced to the maximum. Returns undefined when either limit is not configured, so the caller fails closed.
 */
export function resolveLimit(
  requested: number | undefined,
  limits: PageLimits,
): number | undefined {
  if (limits.defaultLimit === undefined || limits.maxLimit === undefined) {
    return undefined;
  }
  return Math.min(requested ?? limits.defaultLimit, limits.maxLimit);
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
