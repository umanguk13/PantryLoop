import { forbidden, userTokenMiddleware } from "@pantryloop/backend-common";
import type { AuthProvider } from "@pantryloop/backend-common";
import { Router } from "express";
import {
  getMarketplaceListing,
  queryMarketplace,
  type MarketplaceDeps,
} from "../../application/query-marketplace.ts";
import { isUuid } from "../../application/pagination.ts";
import type { NgoProjectionReader } from "../../application/ports/ngo-projection-reader.ts";
import {
  requireVerifiedNgo,
  verifiedNgoContextOf,
} from "../middleware/require-verified-ngo.middleware.ts";
import { parseMarketplaceQuery } from "../schemas/marketplace.schema.ts";
import { parseInput } from "../schemas/parse.ts";
import { z } from "zod";
import { handle, noStoreMiddleware } from "./handle.ts";

export interface MarketplaceRouterDeps extends MarketplaceDeps {
  readonly authProvider: AuthProvider;
  readonly ngoProjectionReader: NgoProjectionReader;
}

const donationIdSchema = z.string().refine(isUuid);

/**
 * `/api/v1/marketplace` (FR-010 to FR-018, SEC-001, SEC-002). Every route re-validates the user token and
 * requires an active membership in a VERIFIED NGO. Responses are built only from `MarketplaceListing`
 * (no address, exact coordinates or contact, FR-017) and are not cached.
 */
export function createMarketplaceRouter(deps: MarketplaceRouterDeps): Router {
  const router = Router();
  router.use(
    noStoreMiddleware(),
    userTokenMiddleware(deps.authProvider),
    requireVerifiedNgo(deps.ngoProjectionReader),
  );

  router.get(
    "/",
    handle(async (req, res) => {
      const context = verifiedNgoContextOf(res);
      if (context === undefined) throw forbidden();
      const query = parseMarketplaceQuery(req.query);
      const page = await queryMarketplace(deps, {
        ...query,
        callerOrganizationId: context.organizationId,
      });
      res.status(200).json(page);
    }),
  );

  router.get(
    "/:donationId",
    handle(async (req, res) => {
      const context = verifiedNgoContextOf(res);
      if (context === undefined) throw forbidden();
      const donationId = parseInput(donationIdSchema, req.params["donationId"]);
      const detail = await getMarketplaceListing(deps, {
        callerOrganizationId: context.organizationId,
        donationId,
      });
      res.status(200).json(detail);
    }),
  );

  return router;
}
