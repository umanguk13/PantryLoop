/**
 * Public-label guard (FR-043). Pure: no framework or ORM imports.
 *
 * A public or locality label must not contain the normalized exact address line or the postal
 * code verbatim. Comparison is case-, accent-, punctuation- and whitespace-insensitive.
 */

export interface PrivateAddressText {
  readonly addressLine: string;
  readonly postalCode: string;
}

export type LabelGuardResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: "PUBLIC_LABEL_CONTAINS_PRIVATE_DATA" };

/** Lowercase, strip accents, replace punctuation with spaces and collapse whitespace. */
export function normalizeAddressText(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function containsPhrase(
  normalizedLabel: string,
  normalizedNeedle: string,
): boolean {
  if (normalizedNeedle.length === 0) {
    return false;
  }
  return ` ${normalizedLabel} `.includes(` ${normalizedNeedle} `);
}

/** Postal codes are matched with separators removed, so "380 015" and "380015" are the same. */
function containsCompact(
  normalizedLabel: string,
  normalizedNeedle: string,
): boolean {
  const needle = normalizedNeedle.replace(/ /g, "");
  return (
    needle.length > 0 && normalizedLabel.replace(/ /g, "").includes(needle)
  );
}

export function checkPublicLabel(
  label: string,
  priv: PrivateAddressText,
): LabelGuardResult {
  const normalizedLabel = normalizeAddressText(label);
  const leaks =
    containsPhrase(normalizedLabel, normalizeAddressText(priv.addressLine)) ||
    containsCompact(normalizedLabel, normalizeAddressText(priv.postalCode));
  return leaks
    ? { ok: false, code: "PUBLIC_LABEL_CONTAINS_PRIVATE_DATA" }
    : { ok: true };
}
