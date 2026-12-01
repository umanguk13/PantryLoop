import type { NextFunction, Request, RequestHandler, Response } from "express";
import {
  AppError,
  forbidden,
  identityOf,
  unauthorized,
} from "@pantryloop/backend-common";
import { upstreamUnavailable } from "../errors.ts";

/**
 * Account status and platform roles of the calling user (FR-009, SEC-002).
 * The source is Organization_Service's membership snapshot (PL-003
 * `GET /internal/v1/users/{userId}/membership-snapshot`). Until that endpoint
 * is reachable, tests supply an in-memory provider. Implementations reject with
 * the AppError `UPSTREAM_UNAVAILABLE` when the dependency fails (FR-113).
 */
export interface AccountContext {
  readonly accountStatus: "ACTIVE" | "DISABLED";
  readonly platformRoles: readonly "PLATFORM_ADMIN"[];
}

export interface AccountContextProvider {
  getAccountContext(userId: string): Promise<AccountContext>;
}

const ACCOUNT_CONTEXT_KEY = "donationAccountContext";

/** The account context attached by `accountStatusMiddleware`, if any. */
export function accountContextOf(res: Response): AccountContext | undefined {
  const value: unknown = res.locals[ACCOUNT_CONTEXT_KEY];
  return value === undefined ? undefined : (value as AccountContext);
}

/**
 * Must run after the user-token middleware. A DISABLED account is refused with
 * FORBIDDEN before any role check (FR-009, FS-003). Fails closed with
 * UPSTREAM_UNAVAILABLE when the account status cannot be determined (FR-113).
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
    provider.getAccountContext(identity.userId).then(
      (context) => {
        if (context.accountStatus !== "ACTIVE") {
          next(forbidden());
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
