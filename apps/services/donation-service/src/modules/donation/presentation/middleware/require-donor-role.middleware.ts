import type { NextFunction, Request, RequestHandler, Response } from "express";
import { forbidden } from "@pantryloop/backend-common";
import type { DonorRole } from "../../infrastructure/organization-context/organization-context-client.ts";
import { organizationTypeNotAllowed } from "../errors.ts";
import { donorContextOf } from "./tenant-scope.middleware.ts";

const DONOR_ROLES: readonly string[] = ["DONOR_ADMIN", "DONOR_STAFF"];

/**
 * Role gate for donor-only routes (SEC-002). Must run after
 * `tenantScopeMiddleware`. The role comes from the live membership check, never
 * from the token or a client-supplied value. Defaults to either donor role. A member whose role is not
 * a donor role belongs to a non-DONOR organization (FR-005, FS-007, 422). A donor role that is not
 * allowed on the route is an insufficient role inside the own organization (FS-003, 403).
 */
export function requireDonorRole(
  ...allowed: readonly DonorRole[]
): RequestHandler {
  const roles: readonly DonorRole[] =
    allowed.length > 0 ? allowed : ["DONOR_ADMIN", "DONOR_STAFF"];
  return (_req: Request, res: Response, next: NextFunction): void => {
    const context = donorContextOf(res);
    if (context === undefined) {
      next(forbidden());
      return;
    }
    if (!DONOR_ROLES.includes(context.role)) {
      next(organizationTypeNotAllowed());
      return;
    }
    if (!roles.includes(context.role)) {
      next(forbidden());
      return;
    }
    next();
  };
}
