/**
 * Member routes (FR-040 to FR-043, FR-051 to FR-056). Tenant-scoped route class: verified user,
 * enabled account, the caller's own ACTIVE membership resolved from `:id`.
 *
 *   GET    /api/v1/organizations/:id/members                 members read
 *   PATCH  /api/v1/organizations/:id/members/:membershipId   Admin_Role, organization writable
 *   DELETE /api/v1/organizations/:id/members/:membershipId   Admin_Role, organization writable
 *   POST   /api/v1/organizations/:id/members/me/leave        self, allowed while SUSPENDED
 *
 * The application layer repeats the role and suspended checks under the organization row lock, so
 * the middleware checks are an early exit and the use case is the authority. Not mounted into
 * `app.ts` here (task 14.1).
 */
import {
  AppError,
  badRequest,
  correlationIdOf,
  notFound,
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
import type { ManageMembers } from "../../application/manage-members.ts";
import { UnitOfWorkUnavailableError } from "../../infrastructure/prisma/unit-of-work.ts";
import type { DenialAuditRecorder } from "../middleware/denial-audit.ts";
import {
  requireAdminRole,
  requireWritableOrganization,
} from "../middleware/require-admin-role.middleware.ts";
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

export interface MembersRouterDeps {
  readonly auth: CallerAuthDeps;
  readonly memberships: TenantMembershipLookup;
  readonly denialAudit: DenialAuditRecorder;
  readonly manageMembers: ManageMembers;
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

/** A membership id that is not a UUID cannot exist in any tenant. */
function membershipIdOf(req: Request): string {
  const raw = req.params["membershipId"];
  if (typeof raw !== "string" || !UUID.test(raw)) throw notFound();
  return raw.toLowerCase();
}

function roleOf(body: unknown): string {
  const keys =
    typeof body === "object" && body !== null && !Array.isArray(body)
      ? Object.keys(body)
      : [];
  const role =
    keys.length === 1 ? (body as Record<string, unknown>)["role"] : undefined;
  if (typeof role !== "string" || role.length === 0 || role.length > 50) {
    throw badRequest("The request body is not valid.", {
      issues: [{ field: "role", code: "invalid_type" }],
    });
  }
  return role;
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

export function createMembersRouter(deps: MembersRouterDeps): Router {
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
  const adminWrite = [
    requireAdminRole(deps.denialAudit),
    requireWritableOrganization(),
  ];
  const json = express.json({ limit: deps.bodyLimit ?? "4kb" });

  router.get(
    "/api/v1/organizations/:id/members",
    ...tenant,
    async (_req: Request, res: Response) => {
      const members = await deps.manageMembers
        .list(scopeOf(res))
        .catch(unavailableAsUpstream);
      setNoStore(res);
      res.status(200).json({ members });
    },
  );

  router.post(
    "/api/v1/organizations/:id/members/me/leave",
    ...tenant,
    async (_req: Request, res: Response) => {
      const result = await deps.manageMembers
        .leave({ scope: scopeOf(res), correlationId: correlationIdOf(res) })
        .catch(unavailableAsUpstream);
      setNoStore(res);
      res.status(200).json(result);
    },
  );

  router.patch(
    "/api/v1/organizations/:id/members/:membershipId",
    ...tenant,
    ...adminWrite,
    json,
    async (req: Request, res: Response) => {
      const membershipId = membershipIdOf(req);
      const role = roleOf(req.body);
      const member = await deps.manageMembers
        .changeRole({
          scope: scopeOf(res),
          membershipId,
          role,
          correlationId: correlationIdOf(res),
        })
        .catch(unavailableAsUpstream);
      setNoStore(res);
      res.status(200).json(member);
    },
  );

  router.delete(
    "/api/v1/organizations/:id/members/:membershipId",
    ...tenant,
    ...adminWrite,
    async (req: Request, res: Response) => {
      const result = await deps.manageMembers
        .remove({
          scope: scopeOf(res),
          membershipId: membershipIdOf(req),
          correlationId: correlationIdOf(res),
        })
        .catch(unavailableAsUpstream);
      setNoStore(res);
      res.status(200).json(result);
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
