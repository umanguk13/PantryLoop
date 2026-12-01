/**
 * Service area routes (FR-030 to FR-033). Tenant-scoped route class: verified user, enabled
 * account, own ACTIVE membership; writes need an Admin_Role and a non-suspended organization.
 * The NGO / DELIVERY_PARTNER restriction and the OD-08 policy check live in the use case.
 * Not mounted into `app.ts` here (task 14.1).
 *
 *   POST   /api/v1/organizations/:organizationId/service-areas
 *   GET    /api/v1/organizations/:organizationId/service-areas
 *   PUT    /api/v1/organizations/:organizationId/service-areas/:serviceAreaId
 *   DELETE /api/v1/organizations/:organizationId/service-areas/:serviceAreaId
 */
import {
  AppError,
  badRequest,
  correlationIdOf,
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
import { z } from "zod";
import type { ManageServiceAreas } from "../../application/manage-service-areas.ts";
import type { ServiceAreaGeometry } from "../../domain/service-area.ts";
import type { ServiceAreaRecord } from "../../infrastructure/prisma/service-area.repository.ts";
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

export interface ServiceAreasRouterDeps {
  readonly auth: CallerAuthDeps;
  readonly memberships: TenantMembershipLookup;
  readonly denialAudit: DenialAuditRecorder;
  readonly manageServiceAreas: ManageServiceAreas;
  /** Max JSON body size. Default 64kb (polygons can be large). */
  readonly bodyLimit?: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const point = z.strictObject({ lat: z.number(), lng: z.number() });

/** Shape only. Ranges, limits and polygon validity are checked by the domain (FR-032). */
const geometrySchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("RADIUS"),
    center: point,
    radiusMeters: z.number(),
  }),
  z.strictObject({
    kind: z.literal("POLYGON"),
    // Hard transport cap so a huge array is not parsed before the policy limit applies.
    vertices: z.array(point).max(10_000),
  }),
]);

export function parseServiceAreaBody(input: unknown): ServiceAreaGeometry {
  const result = geometrySchema.safeParse(input);
  if (!result.success) {
    const issues = result.error.issues.map((issue) => ({
      field: issue.path.map(String).join("."),
      code: issue.code,
    }));
    throw badRequest("The request body is not valid.", { issues });
  }
  return result.data;
}

function toResponse(area: ServiceAreaRecord): Record<string, unknown> {
  return area.kind === "RADIUS"
    ? {
        id: area.id,
        kind: "RADIUS",
        center: area.center,
        radiusMeters: area.radiusMeters,
        createdAt: area.createdAt.toISOString(),
      }
    : {
        id: area.id,
        kind: "POLYGON",
        vertices: area.vertices,
        createdAt: area.createdAt.toISOString(),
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

export function createServiceAreasRouter(deps: ServiceAreasRouterDeps): Router {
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
    express.json({ limit: deps.bodyLimit ?? "64kb" }),
  ];

  const scopeOf = (res: Response) => {
    const context = tenantContextOf(res);
    if (context === undefined) throw unauthorized();
    return context.scope;
  };
  const serviceAreaIdOf = (req: Request): string => {
    const id = String(req.params["serviceAreaId"] ?? "");
    // Same answer as an unknown id: no hint about existence.
    if (!UUID.test(id)) throw notFound();
    return id.toLowerCase();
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

  const base = "/api/v1/organizations/:organizationId/service-areas";

  router.post(base, ...writeGate, async (req: Request, res: Response) => {
    const geometry = parseServiceAreaBody(req.body);
    const result = await deps.manageServiceAreas
      .create({
        scope: scopeOf(res),
        geometry,
        correlationId: correlationIdOf(res),
      })
      .catch(mapUnavailable);
    setNoStore(res);
    res.status(201).json(result);
  });

  router.put(
    `${base}/:serviceAreaId`,
    ...writeGate,
    async (req: Request, res: Response) => {
      const serviceAreaId = serviceAreaIdOf(req);
      const geometry = parseServiceAreaBody(req.body);
      const result = await deps.manageServiceAreas
        .update({
          scope: scopeOf(res),
          serviceAreaId,
          geometry,
          correlationId: correlationIdOf(res),
        })
        .catch(mapUnavailable);
      setNoStore(res);
      res.status(200).json(result);
    },
  );

  router.delete(
    `${base}/:serviceAreaId`,
    ...writeGate,
    async (req: Request, res: Response) => {
      const result = await deps.manageServiceAreas
        .remove({
          scope: scopeOf(res),
          serviceAreaId: serviceAreaIdOf(req),
          correlationId: correlationIdOf(res),
        })
        .catch(mapUnavailable);
      setNoStore(res);
      res.status(200).json(result);
    },
  );

  router.get(base, ...tenant, async (_req: Request, res: Response) => {
    const areas = await deps.manageServiceAreas
      .list(scopeOf(res))
      .catch(mapUnavailable);
    setNoStore(res);
    res.status(200).json({ items: areas.map(toResponse) });
  });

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
