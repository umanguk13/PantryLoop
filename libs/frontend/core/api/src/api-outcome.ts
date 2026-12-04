/**
 * Outcome bus and write blocker ports (Requirements 17.3 to 17.6, task 23.2).
 *
 * `core/api` publishes the session-relevant failures it sees (`401 UNAUTHENTICATED`, `403
 * FORBIDDEN`, `403 ORGANIZATION_SUSPENDED`, `503 AUTH_PROVIDER_UNAVAILABLE`) to an `ApiOutcomeBus`,
 * and consults an optional `WriteBlocker` before sending a mutating request. It never imports
 * `core/auth`: the app composition root binds the bus to `core/auth`'s `OutcomeHandler`
 * (`provideApiOutcomeBinding(API_OUTCOME_BUS)`) and the blocker to its `writesBlocked` signal
 * (`provideWriteBlocker(API_WRITE_BLOCKER)`).
 *
 * An outcome carries only classification facts. It never carries a request or response body, a
 * header, a URL, a path, a message or `details`, so a subscriber cannot leak or log private data.
 */
import { InjectionToken } from "@angular/core";
import { Subject, type Observable } from "rxjs";

export const API_OUTCOME_KINDS = [
  "unauthenticated",
  "forbidden",
  "organizationSuspended",
  "authProviderUnavailable",
] as const;
export type ApiOutcomeKind = (typeof API_OUTCOME_KINDS)[number];

export interface ApiOutcome {
  readonly kind: ApiOutcomeKind;
  /** The stable Gateway code, for example `FORBIDDEN`. */
  readonly code: string;
  readonly status?: number;
  readonly correlationId?: string;
  /** `read` for GET and HEAD, `write` for every other method. */
  readonly requestClass: "read" | "write";
  readonly isAuthEndpoint: boolean;
}

export interface ApiOutcomeBus {
  publish(outcome: ApiOutcome): void;
  readonly outcomes: Observable<ApiOutcome>;
}

/** A hot bus: an outcome published with no subscriber is dropped, never replayed. */
export const createApiOutcomeBus = (): ApiOutcomeBus => {
  const subject = new Subject<ApiOutcome>();
  return {
    publish: (outcome) => subject.next(outcome),
    outcomes: subject.asObservable(),
  };
};

export const API_OUTCOME_BUS = new InjectionToken<ApiOutcomeBus>(
  "API_OUTCOME_BUS",
  {
    providedIn: "root",
    factory: createApiOutcomeBus,
  },
);

/**
 * Consulted before every mutating request. While `isWriteBlocked()` is true the request is rejected
 * locally with an `organizationSuspended` `ApiError` and nothing is sent. Reads, the auth endpoints
 * and the active-organization switch (the way out of a suspended organization) are never blocked.
 */
export interface WriteBlocker {
  isWriteBlocked(): boolean;
}

/** Optional. Without a provider no write is blocked locally. */
export const API_WRITE_BLOCKER = new InjectionToken<WriteBlocker>(
  "API_WRITE_BLOCKER",
);
