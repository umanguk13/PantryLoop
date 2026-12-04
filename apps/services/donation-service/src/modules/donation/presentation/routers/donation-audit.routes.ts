import type {
  NextFunction,
  Request,
  RequestHandler,
  Response,
  Router,
} from "express";
import { getCorrelationId, notFound } from "@pantryloop/backend-common";
import { getAuditHistory } from "../../application/audit-history.ts";
import { setNoStore } from "../no-store.ts";
import { parseHistoryQuery } from "../schemas/read.schema.ts";
import type { DonationsRouterDeps } from "./donations.router.ts";
import {
  isPlatformAdmin,
  readerOf,
  sequence,
} from "./donation-reads.routes.ts";

/**
 * `GET /api/v1/donations/:id/audit-events` (FR-122, FR-123): Audit_Events of one Donation for a `DONOR_ADMIN` of
 * the owning organization or a Platform_Admin. Registered by `createDonationsRouter` after `/reference-data`.
 * The use case refuses every other caller with NOT_FOUND. The response is `Cache-Control: no-store`.
 */

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function registerAuditRoutes(
  router: Router,
  deps: DonationsRouterDeps,
): void {
  // A Platform_Admin holds no Membership, so the tenant scope is skipped for that caller when the
  // composition root supplies the two partial chains.
  const dualAudience: readonly RequestHandler[] =
    deps.userAuthChain !== undefined && deps.tenantScopeChain !== undefined
      ? [
          ...deps.userAuthChain,
          ((req: Request, res: Response, next: NextFunction): void => {
            if (isPlatformAdmin(res)) {
              next();
              return;
            }
            sequence(deps.tenantScopeChain ?? [])(req, res, next);
          }) as RequestHandler,
        ]
      : deps.authChain;

  router.get(
    "/:id/audit-events",
    ...dualAudience,
    (req: Request, res: Response, next: NextFunction): void => {
      const reader = readerOf(res);
      const donationId = req.params["id"];
      if (
        reader === undefined ||
        typeof donationId !== "string" ||
        !UUID_PATTERN.test(donationId)
      ) {
        next(notFound());
        return;
      }
      let query;
      try {
        query = parseHistoryQuery(req.query);
      } catch (error) {
        next(error);
        return;
      }
      const correlationId = getCorrelationId();
      getAuditHistory(
        { uow: deps.uow, policy: deps.policy },
        {
          reader,
          donationId,
          ...(query.limit !== undefined && { limit: query.limit }),
          ...(query.cursor !== undefined && { cursor: query.cursor }),
          ...(correlationId !== undefined && { correlationId }),
        },
      ).then(
        (page) => {
          setNoStore(res).status(200).json(page);
        },
        (error: unknown) => {
          next(error);
        },
      );
    },
  );
}
