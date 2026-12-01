import { Router } from "express";
import type { NextFunction, Request, Response } from "express";
import {
  badRequest,
  correlationIdOf,
  notFound,
  type ServiceIdentity,
} from "@pantryloop/backend-common";
import { getPrivateLocationInternal } from "../../application/get-private-location-internal.ts";
import type { DonationUnitOfWork } from "../../infrastructure/prisma/repositories.ts";
import {
  INTERNAL_SCOPES,
  type createInternalAuth,
} from "../middleware/internal-auth.middleware.ts";
import { setNoStore } from "../no-store.ts";

/**
 * Router factory for `GET /donations/:id/private-location?purposeRef=` (FR-093, PRV-002, task 15.3).
 *
 * DO NOT MOUNT. ADR-0002 (OD-14) is still Proposed and Fulfillment's grant design does not exist, so this
 * router is deliberately absent from `createInternalRouter` and from every app wiring. Mounting it needs
 * Product Owner acceptance of ADR-0002 and the scope register decision (PL-012 ACC-07).
 */

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface InternalPrivateLocationRouterDeps {
  readonly uow: DonationUnitOfWork;
  readonly internalAuth: ReturnType<typeof createInternalAuth>;
}

export function createInternalPrivateLocationRouter(
  deps: InternalPrivateLocationRouterDeps,
): Router {
  const router = Router();
  router.get(
    "/donations/:id/private-location",
    deps.internalAuth.requireScopes(INTERNAL_SCOPES.readLocationPrivate),
    (req: Request, res: Response, next: NextFunction): void => {
      const id = req.params["id"];
      if (typeof id !== "string" || !UUID_PATTERN.test(id)) {
        next(notFound());
        return;
      }
      const purposeRef = req.query["purposeRef"];
      if (typeof purposeRef !== "string" || purposeRef.length === 0) {
        next(badRequest("The purpose reference is required."));
        return;
      }
      const identity = res.locals["serviceIdentity"] as
        ServiceIdentity | undefined;
      getPrivateLocationInternal(
        { uow: deps.uow },
        {
          donationId: id,
          purposeRef,
          callerService: identity?.caller ?? "unknown-service",
          correlationId: correlationIdOf(res),
        },
      ).then(
        (body) => {
          setNoStore(res).status(200).json(body);
        },
        (error: unknown) => {
          next(error);
        },
      );
    },
  );
  return router;
}
