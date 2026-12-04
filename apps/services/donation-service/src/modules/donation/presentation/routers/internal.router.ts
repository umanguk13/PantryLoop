import { Router } from "express";
import type { NextFunction, Request, Response } from "express";
import { badRequest, notFound } from "@pantryloop/backend-common";
import { getBulkSnapshots } from "../../application/get-bulk-snapshots.ts";
import { getDonationSnapshot } from "../../application/get-donation-snapshot.ts";
import { getReservabilitySnapshot } from "../../application/get-reservability-snapshot.ts";
import type { DonationPolicyConfig } from "../../infrastructure/policy/policy-config.ts";
import type { DonationUnitOfWork } from "../../infrastructure/prisma/repositories.ts";
import {
  INTERNAL_SCOPES,
  type createInternalAuth,
} from "../middleware/internal-auth.middleware.ts";
import { setNoStore } from "../no-store.ts";

/**
 * Internal API router, mounted at `/internal/v1` by the composition root (task 16.1). Never routed by the
 * gateway. Every route needs a Service_Token whose scopes cover the route (SEC-005). Responses are `no-store`.
 * The private-location read (15.3) is NOT part of this router. It lives in `internal-private-location.router.ts`
 * and stays unmounted until ADR-0002 (OD-14) is Accepted.
 */

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface InternalRouterDeps {
  readonly uow: DonationUnitOfWork;
  readonly policy: DonationPolicyConfig;
  readonly internalAuth: ReturnType<typeof createInternalAuth>;
  readonly now?: () => Date;
}

function donationIdOf(req: Request): string | undefined {
  const id = req.params["id"];
  return typeof id === "string" && UUID_PATTERN.test(id) ? id : undefined;
}

export function createInternalRouter(deps: InternalRouterDeps): Router {
  const router = Router();

  router.get(
    "/donations/:id/reservability",
    deps.internalAuth.requireScopes(INTERNAL_SCOPES.readReservability),
    (req: Request, res: Response, next: NextFunction): void => {
      const donationId = donationIdOf(req);
      if (donationId === undefined) {
        next(notFound());
        return;
      }
      getReservabilitySnapshot(
        {
          uow: deps.uow,
          ...(deps.now !== undefined && { now: deps.now }),
        },
        donationId,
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

  router.get(
    "/donations/:id/snapshot",
    deps.internalAuth.requireScopes(INTERNAL_SCOPES.readSnapshot),
    (req: Request, res: Response, next: NextFunction): void => {
      const donationId = donationIdOf(req);
      if (donationId === undefined) {
        next(notFound());
        return;
      }
      getDonationSnapshot({ uow: deps.uow }, donationId).then(
        (body) => {
          setNoStore(res).status(200).json(body);
        },
        (error: unknown) => {
          next(error);
        },
      );
    },
  );

  router.get(
    "/donations/snapshots",
    deps.internalAuth.requireScopes(INTERNAL_SCOPES.readSnapshot),
    (req: Request, res: Response, next: NextFunction): void => {
      const { limit, cursor } = req.query;
      if (
        (limit !== undefined && typeof limit !== "string") ||
        (cursor !== undefined && typeof cursor !== "string")
      ) {
        next(badRequest("The query is invalid."));
        return;
      }
      const parsedLimit = limit === undefined ? undefined : Number(limit);
      if (
        parsedLimit !== undefined &&
        (limit === "" || !Number.isInteger(parsedLimit) || parsedLimit < 1)
      ) {
        next(badRequest("The limit is invalid."));
        return;
      }
      getBulkSnapshots(
        { uow: deps.uow, policy: deps.policy },
        {
          ...(parsedLimit !== undefined && { limit: parsedLimit }),
          ...(cursor !== undefined && { cursor }),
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
