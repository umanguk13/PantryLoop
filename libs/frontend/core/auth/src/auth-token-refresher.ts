/**
 * Adapter between `AuthAdapter.refresh()` and the `TokenRefresher` port that `core/api` declares
 * (Requirement 16.6, task 19.13).
 *
 * `core/auth` never imports `core/api` (design.md Library Catalogue), so the port is described
 * structurally here: `AuthTokenRefresher` has the same shape as `core/api`'s `TokenRefresher`, and
 * `InjectionToken<AuthTokenRefresher>` is accepted for `API_TOKEN_REFRESHER`. The circle between the
 * two libraries is closed only by injection, in the app composition root:
 *
 *     providers: [
 *       provideApiClient(),
 *       provideAuthAdapter(),
 *       provideAuthTokenRefresher(API_TOKEN_REFRESHER),
 *       { provide: API_ACCESS_TOKEN_SOURCE, useFactory: () => inject(AUTH_ADAPTER) },
 *     ]
 *
 * The refresh itself is `DefaultAuthAdapter.refresh()`: single-flight, run inside the cross-tab
 * lock, and it ends the session (clears credentials, emits `sessionEnded`, moves to
 * `unauthenticated`) when the refresh is rejected or reused. This file only maps its result to a
 * boolean.
 */
import { inject, type InjectionToken, type Provider } from "@angular/core";
import { AUTH_ADAPTER, type AuthOperationResult } from "./auth-adapter.ts";

/** Structural twin of `core/api`'s `TokenRefresher`. */
export interface AuthTokenRefresher {
  refresh(): Promise<boolean>;
}

/** The part of `AuthAdapter` the refresher needs. */
export interface RefreshingAdapter {
  refresh(): Promise<AuthOperationResult>;
}

/** `true` when a new access token is now held. A rejection of the adapter's promise counts as `false`. */
export const createAuthTokenRefresher = (
  adapter: RefreshingAdapter,
): AuthTokenRefresher => ({
  async refresh() {
    try {
      return (await adapter.refresh()).ok;
    } catch {
      return false;
    }
  },
});

/** Binds `token` (pass `API_TOKEN_REFRESHER` from `core/api`) to the registered `AUTH_ADAPTER`. */
export const provideAuthTokenRefresher = (
  token: InjectionToken<AuthTokenRefresher>,
): Provider => ({
  provide: token,
  useFactory: () => createAuthTokenRefresher(inject(AUTH_ADAPTER)),
});
