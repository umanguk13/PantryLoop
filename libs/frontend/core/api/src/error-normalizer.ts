// Error_Normalizer (Requirement 19). Pure functions, no Angular, HTTP client or storage import.
// Identical input gives identical output on every platform (19.6). Nothing here logs, and nothing throws.
import type {
  ApiError,
  ApiErrorKind,
} from "@pantryloop/frontend/shared/models";

/** Requirement 19.3: stable Gateway code to one distinct kind. */
export const ERROR_CODE_KINDS: Readonly<Record<string, ApiErrorKind>> =
  Object.freeze({
    UNAUTHENTICATED: "unauthenticated",
    TOKEN_EXPIRED: "tokenExpired",
    FORBIDDEN: "forbidden",
    ORGANIZATION_SUSPENDED: "organizationSuspended",
    NOT_FOUND: "notFound",
    VALIDATION_FAILED: "validation",
    RATE_LIMITED: "rateLimited",
    PAYLOAD_TOO_LARGE: "payloadTooLarge",
    UPSTREAM_UNAVAILABLE: "upstreamUnavailable",
    UPSTREAM_TIMEOUT: "upstreamTimeout",
    AUTH_PROVIDER_UNAVAILABLE: "authProviderUnavailable",
    BAD_REQUEST: "badRequest",
    INTERNAL_ERROR: "internal",
  });

/** Failures that are not an HTTP error envelope (Requirement 19.2). */
export type NonEnvelopeFailureKind =
  "network" | "timeout" | "cancelled" | "contract";

/**
 * Client-side codes for failures that carry no server code. They are fixed per kind and are
 * never derived from the response, so no code is fabricated from partial or absent data.
 */
export const CLIENT_FAILURE_CODES: Readonly<
  Record<NonEnvelopeFailureKind, string>
> = Object.freeze({
  network: "CLIENT_NETWORK_FAILURE",
  timeout: "CLIENT_TIMEOUT",
  cancelled: "CLIENT_CANCELLED",
  contract: "CLIENT_CONTRACT_VIOLATION",
});

const RETRYABLE_KINDS: ReadonlySet<ApiErrorKind> = new Set<ApiErrorKind>([
  "rateLimited",
  "upstreamUnavailable",
  "upstreamTimeout",
  "authProviderUnavailable",
  "network",
  "timeout",
]);

const CORRELATION_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;
/** Upper bound on a surfaced Retry-After, so a hostile header cannot park the UI for days. */
const MAX_RETRY_AFTER_SECONDS = 86_400;

export const errorI18nKey = (kind: ApiErrorKind): string => `ui.errors.${kind}`;

type SafeDetailValue = string | number | boolean | readonly string[];
type SafeDetails = Readonly<Record<string, SafeDetailValue>>;
type ValidationIssue = { readonly path: string; readonly message: string };

export interface HttpErrorInput {
  readonly status: number;
  /** Parsed response body (or undefined when empty or unparseable). */
  readonly body?: unknown;
  /** Value of the `x-correlation-id` response header, used when the body carries none. */
  readonly correlationIdHeader?: string | null | undefined;
  /** Raw `Retry-After` response header value. */
  readonly retryAfterHeader?: string | null | undefined;
  /** Injectable clock (epoch ms) for HTTP-date `Retry-After` values. Defaults to `Date.now()`. */
  readonly now?: number | undefined;
}

export interface NonEnvelopeFailureInput {
  readonly kind: NonEnvelopeFailureKind;
  readonly status?: number | undefined;
  readonly correlationIdHeader?: string | null | undefined;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const validCorrelationId = (value: unknown): string | undefined =>
  typeof value === "string" && CORRELATION_ID_PATTERN.test(value)
    ? value
    : undefined;

const validStatus = (value: unknown): number | undefined =>
  typeof value === "number" &&
  Number.isInteger(value) &&
  value >= 100 &&
  value <= 599
    ? value
    : undefined;

/** Parses delta-seconds or an HTTP-date. Returns whole seconds >= 0, or undefined when invalid. */
export const parseRetryAfter = (
  header: string | null | undefined,
  now: number = Date.now(),
): number | undefined => {
  if (typeof header !== "string") return undefined;
  const value = header.trim();
  if (value === "") return undefined;
  if (/^\d{1,9}$/.test(value))
    return Math.min(Number(value), MAX_RETRY_AFTER_SECONDS);
  // Only the IMF-fixdate form; Date.parse alone also accepts strings such as "-5".
  if (
    !/^[A-Za-z]{3}, \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(value)
  )
    return undefined;
  const at = Date.parse(value);
  if (Number.isNaN(at) || !Number.isFinite(now)) return undefined;
  return Math.min(
    Math.max(0, Math.ceil((at - now) / 1000)),
    MAX_RETRY_AFTER_SECONDS,
  );
};

const isSafeDetailValue = (value: unknown): value is SafeDetailValue =>
  typeof value === "string" ||
  typeof value === "boolean" ||
  (typeof value === "number" && Number.isFinite(value)) ||
  (Array.isArray(value) && value.every((entry) => typeof entry === "string"));

/** Keeps only entries matching Record<string, string | number | boolean | string[]> (Requirement 19.5). */
export const sanitizeDetails = (details: unknown): SafeDetails | undefined => {
  try {
    if (!isRecord(details)) return undefined;
    const entries: [string, SafeDetailValue][] = [];
    for (const [key, value] of Object.entries(details)) {
      if (isSafeDetailValue(value)) {
        entries.push([
          key,
          Array.isArray(value)
            ? Object.freeze([...(value as string[])])
            : value,
        ]);
      }
    }
    // fromEntries defines own properties, so a "__proto__" key cannot reach the prototype.
    return entries.length === 0
      ? undefined
      : Object.freeze(Object.fromEntries(entries));
  } catch {
    return undefined;
  }
};

/** Reduces `details.issues` to entries of exactly { path, message } strings (VALIDATION_FAILED only). */
export const sanitizeIssues = (
  details: unknown,
): readonly ValidationIssue[] | undefined => {
  try {
    if (!isRecord(details)) return undefined;
    const raw = details["issues"];
    if (!Array.isArray(raw)) return undefined;
    const issues: ValidationIssue[] = [];
    for (const entry of raw as unknown[]) {
      if (
        isRecord(entry) &&
        typeof entry["path"] === "string" &&
        typeof entry["message"] === "string"
      ) {
        issues.push(
          Object.freeze({ path: entry["path"], message: entry["message"] }),
        );
      }
    }
    return issues.length === 0 ? undefined : Object.freeze(issues);
  } catch {
    return undefined;
  }
};

const build = (
  kind: ApiErrorKind,
  code: string,
  extra: {
    status?: number | undefined;
    correlationId?: string | undefined;
    retryAfterSeconds?: number | undefined;
    details?: SafeDetails | undefined;
    issues?: readonly ValidationIssue[] | undefined;
  },
): ApiError => ({
  kind,
  code,
  ...(extra.status === undefined ? {} : { status: extra.status }),
  ...(extra.correlationId === undefined
    ? {}
    : { correlationId: extra.correlationId }),
  retryable: RETRYABLE_KINDS.has(kind),
  ...(extra.retryAfterSeconds === undefined
    ? {}
    : { retryAfterSeconds: extra.retryAfterSeconds }),
  ...(extra.details === undefined ? {} : { details: extra.details }),
  ...(extra.issues === undefined ? {} : { issues: extra.issues }),
  i18nKey: errorI18nKey(kind),
});

/** Builds the ApiError for a network failure, timeout, cancellation or contract violation. */
export const normalizeNonEnvelopeFailure = (
  input: NonEnvelopeFailureInput,
): ApiError => {
  let kind: NonEnvelopeFailureKind = "contract";
  try {
    if (input.kind in CLIENT_FAILURE_CODES) kind = input.kind;
    return build(kind, CLIENT_FAILURE_CODES[kind], {
      status: validStatus(input.status),
      correlationId: validCorrelationId(input.correlationIdHeader),
    });
  } catch {
    return build("contract", CLIENT_FAILURE_CODES.contract, {});
  }
};

/**
 * Converts an HTTP error response into an ApiError. A body that is not the shared error
 * envelope `{ error: { code, message, correlationId?, details? } }` becomes kind "contract".
 * Never throws.
 */
export const normalizeHttpError = (input: HttpErrorInput): ApiError => {
  try {
    const status = validStatus(input.status);
    const headerCorrelationId = validCorrelationId(input.correlationIdHeader);
    const body = input.body;
    const envelope = isRecord(body) ? body["error"] : undefined;
    if (
      !isRecord(envelope) ||
      typeof envelope["code"] !== "string" ||
      envelope["code"] === "" ||
      typeof envelope["message"] !== "string"
    ) {
      return normalizeNonEnvelopeFailure({
        kind: "contract",
        status,
        correlationIdHeader: headerCorrelationId,
      });
    }
    const code = envelope["code"];
    const kind: ApiErrorKind = Object.hasOwn(ERROR_CODE_KINDS, code)
      ? (ERROR_CODE_KINDS[code] as ApiErrorKind)
      : "unknown";
    const rawDetails = envelope["details"];
    const issues =
      kind === "validation" ? sanitizeIssues(rawDetails) : undefined;
    return build(kind, code, {
      status,
      correlationId:
        validCorrelationId(envelope["correlationId"]) ?? headerCorrelationId,
      retryAfterSeconds:
        kind === "rateLimited"
          ? parseRetryAfter(input.retryAfterHeader, input.now)
          : undefined,
      details: sanitizeDetails(rawDetails),
      issues,
    });
  } catch {
    return build("contract", CLIENT_FAILURE_CODES.contract, {});
  }
};
