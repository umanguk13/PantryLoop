/**
 * `POST /api/v1/organizations/{id}/suspend`, `POST .../reactivate` (Platform_Admin, FR-083, FR-084)
 * and `GET .../status-history` (Platform_Admin sees every field, an ACTIVE Admin_Role member sees
 * the transitions only). Not mounted into `app.ts` here (task 14.1).
 */
import {
  AppError,
  badRequest,
  correlationIdOf,
  identityOf,
  notFound,
  unauthorized,
} from "@pantryloop/backend-common";
import express from "express";
import type {
  ErrorRequestHandler,
  NextFunction,
  Request,
  RequestHandler,
  Response,
  Router,
} from "express";
import type { ManageOrganizationStatus } from "../../application/manage-organization-status.ts";
import { UnitOfWorkUnavailableError } from "../../infrastructure/prisma/unit-of-work.ts";
import type { DenialAuditRecorder } from "../middleware/denial-audit.ts";
import { requireAdminRole } from "../middleware/require-admin-role.middleware.ts";
import {
  requirePlatformAdmin,
  type PlatformRoleSource,
} from "../middleware/require-platform-admin.middleware.ts";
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

export interface StatusRouterDeps {
  readonly auth: CallerAuthDeps;
  readonly platformRoles: PlatformRoleSource;
  readonly memberships: TenantMembershipLookup;
  readonly denialAudit: DenialAuditRecorder;
  readonly manageStatus: ManageOrganizationStatus;
  /** Max JSON body size. Default 4kb (transport bound, not a reason rule). */
  readonly bodyLimit?: string;
}

type HistoryView = "all" | "organization";
const VIEW_LOCALS_KEY = "statusHistoryView";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const markPlatformAdminRoute: RequestHandler = (
  _req: Request,
  res: Response,
  next: NextFunction,
): void => {
  res.locals[ROUTE_CLASS_LOCALS_KEY] = "platform-admin";
  next();
};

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

function mapUnavailable(error: unknown): never {
  if (error instanceof UnitOfWorkUnavailableError) {
    throw new AppError(
      503,
      "UPSTREAM_UNAVAILABLE",
      "The service is temporarily unavailable. Retry the request.",
    );
  }
  throw error;
}

export function createStatusRouter(deps: StatusRouterDeps): Router {
  const router = express.Router();
  const adminGate = [
    ...authenticateCaller(deps.auth),
    markPlatformAdminRoute,
    requirePlatformAdmin(deps.platformRoles, deps.denialAudit),
    express.json({ limit: deps.bodyLimit ?? "4kb" }),
  ];

  const change =
    (action: "suspend" | "reactivate") =>
    async (req: Request, res: Response): Promise<void> => {
      const identity = identityOf(res);
      if (identity === undefined) throw unauthorized();
      const organizationId = String(req.params["id"] ?? "");
      if (!UUID.test(organizationId)) throw notFound();
      const body: unknown = req.body;
      const reason =
        typeof body === "object" && body !== null
          ? (body as Record<string, unknown>)["reason"]
          : undefined;
      const result = await deps.manageStatus[action]({
        actorUserId: identity.userId,
        organizationId: organizationId.toLowerCase(),
        reason,
        correlationId: correlationIdOf(res),
      }).catch(mapUnavailable);
      setNoStore(res);
      res.status(200).json(result);
    };

  router.post(
    "/api/v1/organizations/:id/suspend",
    ...adminGate,
    change("suspend"),
  );
  router.post(
    "/api/v1/organizations/:id/reactivate",
    ...adminGate,
    change("reactivate"),
  );

  const tenant = resolveTenantScope({
    paramName: "id",
    memberships: deps.memberships,
    audit: deps.denialAudit,
  });
  const adminRole = requireAdminRole(deps.denialAudit);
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
        res.locals[VIEW_LOCALS_KEY] = "all" satisfies HistoryView;
        return;
      }
      res.locals[ROUTE_CLASS_LOCALS_KEY] = "tenant-scoped";
      await runMiddleware(tenant, req, res);
      await runMiddleware(adminRole, req, res);
      res.locals[VIEW_LOCALS_KEY] = "organization" satisfies HistoryView;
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
    "/api/v1/organizations/:id/status-history",
    ...authenticateCaller(deps.auth),
    selectView,
    async (req: Request, res: Response): Promise<void> => {
      const rawId = String(req.params["id"] ?? "");
      if (!UUID.test(rawId)) throw notFound();
      const view = res.locals[VIEW_LOCALS_KEY] as HistoryView;
      const scope = tenantContextOf(res)?.scope;
      if (view === "organization" && scope === undefined) throw unauthorized();
      const page = await (
        view === "organization" && scope !== undefined
          ? deps.manageStatus.listStatusHistory({ view: "organization", scope })
          : view === "all"
            ? deps.manageStatus.listStatusHistory({
                view: "all",
                organizationId: rawId.toLowerCase(),
              })
            : Promise.reject(unauthorized())
      ).catch(mapUnavailable);
      setNoStore(res);
      res.status(200).json(page);
    },
  );

  const bodyParseErrors: ErrorRequestHandler = (error, _req, _res, next) => {
    const type = (error as { type?: unknown } | null)?.type;
    if (type === "entity.parse.failed" || type === "entity.too.large") {
      next(badRequest("The request body is not valid."));
      return;
    }
    next(error);
  };
  router.use(bodyParseErrors);

  return router;
}
