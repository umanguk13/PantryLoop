/**
 * Timeout and cancellation interceptor (Requirements 20.1, 20.2). Applies the timeout of the
 * request's class, and cancels the transport through `AbortSignal` when the caller's signal aborts.
 * Expiry rejects with an `ApiError` of kind `timeout`, caller abort with kind `cancelled`.
 */
import type { ApiInterceptor } from "./api-client.ts";
import { cancelledError } from "./abort-signals.ts";
import { normalizeNonEnvelopeFailure } from "./error-normalizer.ts";
import type { HttpMethod } from "./request-builder.ts";
import type { RequestClass } from "./request-context.ts";

export type RequestTimeouts = Readonly<Record<RequestClass, number>>;

/**
 * PROPOSAL: neither the requirements nor the "Not decided yet" list fix these values. They need
 * Product Owner acceptance. Overridable per class through `requestTimeoutsMs` in the runtime config.
 */
export const DEFAULT_REQUEST_TIMEOUTS_MS: RequestTimeouts = Object.freeze({
  read: 15_000,
  write: 30_000,
  upload: 60_000,
});

export const requestClassOf = (request: {
  readonly method: HttpMethod;
  readonly requestClass?: RequestClass;
}): RequestClass =>
  request.requestClass ??
  (request.method === "GET" || request.method === "HEAD" ? "read" : "write");

export interface TimeoutInterceptorOptions {
  readonly timeoutsMs?: Readonly<Partial<Record<RequestClass, number>>>;
}

const validTimeout = (value: number | undefined): value is number =>
  value !== undefined && Number.isFinite(value) && value > 0;

export const createTimeoutInterceptor = (
  options: TimeoutInterceptorOptions = {},
): ApiInterceptor => {
  return (request, next) => {
    const caller = request.signal;
    if (caller?.aborted === true)
      return Promise.reject(cancelledError(request.correlationId));
    const configured = options.timeoutsMs?.[requestClassOf(request)];
    const timeoutMs = validTimeout(configured)
      ? configured
      : DEFAULT_REQUEST_TIMEOUTS_MS[requestClassOf(request)];
    const controller = new AbortController();

    return new Promise((resolve, reject) => {
      let settled = false;
      const settle = (action: () => void): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        caller?.removeEventListener("abort", onCallerAbort);
        action();
        controller.abort();
      };
      const onCallerAbort = (): void =>
        settle(() => reject(cancelledError(request.correlationId)));
      const timer = setTimeout(
        () =>
          settle(() =>
            reject(
              normalizeNonEnvelopeFailure({
                kind: "timeout",
                correlationIdHeader: request.correlationId,
              }),
            ),
          ),
        timeoutMs,
      );
      caller?.addEventListener("abort", onCallerAbort, { once: true });
      next({ ...request, signal: controller.signal }).then(
        (response) => settle(() => resolve(response)),
        (error: unknown) => settle(() => reject(error)),
      );
    });
  };
};
