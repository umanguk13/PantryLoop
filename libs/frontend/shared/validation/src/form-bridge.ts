import type { z } from "zod";

/**
 * Framework-free contract used by shared/forms (task 14).
 * Field path (dot-joined, e.g. "items.0.name") -> translation message key.
 */
export type FieldErrors = Readonly<Record<string, string>>;

/** Shape of a VALIDATION_FAILED issue (same as ApiError.issues entries). */
export interface ServerValidationIssue {
  readonly path: string;
  readonly message: string;
}

export type FormValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly errors: FieldErrors };

/** Path used for issues that apply to the whole form. */
export const FORM_LEVEL_PATH = "";

/**
 * Validates a form value with a Zod schema. Schema messages are translation keys.
 * The first message per path wins.
 */
export function validateWithSchema<T>(
  schema: z.ZodType<T>,
  input: unknown,
): FormValidationResult<T> {
  const result = schema.safeParse(input);
  if (result.success) return { ok: true, value: result.data };
  return {
    ok: false,
    errors: toFieldErrors(
      result.error.issues.map((i) => ({
        path: i.path.map(String).join("."),
        message: i.message,
      })),
    ),
  };
}

/** Maps VALIDATION_FAILED issues to field errors. The first message per path wins. */
export function mapIssuesToFieldErrors(
  issues: readonly ServerValidationIssue[] | undefined,
): FieldErrors {
  return toFieldErrors(issues ?? []);
}

function toFieldErrors(issues: readonly ServerValidationIssue[]): FieldErrors {
  const out: Record<string, string> = Object.create(null) as Record<
    string,
    string
  >;
  for (const issue of issues) {
    if (!(issue.path in out)) out[issue.path] = issue.message;
  }
  return out;
}
