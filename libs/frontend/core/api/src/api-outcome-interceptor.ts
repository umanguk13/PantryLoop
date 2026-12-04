/**
 * Outcome publishing and write blocking (Requirements 17.3 to 17.6, task 23.2).
 *
 * Two interceptors, registered by `request-control.ts` right after de-duplication and before
 * refresh replay:
 *
 *  - `createWriteBlockInterceptor` rejects a mutating request locally with an
 *    `organizationSuspended` `ApiError` while the `WriteBlocker` says writes are blocked. It sits
 *    outside the outcome interceptor, so a local rejection is not published again.
 *  - `createOutcomeInterceptor` publishes the final failure of a request to the `ApiOutcomeBus`.
 *    It wraps refresh replay, so a `TOKEN_EXPIRED` that is refreshed and replayed successfully
 *    publishes nothing, and a refresh that fails publishes the resulting `unauthenticated` once.
 *    It rethrows the original error unchanged. `/auth/session` is never published: the login form
 *    handles its own `UNAUTHENTICATED` (a generic invalid-credentials message, no navigation).
 */
import {
  makeEnvironmentProviders,
  inject,
  type EnvironmentProviders,
  type Provider,
} from "@angular/core";
import { isApiError, type ApiError } from "@pantryloop/frontend/shared/models";
import { API_INTERCEPTORS, type ApiInterceptor } from "./api-client.ts";
import {
  API_OUTCOME_BUS,
  API_WRITE_BLOCKER,
  type ApiOutcome,
  type ApiOutcomeBus,
  type ApiOutcomeKind,
  type WriteBlocker,
} from "./api-outcome.ts";
import { normalizeHttpError } from "./error-normalizer.ts";
import { isMutatingMethod } from "./idempotency.ts";
import type { PreparedRequest } from "./request-builder.ts";

/** The one path whose failures the login form owns. */
const SESSION_PATH = "/auth/session";
/** Switching organization is the way out of a suspended one, so it is never blocked. */
const ACTIVE_ORGANIZATION_PATH = "/me/active-organization";

const OUTCOME_KINDS: Readonly<
  Partial<Record<ApiError["kind"], ApiOutcomeKind>>
> = {
  unauthenticated: "unauthenticated",
  forbidden: "forbidden",
  organizationSuspended: "organizationSuspended",
  authProviderUnavailable: "authProviderUnavailable",
};

const toOutcome = (
  request: PreparedRequest,
  error: ApiError,
  kind: ApiOutcomeKind,
): ApiOutcome => ({
  kind,
  code: error.code,
  ...(error.status === undefined ? {} : { status: error.status }),
  correlationId: error.correlationId ?? request.correlationId,
  requestClass: isMutatingMethod(request.method) ? "write" : "read",
  isAuthEndpoint: request.isAuthEndpoint,
});

export const createOutcomeInterceptor = (
  bus: ApiOutcomeBus,
): ApiInterceptor => {
  return async (request, next) => {
    try {
      return await next(request);
    } catch (error) {
      if (isApiError(error) && request.path !== SESSION_PATH) {
        const kind = OUTCOME_KINDS[error.kind];
        if (kind !== undefined) {
          try {
            bus.publish(toOutcome(request, error, kind));
          } catch {
            // A faulty subscriber must not change what the caller sees.
          }
        }
      }
      throw error;
    }
  };
};

export const createWriteBlockInterceptor = (
  blocker: WriteBlocker,
): ApiInterceptor => {
  return (request, next) => {
    if (
      !isMutatingMethod(request.method) ||
      request.isAuthEndpoint ||
      request.path === ACTIVE_ORGANIZATION_PATH
    ) {
      return next(request);
    }
    let blocked: boolean;
    try {
      blocked = blocker.isWriteBlocked();
    } catch {
      blocked = false;
    }
    if (!blocked) return next(request);
    return Promise.reject(
      normalizeHttpError({
        status: 403,
        body: {
          error: {
            code: "ORGANIZATION_SUSPENDED",
            message: "Writes are blocked.",
          },
        },
        correlationIdHeader: request.correlationId,
      }),
    );
  };
};

/**
 * Internal: plain providers, so `request-control.ts` fixes the registration order. Functions, not
 * constants, for the same module-cycle reason as `refreshReplayInterceptorProvider`.
 */
export const writeBlockInterceptorProvider = (): Provider => ({
  provide: API_INTERCEPTORS,
  multi: true,
  useFactory: (): ApiInterceptor => {
    const blocker = inject(API_WRITE_BLOCKER, { optional: true });
    return blocker === null
      ? (request, next) => next(request)
      : createWriteBlockInterceptor(blocker);
  },
});

export const outcomeInterceptorProvider = (): Provider => ({
  provide: API_INTERCEPTORS,
  multi: true,
  useFactory: (): ApiInterceptor =>
    createOutcomeInterceptor(inject(API_OUTCOME_BUS)),
});

/**
 * Registers both interceptors on their own. `provideApiClient()` already includes them in the
 * order fixed by `request-control.ts`; use this only for a custom pipeline.
 */
export const provideApiOutcomes = (): EnvironmentProviders =>
  makeEnvironmentProviders([
    writeBlockInterceptorProvider(),
    outcomeInterceptorProvider(),
  ]);
