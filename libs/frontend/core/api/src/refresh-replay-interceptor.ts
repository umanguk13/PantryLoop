/**
 * Refresh-and-replay interceptor (Requirement 16.6, task 19.13).
 *
 * When the Gateway rejects an authenticated request with `TOKEN_EXPIRED` (`ApiError.kind ===
 * "tokenExpired"`; a plain `UNAUTHENTICATED` never triggers a refresh), this interceptor:
 *  1. asks the injected `TokenRefresher` to refresh, once, shared by every concurrent request
 *     (single-flight here, on top of the adapter's own single-flight);
 *  2. replays the original prepared request ONCE with the new bearer token. The replay is the same
 *     object with only `Authorization` replaced, so the `Idempotency-Key`, the `x-correlation-id`
 *     and every other header are unchanged (Requirements 20.5, 16.6);
 *  3. otherwise surfaces an error: `unauthenticated` when the refresh did not succeed, or the
 *     replay's own error unchanged. A second `TOKEN_EXPIRED` is never refreshed again, so there is
 *     no loop.
 *
 * Auth endpoints (`/auth/*`) are never refreshed or replayed, and neither are requests that carried
 * no bearer token.
 *
 * A request that was rejected with a token another request has already refreshed (it left before
 * the refresh finished) is replayed with the current token without a second refresh.
 *
 * Dependency direction: `core/api` never imports `core/auth`. The app binds `API_TOKEN_REFRESHER`
 * to `DefaultAuthAdapter.refresh()` (see `provideAuthTokenRefresher` in `core/auth`) and
 * `API_ACCESS_TOKEN_SOURCE` to `AuthAdapter.getAccessToken()`.
 *
 * Pipeline position (outermost first): dedupe, refresh replay, retry, concurrency, timeout,
 * transport. See `request-control.ts`.
 */
import {
  InjectionToken,
  inject,
  makeEnvironmentProviders,
  type EnvironmentProviders,
  type Provider,
} from "@angular/core";
import { isApiError, type ApiError } from "@pantryloop/frontend/shared/models";
import { API_INTERCEPTORS, type ApiInterceptor } from "./api-client.ts";
import { normalizeHttpError } from "./error-normalizer.ts";
import type { PreparedRequest } from "./request-builder.ts";
import {
  API_ACCESS_TOKEN_SOURCE,
  type AccessTokenSource,
} from "./request-context.ts";

/**
 * Port the app binds to the session layer. `refresh()` resolves `true` when a new access token is
 * now available, `false` when the session could not be renewed (the adapter has then already
 * ended the session or marked it for re-authentication). It must not reject; a rejection is
 * treated as `false`.
 */
export interface TokenRefresher {
  refresh(): Promise<boolean>;
}

/** Optional: when nothing provides it, `TOKEN_EXPIRED` is surfaced to the caller without a refresh. */
export const API_TOKEN_REFRESHER = new InjectionToken<TokenRefresher>(
  "API_TOKEN_REFRESHER",
);

export interface RefreshReplayOptions {
  readonly refresher: TokenRefresher;
  /** Read after a refresh to get the new token. */
  readonly tokens: AccessTokenSource;
}

const BEARER_PREFIX = "Bearer ";

const authorizationOf = (request: PreparedRequest): string | undefined => {
  for (const [name, value] of Object.entries(request.headers)) {
    if (name.toLowerCase() === "authorization") return value;
  }
  return undefined;
};

/** Same request, new bearer. Everything else, including `Idempotency-Key`, is kept. */
const withBearer = (
  request: PreparedRequest,
  token: string,
): PreparedRequest => {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(request.headers)) {
    if (name.toLowerCase() !== "authorization") headers[name] = value;
  }
  headers["Authorization"] = `${BEARER_PREFIX}${token}`;
  return { ...request, headers };
};

const readToken = async (tokens: AccessTokenSource): Promise<string | null> => {
  try {
    const token = await tokens.getAccessToken();
    return token === undefined || token === null || token === "" ? null : token;
  } catch {
    return null;
  }
};

/** A function, so control-flow narrowing does not assume the signal stays un-aborted across awaits. */
const isAborted = (signal: AbortSignal | undefined): boolean =>
  signal?.aborted === true;

const unauthenticated = (request: PreparedRequest, cause: ApiError): ApiError =>
  normalizeHttpError({
    status: 401,
    body: { error: { code: "UNAUTHENTICATED", message: "No active session." } },
    correlationIdHeader: cause.correlationId ?? request.correlationId,
  });

export const createRefreshReplayInterceptor = (
  options: RefreshReplayOptions,
): ApiInterceptor => {
  let flight: Promise<boolean> | null = null;

  const refreshOnce = (): Promise<boolean> => {
    if (flight === null) {
      const started = (async (): Promise<boolean> => {
        try {
          return (await options.refresher.refresh()) === true;
        } catch {
          return false;
        }
      })();
      flight = started.finally(() => {
        flight = null;
      });
    }
    return flight;
  };

  return async (request, next) => {
    try {
      return await next(request);
    } catch (error) {
      if (!isApiError(error) || error.kind !== "tokenExpired") throw error;
      // Never refresh for auth endpoints, for a request without a session, or for a cancelled one.
      if (
        request.isAuthEndpoint ||
        !request.hasBearer ||
        isAborted(request.signal)
      )
        throw error;

      const sent = authorizationOf(request)?.slice(BEARER_PREFIX.length);
      let current = await readToken(options.tokens);
      // No token: the session already ended elsewhere. Same token as sent: nobody has refreshed yet.
      if (current === null) throw unauthenticated(request, error);
      if (current === sent) {
        if (!(await refreshOnce())) throw unauthenticated(request, error);
        current = await readToken(options.tokens);
        if (current === null) throw unauthenticated(request, error);
      }
      if (isAborted(request.signal)) throw error;
      // The one replay. Its outcome, success or failure, is final.
      return await next(withBearer(request, current));
    }
  };
};

/**
 * Internal: the plain provider, so `request-control.ts` fixes the registration order. A function,
 * not a constant: `api-client.ts` and this file import each other through `request-control.ts`,
 * so `API_INTERCEPTORS` must be read at call time, not at module evaluation.
 */
export const refreshReplayInterceptorProvider = (): Provider => ({
  provide: API_INTERCEPTORS,
  multi: true,
  useFactory: (): ApiInterceptor => {
    const refresher = inject(API_TOKEN_REFRESHER, { optional: true });
    // Without a refresher there is nothing to call: pass every request through untouched.
    if (refresher === null) return (request, next) => next(request);
    return createRefreshReplayInterceptor({
      refresher,
      tokens: inject(API_ACCESS_TOKEN_SOURCE),
    });
  },
});

/**
 * Registers the refresh replay interceptor on its own. `provideApiClient()` already includes it in
 * the order fixed by `request-control.ts`; use this only for a custom pipeline.
 */
export const provideRefreshReplay = (): EnvironmentProviders =>
  makeEnvironmentProviders([refreshReplayInterceptorProvider()]);
