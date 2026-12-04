/**
 * Functional route guards (Requirements 17.1, 17.2, 17.7, 6.7, 16.11).
 *
 * Every guard works as `canActivate` and as `canMatch`. Each decides from the current context held
 * by the `AuthAdapter` and waits while the adapter is still `initializing`. Guards are a UI
 * convenience: the Gateway and every service re-check each request, so a guard is never the only
 * access control. Redirects carry no query parameter, fragment or history state (Requirement 6.8);
 * the return route stays in `ReturnRouteStore` (memory only).
 */
import { inject, InjectionToken } from "@angular/core";
import {
  Router,
  type ActivatedRouteSnapshot,
  type GuardResult,
  type Route,
  type RouterStateSnapshot,
  type UrlSegment,
} from "@angular/router";
import { filter, firstValueFrom } from "rxjs";
import {
  hasRole,
  isOrganizationActive,
  type OrganizationStatus,
} from "@pantryloop/frontend/core/permissions";
import type {
  AuthState,
  PlatformRole,
  RequestContext,
} from "@pantryloop/frontend/shared/models";
import { AUTH_ADAPTER } from "./auth-adapter.ts";
import { ReturnRouteStore } from "./return-route.ts";

/** Routes the guards redirect to. Paths are absolute, relative to the app root. */
export interface AuthRoutes {
  readonly login: string;
  /** Where an already signed-in user goes from a guest-only route when no return route is pending. */
  readonly home: string;
  /** Where a signed-in user goes when a `canActivate` guard denies for role or organization reasons. */
  readonly forbidden: string;
}

export const AUTH_ROUTES = new InjectionToken<AuthRoutes>("AUTH_ROUTES", {
  providedIn: "root",
  factory: () => ({ login: "/login", home: "/", forbidden: "/forbidden" }),
});

/** Route data key read by `organizationStatusGuard`. Value is an `OrganizationStatus`; default `VERIFIED`. */
const REQUIRED_STATUS_DATA_KEY = "requiredOrganizationStatus";
const ORGANIZATION_STATUSES: readonly OrganizationStatus[] = [
  "PENDING",
  "VERIFIED",
  "REJECTED",
  "SUSPENDED",
];

/** Parameters of both `CanActivateFn` and `CanMatchFn`, so one function serves both. */
type GuardRoute = ActivatedRouteSnapshot | Route;
type GuardTarget = RouterStateSnapshot | UrlSegment[];
export type DualGuard = (
  route: GuardRoute,
  target: GuardTarget,
) => Promise<GuardResult>;

function isMatchCall(target: GuardTarget): target is UrlSegment[] {
  return Array.isArray(target);
}

function waitForSettledState(): Promise<AuthState> {
  return firstValueFrom(
    inject(AUTH_ADAPTER).authState.pipe(
      filter((state) => state !== "initializing"),
    ),
  );
}

const isSignedIn = (state: AuthState): boolean =>
  state === "authenticated" || state === "refreshing";

/** The URL being requested, as a relative path, for `canActivate` and `canMatch` alike. */
function requestedPath(
  router: Router,
  target: GuardTarget,
): string | undefined {
  if (!isMatchCall(target)) return target.url;
  const extracted = router.getCurrentNavigation()?.extractedUrl;
  return extracted === undefined ? undefined : router.serializeUrl(extracted);
}

function pathOnly(path: string): string {
  const end = path.search(/[?#]/);
  return end === -1 ? path : path.slice(0, end);
}

/** Builds a guard from a check on a signed-in user's context. */
function guard(
  decide: (context: RequestContext | null, route: GuardRoute) => boolean,
): DualGuard {
  return async (route, target) => {
    const router = inject(Router);
    const routes = inject(AUTH_ROUTES);
    const returnRoutes = inject(ReturnRouteStore);
    const adapter = inject(AUTH_ADAPTER);
    const state = await waitForSettledState();
    if (!isSignedIn(state)) {
      const requested = requestedPath(router, target);
      if (requested !== undefined && pathOnly(requested) !== routes.login) {
        returnRoutes.set(requested);
      }
      return router.createUrlTree([routes.login]);
    }
    const context = await firstValueFrom(adapter.context);
    if (decide(context, route)) return true;
    // A denied `canMatch` leaves the route unmatched, so the user reaches the not-found page and
    // learns nothing about the route. `canActivate` goes to the forbidden route.
    return isMatchCall(target)
      ? false
      : router.createUrlTree([routes.forbidden]);
  };
}

/** Requires a signed-in user. Otherwise redirects to login and keeps the requested path in memory. */
export const authGuard: DualGuard = guard(() => true);

/**
 * Only for signed-out users (for example the login page). A signed-in user goes to the pending
 * return route, or to home when there is none.
 */
export const guestGuard: DualGuard = async () => {
  const router = inject(Router);
  const routes = inject(AUTH_ROUTES);
  const returnRoutes = inject(ReturnRouteStore);
  const state = await waitForSettledState();
  if (!isSignedIn(state)) return true;
  return router.parseUrl(returnRoutes.consume() ?? routes.home);
};

/** Requires one of `roles` in the active organization (all memberships when none is active). */
export function roleGuard(
  roles: PlatformRole | readonly PlatformRole[],
): DualGuard {
  return guard((context) => hasRole(context, roles));
}

/** Requires an active organization to be selected, of any status. */
export const activeOrganizationGuard: DualGuard = guard(
  (context) =>
    context !== null &&
    context.activeOrganizationId !== undefined &&
    context.memberships.some(
      (m) => m.organizationId === context.activeOrganizationId,
    ),
);

/**
 * Requires the active organization to have the status in route data `requiredOrganizationStatus`
 * (default `VERIFIED`). An unrecognised value denies.
 */
export const organizationStatusGuard: DualGuard = guard((context, route) => {
  const configured: unknown = route.data?.[REQUIRED_STATUS_DATA_KEY];
  if (configured === undefined) return isOrganizationActive(context);
  if (
    typeof configured !== "string" ||
    !(ORGANIZATION_STATUSES as readonly string[]).includes(configured)
  ) {
    return false;
  }
  return isOrganizationActive(context, configured as OrganizationStatus);
});
