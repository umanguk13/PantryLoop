/**
 * Platform_Admin gate (FR-043, FR-111). Platform_Admin is a platform role record, never a
 * Membership. A caller without it gets `FORBIDDEN` and a `DENIED` audit event.
 */
import {
  correlationIdOf,
  forbidden,
  identityOf,
  unauthorized,
} from "@pantryloop/backend-common";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { DenialAuditRecorder } from "./denial-audit.ts";

/** Satisfied by `PlatformRoleRepository`. */
export interface PlatformRoleSource {
  isPlatformAdminForInternal(userId: string): Promise<boolean>;
}

export function requirePlatformAdmin(
  roles: PlatformRoleSource,
  audit: DenialAuditRecorder,
): RequestHandler {
  return (_req: Request, res: Response, next: NextFunction): void => {
    const identity = identityOf(res);
    if (identity === undefined) {
      next(unauthorized());
      return;
    }
    const run = async (): Promise<void> => {
      if (await roles.isPlatformAdminForInternal(identity.userId)) return;
      await audit.recordDenied({
        actorUserId: identity.userId,
        reason: "NOT_PLATFORM_ADMIN",
        correlationId: correlationIdOf(res),
      });
      throw forbidden();
    };
    run().then(
      () => {
        next();
      },
      (error: unknown) => {
        next(error);
      },
    );
  };
}
