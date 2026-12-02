/**
 * Request schema for `POST /api/v1/reservations/{id}/no-show` (FR-060, NFR-003).
 *
 * The reason is Unicode free text, trimmed, 1 to 500 characters. The body is strict. Issues carry the field
 * path and a stable issue code only; the submitted value is never echoed.
 */
import { badRequest } from "@pantryloop/backend-common";
import { z } from "zod";

export const MAX_NO_SHOW_REASON_LENGTH = 500;

export const noShowBodySchema = z.strictObject({
  reason: z.string().trim().min(1).max(MAX_NO_SHOW_REASON_LENGTH),
});

export interface NoShowBody {
  readonly reason: string;
}

/** Parses the body or throws `VALIDATION_FAILED` with value-free issues. */
export function parseNoShowBody(input: unknown): NoShowBody {
  const result = noShowBodySchema.safeParse(input);
  if (!result.success) {
    const issues = result.error.issues.map((issue) => ({
      field: issue.path.map(String).join("."),
      code: issue.code,
    }));
    throw badRequest("The request body is not valid.", { issues });
  }
  return { reason: result.data.reason };
}
