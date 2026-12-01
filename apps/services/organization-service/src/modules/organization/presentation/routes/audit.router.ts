/**
 * `GET /api/v1/organizations/{id}/audit-events` (FR-112, OD-16). Two caller classes share the route:
 * a Platform_Admin sees all Audit_Events of the Organization; otherwise the caller must be an ACTIVE
 * Admin_Role member of it and sees the organization-visible action set. A non-member gets 404 and a
 * `DENIED` audit event, a member without an Admin_Role gets 403 and a `DENIED` audit event.
 * Not mounted into `app.ts` here (task 14.1).
 */
import {
  AppError,
  badRequest,
  identityOf,
  notFound,
  unauthorized,
} from "@pantryloop/backend-common";
import express from "express";
import type {
  NextFunction,
  Request,
  RequestHandler,
  Response,
  Router,
} from "express";
import type {
  AuditHistory,
  AuditHistoryView,
} from "../../application/audit-history.ts";
import { UnitOfWorkUnavailableError } from "../../infrastructure/prisma/unit-of-work.ts";
import type { DenialAuditRecorder } from "../middleware/denial-audit.ts";
import { requireAdminRole } from "../middleware/require-admin-role.middleware.ts";
import type { PlatformRoleSource } from "../middleware/require-platform-admin.middleware.ts";
import {
  ROUTE_CLASS_LOCALS_KEY,
  authenticateCaller,
  type CallerAuthDeps,
} from "../middleware/self-service-route.ts";
import {
  resolveTenantScope,
  tenantContextOf,
  type TenantMembershipLookup,
} from "../middleware/tenant-scope.middleware.ts";
import { setNoStore } from "../no-store.ts";

export interface AuditRouterDeps {
  readonly auth: CallerAuthDeps;
  readonly platformRoles: PlatformRoleSource;
  readonly memberships: TenantMembershipLookup;
  readonly denialAudit: DenialAuditRecorder;
  readonly auditHistory: AuditHistory;
}

const VIEW_LOCALS_KEY = "auditHistoryView";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const POSITIVE_INTEGER = /^[1-9][0-9]{0,8}$/;

/** Runs a connect-style middleware and resolves when it calls `next` (rejects on an error). */
function runMiddleware(
  handler: RequestHandler,
  req: Request,
  res: Response,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    handler(req, res, (error?: unknown) => {
      if (error === undefined) resolve();
      else
        reject(error instanceof Error ? error : new Error("middleware failed"));
    });
  });
}

function queryString(req: Request, name: string): string | undefined {
  const value: unknown = req.query[name];
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    throw badRequest("The request is not valid.", {
      issues: [{ field: name, code: `invalid_${name}` }],
    });
  }
  return value;
}

export function createAuditRouter(deps: AuditRouterDeps): Router {
  const router = express.Router();
  const tenant = resolveTenantScope({
    paramName: "id",
    memberships: deps.memberships,
    audit: deps.denialAudit,
  });
  const adminRole = requireAdminRole(deps.denialAudit);

  /** Platform_Admin sees everything; everyone else must be an Admin_Role member (limited set). */
  const selectView: RequestHandler = (
    req: Request,
    res: Response,
    next: NextFunction,
  ): void => {
    const run = async (): Promise<void> => {
      const identity = identityOf(res);
      if (identity === undefined) throw unauthorized();
      if (
        await deps.platformRoles.isPlatformAdminForInternal(identity.userId)
      ) {
        res.locals[ROUTE_CLASS_LOCALS_KEY] = "platform-admin";
        res.locals[VIEW_LOCALS_KEY] = "all";
        return;
      }
      res.locals[ROUTE_CLASS_LOCALS_KEY] = "tenant-scoped";
      await runMiddleware(tenant, req, res);
      await runMiddleware(adminRole, req, res);
      res.locals[VIEW_LOCALS_KEY] = "organization";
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

  router.get(
    "/api/v1/organizations/:id/audit-events",
    ...authenticateCaller(deps.auth),
    selectView,
    async (req: Request, res: Response): Promise<void> => {
      const view = res.locals[VIEW_LOCALS_KEY] as AuditHistoryView;
      const rawId = String(req.params["id"] ?? "");
      if (!UUID.test(rawId)) throw notFound();
      // Members use the id validated by the tenant resolver; Platform_Admin uses the validated path id.
      const organizationId =
        view === "organization"
          ? (tenantContextOf(res)?.scope.organizationId ?? rawId.toLowerCase())
          : rawId.toLowerCase();

      const rawLimit = queryString(req, "limit");
      if (rawLimit !== undefined && !POSITIVE_INTEGER.test(rawLimit)) {
        throw badRequest("The request is not valid.", {
          issues: [{ field: "limit", code: "invalid_limit" }],
        });
      }
      const cursor = queryString(req, "cursor");
      const page = await deps.auditHistory
        .listAuditHistory({
          organizationId,
          view,
          limit: rawLimit === undefined ? undefined : Number(rawLimit),
          cursor,
        })
        .catch((error: unknown) => {
          if (error instanceof UnitOfWorkUnavailableError) {
            throw new AppError(
              503,
              "UPSTREAM_UNAVAILABLE",
              "The service is temporarily unavailable. Retry the request.",
            );
          }
          throw error;
        });
      setNoStore(res);
      res.status(200).json(page);
    },
  );

  return router;
}
