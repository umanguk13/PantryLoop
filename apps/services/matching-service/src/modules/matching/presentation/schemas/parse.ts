import { badRequest } from "@pantryloop/backend-common";
import { z } from "zod";

/**
 * Parses untrusted input at the boundary (NFR-003). On failure it throws VALIDATION_FAILED (400) whose
 * details hold field paths and Zod issue codes only. Submitted values, and Zod's messages (which can quote a
 * value or a key), never reach the response.
 */
export function parseInput<S extends z.ZodType>(
  schema: S,
  input: unknown,
): z.output<S> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  throw badRequest("The request is invalid.", {
    issues: result.error.issues.map((issue) => ({
      path: issue.path.map((part) => String(part)).join("."),
      code: issue.code,
    })),
  });
}

/** Cursor and similar opaque text. The cursor is validated again by its decoder. */
export const cursorParam = z.string().min(1).max(512);

/** Positive integer from a query string. Rejects empty text, signs, decimals and exponent forms. */
export const limitParam = z
  .string()
  .regex(/^\d{1,6}$/)
  .transform(Number)
  .pipe(z.number().int().min(1));

/** Finite decimal number from a query string. Rejects empty text, hex, exponent forms and "Infinity". */
export const numberParam = z
  .string()
  .regex(/^-?\d{1,15}(\.\d{1,15})?$/)
  .transform(Number)
  .pipe(z.number());

/** One value or a repeated key, each optionally comma separated, as a non-empty list of short codes. */
export const codeListParam = z
  .union([z.string(), z.array(z.string())])
  .transform((value) =>
    (Array.isArray(value) ? value : [value])
      .flatMap((part) => part.split(","))
      .map((part) => part.trim())
      .filter((part) => part.length > 0),
  )
  .pipe(z.array(z.string().min(1).max(100)).min(1).max(50));

/** UTC or offset ISO 8601 timestamp from a query string, as a Date. */
export const instantParam = z.iso
  .datetime({ offset: true })
  .transform((value) => new Date(value));
