/**
 * Per-host concurrency cap (Requirement 20.7). At most `maxPerHost` requests are in flight to one
 * host. The rest wait in FIFO order. A request cancelled while waiting leaves the queue and
 * rejects with kind `cancelled` without being sent.
 */
import type { ApiInterceptor } from "./api-client.ts";
import { cancelledError } from "./abort-signals.ts";
import { normalizeNonEnvelopeFailure } from "./error-normalizer.ts";

/** PROPOSAL: not fixed by the requirements. Needs Product Owner acceptance. Browsers allow 6 per host on HTTP/1.1. */
export const DEFAULT_MAX_CONCURRENT_PER_HOST = 6;

export interface ConcurrencyInterceptorOptions {
  readonly maxPerHost?: number;
}

interface HostState {
  active: number;
  readonly waiting: Array<() => void>;
}

const hostOf = (url: string): string | undefined => {
  try {
    return new URL(url).host;
  } catch {
    return undefined;
  }
};

export const createConcurrencyInterceptor = (
  options: ConcurrencyInterceptorOptions = {},
): ApiInterceptor => {
  const configured = options.maxPerHost;
  const limit =
    configured !== undefined && Number.isInteger(configured) && configured >= 1
      ? configured
      : DEFAULT_MAX_CONCURRENT_PER_HOST;
  const hosts = new Map<string, HostState>();

  const release = (host: string, state: HostState): void => {
    const next = state.waiting.shift();
    if (next !== undefined) {
      next(); // The slot passes to the next waiter, so `active` is unchanged.
      return;
    }
    state.active -= 1;
    if (state.active === 0) hosts.delete(host);
  };

  return async (request, next) => {
    const host = hostOf(request.url);
    if (host === undefined)
      throw normalizeNonEnvelopeFailure({
        kind: "contract",
        correlationIdHeader: request.correlationId,
      });
    const signal = request.signal;
    if (signal?.aborted === true) throw cancelledError(request.correlationId);

    let state = hosts.get(host);
    if (state === undefined) {
      state = { active: 0, waiting: [] };
      hosts.set(host, state);
    }
    const hostState = state;
    if (hostState.active < limit) {
      hostState.active += 1;
    } else {
      await new Promise<void>((resolve, reject) => {
        const grant = (): void => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        };
        const onAbort = (): void => {
          const index = hostState.waiting.indexOf(grant);
          if (index >= 0) hostState.waiting.splice(index, 1);
          reject(cancelledError(request.correlationId));
        };
        hostState.waiting.push(grant);
        signal?.addEventListener("abort", onAbort, { once: true });
      });
    }
    try {
      return await next(request);
    } finally {
      release(host, hostState);
    }
  };
};
