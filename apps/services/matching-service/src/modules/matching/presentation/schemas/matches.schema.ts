import { z } from "zod";
import { cursorParam, limitParam, parseInput } from "./parse.ts";

/** Query of the two recommendation reads. Unknown keys are rejected. */
const pageQuerySchema = z.strictObject({
  limit: limitParam.optional(),
  cursor: cursorParam.optional(),
});

export interface ParsedPageQuery {
  readonly limit?: number;
  readonly cursor?: string;
}

/** Throws VALIDATION_FAILED (400) with paths only. */
export function parsePageQuery(query: unknown): ParsedPageQuery {
  const parsed = parseInput(pageQuerySchema, query);
  return {
    ...(parsed.limit !== undefined && { limit: parsed.limit }),
    ...(parsed.cursor !== undefined && { cursor: parsed.cursor }),
  };
}
