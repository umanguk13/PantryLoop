import {
  AppError,
  forbidden,
  identityOf,
  notFound,
  unauthorized,
} from "@pantryloop/backend-common";
import type { RequestHandler, Response } from "express";
import type { PlatformRole } from "../../domain/notification-types.ts";
import type { RecipientScope } from "../../infrastructure/prisma/notification.repository.ts";

export interface MembershipSnapshot {
  readonly accountStatus: "ACTIVE" | "DISABLED";
  readonly memberships: readonly {
    readonly organizationId: string;
    readonly role: Exclude<PlatformRole, "PLATFORM_ADMIN">;
  }[];
}

export interface MembershipSnapshotReader {
  getMembershipSnapshot(userId: string): Promise<MembershipSnapshot>;
}

export interface RecipientContext {
  readonly scope: RecipientScope;
  readonly role: Exclude<PlatformRole, "PLATFORM_ADMIN"> | null;
}

const RECIPIENT_CONTEXT = "notificationRecipientContext";
const ADMIN_ROLES: ReadonlySet<PlatformRole> = new Set([
  "DONOR_ADMIN",
  "NGO_ADMIN",
  "DELIVERY_ADMIN",
]);

export function recipientContextOf(
  res: Response,
): RecipientContext | undefined {
  const context: unknown = res.locals[RECIPIENT_CONTEXT];
  return context === undefined ? undefined : (context as RecipientContext);
}

export function recipientScopeMiddleware(deps: {
  readonly memberships: MembershipSnapshotReader;
  readonly auditDenied: (userId: string) => Promise<void>;
}): RequestHandler {
  return (req, res, next): void => {
    const identity = identityOf(res);
    if (!identity || !identity.userId) {
      next(unauthorized());
      return;
    }
    const raw = req.headers["x-active-organization-id"];
    if (
      raw !== undefined &&
      (typeof raw !== "string" || !raw.trim() || raw.length > 128)
    ) {
      next(forbidden());
      return;
    }
    const organizationId = typeof raw === "string" ? raw.trim() : null;
    const resolve = async (): Promise<void> => {
      let snapshot: MembershipSnapshot;
      try {
        snapshot = await deps.memberships.getMembershipSnapshot(
          identity.userId,
        );
      } catch {
        throw new AppError(
          503,
          "UPSTREAM_UNAVAILABLE",
          "A required service is temporarily unavailable.",
        );
      }
      if (snapshot.accountStatus !== "ACTIVE") throw forbidden();
      const membership =
        organizationId === null
          ? null
          : snapshot.memberships.find(
              (entry) => entry.organizationId === organizationId,
            );
      if (organizationId !== null && membership === undefined) {
        await deps.auditDenied(identity.userId);
        throw notFound();
      }
      const context: RecipientContext = {
        scope: { userId: identity.userId, organizationId },
        role: membership?.role ?? null,
      };
      res.locals[RECIPIENT_CONTEXT] = context;
    };
    resolve().then(() => next(), next);
  };
}

export function requireOrganizationAdmin(): RequestHandler {
  return (req, res, next): void => {
    const context = recipientContextOf(res);
    if (!context) {
      next(unauthorized());
      return;
    }
    if (
      context.scope.organizationId === null ||
      req.params["organizationId"] !== context.scope.organizationId
    ) {
      next(notFound());
      return;
    }
    if (context.role === null || !ADMIN_ROLES.has(context.role)) {
      next(forbidden());
      return;
    }
    next();
  };
}
