/**
 * `POST /api/v1/organizations/accounts/{userId}/disable` and `.../enable` (FR-100, FR-102).
 * Platform_Admin route class: verified user, enabled account, Platform_Admin role record. There is
 * deliberately no route that grants or revokes a platform role (FR-101, OD-07). Not mounted into
 * `app.ts` here (task 14.1).
 */
import {
  AppError,
  badRequest,
  correlationIdOf,
  identityOf,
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
import type { ManageAccounts } from "../../application/manage-accounts.ts";
import { UnitOfWorkUnavailableError } from "../../infrastructure/prisma/unit-of-work.ts";
import type { DenialAuditRecorder } from "../middleware/denial-audit.ts";
import {
  requirePlatformAdmin,
  type PlatformRoleSource,
} from "../middleware/require-platform-admin.middleware.ts";
import {
  ROUTE_CLASS_LOCALS_KEY,
  authenticateCaller,
  type CallerAuthDeps,
} from "../middleware/self-service-route.ts";
import { setNoStore } from "../no-store.ts";

export interface AccountsRouterDeps {
  readonly auth: CallerAuthDeps;
  readonly platformRoles: PlatformRoleSource;
  readonly denialAudit: DenialAuditRecorder;
  readonly manageAccounts: ManageAccounts;
  /** Max JSON body size. Default 4kb. */
  readonly bodyLimit?: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const markPlatformAdminRoute: RequestHandler = (
  _req: Request,
  res: Response,
  next: NextFunction,
): void => {
  res.locals[ROUTE_CLASS_LOCALS_KEY] = "platform-admin";
  next();
};

export function createAccountsRouter(deps: AccountsRouterDeps): Router {
  const router = express.Router();
  const gate = [
    ...authenticateCaller(deps.auth),
    markPlatformAdminRoute,
    requirePlatformAdmin(deps.platformRoles, deps.denialAudit),
    express.json({ limit: deps.bodyLimit ?? "4kb" }),
  ];

  const handler =
    (action: "disableAccount" | "enableAccount") =>
    async (req: Request, res: Response): Promise<void> => {
      const identity = identityOf(res);
      if (identity === undefined) throw unauthorized();
      const targetUserId = String(req.params["userId"] ?? "");
      if (!UUID.test(targetUserId)) {
        throw badRequest("The request is not valid.", {
          issues: [{ field: "userId", code: "invalid_string" }],
        });
      }
      const body: unknown = req.body;
      const reason =
        typeof body === "object" && body !== null
          ? (body as Record<string, unknown>)["reason"]
          : undefined;
      const result = await deps.manageAccounts[action]({
        actorUserId: identity.userId,
        targetUserId,
        reason: reason as string,
        correlationId: correlationIdOf(res),
      }).catch((error: unknown) => {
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
      res.status(200).json(result);
    };

  router.post(
    "/api/v1/organizations/accounts/:userId/disable",
    ...gate,
    handler("disableAccount"),
  );
  router.post(
    "/api/v1/organizations/accounts/:userId/enable",
    ...gate,
    handler("enableAccount"),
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
