/**
 * Reaction to API outcomes (Requirements 17.3 to 17.6, task 23.2).
 *
 * `core/api` publishes four kinds of outcome; `OutcomeHandler` turns them into UI state and a
 * session action. `core/auth` never imports `core/api` (design.md Library Catalogue), so the
 * outcome is described structurally (`ObservedApiOutcome` mirrors `core/api`'s `ApiOutcome`) and
 * the two are joined in the app composition root:
 *
 *     providers: [
 *       provideApiClient(),
 *       provideAuthAdapter(),
 *       provideOutcomeHandler(),
 *       provideApiOutcomeBinding(API_OUTCOME_BUS),   // bus -> OutcomeHandler.handle
 *       provideWriteBlocker(API_WRITE_BLOCKER),      // OutcomeHandler.writesBlocked -> ApiClient
 *     ]
 *
 * Reactions:
 *  - `unauthenticated`: remember the current route in memory, end the session through the adapter
 *    (`handleUnauthenticated`, else `logout`) and navigate to login. Concurrent outcomes share one
 *    run. (`core/api` never publishes `/auth/session` failures; the login form owns them.)
 *  - `forbidden`: set the in-place `forbidden` state. No redirect, and the state carries nothing
 *    about the resource, so it cannot disclose whether it exists.
 *  - `organizationSuspended`: record the suspended active organization. `writesBlocked` is true
 *    while that organization stays active, and fails closed when no organization is known.
 *  - `authProviderUnavailable`: set the retryable `serviceUnavailable` state. The session is kept.
 *
 * All state is cleared when the session ends. Nothing here stores a token, body, address or
 * contact detail.
 */
import {
  DestroyRef,
  InjectionToken,
  computed,
  inject,
  makeEnvironmentProviders,
  provideEnvironmentInitializer,
  signal,
  type EnvironmentProviders,
  type Provider,
  type Signal,
} from "@angular/core";
import { Router } from "@angular/router";
import type { Observable, Subscription } from "rxjs";
import type { Membership } from "@pantryloop/frontend/shared/models";
import { AUTH_ADAPTER, type SessionEvent } from "./auth-adapter.ts";
import { ReturnRouteStore } from "./return-route.ts";
import { AUTH_ROUTES } from "./route-guards.ts";

export type ObservedOutcomeKind =
  | "unauthenticated"
  | "forbidden"
  | "organizationSuspended"
  | "authProviderUnavailable";

/** Structural twin of `core/api`'s `ApiOutcome`. */
export interface ObservedApiOutcome {
  readonly kind: ObservedOutcomeKind;
  readonly code: string;
  readonly status?: number;
  readonly correlationId?: string;
  readonly requestClass: "read" | "write";
  readonly isAuthEndpoint: boolean;
}

/** Structural twin of `core/api`'s `ApiOutcomeBus` (only the subscribing side). */
export interface ApiOutcomeSource {
  readonly outcomes: Observable<ObservedApiOutcome>;
}

/** Structural twin of `core/api`'s `WriteBlocker`. */
export interface WriteBlockSource {
  isWriteBlocked(): boolean;
}

/** What the in-place forbidden state may show: only a reference for support. */
export interface ForbiddenState {
  readonly correlationId?: string;
}

export interface ServiceUnavailableState {
  readonly correlationId?: string;
}

/** The part of the adapter the handler needs. `handleUnauthenticated` is `DefaultAuthAdapter`'s. */
export interface OutcomeAdapter {
  readonly activeOrganization: Observable<Membership | null>;
  readonly sessionEvents: Observable<SessionEvent>;
  logout(): Promise<void>;
  handleUnauthenticated?(): Promise<void>;
}

export interface OutcomeHandlerDeps {
  readonly adapter: OutcomeAdapter;
  readonly loginPath: string;
  /** The route being left, for the in-memory return route. */
  readonly currentUrl: () => string | undefined;
  readonly navigate: (path: string) => Promise<unknown>;
  readonly returnRoute: { set(path: unknown): boolean };
}

const pathOnly = (path: string): string => {
  const end = path.search(/[?#]/);
  return end === -1 ? path : path.slice(0, end);
};

export class OutcomeHandler {
  private readonly forbiddenState = signal<ForbiddenState | null>(null);
  private readonly unavailableState = signal<ServiceUnavailableState | null>(
    null,
  );
  private readonly suspended = signal<{
    readonly organizationId: string | null;
  } | null>(null);
  private readonly activeOrganizationId = signal<string | null>(null);
  private ending: Promise<void> | null = null;
  private readonly subscriptions: Subscription[] = [];

  /** Set by a `FORBIDDEN` outcome. The page renders the in-place forbidden state. */
  readonly forbidden: Signal<ForbiddenState | null> =
    this.forbiddenState.asReadonly();
  /** Set by an `AUTH_PROVIDER_UNAVAILABLE` outcome. The session is kept; the user may retry. */
  readonly serviceUnavailable: Signal<ServiceUnavailableState | null> =
    this.unavailableState.asReadonly();
  /** True while the active organization is the suspended one. Selects the suspended-organization state. */
  readonly organizationSuspended: Signal<boolean> = computed(() => {
    const suspended = this.suspended();
    return (
      suspended !== null &&
      suspended.organizationId === this.activeOrganizationId()
    );
  });
  /** Same condition, named for its use: writes for the suspended organization are blocked. */
  readonly writesBlocked: Signal<boolean> = this.organizationSuspended;

  constructor(private readonly deps: OutcomeHandlerDeps) {
    this.subscriptions.push(
      deps.adapter.activeOrganization.subscribe((membership) => {
        this.activeOrganizationId.set(membership?.organizationId ?? null);
      }),
      deps.adapter.sessionEvents.subscribe((event) => {
        if (event.type === "sessionEnded") this.reset();
        else if (event.type === "organizationSwitched")
          this.forbiddenState.set(null);
      }),
    );
  }

  /** Applies one outcome. Resolves when the session action, if any, has finished. */
  handle(outcome: ObservedApiOutcome): Promise<void> {
    switch (outcome.kind) {
      case "unauthenticated":
        return this.endSessionAndLeave();
      case "forbidden":
        this.forbiddenState.set(
          outcome.correlationId === undefined
            ? {}
            : { correlationId: outcome.correlationId },
        );
        return Promise.resolve();
      case "organizationSuspended":
        this.suspended.set({ organizationId: this.activeOrganizationId() });
        return Promise.resolve();
      case "authProviderUnavailable":
        this.unavailableState.set(
          outcome.correlationId === undefined
            ? {}
            : { correlationId: outcome.correlationId },
        );
        return Promise.resolve();
    }
  }

  /** Leaves the forbidden state (for example after navigating away). */
  clearForbidden(): void {
    this.forbiddenState.set(null);
  }

  /** Call when the user retries: hides the service-unavailable state until the next outcome. */
  clearServiceUnavailable(): void {
    this.unavailableState.set(null);
  }

  dispose(): void {
    for (const subscription of this.subscriptions.splice(0))
      subscription.unsubscribe();
  }

  private reset(): void {
    this.forbiddenState.set(null);
    this.unavailableState.set(null);
    this.suspended.set(null);
  }

  private endSessionAndLeave(): Promise<void> {
    if (this.ending !== null) return this.ending;
    const run = (async (): Promise<void> => {
      const { adapter, loginPath, currentUrl, navigate, returnRoute } =
        this.deps;
      const url = currentUrl();
      if (url !== undefined && pathOnly(url) !== loginPath)
        returnRoute.set(url);
      try {
        await (adapter.handleUnauthenticated === undefined
          ? adapter.logout()
          : adapter.handleUnauthenticated());
      } catch {
        // Ending a session never fails the redirect.
      }
      await navigate(loginPath);
    })().finally(() => {
      this.ending = null;
    });
    this.ending = run;
    return run;
  }
}

export const OUTCOME_HANDLER = new InjectionToken<OutcomeHandler>(
  "OUTCOME_HANDLER",
);

/** Registers `OUTCOME_HANDLER`. Needs `provideAuthAdapter()` and the router. */
export const provideOutcomeHandler = (): Provider[] => [
  {
    provide: OUTCOME_HANDLER,
    useFactory: () => {
      const router = inject(Router);
      const handler = new OutcomeHandler({
        adapter: inject(AUTH_ADAPTER) as OutcomeAdapter,
        loginPath: inject(AUTH_ROUTES).login,
        currentUrl: () => router.url,
        // No query, fragment or history state (Requirement 6.8).
        navigate: (path) => router.navigateByUrl(router.createUrlTree([path])),
        returnRoute: inject(ReturnRouteStore),
      });
      inject(DestroyRef, { optional: true })?.onDestroy(() =>
        handler.dispose(),
      );
      return handler;
    },
  },
];

/** Subscribes `OUTCOME_HANDLER` to the bus bound to `token` (pass `API_OUTCOME_BUS` from `core/api`). */
export const provideApiOutcomeBinding = (
  token: InjectionToken<ApiOutcomeSource>,
): EnvironmentProviders =>
  makeEnvironmentProviders([
    provideEnvironmentInitializer(() => {
      const handler = inject(OUTCOME_HANDLER);
      const subscription = inject(token).outcomes.subscribe((outcome) => {
        void handler.handle(outcome);
      });
      inject(DestroyRef).onDestroy(() => subscription.unsubscribe());
    }),
  ]);

/** Binds `token` (pass `API_WRITE_BLOCKER` from `core/api`) to `OutcomeHandler.writesBlocked`. */
export const provideWriteBlocker = (
  token: InjectionToken<WriteBlockSource>,
): Provider => ({
  provide: token,
  useFactory: (): WriteBlockSource => {
    const handler = inject(OUTCOME_HANDLER);
    return { isWriteBlocked: () => handler.writesBlocked() };
  },
});
