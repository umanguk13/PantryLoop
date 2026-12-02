import {
  AppError,
  forbidden,
  identityOf,
  unauthorized,
  userTokenMiddleware,
} from "@pantryloop/backend-common";
import type { AuthProvider } from "@pantryloop/backend-common";
import { Router } from "express";
import type { Request, RequestHandler, Response } from "express";
import { z } from "zod";
import { isUuid } from "../../application/pagination.ts";
import type { DonationOwnershipChecker } from "../../application/ports/donation-ownership-checker.ts";
import type { NgoProjectionReader } from "../../application/ports/ngo-projection-reader.ts";
import type { PlatformAccountReader } from "../../application/ports/platform-account-reader.ts";
import { queryRecommendationsForDonation } from "../../application/query-recommendations-for-donation.ts";
import { queryRecommendationsForNgo } from "../../application/query-recommendations-for-ngo.ts";
import type { RecommendationDeps } from "../../application/recommendation-shared.ts";
import { upstreamUnavailable } from "../errors.ts";
import {
  ACTIVE_ORGANIZATION_HEADER,
  requireVerifiedNgo,
  verifiedNgoContextOf,
} from "../middleware/require-verified-ngo.middleware.ts";
import { parsePageQuery } from "../schemas/matches.schema.ts";
import { parseInput } from "../schemas/parse.ts";
import { guard, handle, noStoreMiddleware } from "./handle.ts";

export interface MatchesRouterDeps extends RecommendationDeps {
  readonly authProvider: AuthProvider;
  readonly ngoProjectionReader: NgoProjectionReader;
  readonly platformAccountReader: PlatformAccountReader;
  /**
   * Donor-side ownership check for `for-donation`. Absent until the Donation snapshot client exists
   * (A-14). Absent means only a Platform_Admin can use that route (fail closed).
   */
  readonly donationOwnership?: DonationOwnershipChecker;
}

const donationIdSchema = z.string().refine(isUuid);

/**
 * Who may read recommended NGOs for a donation (FS-004): an ACTIVE Platform_Admin, or a donor the
 * ownership port confirms. The donation id is validated before it reaches the port. Everything else is 403
 * FORBIDDEN. A failing dependency answers 503 UPSTREAM_UNAVAILABLE (fail closed).
 */
function authorizeDonationReader(deps: MatchesRouterDeps): RequestHandler {
  return guard(async (req: Request, res: Response) => {
    const identity = identityOf(res);
    if (identity === undefined) throw unauthorized();
    const donationId = parseInput(donationIdSchema, req.params["donationId"]);
    const account = await deps.platformAccountReader.getAccountContext(
      identity.userId,
    );
    if (account.accountStatus !== "ACTIVE") throw forbidden();
    if (account.platformRoles.includes("PLATFORM_ADMIN")) return;
    if (deps.donationOwnership === undefined) throw forbidden();
    const claimed = req.headers[ACTIVE_ORGANIZATION_HEADER];
    let owner: boolean;
    try {
      owner = await deps.donationOwnership.isOwner(
        identity.userId,
        typeof claimed === "string" ? claimed.trim() : undefined,
        donationId,
      );
    } catch (error) {
      // The port documents UPSTREAM_UNAVAILABLE. Any other failure is treated the same way.
      throw error instanceof AppError ? error : upstreamUnavailable();
    }
    if (!owner) throw forbidden();
  });
}

/**
 * `/api/v1/matches` (FR-040 to FR-043, AC-014). Both routes return ELIGIBLE entries only, ranked, labelled
 * `RECOMMENDATION` with `isReservation: false`, and carry the observed Refresh_Lag. They create and
 * reference no reservation.
 */
export function createMatchesRouter(deps: MatchesRouterDeps): Router {
  const router = Router();
  router.use(noStoreMiddleware(), userTokenMiddleware(deps.authProvider));

  router.get(
    "/for-ngo",
    requireVerifiedNgo(deps.ngoProjectionReader),
    handle(async (req, res) => {
      const context = verifiedNgoContextOf(res);
      if (context === undefined) throw forbidden();
      const page = parsePageQuery(req.query);
      const body = await queryRecommendationsForNgo(deps, {
        callerOrganizationId: context.organizationId,
        ...page,
      });
      res.status(200).json(body);
    }),
  );

  router.get(
    "/for-donation/:donationId",
    authorizeDonationReader(deps),
    handle(async (req, res) => {
      const donationId = parseInput(donationIdSchema, req.params["donationId"]);
      const page = parsePageQuery(req.query);
      const body = await queryRecommendationsForDonation(deps, {
        donationId,
        ...page,
      });
      res.status(200).json(body);
    }),
  );

  return router;
}
