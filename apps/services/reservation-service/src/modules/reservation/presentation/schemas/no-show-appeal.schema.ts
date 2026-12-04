/**
 * Request schemas for the no-show appeal routes (FR-062, FR-063, NFR-003, NFR-008).
 * Bodies are strict. Issues carry the field path and a stable issue code only, never the submitted value.
 */
import { badRequest } from "@pantryloop/backend-common";
import { z } from "zod";

export const MAX_APPEAL_STATEMENT_LENGTH = 2000;

const appealBodySchema = z.strictObject({
  statement: z.string().trim().min(1).max(MAX_APPEAL_STATEMENT_LENGTH),
});

const resolveBodySchema = z.strictObject({
  decision: z.enum(["uphold", "overturn"]),
});

function fail(error: z.ZodError): never {
  const issues = error.issues.map((issue) => ({
    field: issue.path.map(String).join("."),
    code: issue.code,
  }));
  throw badRequest("The request body is not valid.", { issues });
}

export function parseAppealBody(input: unknown): { statement: string } {
  const result = appealBodySchema.safeParse(input);
  if (!result.success) return fail(result.error);
  return { statement: result.data.statement };
}

export function parseResolveBody(input: unknown): {
  decision: "uphold" | "overturn";
} {
  const result = resolveBodySchema.safeParse(input);
  if (!result.success) return fail(result.error);
  return { decision: result.data.decision };
}
