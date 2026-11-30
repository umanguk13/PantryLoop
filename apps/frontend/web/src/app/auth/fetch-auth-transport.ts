import {
  AUTH_ENDPOINT_PATHS,
  type AuthTransport,
  type AuthTransportRequest,
  type AuthTransportResponse,
} from "@pantryloop/frontend/core/auth";
import { DEFAULT_REQUEST_TIMEOUTS_MS } from "@pantryloop/frontend/core/api";

export interface FetchAuthTransportOptions {
  /** `RuntimeConfig.apiBaseUrl`. Only `http` and `https` without embedded credentials are used. */
  readonly apiBaseUrl: string;
  /** Replaceable in tests. Defaults to the global `fetch`, looked up on each call. */
  readonly fetch?: typeof fetch;
  /** Defaults to the API client's write timeout. */
  readonly timeoutMs?: number;
  /** Defaults to `crypto.randomUUID()`. */
  readonly newCorrelationId?: () => string;
}

const ALLOWED_PATHS: ReadonlySet<string> = new Set(
  Object.values(AUTH_ENDPOINT_PATHS),
);

function parseBase(apiBaseUrl: string): URL {
  const base = new URL(apiBaseUrl);
  if (
    (base.protocol !== "https:" && base.protocol !== "http:") ||
    base.username !== "" ||
    base.password !== ""
  ) {
    throw new Error("Invalid API base URL.");
  }
  return base;
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text === "") return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * `AuthTransport` over `fetch` (Requirements 18.5, 18.6). The three Gateway auth endpoints are the
 * only paths it sends, always to the API base URL origin, so a bearer, cookie or credential never
 * goes to another origin.
 *
 * - The `SessionStrategy` decides the headers and the `credentials` mode. For the web strategy that
 *   is `include`, which sends and accepts the httpOnly refresh cookie. This file passes the mode
 *   through and adds only `Accept`, `Content-Type` and `x-correlation-id`.
 * - `cache: "no-store"` and `redirect: "error"`: responses carry tokens and are never cached, and
 *   a redirect could carry the cookie elsewhere.
 * - It resolves for any HTTP status, and rejects only when no response arrived (network failure,
 *   timeout, invalid request). Bodies and headers are never logged.
 */
export function createFetchAuthTransport(
  options: FetchAuthTransportOptions,
): AuthTransport {
  const timeoutMs = options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUTS_MS.write;
  return {
    async send(request: AuthTransportRequest): Promise<AuthTransportResponse> {
      if (!ALLOWED_PATHS.has(request.path)) {
        throw new Error("Not an auth endpoint.");
      }
      const base = parseBase(options.apiBaseUrl);
      const basePath = base.pathname.replace(/\/+$/, "");
      const url = `${base.origin}${basePath}${request.path}`;
      const headers: Record<string, string> = {
        ...request.headers,
        Accept: "application/json",
        "x-correlation-id": (
          options.newCorrelationId ?? (() => crypto.randomUUID())
        )(),
      };
      if (request.body !== undefined) {
        headers["Content-Type"] = "application/json";
      }
      const doFetch = options.fetch ?? globalThis.fetch.bind(globalThis);
      const response = await doFetch(url, {
        method: request.method,
        headers,
        ...(request.body === undefined
          ? {}
          : { body: JSON.stringify(request.body) }),
        credentials: request.credentials,
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
      const body = await readJson(response);
      return {
        status: response.status,
        ...(body === undefined ? {} : { body }),
      };
    },
  };
}
