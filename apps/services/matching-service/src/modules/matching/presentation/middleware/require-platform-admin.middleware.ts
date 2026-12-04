import {
  AppError,
  forbidden,
  identityOf,
  unauthorized,
} from "@pantryloop/backend-common";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { PlatformAccountReader } from "../../application/ports/platform-account-reader.ts";
import { upstreamUnavailable } from "../errors.ts";

/**
 * Gate for Platform_Admin routes (policy read, creation, activation, SEC-002).
 * Must run after `userTokenMiddleware`. A Platform_Admin acts under their own
 * identity and holds no NGO membership. The role comes from the same source as
 * donation-service (Organization's membership snapshot), read live on every
 * request. A DISABLED account is refused. Source failure gives 503
 * `UPSTREAM_UNAVAILABLE` and the request fails closed.
 */
export function requirePlatformAdmin(
  reader: PlatformAccountReader,
): RequestHandler {
  return (_req: Request, res: Response, next: NextFunction): void => {
    const identity = identityOf(res);
    if (identity === undefined) {
      next(unauthorized());
      return;
    }
    reader.getAccountContext(identity.userId).then(
      (context) => {
        if (
          context.accountStatus !== "ACTIVE" ||
          !context.platformRoles.includes("PLATFORM_ADMIN")
        ) {
          next(forbidden());
          return;
        }
        next();
      },
      (error: unknown) => {
        next(error instanceof AppError ? error : upstreamUnavailable());
      },
    );
  };
}
