/**
 * `POST /api/v1/organizations` (FR-001 to FR-007, API-003), `GET /api/v1/organizations` (FR-066),
 * `GET .../{id}` (FR-014), `GET .../{id}/public-profile` (FR-013) and `PATCH .../{id}/profile`
 * (FR-011, FR-012). Registration, listing and public profile are self-service routes (verified user,
 * enabled account, no tenant check). Member read and profile update are tenant-scoped; the update
 * also requires an Admin_Role and a non-suspended organization. Not mounted into `app.ts` here
 * (task 14.1). The read and update routes are registered only when their dependencies are given.
 */
import {
  AppError,
  badRequest,
  correlationIdOf,
  identityOf,
  unauthorized,
} from "@pantryloop/backend-common";
import express from "express";
import type { ErrorRequestHandler, Request, Response, Router } from "express";
import type { ReadOrganization } from "../../application/read-organization.ts";
import type { RegisterOrganization } from "../../application/register-organization.ts";
import type { UpdateProfile } from "../../application/update-profile.ts";
import { UnitOfWorkUnavailableError } from "../../infrastructure/prisma/unit-of-work.ts";
import { idempotencyKeyRequired } from "../errors.ts";
import type { DenialAuditRecorder } from "../middleware/denial-audit.ts";
import {
  requireAdminRole,
  requireWritableOrganization,
} from "../middleware/require-admin-role.middleware.ts";
import {
  resolveTenantScope,
  tenantContextOf,
  type TenantMembershipLookup,
} from "../middleware/tenant-scope.middleware.ts";
import { setNoStore } from "../no-store.ts";
import {
  selfServiceRoute,
  type CallerAuthDeps,
} from "../middleware/self-service-route.ts";
import {
  parseRegisterOrganizationBody,
  parseUpdateProfileBody,
} from "../schemas/organization.schema.ts";

export interface OrganizationsRouterDeps {
  readonly auth: CallerAuthDeps;
  readonly registerOrganization: RegisterOrganization;
  readonly readOrganization?: ReadOrganization;
  readonly updateProfile?: UpdateProfile;
  /** Needed for the tenant-scoped routes (member read, profile update). */
  readonly tenant?: {
    readonly memberships: TenantMembershipLookup;
    readonly denialAudit: DenialAuditRecorder;
  };
  /** Max JSON body size. Default 32kb. */
  readonly bodyLimit?: string;
}

export function createOrganizationsRouter(
  deps: OrganizationsRouterDeps,
): Router {
  const router = express.Router();

  const mapUnavailable = (error: unknown): never => {
    // Bounded retries on serialization failure are exhausted (unit-of-work contract).
    if (error instanceof UnitOfWorkUnavailableError) {
      throw new AppError(
        503,
        "UPSTREAM_UNAVAILABLE",
        "The service is temporarily unavailable. Retry the request.",
      );
    }
    throw error;
  };

  router.post(
    "/api/v1/organizations",
    ...selfServiceRoute(deps.auth),
    express.json({ limit: deps.bodyLimit ?? "32kb" }),
    async (req: Request, res: Response) => {
      const identity = identityOf(res);
      if (identity === undefined) throw unauthorized();

      // FR-002: the header is checked before the body so a missing key is always IDEMPOTENCY_KEY_REQUIRED.
      const key = req.header("idempotency-key");
      if (key === undefined || key.trim().length === 0) {
        throw idempotencyKeyRequired();
      }
      const body = parseRegisterOrganizationBody(req.body);
      const result = await deps
        .registerOrganization({
          userId: identity.userId,
          idempotencyKey: key,
          body,
          correlationId: correlationIdOf(res),
        })
        .catch((error: unknown) => {
          // Bounded retries on serialization failure are exhausted (unit-of-work contract).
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
      res.status(result.status).json(result.body);
    },
  );

  const read = deps.readOrganization;
  if (read !== undefined) {
    router.get(
      "/api/v1/organizations",
      ...selfServiceRoute(deps.auth),
      async (_req: Request, res: Response) => {
        const identity = identityOf(res);
        if (identity === undefined) throw unauthorized();
        const items = await read
          .listForCaller(identity.userId)
          .catch(mapUnavailable);
        setNoStore(res);
        res.status(200).json({ items });
      },
    );

    // FR-013: any authenticated user; VERIFIED organizations only, otherwise NOT_FOUND.
    router.get(
      "/api/v1/organizations/:organizationId/public-profile",
      ...selfServiceRoute(deps.auth),
      async (req: Request, res: Response) => {
        const profile = await read
          .readPublic(String(req.params["organizationId"] ?? ""))
          .catch(mapUnavailable);
        res.status(200).json(profile);
      },
    );
  }

  const tenant = deps.tenant;
  if (tenant !== undefined) {
    const tenantGate = [
      ...selfServiceRoute(deps.auth),
      resolveTenantScope({
        paramName: "organizationId",
        memberships: tenant.memberships,
        audit: tenant.denialAudit,
      }),
    ];

    if (read !== undefined) {
      router.get(
        "/api/v1/organizations/:organizationId",
        ...tenantGate,
        async (_req: Request, res: Response) => {
          const context = tenantContextOf(res);
          if (context === undefined) throw unauthorized();
          const view = await read
            .readForMember(context.scope)
            .catch(mapUnavailable);
          setNoStore(res);
          res.status(200).json(view);
        },
      );
    }

    const update = deps.updateProfile;
    if (update !== undefined) {
      router.patch(
        "/api/v1/organizations/:organizationId/profile",
        ...tenantGate,
        requireAdminRole(tenant.denialAudit),
        requireWritableOrganization(),
        express.json({ limit: deps.bodyLimit ?? "32kb" }),
        async (req: Request, res: Response) => {
          const context = tenantContextOf(res);
          if (context === undefined) throw unauthorized();
          const body = parseUpdateProfileBody(req.body);
          const view = await update({
            scope: context.scope,
            body,
            correlationId: correlationIdOf(res),
          }).catch(mapUnavailable);
          setNoStore(res);
          res.status(200).json(view);
        },
      );
    }
  }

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
