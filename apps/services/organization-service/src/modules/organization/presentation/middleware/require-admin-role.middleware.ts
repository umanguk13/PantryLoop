/**
 * Role and organization-status gates (design steps 5 and 6; FR-055, FR-068, FR-111).
 *
 * `requireAdminRole` runs after `resolveTenantScope`. A member without an Admin_Role gets
 * `FORBIDDEN` and a `DENIED` audit event. `requireWritableOrganization` runs after it and blocks
 * writes while the organization is SUSPENDED.
 */
import {
  correlationIdOf,
  forbidden,
  organizationSuspended,
  unauthorized,
} from "@pantryloop/backend-common";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import { isAdminRole } from "../../domain/role-compatibility.ts";
import type { DenialAuditRecorder } from "./denial-audit.ts";
import { tenantContextOf } from "./tenant-scope.middleware.ts";

export function requireAdminRole(audit: DenialAuditRecorder): RequestHandler {
  return (_req: Request, res: Response, next: NextFunction): void => {
    const context = tenantContextOf(res);
    if (context === undefined) {
      next(unauthorized());
      return;
    }
    if (isAdminRole(context.scope.callerRole)) {
      next();
      return;
    }
    audit
      .recordDenied({
        actorUserId: context.scope.callerUserId,
        reason: "ROLE_NOT_PERMITTED",
        correlationId: correlationIdOf(res),
        organizationId: context.scope.organizationId,
      })
      .then(
        () => {
          next(forbidden());
        },
        (error: unknown) => {
          next(error);
        },
      );
  };
}

/** Blocks member writes while the organization is SUSPENDED (FR-084). */
export function requireWritableOrganization(): RequestHandler {
  return (_req: Request, res: Response, next: NextFunction): void => {
    const context = tenantContextOf(res);
    if (context === undefined) {
      next(unauthorized());
      return;
    }
    next(
      context.organizationStatus === "SUSPENDED"
        ? organizationSuspended()
        : undefined,
    );
  };
}
