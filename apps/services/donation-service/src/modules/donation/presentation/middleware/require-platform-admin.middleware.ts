import type { NextFunction, Request, RequestHandler, Response } from "express";
import { forbidden } from "@pantryloop/backend-common";
import { accountContextOf } from "./account-status.middleware.ts";

/**
 * Gate for Platform_Admin routes (SEC-002). Must run after
 * `accountStatusMiddleware`. A Platform_Admin acts under their own identity and
 * holds no Membership, so this does not use the tenant scope.
 */
export function requirePlatformAdmin(): RequestHandler {
  return (_req: Request, res: Response, next: NextFunction): void => {
    const context = accountContextOf(res);
    if (
      context === undefined ||
      !context.platformRoles.includes("PLATFORM_ADMIN")
    ) {
      next(forbidden());
      return;
    }
    next();
  };
}
