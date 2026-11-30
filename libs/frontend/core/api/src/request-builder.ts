/**
 * Pure request preparation for the API_Client (Requirements 18.1 to 18.7, 18.9, 18.10).
 * No Angular, HTTP or storage import. Every rejection happens here, before anything is sent.
 */
import type { ApiError } from "@pantryloop/frontend/shared/models";
import {
  normalizeHttpError,
  normalizeNonEnvelopeFailure,
} from "./error-normalizer.ts";
import type { ClientPlatform, RequestClass } from "./request-context.ts";

export const API_PREFIX = "/api/v1";

/** Gateway authentication endpoints, relative to `/api/v1`. All three use the refresh cookie on web. */
export const AUTH_ENDPOINT_PATHS = [
  "/auth/session",
  "/auth/refresh",
  "/auth/logout",
] as const;

export type HttpMethod = "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE";
export type QueryValue = string | number | boolean | undefined;

/** What a caller describes. The client owns the URL, the security headers and the fetch modes. */
export interface ApiRequestSpec {
  readonly method: HttpMethod;
  /** Path relative to `/api/v1`, starting with `/`, without query or fragment. */
  readonly path: string;
  readonly query?: Readonly<Record<string, QueryValue>>;
  readonly body?: unknown;
  /** Defaults to true for every path except the auth endpoints. */
  readonly authenticated?: boolean;
  /** Only `Idempotency-Key` and `Content-Type` are accepted. Every other header is client-owned. */
  readonly headers?: Readonly<Record<string, string>>;
  /** Caller cancellation (Requirement 20.2). Aborting rejects with an `ApiError` of kind `cancelled`. */
  readonly signal?: AbortSignal;
  /** Selects the timeout. Derived from the method when omitted. */
  readonly requestClass?: RequestClass;
}

export interface PreparedRequest {
  /** Caller cancellation signal, carried through the interceptor pipeline. */
  readonly signal?: AbortSignal;
  readonly requestClass?: RequestClass;
  readonly method: HttpMethod;
  /** Absolute URL on the API base URL origin. */
  readonly url: string;
  /** Path relative to `/api/v1`, as given by the caller. */
  readonly path: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: unknown;
  readonly credentials: "include" | "omit";
  /** Present (`no-store`) for authenticated requests and auth endpoints. */
  readonly cache?: "no-store";
  readonly correlationId: string;
  readonly isAuthEndpoint: boolean;
  /** True when an `Authorization` header is attached. */
  readonly hasBearer: boolean;
}

export interface BuildRequestInput {
  readonly spec: ApiRequestSpec;
  readonly apiBaseUrl: string;
  readonly platform: ClientPlatform;
  readonly accessToken: string | null;
  readonly activeOrganizationId: string | null;
  readonly locale: string;
  readonly correlationId: string;
}

export type BuildRequestResult =
  | { readonly ok: true; readonly request: PreparedRequest }
  | { readonly ok: false; readonly error: ApiError };

const PATH_PATTERN = /^\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*$/;
const ORGANIZATION_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
const LOCALE_PATTERN = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;
const CORRELATION_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;
const CALLER_HEADERS: ReadonlySet<string> = new Set([
  "idempotency-key",
  "content-type",
]);
const HEADER_VALUE_PATTERN = /^[\x20-\x7E]{1,256}$/;

const reject = (): BuildRequestResult => ({
  ok: false,
  error: normalizeNonEnvelopeFailure({ kind: "contract" }),
});

/** Decodes percent escapes up to three rounds. Returns undefined for malformed escapes. */
const fullyDecode = (value: string): string | undefined => {
  let current = value;
  for (let round = 0; round < 3; round += 1) {
    try {
      const next = decodeURIComponent(current);
      if (next === current) return current;
      current = next;
    } catch {
      return undefined;
    }
  }
  return current;
};

/** True when the path is safe to append to the API prefix. Exported for tests. */
export const isSafeApiPath = (path: string): boolean => {
  if (!PATH_PATTERN.test(path) || path.startsWith("//")) return false;
  const decoded = fullyDecode(path);
  if (decoded === undefined) return false;
  const lowered = decoded.replaceAll("\\", "/").toLowerCase();
  if (lowered.includes("/internal") || path.toLowerCase().includes("/internal"))
    return false;
  if (/[?#]/.test(decoded) || lowered.startsWith("//")) return false;
  return !lowered
    .split("/")
    .some((segment) => segment === ".." || segment === ".");
};

export const isAuthEndpointPath = (path: string): boolean =>
  (AUTH_ENDPOINT_PATHS as readonly string[]).includes(path);

const buildQuery = (query: ApiRequestSpec["query"]): string | undefined => {
  if (query === undefined) return undefined;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) params.append(key, String(value));
  }
  const text = params.toString();
  return text === "" ? undefined : text;
};

const parseBase = (apiBaseUrl: string): URL | undefined => {
  try {
    const base = new URL(apiBaseUrl);
    return (base.protocol === "https:" || base.protocol === "http:") &&
      base.username === "" &&
      base.password === ""
      ? base
      : undefined;
  } catch {
    return undefined;
  }
};

const callerHeaders = (
  headers: ApiRequestSpec["headers"],
): Record<string, string> | undefined => {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers ?? {})) {
    if (
      !CALLER_HEADERS.has(name.toLowerCase()) ||
      !HEADER_VALUE_PATTERN.test(value)
    )
      return undefined;
    out[
      name.toLowerCase() === "idempotency-key"
        ? "Idempotency-Key"
        : "Content-Type"
    ] = value;
  }
  return out;
};

/**
 * Builds the outbound request. Pure: the same input gives the same output.
 * The caller supplies `accessToken` already read from the token source; it is attached only to the
 * API base URL origin, which is the only origin a request can target.
 */
export const buildRequest = (input: BuildRequestInput): BuildRequestResult => {
  const { spec, platform } = input;
  const base = parseBase(input.apiBaseUrl);
  if (base === undefined || !isSafeApiPath(spec.path)) return reject();
  if (
    !CORRELATION_ID_PATTERN.test(input.correlationId) ||
    !LOCALE_PATTERN.test(input.locale)
  )
    return reject();
  const extra = callerHeaders(spec.headers);
  if (extra === undefined) return reject();

  const isAuthEndpoint = isAuthEndpointPath(spec.path);
  const authenticated = spec.authenticated ?? !isAuthEndpoint;
  const token =
    input.accessToken !== null && input.accessToken !== ""
      ? input.accessToken
      : null;

  // Session and refresh never carry a bearer. Logout takes one when a session exists.
  const wantsBearer = isAuthEndpoint
    ? spec.path === "/auth/logout"
    : authenticated;
  if (!isAuthEndpoint && authenticated && token === null) {
    return { ok: false, error: unauthenticatedError() };
  }
  const bearer = wantsBearer ? token : null;

  const headers: Record<string, string> = {
    ...extra,
    "x-correlation-id": input.correlationId,
    "Accept-Language": input.locale,
  };
  if (bearer !== null) headers["Authorization"] = `Bearer ${bearer}`;
  if (isAuthEndpoint) headers["X-Client-Platform"] = platform;
  if (
    !isAuthEndpoint &&
    input.activeOrganizationId !== null &&
    input.activeOrganizationId !== ""
  ) {
    if (!ORGANIZATION_ID_PATTERN.test(input.activeOrganizationId))
      return reject();
    if (spec.path !== "/me/active-organization")
      headers["X-Active-Organization-Id"] = input.activeOrganizationId;
  }

  const basePath = base.pathname.replace(/\/+$/, "");
  const query = buildQuery(spec.query);
  const url = `${base.origin}${basePath}${API_PREFIX}${spec.path}${query === undefined ? "" : `?${query}`}`;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return reject();
  }
  if (
    parsed.origin !== base.origin ||
    !parsed.pathname.startsWith(`${basePath}${API_PREFIX}/`)
  )
    return reject();

  const request: PreparedRequest = {
    method: spec.method,
    url,
    path: spec.path,
    headers,
    ...(spec.body === undefined ? {} : { body: spec.body }),
    credentials: platform === "web" && isAuthEndpoint ? "include" : "omit",
    ...(bearer !== null || isAuthEndpoint
      ? { cache: "no-store" as const }
      : {}),
    correlationId: input.correlationId,
    isAuthEndpoint,
    hasBearer: bearer !== null,
    ...(spec.signal === undefined ? {} : { signal: spec.signal }),
    ...(spec.requestClass === undefined
      ? {}
      : { requestClass: spec.requestClass }),
  };
  return { ok: true, request };
};

/** Local failure for an authenticated request with no token. Nothing is sent. */
const unauthenticatedError = (): ApiError =>
  normalizeHttpError({
    status: 0,
    body: { error: { code: "UNAUTHENTICATED", message: "No active session." } },
  });
