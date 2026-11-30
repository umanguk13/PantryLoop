/**
 * `/api/v1/me` routes (PL-002 task 9.1; R3, R11, R12, R41).
 *
 * `GET /api/v1/me` returns the verified identity and the membership snapshot.
 * `POST /api/v1/me/active-organization` is stateless: it only checks that the requested
 * organization is one of the caller's memberships and returns the `/me` shape with it
 * active. The client then sends it in `X-Active-Organization-Id` on later requests.
 *
 * Both routes need the request context from `requestContext` (so `authn` runs first) and
 * answer `Cache-Control: no-store`. A JSON body parser (`bodySizeLimit`) is mounted
 * upstream by task 10.1. Mounting is not done here.
 */
import { forbidden, unauthorized } from "@pantryloop/backend-common";
import { Router } from "express";
import type { NextFunction, Request, Response } from "express";
import { z } from "zod";
import { requestContextOf } from "../middleware/request-context.ts";
import type { RequestContext } from "../middleware/request-context.ts";

const activeOrganizationBodySchema = z
  .object({ organizationId: z.string().min(1).max(128) })
  .strict();

export interface MeResponse {
  readonly userId: string;
  readonly provider: string;
  readonly memberships: RequestContext["memberships"];
  readonly platformRoles: RequestContext["platformRoles"];
  readonly activeOrganizationId: string | null;
}

export function toMeResponse(
  ctx: RequestContext,
  activeOrganizationId: string | undefined = ctx.activeOrganizationId,
): MeResponse {
  return {
    userId: ctx.userId ?? "",
    provider: ctx.provider ?? "",
    memberships: ctx.memberships,
    platformRoles: ctx.platformRoles,
    activeOrganizationId: activeOrganizationId ?? null,
  };
}

function authenticatedContext(res: Response): RequestContext {
  const ctx = requestContextOf(res);
  if (
    ctx === undefined ||
    ctx.authStatus !== "authenticated" ||
    ctx.userId === undefined
  ) {
    throw unauthorized();
  }
  return ctx;
}

/** `GET /api/v1/me` handler. */
export function getMe() {
  return (_req: Request, res: Response, next: NextFunction): void => {
    try {
      const ctx = authenticatedContext(res);
      res.setHeader("Cache-Control", "no-store");
      res.status(200).json(toMeResponse(ctx));
    } catch (error) {
      next(error);
    }
  };
}

/** `POST /api/v1/me/active-organization` handler. */
export function postActiveOrganization() {
  return (req: Request, res: Response, next: NextFunction): void => {
    try {
      const ctx = authenticatedContext(res);
      // ZodError is mapped by the shared error handler to VALIDATION_FAILED with
      // details.issues {path, message} and never echoes submitted values.
      const body = activeOrganizationBodySchema.parse(req.body ?? {});
      if (
        !ctx.memberships.some((m) => m.organizationId === body.organizationId)
      ) {
        throw forbidden();
      }
      res.setHeader("Cache-Control", "no-store");
      res.status(200).json(toMeResponse(ctx, body.organizationId));
    } catch (error) {
      next(error);
    }
  };
}

/** Router with both routes, paths relative to `/api/v1/me`. Task 10.1 mounts it. */
export function meRoutes(): Router {
  const router = Router();
  router.get("/", getMe());
  router.post("/active-organization", postActiveOrganization());
  return router;
}
