/**
 * In-flight GET de-duplication (Requirement 20.7). Concurrent identical GETs share one network
 * request. Only in-flight requests are shared: the entry is removed when the request settles, so
 * nothing is cached.
 *
 * Identity: method, URL, credentials mode, cache mode and every request header except the
 * per-request `x-correlation-id`. That includes `Authorization`, `X-Active-Organization-Id` and
 * `Accept-Language`, so requests of different users, organizations or locales never share a
 * response. The key lives in memory only and is never logged.
 *
 * A Disclosure_Response (`Cache-Control: no-store`, Requirement 18.8) is never shared: it goes to
 * the caller that started the request, and every other waiting caller sends its own request.
 *
 * Cancellation is per caller. A caller that aborts rejects with kind `cancelled` and leaves the
 * others untouched. The shared request is aborted only when its last caller has left.
 */
import type { ApiHttpResponse, ApiInterceptor } from "./api-client.ts";
import { cancelledError } from "./abort-signals.ts";
import { hasNoStore } from "./disclosure-response.ts";
import type { PreparedRequest } from "./request-builder.ts";

interface SharedRequest {
  readonly promise: Promise<ApiHttpResponse>;
  readonly controller: AbortController;
  callers: number;
}

const IGNORED_HEADERS: ReadonlySet<string> = new Set(["x-correlation-id"]);

/** Exported for tests. */
export const dedupeKey = (request: PreparedRequest): string => {
  const headers = Object.entries(request.headers)
    .map(([name, value]) => [name.toLowerCase(), value] as const)
    .filter(([name]) => !IGNORED_HEADERS.has(name))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return JSON.stringify([
    request.method,
    request.url,
    request.credentials,
    request.cache ?? null,
    headers,
  ]);
};

export const createDedupeInterceptor = (): ApiInterceptor => {
  const inFlight = new Map<string, SharedRequest>();

  return (request, next) => {
    if (request.method !== "GET") return next(request);
    const caller = request.signal;
    if (caller?.aborted === true)
      return Promise.reject(cancelledError(request.correlationId));

    const key = dedupeKey(request);
    let shared = inFlight.get(key);
    // Only the caller that started the shared request may receive a Disclosure_Response.
    const leader = shared === undefined;
    if (shared === undefined) {
      const controller = new AbortController();
      const promise = next({ ...request, signal: controller.signal });
      const entry: SharedRequest = { promise, controller, callers: 0 };
      const forget = (): void => {
        if (inFlight.get(key) === entry) inFlight.delete(key);
      };
      promise.then(forget, forget);
      inFlight.set(key, entry);
      shared = entry;
    }
    const entry = shared;
    entry.callers += 1;

    return new Promise<ApiHttpResponse>((resolve, reject) => {
      let done = false;
      const finish = (action: () => void): void => {
        if (done) return;
        done = true;
        caller?.removeEventListener("abort", onAbort);
        action();
      };
      const onAbort = (): void =>
        finish(() => {
          entry.callers -= 1;
          if (entry.callers === 0) {
            if (inFlight.get(key) === entry) inFlight.delete(key);
            entry.controller.abort();
          }
          reject(cancelledError(request.correlationId));
        });
      caller?.addEventListener("abort", onAbort, { once: true });
      entry.promise.then(
        (response) => {
          if (!leader && hasNoStore(response.headers)) {
            // Never share a Disclosure_Response (Requirement 18.8): this caller sends its own request.
            if (done) return;
            done = true;
            caller?.removeEventListener("abort", onAbort);
            entry.callers -= 1;
            next(request).then(resolve, reject);
            return;
          }
          finish(() => resolve(response));
        },
        (error: unknown) => finish(() => reject(error)),
      );
    });
  };
};
