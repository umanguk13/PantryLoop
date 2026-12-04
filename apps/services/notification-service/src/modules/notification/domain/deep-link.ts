// Pure Deep_Link construction (task 2.3, FR-024, FS-007). Fails closed: a pattern
// placeholder outside the allow-list, a free-text value, a query string or a fragment
// is rejected rather than rendered. No I/O, no framework imports.
import type { NotificationTypeDefinition } from "./notification-type-catalog.ts";

export interface DeepLinkRejected {
  readonly rejected: true;
  /** Stable machine reason; never carries the offending value (NFR-004). */
  readonly reason:
    | "PATTERN_NOT_ABSOLUTE"
    | "PATTERN_CARRIES_QUERY_OR_FRAGMENT"
    | "PLACEHOLDER_NOT_ALLOWED"
    | "PLACEHOLDER_VALUE_MISSING"
    | "PLACEHOLDER_VALUE_NOT_IDENTIFIER";
}

const rejected = (reason: DeepLinkRejected["reason"]): DeepLinkRejected => ({
  rejected: true,
  reason,
});

const PLACEHOLDER_SEGMENT = /^\{([A-Za-z][A-Za-z0-9]*)\}$/;
const LITERAL_SEGMENT = /^[a-z][a-z0-9-]*$/;
/** Identifier-shaped: UUIDs, prefixed ids, enum codes. Never free text (no whitespace). */
const IDENTIFIER_VALUE = /^[A-Za-z0-9._~-]{1,128}$/;

/**
 * Builds a Deep_Link from the type's fixed route pattern and identifier-shaped
 * placeholder values only (FR-024). Returns the link or a rejection, never throws.
 */
export function buildDeepLink(
  def: NotificationTypeDefinition,
  placeholders: Readonly<Record<string, string | number>>,
): string | DeepLinkRejected {
  const pattern = def.deepLinkPattern;
  if (!pattern.startsWith("/")) return rejected("PATTERN_NOT_ABSOLUTE");
  if (pattern.includes("?") || pattern.includes("#")) {
    return rejected("PATTERN_CARRIES_QUERY_OR_FRAGMENT");
  }
  const segments = pattern.slice(1).split("/");
  const resolved: string[] = [];
  for (const segment of segments) {
    const placeholder = PLACEHOLDER_SEGMENT.exec(segment);
    if (placeholder === null) {
      if (!LITERAL_SEGMENT.test(segment)) {
        return rejected("PLACEHOLDER_NOT_ALLOWED");
      }
      resolved.push(segment);
      continue;
    }
    const name = placeholder[1] ?? "";
    if (!def.allowedPlaceholderFields.has(name)) {
      return rejected("PLACEHOLDER_NOT_ALLOWED");
    }
    const value = placeholders[name];
    if (value === undefined) return rejected("PLACEHOLDER_VALUE_MISSING");
    const text = String(value);
    if (!IDENTIFIER_VALUE.test(text)) {
      return rejected("PLACEHOLDER_VALUE_NOT_IDENTIFIER");
    }
    resolved.push(text);
  }
  return `/${resolved.join("/")}`;
}
