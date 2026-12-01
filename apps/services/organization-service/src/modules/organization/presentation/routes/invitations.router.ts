/**
 * Invitation routes (FR-044 to FR-050, SEC-006, SEC-007).
 *
 *   POST   /api/v1/organizations/:id/invitations                 Admin_Role, organization writable
 *   GET    /api/v1/organizations/:id/invitations                 Admin_Role, never returns a code
 *   DELETE /api/v1/organizations/:id/invitations/:invitationId   Admin_Role, organization writable
 *   POST   /api/v1/organizations/invitations/accept              self-service, any enabled account
 *
 * Every response is `Cache-Control: no-store`; the create response carries the one-time code. The
 * application layer repeats role and suspended checks under the organization row lock. Not mounted
 * into `app.ts` here (task 14.1).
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
import type { ManageInvitations } from "../../application/manage-invitations.ts";
import { UnitOfWorkUnavailableError } from "../../infrastructure/prisma/unit-of-work.ts";
import type { DenialAuditRecorder } from "../middleware/denial-audit.ts";
import {
  requireAdminRole,
  requireWritableOrganization,
} from "../middleware/require-admin-role.middleware.ts";
import {
  ROUTE_CLASS_LOCALS_KEY,
  authenticateCaller,
  selfServiceRoute,
  type CallerAuthDeps,
} from "../middleware/self-service-route.ts";
import {
  resolveTenantScope,
  tenantContextOf,
  type TenantMembershipLookup,
} from "../middleware/tenant-scope.middleware.ts";
import { setNoStore } from "../no-store.ts";

export interface InvitationsRouterDeps {
  readonly auth: CallerAuthDeps;
  readonly memberships: TenantMembershipLookup;
  readonly denialAudit: DenialAuditRecorder;
  readonly manageInvitations: ManageInvitations;
  /** Max JSON body size. Default 4kb. */
  readonly bodyLimit?: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const markTenantRoute: RequestHandler = (
  _req: Request,
  res: Response,
  next: NextFunction,
): void => {
  res.locals[ROUTE_CLASS_LOCALS_KEY] = "tenant-scoped";
  next();
};

function scopeOf(res: Response) {
  const context = tenantContextOf(res);
  if (context === undefined) throw notFound();
  return context.scope;
}

function invitationIdOf(req: Request): string {
  const raw = req.params["invitationId"];
  if (typeof raw !== "string" || !UUID.test(raw)) throw notFound();
  return raw.toLowerCase();
}

/** Exactly one string field of the given name, bounded in length. */
function singleStringField(body: unknown, field: string, max: number): string {
  const keys =
    typeof body === "object" && body !== null && !Array.isArray(body)
      ? Object.keys(body)
      : [];
  const value =
    keys.length === 1 ? (body as Record<string, unknown>)[field] : undefined;
  if (typeof value !== "string" || value.length === 0 || value.length > max) {
    throw badRequest("The request body is not valid.", {
      issues: [{ field, code: "invalid_type" }],
    });
  }
  return value;
}

function unavailableAsUpstream(error: unknown): never {
  if (error instanceof UnitOfWorkUnavailableError) {
    throw new AppError(
      503,
      "UPSTREAM_UNAVAILABLE",
      "The service is temporarily unavailable. Retry the request.",
    );
  }
  throw error;
}

export function createInvitationsRouter(deps: InvitationsRouterDeps): Router {
  const router = express.Router();
  const tenant = [
    ...authenticateCaller(deps.auth),
    markTenantRoute,
    resolveTenantScope({
      paramName: "id",
      memberships: deps.memberships,
      audit: deps.denialAudit,
    }),
  ];
  const adminRead = [requireAdminRole(deps.denialAudit)];
  const adminWrite = [
    requireAdminRole(deps.denialAudit),
    requireWritableOrganization(),
  ];
  const json = express.json({ limit: deps.bodyLimit ?? "4kb" });

  router.post(
    "/api/v1/organizations/invitations/accept",
    ...selfServiceRoute(deps.auth),
    json,
    async (req: Request, res: Response) => {
      const identity = identityOf(res);
      if (identity === undefined) throw unauthorized();
      const code = singleStringField(req.body, "code", 256);
      const accepted = await deps.manageInvitations
        .accept({
          userId: identity.userId,
          code,
          correlationId: correlationIdOf(res),
        })
        .catch(unavailableAsUpstream);
      setNoStore(res);
      res.status(200).json(accepted);
    },
  );

  router.post(
    "/api/v1/organizations/:id/invitations",
    ...tenant,
    ...adminWrite,
    json,
    async (req: Request, res: Response) => {
      const role = singleStringField(req.body, "role", 50);
      const created = await deps.manageInvitations
        .create({
          scope: scopeOf(res),
          role,
          correlationId: correlationIdOf(res),
        })
        .catch(unavailableAsUpstream);
      setNoStore(res);
      res.status(201).json(created);
    },
  );

  router.get(
    "/api/v1/organizations/:id/invitations",
    ...tenant,
    ...adminRead,
    async (_req: Request, res: Response) => {
      const invitations = await deps.manageInvitations
        .list(scopeOf(res))
        .catch(unavailableAsUpstream);
      setNoStore(res);
      res.status(200).json({ invitations });
    },
  );

  router.delete(
    "/api/v1/organizations/:id/invitations/:invitationId",
    ...tenant,
    ...adminWrite,
    async (req: Request, res: Response) => {
      const revoked = await deps.manageInvitations
        .revoke({
          scope: scopeOf(res),
          invitationId: invitationIdOf(req),
          correlationId: correlationIdOf(res),
        })
        .catch(unavailableAsUpstream);
      setNoStore(res);
      res.status(200).json(revoked);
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
