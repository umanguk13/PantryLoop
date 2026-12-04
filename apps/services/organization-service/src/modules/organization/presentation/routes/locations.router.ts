/**
 * Locations and storefront designation (FR-020 to FR-027, PRV-001, PRV-003, SEC-012):
 *
 *   GET    /api/v1/organizations/:id/locations                              any member, PUBLIC shape
 *   POST   /api/v1/organizations/:id/locations                              Admin_Role, writable
 *   GET    /api/v1/organizations/:id/locations/:locationId/private          Admin_Role, PRIVATE shape, no-store
 *   PUT    /api/v1/organizations/:id/locations/:locationId                  Admin_Role, writable
 *   PUT    /api/v1/organizations/:id/locations/:locationId/storefront-designation     Admin_Role, writable
 *   DELETE /api/v1/organizations/:id/locations/:locationId/storefront-designation     Admin_Role, writable
 *
 * Public and private location fields never share one response object: the public shape and the
 * private shape are separate functions, each used by separate routes. Write responses carry only
 * identifiers and flags. Not mounted into `app.ts` here (task 14.1).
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
import { z } from "zod";
import type { ManageLocations } from "../../application/manage-locations.ts";
import type { ManageStorefrontDesignation } from "../../application/manage-storefront-designation.ts";
import type {
  PrivateLocationRecord,
  PublicLocationRecord,
} from "../../infrastructure/prisma/location.repository.ts";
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

export interface LocationsRouterDeps {
  readonly auth: CallerAuthDeps;
  readonly memberships: TenantMembershipLookup;
  readonly denialAudit: DenialAuditRecorder;
  readonly manageLocations: ManageLocations;
  readonly manageStorefront: ManageStorefrontDesignation;
  /** Max JSON body size. Default 8kb. */
  readonly bodyLimit?: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const locationSchema = z.strictObject({
  exactAddress: z.string().trim().min(1).max(500),
  exactLat: z.number().min(-90).max(90),
  exactLng: z.number().min(-180).max(180),
  publicLabel: z.string().trim().min(1).max(200).nullish(),
});

const designationSchema = z.strictObject({
  consent: z.boolean().optional(),
});

/** Value-free issues only: the submitted value is never echoed. */
function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw badRequest("The request body is not valid.", {
      issues: result.error.issues.map((issue) => ({
        field: issue.path.map(String).join("."),
        code: issue.code,
      })),
    });
  }
  return result.data;
}

/** PUBLIC shape: approximate coordinates only. Never carries an exact field. */
function toPublicShape(p: PublicLocationRecord) {
  return {
    locationId: p.locationId,
    approxLat: p.approxLat,
    approxLng: p.approxLng,
    publicLabel: p.publicLabel,
    storefrontAddress: p.storefrontAddress,
  };
}

/** PRIVATE shape: exact fields only. Never carries an approximate or public field. */
function toPrivateShape(p: PrivateLocationRecord) {
  return {
    locationId: p.locationId,
    exactAddress: p.exactAddress,
    exactLat: p.exactLat,
    exactLng: p.exactLng,
  };
}

const noStoreHandler: RequestHandler = (_req, res, next) => {
  setNoStore(res);
  next();
};

const markTenantRoute: RequestHandler = (_req, res, next) => {
  res.locals[ROUTE_CLASS_LOCALS_KEY] = "tenant-scoped";
  next();
};

export function createLocationsRouter(deps: LocationsRouterDeps): Router {
  const router = express.Router();
  const base = "/api/v1/organizations/:id/locations";

  const member = [
    ...authenticateCaller(deps.auth),
    markTenantRoute,
    resolveTenantScope({
      paramName: "id",
      memberships: deps.memberships,
      audit: deps.denialAudit,
    }),
  ];
  const adminRead = [
    noStoreHandler,
    ...member,
    requireAdminRole(deps.denialAudit),
  ];
  const adminWrite = [
    ...adminRead,
    requireWritableOrganization(),
    express.json({ limit: deps.bodyLimit ?? "8kb" }),
  ];

  const ctxOf = (res: Response) => {
    const context = tenantContextOf(res);
    if (context === undefined) throw notFound();
    return { scope: context.scope, correlationId: correlationIdOf(res) };
  };
  const locationIdOf = (req: Request): string => {
    const raw = req.params["locationId"];
    if (typeof raw !== "string" || !UUID.test(raw)) throw notFound();
    return raw.toLowerCase();
  };
  const unavailable = (error: unknown): never => {
    if (error instanceof UnitOfWorkUnavailableError) {
      throw new AppError(
        503,
        "UPSTREAM_UNAVAILABLE",
        "The service is temporarily unavailable. Retry the request.",
      );
    }
    throw error;
  };

  // Public shape for any member of the organization. Exact fields are never selected here.
  router.get(base, ...member, async (_req: Request, res: Response) => {
    const items = await deps.manageLocations
      .listPublic(ctxOf(res))
      .catch(unavailable);
    res.status(200).json({ items: items.map(toPublicShape) });
  });

  router.post(base, ...adminWrite, async (req: Request, res: Response) => {
    const body = parse(locationSchema, req.body);
    const result = await deps.manageLocations
      .create(ctxOf(res), body)
      .catch(unavailable);
    res.status(201).json({ locationId: result.locationId });
  });

  router.get(
    `${base}/:locationId/private`,
    ...adminRead,
    async (req: Request, res: Response) => {
      const locationId = locationIdOf(req);
      const result = await deps.manageLocations
        .getPrivate(ctxOf(res), locationId)
        .catch(unavailable);
      if (result.kind === "not_found") throw notFound();
      res.status(200).json(toPrivateShape(result.location));
    },
  );

  router.put(
    `${base}/:locationId`,
    ...adminWrite,
    async (req: Request, res: Response) => {
      const locationId = locationIdOf(req);
      const body = parse(locationSchema, req.body);
      const result = await deps.manageLocations
        .update(ctxOf(res), locationId, body)
        .catch(unavailable);
      if (result.kind === "not_found") throw notFound();
      res.status(200).json({ locationId: result.locationId });
    },
  );

  router.put(
    `${base}/:locationId/storefront-designation`,
    ...adminWrite,
    async (req: Request, res: Response) => {
      const locationId = locationIdOf(req);
      const body = parse(designationSchema, req.body ?? {});
      const result = await deps.manageStorefront
        .designate(ctxOf(res), locationId, {
          consentConfirmed: body.consent === true,
        })
        .catch(unavailable);
      res.status(200).json(result);
    },
  );

  router.delete(
    `${base}/:locationId/storefront-designation`,
    ...adminWrite,
    async (req: Request, res: Response) => {
      const locationId = locationIdOf(req);
      const result = await deps.manageStorefront
        .revoke(ctxOf(res), locationId)
        .catch(unavailable);
      res.status(200).json(result);
    },
  );

  const bodyParseErrors: ErrorRequestHandler = (
    error: unknown,
    _req: Request,
    _res: Response,
    next: NextFunction,
  ) => {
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
