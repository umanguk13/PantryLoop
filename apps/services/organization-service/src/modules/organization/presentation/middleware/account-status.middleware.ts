/**
 * Account status check (design "Authentication and authorization", step 3; FR-068, SEC-002).
 *
 * Runs after the shared user-token middleware. A DISABLED account is refused with `FORBIDDEN`.
 * A row in `account_status` with status DISABLED means disabled; no row means active.
 */
import {
  forbidden,
  identityOf,
  unauthorized,
} from "@pantryloop/backend-common";
import type { NextFunction, Request, RequestHandler, Response } from "express";

/** Satisfied by `AccountStatusRepository`. */
export interface AccountStatusSource {
  findForInternal(userId: string): Promise<{ readonly status: string } | null>;
}

export function accountStatusMiddleware(
  accounts: AccountStatusSource,
): RequestHandler {
  return (_req: Request, res: Response, next: NextFunction): void => {
    const identity = identityOf(res);
    if (identity === undefined) {
      next(unauthorized());
      return;
    }
    accounts.findForInternal(identity.userId).then(
      (row) => {
        if (row !== null && row.status === "DISABLED") {
          next(forbidden("The account is disabled."));
          return;
        }
        next();
      },
      (error: unknown) => {
        next(error);
      },
    );
  };
}
