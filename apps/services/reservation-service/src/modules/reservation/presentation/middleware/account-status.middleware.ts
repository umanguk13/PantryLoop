import type { AuthProvider } from "@pantryloop/backend-common";
import {
  AppError,
  forbidden,
  identityOf,
  unauthorized,
  userTokenMiddleware,
} from "@pantryloop/backend-common";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import { upstreamUnavailable } from "../errors.ts";

/**
 * Account status and platform roles of the calling user (SEC-001, SEC-002, FS-003).
 * The source is Organization_Service's membership snapshot (PL-003
 * `GET /internal/v1/users/{userId}/membership-snapshot`). Implementations reject
 * when the dependency fails; any non-AppError rejection is mapped to the
 * fail-closed `UPSTREAM_UNAVAILABLE` (FS-014).
 */
export interface AccountContext {
  readonly accountStatus: "ACTIVE" | "DISABLED";
  readonly platformRoles: readonly "PLATFORM_ADMIN"[];
}

export interface AccountContextProvider {
  getAccountContext(userId: string): Promise<AccountContext>;
}

const ACCOUNT_CONTEXT_KEY = "reservationAccountContext";

/** The account context attached by `accountStatusMiddleware`, if any. */
export function accountContextOf(res: Response): AccountContext | undefined {
  const value: unknown = res.locals[ACCOUNT_CONTEXT_KEY];
  return value === undefined ? undefined : (value as AccountContext);
}

/**
 * Must run after the user-token middleware. A non-ACTIVE account is refused with
 * FORBIDDEN before any membership, role or tenant check (FS-003). Fails closed when
 * the account status cannot be determined.
 */
export function accountStatusMiddleware(
  provider: AccountContextProvider,
): RequestHandler {
  return (_req: Request, res: Response, next: NextFunction): void => {
    const identity = identityOf(res);
    if (identity === undefined) {
      next(unauthorized());
      return;
    }
    let pending: Promise<AccountContext>;
    try {
      pending = provider.getAccountContext(identity.userId);
    } catch {
      next(upstreamUnavailable());
      return;
    }
    pending.then(
      (context) => {
        if (context.accountStatus !== "ACTIVE") {
          next(forbidden("The account is disabled."));
          return;
        }
        res.locals[ACCOUNT_CONTEXT_KEY] = context;
        next();
      },
      (error: unknown) => {
        next(error instanceof AppError ? error : upstreamUnavailable());
      },
    );
  };
}

/**
 * The ordered first two checks for every `/api/v1` route: authentication with the
 * shared user-token middleware (PL-002), then active account. Later checks
 * (membership, role, tenant scope) are mounted after this pair.
 */
export function callerAuthentication(deps: {
  readonly authProvider: AuthProvider;
  readonly accounts: AccountContextProvider;
}): RequestHandler[] {
  return [
    userTokenMiddleware(deps.authProvider),
    accountStatusMiddleware(deps.accounts),
  ];
}
