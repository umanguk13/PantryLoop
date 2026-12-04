// Pure Template validation (task 2.4, FR-021, FR-024, PRV-002). Runs once at Template
// creation/update, before activation. Combines the per-type placeholder allow-list check,
// malformed-pattern checks, a Deep_Link construction check and a private-data-guard pass
// over a rendered example built from placeholder-shaped dummy values. No I/O.
import { findPrivateData } from "@pantryloop/contracts";
import { buildDeepLink } from "./deep-link.ts";
import type { NotificationTypeDefinition } from "./notification-type-catalog.ts";
import {
  hasMalformedBraces,
  referencedPlaceholders,
  renderTemplate,
} from "./template-rendering.ts";
import type { TemplatePatterns } from "./template-rendering.ts";

export type ValidationResult =
  | { readonly valid: true }
  | {
      /** Stable machine reasons; never the offending value (NFR-004, FS-014). */
      readonly valid: false;
      readonly reasons: readonly string[];
    };

const MAX_PATTERN_LENGTH = 500;

/** Identifier-shaped dummy value used to render the validation example. */
export function dummyPlaceholderValue(name: string): string {
  return /id$/i.test(name)
    ? "00000000-0000-4000-8000-000000000000"
    : "sample-value";
}

export function dummyPlaceholders(
  def: NotificationTypeDefinition,
): Readonly<Record<string, string>> {
  return Object.fromEntries(
    [...def.allowedPlaceholderFields].map((name) => [
      name,
      dummyPlaceholderValue(name),
    ]),
  );
}

export function validateTemplate(
  def: NotificationTypeDefinition,
  template: TemplatePatterns,
): ValidationResult {
  const reasons: string[] = [];
  for (const [field, pattern] of [
    ["titlePattern", template.titlePattern],
    ["bodyPattern", template.bodyPattern],
  ] as const) {
    if (pattern.trim() === "") reasons.push(`${field}: EMPTY`);
    if (pattern.length > MAX_PATTERN_LENGTH) {
      reasons.push(`${field}: TOO_LONG`);
    }
    if (hasMalformedBraces(pattern)) {
      reasons.push(`${field}: MALFORMED_PLACEHOLDER`);
    }
    for (const name of referencedPlaceholders(pattern)) {
      if (!def.allowedPlaceholderFields.has(name)) {
        reasons.push(`${field}: PLACEHOLDER_NOT_ALLOWED`);
      }
    }
  }
  if (reasons.length > 0) return { valid: false, reasons };

  // Render an example from dummy values and scan it, together with the placeholder
  // names themselves, through the shared private-data guard (PRV-002).
  const placeholders = dummyPlaceholders(def);
  const rendered = renderTemplate(template, placeholders);
  const deepLink = buildDeepLink(def, placeholders);
  if (typeof deepLink !== "string") {
    reasons.push(`deepLinkPattern: ${deepLink.reason}`);
  }
  const findings = findPrivateData({
    title: rendered.title,
    body: rendered.body,
    ...(typeof deepLink === "string" && { deepLink }),
    placeholders,
  });
  for (const finding of findings) {
    reasons.push(`privateData: ${finding.reason}`);
  }
  return reasons.length > 0 ? { valid: false, reasons } : { valid: true };
}
