/**
 * Capability code catalog port (FR-036).
 *
 * The Product Owner has not supplied the catalogs (OD-09), so the default implementation accepts
 * any well-formed code. The pattern and size limit match the `NgoCapabilitiesChanged` contract, so
 * an accepted set can always be published. When OD-09 is resolved, supply another implementation
 * of this port that also checks membership in the catalog; no caller changes.
 */

/** Same shape the event contract allows for one code. */
export const CAPABILITY_CODE_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;
/** Same cap the event contract allows for one set. */
export const CAPABILITY_MAX_CODES = 200;

export type CapabilityCatalogViolation =
  "TOO_MANY_CODES" | "MALFORMED_CODE" | "DUPLICATE_CODE" | "UNKNOWN_CODE";

export type CapabilityCatalogResult =
  | { readonly valid: true }
  | { readonly valid: false; readonly violation: CapabilityCatalogViolation };

export interface CapabilityCatalog {
  validate(codes: readonly string[]): CapabilityCatalogResult;
}

/** Well-formed codes only, until OD-09 supplies the catalog. */
export function createWellFormedCapabilityCatalog(): CapabilityCatalog {
  return {
    validate(codes) {
      if (codes.length > CAPABILITY_MAX_CODES) {
        return { valid: false, violation: "TOO_MANY_CODES" };
      }
      const seen = new Set<string>();
      for (const code of codes) {
        if (!CAPABILITY_CODE_PATTERN.test(code)) {
          return { valid: false, violation: "MALFORMED_CODE" };
        }
        if (seen.has(code)) {
          return { valid: false, violation: "DUPLICATE_CODE" };
        }
        seen.add(code);
      }
      return { valid: true };
    },
  };
}
