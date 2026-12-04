export const REDACTED = "[REDACTED]";

/** Normalised (lower-case, letters and digits only) key fragments that are always redacted. */
const SENSITIVE_KEY =
  /(authorization|cookie|token|secret|password|passwd|apikey|otp|credential|signature|address|street|phone|mobile|email|contact|private(lat|lng|lon|location|coord)|exact(lat|lng|lon|location|coord))/;

/** The apostrophe is a valid local-part character (`o'brien@x.com`, `'@a.aa`), so only the domain excludes it. */
const EMAIL = /[^\s@"]+@[^\s@"']+\.[^\s@"']+/g;
const BEARER = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
/** `password=abc`, `token: abc` inside free text (for example error messages). */
const KEY_VALUE =
  /\b(password|passwd|pwd|secret|token|api[_-]?key|otp|authorization)\s*[=:]\s*[^\s,;&"']+/gi;
const JWT = /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g;
const PHONE = /(?<![\w.])\+\d[\d\s-]{8,}\d(?!\w)/g;
const URL_CREDENTIALS = /(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi;
/** Street-address-like text: a house number, a few words, then a street or locality word. */
const ADDRESS =
  /\b\d{1,5}[A-Za-z]?(?:[-/]\d+)?,?\s+(?:[A-Za-z0-9.'-]+\s+){0,4}(?:road|rd|street|st|lane|ln|marg|chowk|nagar|society|colony|apartments?|flat|sector|avenue|ave|highway)\b\.?/gi;

const MAX_DEPTH = 8;

const normaliseKey = (key: string): string =>
  key.toLowerCase().replace(/[^a-z0-9]/g, "");

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY.test(normaliseKey(key));
}

/** Mask tokens, emails, phone numbers, addresses and URL credentials inside free text. */
export function redactString(value: string): string {
  return value
    .replace(URL_CREDENTIALS, `$1${REDACTED}@`)
    .replace(KEY_VALUE, `$1=${REDACTED}`)
    .replace(BEARER, `Bearer ${REDACTED}`)
    .replace(JWT, REDACTED)
    .replace(EMAIL, REDACTED)
    .replace(PHONE, REDACTED)
    .replace(ADDRESS, REDACTED);
}

/**
 * Return a deep copy that is safe to log or send to telemetry. Sensitive keys
 * lose their value, strings are scrubbed, errors are reduced to name and
 * message, and depth and cycles are bounded. The input is never mutated.
 */
export function redact(value: unknown): unknown {
  return walk(value, 0, new WeakSet<object>());
}

function walk(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (typeof value === "string") return redactString(value);
  if (value === null || typeof value !== "object") {
    return typeof value === "function" || typeof value === "symbol"
      ? undefined
      : value;
  }
  if (depth >= MAX_DEPTH) return "[TRUNCATED]";
  if (seen.has(value)) return "[CIRCULAR]";
  seen.add(value);
  if (value instanceof Error) {
    // No stack: stacks can embed paths and values.
    return { name: value.name, message: redactString(value.message) };
  }
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) {
    return value.map((item) => walk(item, depth + 1, seen));
  }
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    out[key] = isSensitiveKey(key) ? REDACTED : walk(child, depth + 1, seen);
  }
  return out;
}
