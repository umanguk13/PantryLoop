/**
 * NGO capability routes (FR-034 to FR-037). Tenant-scoped route class: verified user, enabled
 * account, own ACTIVE membership; the replace needs an Admin_Role and a non-suspended organization.
 * The NGO-only restriction and the catalog check live in the use case.
 * Not mounted into `app.ts` here (task 14.1).
 *
 *   PUT /api/v1/organizations/:organizationId/capabilities           body { expectedVersion, codes }
 *   GET /api/v1/organizations/:organizationId/capabilities           current set
 *   GET /api/v1/organizations/:organizationId/capabilities/versions  every version, oldest first
 */
import {
  AppError,
  badRequest,
  correlationIdOf,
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
import { z } from "zod";
import type { ManageCapabilities } from "../../application/manage-capabilities.ts";
import type { CapabilityVersionRecord } from "../../infrastructure/prisma/capability.repository.ts";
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

export interface CapabilitiesRouterDeps {
  readonly auth: CallerAuthDeps;
  readonly memberships: TenantMembershipLookup;
  readonly denialAudit: DenialAuditRecorder;
  readonly manageCapabilities: ManageCapabilities;
  /** Max JSON body size. Default 32kb. */
  readonly bodyLimit?: string;
}

/** Shape only. Code format, uniqueness and the set size are checked by the catalog port (FR-036). */
const bodySchema = z.strictObject({
  expectedVersion: z.number().int().min(0),
  // Transport cap so a huge array is not parsed before the catalog limit applies.
  codes: z.array(z.string().max(256)).max(1_000),
});

export function parseCapabilitiesBody(input: unknown): {
  expectedVersion: number;
  codes: string[];
} {
  const result = bodySchema.safeParse(input);
  if (!result.success) {
    const issues = result.error.issues.map((issue) => ({
      field: issue.path.map(String).join("."),
      code: issue.code,
    }));
    throw badRequest("The request body is not valid.", { issues });
  }
  return result.data;
}

function toResponse(record: CapabilityVersionRecord): Record<string, unknown> {
  return {
    capabilityVersion: record.version,
    codes: record.codes,
    createdAt: record.createdAt.toISOString(),
  };
}

const markTenantScopedRoute: RequestHandler = (
  _req: Request,
  res: Response,
  next: NextFunction,
): void => {
  res.locals[ROUTE_CLASS_LOCALS_KEY] = "tenant-scoped";
  next();
};

export function createCapabilitiesRouter(deps: CapabilitiesRouterDeps): Router {
  const router = express.Router();
  const tenant = [
    ...authenticateCaller(deps.auth),
    markTenantScopedRoute,
    resolveTenantScope({
      paramName: "organizationId",
      memberships: deps.memberships,
      audit: deps.denialAudit,
    }),
  ];
  const writeGate = [
    ...tenant,
    requireAdminRole(deps.denialAudit),
    requireWritableOrganization(),
    express.json({ limit: deps.bodyLimit ?? "32kb" }),
  ];

  const scopeOf = (res: Response) => {
    const context = tenantContextOf(res);
    if (context === undefined) throw unauthorized();
    return context.scope;
  };
  const mapUnavailable = (error: unknown): never => {
    if (error instanceof UnitOfWorkUnavailableError) {
      throw new AppError(
        503,
        "UPSTREAM_UNAVAILABLE",
        "The service is temporarily unavailable. Retry the request.",
      );
    }
    throw error;
  };

  const base = "/api/v1/organizations/:organizationId/capabilities";

  router.put(base, ...writeGate, async (req: Request, res: Response) => {
    const body = parseCapabilitiesBody(req.body);
    const result = await deps.manageCapabilities
      .replace({
        scope: scopeOf(res),
        codes: body.codes,
        expectedVersion: body.expectedVersion,
        correlationId: correlationIdOf(res),
      })
      .catch(mapUnavailable);
    setNoStore(res);
    res.status(200).json(result);
  });

  router.get(base, ...tenant, async (_req: Request, res: Response) => {
    const current = await deps.manageCapabilities
      .getCurrent(scopeOf(res))
      .catch(mapUnavailable);
    setNoStore(res);
    res
      .status(200)
      .json(
        current === null
          ? { capabilityVersion: 0, codes: [] }
          : toResponse(current),
      );
  });

  router.get(
    `${base}/versions`,
    ...tenant,
    async (_req: Request, res: Response) => {
      const versions = await deps.manageCapabilities
        .listVersions(scopeOf(res))
        .catch(mapUnavailable);
      setNoStore(res);
      res.status(200).json({ items: versions.map(toResponse) });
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
