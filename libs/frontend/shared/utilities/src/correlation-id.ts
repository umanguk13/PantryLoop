const HEX = "0123456789abcdef";

/**
 * Generate a correlation ID for the `x-correlation-id` header. Uses
 * `crypto.randomUUID` when present, otherwise `crypto.getRandomValues`.
 * The value is opaque and carries no user data.
 */
export function generateCorrelationId(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c === undefined) {
    throw new Error(
      "A Web Crypto implementation is required to generate correlation IDs",
    );
  }
  if (typeof c.randomUUID === "function") return c.randomUUID();
  const bytes = c.getRandomValues(new Uint8Array(16));
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  let out = "";
  bytes.forEach((b, i) => {
    if (i === 4 || i === 6 || i === 8 || i === 10) out += "-";
    out += HEX.charAt(b >> 4) + HEX.charAt(b & 0x0f);
  });
  return out;
}
