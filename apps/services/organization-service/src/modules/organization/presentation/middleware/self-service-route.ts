/**
 * Self-service route class (design step 4): registration, the caller's own organizations list and
 * invitation acceptance. These routes need a verified user and an enabled account but no tenant
 * check, because the caller is not yet (or not only) a member of the organization involved.
 *
 * `authenticateCaller` is steps 2 and 3 and is the prefix of every other `/api/v1` route class.
 * Step 1 (correlation id) is mounted app-wide by the caller.
 */
import { userTokenMiddleware } from "@pantryloop/backend-common";
import type { AuthProvider } from "@pantryloop/backend-common";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import { accountStatusMiddleware } from "./account-status.middleware.ts";
import type { AccountStatusSource } from "./account-status.middleware.ts";

export const ROUTE_CLASS_LOCALS_KEY = "routeClass";

export type RouteClass =
  "self-service" | "tenant-scoped" | "platform-admin" | "public";

export interface CallerAuthDeps {
  readonly authProvider: AuthProvider;
  readonly accounts: AccountStatusSource;
}

/** Token verification through the shared `AuthProvider`, then the account status check. */
export function authenticateCaller(deps: CallerAuthDeps): RequestHandler[] {
  return [
    userTokenMiddleware(deps.authProvider),
    accountStatusMiddleware(deps.accounts),
  ];
}

export function routeClassOf(res: Response): RouteClass | undefined {
  const value: unknown = res.locals[ROUTE_CLASS_LOCALS_KEY];
  return value === undefined ? undefined : (value as RouteClass);
}

function markRouteClass(routeClass: RouteClass): RequestHandler {
  return (_req: Request, res: Response, next: NextFunction): void => {
    res.locals[ROUTE_CLASS_LOCALS_KEY] = routeClass;
    next();
  };
}

/** Handlers for a self-service route: authenticate, check account, mark the class. */
export function selfServiceRoute(deps: CallerAuthDeps): RequestHandler[] {
  return [...authenticateCaller(deps), markRouteClass("self-service")];
}
