const STATIC_INTERNAL_PATHS = new Set([
  "organizations",
  "donations",
  "marketplace",
  "reservations",
  "fulfillment",
  "delivery-operations",
]);
const ORGANIZATION_LINKS = new Set([
  "/organizations/profile",
  "/organizations/members",
  "/organizations/verification",
  "/organizations/review",
]);
/**
 * Only currently registered static feature paths are actionable. Dynamic resource links remain
 * disabled until those feature routes can resolve them instead of showing the not-found page.
 */
export function safeInternalLink(value: string): string | null {
  if (ORGANIZATION_LINKS.has(value)) return value;
  if (
    !value.startsWith("/") ||
    value.startsWith("//") ||
    /[\\?#%<>]/.test(value) ||
    [...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 0x20 || code === 0x7f;
    })
  ) {
    return null;
  }
  return STATIC_INTERNAL_PATHS.has(value.slice(1)) ? value : null;
}
