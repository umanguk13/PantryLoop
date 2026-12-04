/**
 * Cursor pagination helpers (FR-074, NFR-007, integration contract section 18).
 *
 * A cursor is an opaque base64url string of a small JSON object. Clients never parse it. A cursor that
 * does not decode or validate is `VALIDATION_FAILED`, never a server error.
 */
import { badRequest } from "@pantryloop/backend-common";
import type { z } from "zod";

export interface Page<T> {
  readonly items: readonly T[];
  readonly nextCursor: string | null;
}

export interface PageLimits {
  readonly defaultLimit: number;
  readonly maxLimit: number;
}

/** The requested limit clamped to `[1, maxLimit]`, or the default when absent. */
export function resolveLimit(
  requested: number | undefined,
  limits: PageLimits,
): number {
  const value = requested ?? limits.defaultLimit;
  return Math.min(Math.max(1, Math.floor(value)), limits.maxLimit);
}

export function encodeCursor(value: Readonly<Record<string, string>>): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

export function decodeCursor<T>(
  raw: string | undefined,
  schema: z.ZodType<T>,
): T | undefined {
  if (raw === undefined) return undefined;
  const invalid = (): never => {
    throw badRequest("The cursor is not valid.", {
      issues: [{ field: "cursor", code: "invalid_cursor" }],
    });
  };
  let json: unknown;
  try {
    json = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
  } catch {
    return invalid();
  }
  const parsed = schema.safeParse(json);
  return parsed.success ? parsed.data : invalid();
}
