// Small pure helpers over the model types. No Angular, HTTP or storage import.
import type {
  ApiError,
  ApiErrorKind,
  AuthState,
  Page,
  PlatformRole,
} from "./models.ts";

export const API_ERROR_KINDS: readonly ApiErrorKind[] = [
  "unauthenticated",
  "tokenExpired",
  "forbidden",
  "organizationSuspended",
  "notFound",
  "validation",
  "badRequest",
  "internal",
  "rateLimited",
  "payloadTooLarge",
  "upstreamUnavailable",
  "upstreamTimeout",
  "authProviderUnavailable",
  "network",
  "timeout",
  "cancelled",
  "contract",
  "unknown",
];

export const PLATFORM_ROLES: readonly PlatformRole[] = [
  "PLATFORM_ADMIN",
  "DONOR_ADMIN",
  "DONOR_STAFF",
  "NGO_ADMIN",
  "NGO_STAFF",
  "DELIVERY_ADMIN",
  "DELIVERY_OPERATOR",
];

export const AUTH_STATES: readonly AuthState[] = [
  "initializing",
  "unauthenticated",
  "authenticated",
  "refreshing",
  "reauthRequired",
];

const isOneOf = <T extends string>(
  values: readonly T[],
  value: unknown,
): value is T =>
  typeof value === "string" && (values as readonly string[]).includes(value);

export const isApiErrorKind = (value: unknown): value is ApiErrorKind =>
  isOneOf(API_ERROR_KINDS, value);

export const isPlatformRole = (value: unknown): value is PlatformRole =>
  isOneOf(PLATFORM_ROLES, value);

export const isAuthState = (value: unknown): value is AuthState =>
  isOneOf(AUTH_STATES, value);

/** Checks the required ApiError fields and the types of the optional ones. */
export const isApiError = (value: unknown): value is ApiError => {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  if (!isApiErrorKind(v["kind"])) return false;
  if (typeof v["code"] !== "string" || typeof v["i18nKey"] !== "string")
    return false;
  if (typeof v["retryable"] !== "boolean") return false;
  if (v["status"] !== undefined && typeof v["status"] !== "number")
    return false;
  if (
    v["correlationId"] !== undefined &&
    typeof v["correlationId"] !== "string"
  )
    return false;
  if (
    v["retryAfterSeconds"] !== undefined &&
    typeof v["retryAfterSeconds"] !== "number"
  )
    return false;
  if (v["issues"] !== undefined) {
    if (!Array.isArray(v["issues"])) return false;
    const ok = (v["issues"] as unknown[]).every(
      (i) =>
        typeof i === "object" &&
        i !== null &&
        typeof (i as Record<string, unknown>)["path"] === "string" &&
        typeof (i as Record<string, unknown>)["message"] === "string",
    );
    if (!ok) return false;
  }
  return true;
};

/** Builds a Page and derives hasNext from nextCursor (non-empty string means more). */
export const createPage = <T>(
  items: readonly T[],
  nextCursor?: string | null,
): Page<T> => {
  const hasNext = typeof nextCursor === "string" && nextCursor.length > 0;
  return hasNext ? { items, nextCursor, hasNext } : { items, hasNext };
};
