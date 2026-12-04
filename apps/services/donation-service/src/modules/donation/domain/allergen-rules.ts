/**
 * Allergen declaration consistency (FR-027). Pure: no framework or ORM imports.
 */

export type AllergenMode = "LISTED" | "NONE_DECLARED" | "UNKNOWN";

export interface AllergenIssue {
  readonly field: "allergenMode" | "allergenCodes";
  readonly code:
    | "INVALID_MODE"
    | "EMPTY_LIST"
    | "UNEXPECTED_CODES"
    | "DUPLICATE_CODES"
    | "INVALID_CODE";
}

export type AllergenValidation =
  | {
      readonly ok: true;
      readonly mode: AllergenMode;
      readonly codes: readonly string[];
    }
  | { readonly ok: false; readonly issues: readonly AllergenIssue[] };

const MODES: readonly string[] = ["LISTED", "NONE_DECLARED", "UNKNOWN"];

/**
 * LISTED requires a non-empty list of distinct codes. NONE_DECLARED and UNKNOWN
 * require an empty list. Catalog membership is checked elsewhere, using the
 * configured catalog (FR-026/FR-029 style), so no policy value lives here.
 */
export function validateAllergenDeclaration(input: {
  readonly mode: unknown;
  readonly codes: readonly unknown[];
}): AllergenValidation {
  if (typeof input.mode !== "string" || !MODES.includes(input.mode)) {
    return {
      ok: false,
      issues: [{ field: "allergenMode", code: "INVALID_MODE" }],
    };
  }
  const mode = input.mode as AllergenMode;
  const issues: AllergenIssue[] = [];

  if (mode === "LISTED") {
    if (input.codes.length === 0) {
      issues.push({ field: "allergenCodes", code: "EMPTY_LIST" });
    } else if (
      input.codes.some((c) => typeof c !== "string" || c.trim().length === 0)
    ) {
      issues.push({ field: "allergenCodes", code: "INVALID_CODE" });
    } else if (new Set(input.codes).size !== input.codes.length) {
      issues.push({ field: "allergenCodes", code: "DUPLICATE_CODES" });
    }
  } else if (input.codes.length > 0) {
    issues.push({ field: "allergenCodes", code: "UNEXPECTED_CODES" });
  }

  if (issues.length > 0) {
    return { ok: false, issues };
  }
  return { ok: true, mode, codes: input.codes as readonly string[] };
}
