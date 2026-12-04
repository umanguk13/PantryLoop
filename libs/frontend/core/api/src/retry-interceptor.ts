/**
 * Retry interceptor (Requirement 20.3, 20.4). Retries only GET and HEAD, only on network failure
 * and on 429, 502, 503 and 504, with bounded attempts and exponential backoff with full jitter.
 * `Retry-After` is a lower bound for the wait, capped. The decision is `decideRetry` from
 * `shared/utilities`. This file only runs the loop. After exhaustion the last `ApiError` is
 * rethrown unchanged, so `retryAfterSeconds` stays visible to the caller. Mutating methods pass
 * straight through and are never retried here.
 */
import {
  InjectionToken,
  inject,
  makeEnvironmentProviders,
  type EnvironmentProviders,
  type Provider,
} from "@angular/core";
import { isApiError } from "@pantryloop/frontend/shared/models";
import {
  decideRetry,
  type RetryOutcome,
  type RetryPolicy,
} from "@pantryloop/frontend/shared/utilities";
import { API_INTERCEPTORS, type ApiInterceptor } from "./api-client.ts";

/**
 * PROPOSAL: the requirements and the "Not decided yet" list do not fix these values. They need
 * Product Owner acceptance before real operation. Overridable through `API_RETRY_CONFIG`.
 */
export const DEFAULT_RETRY_POLICY: RetryPolicy = Object.freeze({
  /** Retries after the first attempt, so up to 3 requests in total. */
  maxAttempts: 2,
  baseDelayMs: 300,
  maxDelayMs: 4_000,
  /** Cap on a server `Retry-After`. */
  maxRetryAfterMs: 10_000,
});

export const API_RETRY_CONFIG = new InjectionToken<RetryPolicy>(
  "API_RETRY_CONFIG",
  {
    providedIn: "root",
    factory: () => DEFAULT_RETRY_POLICY,
  },
);

export interface RetryInterceptorOptions {
  readonly policy?: RetryPolicy;
  /** Returns a number in [0, 1). Defaults to `Math.random`. */
  readonly random?: () => number;
  /** Waits for `ms` milliseconds. Defaults to `setTimeout`. */
  readonly sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

const outcomeOf = (error: unknown): RetryOutcome | null => {
  if (!isApiError(error)) return null;
  if (error.kind === "network") return { kind: "network-failure" };
  if (error.status === undefined) return null;
  return {
    kind: "status",
    status: error.status,
    retryAfterSeconds: error.retryAfterSeconds,
  };
};

/**
 * Internal: the plain provider, so `request-control.ts` fixes the registration order. A function,
 * not a constant, because `api-client.ts` and this file import each other through
 * `request-control.ts`: `API_INTERCEPTORS` must be read at call time.
 */
export const retryInterceptorProvider = (): Provider => ({
  provide: API_INTERCEPTORS,
  multi: true,
  useFactory: (): ApiInterceptor =>
    createRetryInterceptor({ policy: inject(API_RETRY_CONFIG) }),
});

/**
 * Registers the retry interceptor in the `API_INTERCEPTORS` pipeline, configured by `API_RETRY_CONFIG`.
 * `provideApiClient()` already registers it, in the order fixed by `request-control.ts`. Use this
 * only for a custom pipeline, and never together with `provideApiClient()` (it would retry twice).
 */
export const provideRetryInterceptor = (): EnvironmentProviders =>
  makeEnvironmentProviders([retryInterceptorProvider()]);

export const createRetryInterceptor = (
  options: RetryInterceptorOptions = {},
): ApiInterceptor => {
  const policy = options.policy ?? DEFAULT_RETRY_POLICY;
  const sleep = options.sleep ?? defaultSleep;
  return async (request, next) => {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await next(request);
      } catch (error) {
        const outcome = outcomeOf(error);
        if (outcome === null) throw error;
        const decision = decideRetry({
          method: request.method,
          outcome,
          attempt,
          policy,
          ...(options.random === undefined ? {} : { random: options.random }),
        });
        if (!decision.retry) throw error;
        await sleep(decision.delayMs);
      }
    }
  };
};
