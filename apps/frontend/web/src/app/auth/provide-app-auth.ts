import {
  DestroyRef,
  inject,
  Injector,
  provideAppInitializer,
  type EnvironmentProviders,
  type Provider,
} from "@angular/core";
import { TranslocoService } from "@jsverse/transloco";
import {
  API_ACCESS_TOKEN_SOURCE,
  API_CLIENT,
  API_CLIENT_PLATFORM,
  API_OUTCOME_BUS,
  API_REQUEST_CONTEXT,
  API_TOKEN_REFRESHER,
  API_WRITE_BLOCKER,
  createSubmission,
  provideApiClient,
  type ApiRequestContext,
  type IdempotencyArg,
} from "@pantryloop/frontend/core/api";
import {
  ApiAuthContextSource,
  AUTH_ADAPTER,
  AUTH_CONFIG,
  AUTH_CONTEXT_SOURCE,
  AUTH_REFRESH_LOCK,
  AUTH_ROUTES,
  AUTH_TRANSPORT,
  SESSION_STRATEGY,
  WebCookieSessionStrategy,
  createWebRefreshLock,
  provideApiOutcomeBinding,
  provideAuthAdapter,
  provideAuthTokenRefresher,
  provideOutcomeHandler,
  provideWriteBlocker,
  type AuthConfig,
  type AuthRoutes,
  type ContextApi,
} from "@pantryloop/frontend/core/auth";
import { SHELL_SESSION } from "@pantryloop/frontend/core/layout";
import { RUNTIME_CONFIG } from "../../bootstrap/runtime-config.token.ts";
import { createFetchAuthTransport } from "./fetch-auth-transport.ts";

/**
 * Timing of the proactive token refresh (Requirement 16.8).
 *
 * PROPOSAL, not a Product Owner decision: refresh 60 seconds before the access token expires, and
 * retry a transient refresh failure after 15 seconds. Both are configuration values, kept in this
 * one place so a decision changes one line.
 */
export const APP_AUTH_CONFIG: AuthConfig = Object.freeze({
  refreshSafetyMarginSeconds: 60,
  refreshRetryDelaySeconds: 15,
});

/**
 * Builds the `AUTH_ROUTES` the guards redirect to from the route path constants, so the route
 * table and the guards cannot disagree.
 */
export function authRoutesFor(paths: {
  readonly login: string;
  readonly forbidden: string;
}): AuthRoutes {
  return {
    login: `/${paths.login}`,
    home: "/",
    forbidden: `/${paths.forbidden}`,
  };
}

/**
 * Composition of authentication for the web application (Requirements 15, 16, 17, 18.6, 23.2).
 *
 * `core/auth` and `core/api` do not import each other. This function joins them by injection:
 *
 * - `AUTH_TRANSPORT`: `fetch` against the API base URL from Runtime_Config.
 * - `SESSION_STRATEGY`: `WebCookieSessionStrategy` (httpOnly refresh cookie, nothing in storage).
 *   Capacitor and Electron strategies are added with their platform tasks.
 * - `AUTH_CONTEXT_SOURCE`: `/me` through the `API_CLIENT`. The client is looked up on first use,
 *   because the client's interceptors need the write blocker, which needs the adapter, which needs
 *   this source. Resolving it eagerly would be a circular dependency.
 * - `API_ACCESS_TOKEN_SOURCE`, `API_REQUEST_CONTEXT`, `API_TOKEN_REFRESHER`: backed by the adapter.
 * - The outcome handler listens to `API_OUTCOME_BUS` and feeds `API_WRITE_BLOCKER`.
 * - `SHELL_SESSION`: the adapter, replacing the TEMPORARY(28.3) placeholder.
 *
 * - An app initializer runs `restoreSession` before the first navigation (Requirement 15.1).
 */
export function provideAppAuth(routes: {
  readonly login: string;
  readonly forbidden: string;
}): (Provider | EnvironmentProviders)[] {
  return [
    provideApiClient(),
    { provide: API_CLIENT_PLATFORM, useValue: "web" },
    { provide: AUTH_ROUTES, useValue: authRoutesFor(routes) },
    { provide: AUTH_CONFIG, useValue: APP_AUTH_CONFIG },
    {
      provide: AUTH_TRANSPORT,
      useFactory: () =>
        createFetchAuthTransport({
          apiBaseUrl: inject(RUNTIME_CONFIG).apiBaseUrl,
        }),
    },
    {
      provide: SESSION_STRATEGY,
      useFactory: () => new WebCookieSessionStrategy(inject(AUTH_TRANSPORT)),
    },
    { provide: AUTH_REFRESH_LOCK, useFactory: () => createWebRefreshLock() },
    {
      provide: AUTH_CONTEXT_SOURCE,
      useFactory: () => {
        const injector = inject(Injector);
        const api: ContextApi<IdempotencyArg> = {
          get: (path) => injector.get(API_CLIENT).get(path),
          post: (path, body, idempotency) =>
            injector.get(API_CLIENT).post(path, body, idempotency),
        };
        return new ApiAuthContextSource({
          api,
          newSubmission: () => createSubmission(),
        });
      },
    },
    provideAuthAdapter(),
    {
      provide: API_ACCESS_TOKEN_SOURCE,
      useFactory: () => inject(AUTH_ADAPTER),
    },
    {
      provide: API_REQUEST_CONTEXT,
      useFactory: (): ApiRequestContext => {
        const adapter = inject(AUTH_ADAPTER);
        const transloco = inject(TranslocoService);
        let activeOrganizationId: string | null = null;
        // The context observable replays its latest value, so this holds the current one.
        const subscription = adapter.context.subscribe((context) => {
          activeOrganizationId = context?.activeOrganizationId ?? null;
        });
        inject(DestroyRef).onDestroy(() => subscription.unsubscribe());
        return {
          getActiveOrganizationId: () => activeOrganizationId,
          getLocale: () => transloco.getActiveLang(),
        };
      },
    },
    provideAuthTokenRefresher(API_TOKEN_REFRESHER),
    provideOutcomeHandler(),
    provideApiOutcomeBinding(API_OUTCOME_BUS),
    provideWriteBlocker(API_WRITE_BLOCKER),
    { provide: SHELL_SESSION, useExisting: AUTH_ADAPTER },
    // Bootstrap waits for the restore, so a page reload re-authenticates before the first
    // navigation renders protected content (Requirement 15.1). A failed restore is not an error
    // here: the adapter ends as `unauthenticated` or `reauthRequired` and the guards redirect.
    provideAppInitializer(async () => {
      await inject(AUTH_ADAPTER).restoreSession();
    }),
  ];
}
