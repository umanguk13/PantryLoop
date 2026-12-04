// Pure template rendering (task 2.3, FR-020, FR-022). No I/O, no framework imports.
// Rendering throws only on a programmer error (a `{placeholder}` without a supplied
// value); validateTemplate rejects such a template before activation, so a stored
// active Template never throws at render time.

export interface TemplatePatterns {
  readonly titlePattern: string;
  readonly bodyPattern: string;
}

const PLACEHOLDER = /\{([A-Za-z][A-Za-z0-9]*)\}/g;

/** Names of every `{placeholder}` referenced by a pattern, in order of appearance. */
export function referencedPlaceholders(pattern: string): readonly string[] {
  return [...pattern.matchAll(PLACEHOLDER)].map((match) => match[1] ?? "");
}

/** True when the pattern contains a brace that is not part of a valid placeholder. */
export function hasMalformedBraces(pattern: string): boolean {
  return (
    pattern.replace(PLACEHOLDER, "").includes("{") ||
    pattern.replace(PLACEHOLDER, "").includes("}")
  );
}

function renderPattern(
  pattern: string,
  placeholders: Readonly<Record<string, string | number>>,
): string {
  return pattern.replace(PLACEHOLDER, (_token, name: string) => {
    const value = placeholders[name];
    if (value === undefined) {
      throw new Error(`Template references an unsupplied placeholder.`);
    }
    return String(value);
  });
}

/** Deterministic rendering of title and body from the active Template version. */
export function renderTemplate(
  template: TemplatePatterns,
  placeholders: Readonly<Record<string, string | number>>,
): { readonly title: string; readonly body: string } {
  return {
    title: renderPattern(template.titlePattern, placeholders),
    body: renderPattern(template.bodyPattern, placeholders),
  };
}
