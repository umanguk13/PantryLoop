import type {
  NextFunction,
  Request,
  RequestHandler,
  Response,
  Router,
} from "express";
import {
  forbidden,
  getCorrelationId,
  identityOf,
  notFound,
} from "@pantryloop/backend-common";
import { getHistory } from "../../application/get-history.ts";
import { getPublicView } from "../../application/get-public-view.ts";
import { listDonations } from "../../application/list-donations.ts";
import {
  readDonation,
  type DonationReader,
} from "../../application/read-donation.ts";
import { accountContextOf } from "../middleware/account-status.middleware.ts";
import { requireDonorRole } from "../middleware/require-donor-role.middleware.ts";
import { donorContextOf } from "../middleware/tenant-scope.middleware.ts";
import { setNoStore } from "../no-store.ts";
import {
  parseHistoryQuery,
  parseListDonationsQuery,
} from "../schemas/read.schema.ts";
import type { DonationsRouterDeps } from "./donations.router.ts";

/**
 * Read routes of `/api/v1/donations` (FR-100 to FR-104, AC-005, AC-011). `registerReadRoutes` is called by
 * `createDonationsRouter` right after `/reference-data`, so fixed paths stay ahead of the `/:id` routes.
 * Every response is `Cache-Control: no-store`. No shape carries a private location field.
 */

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Runs `handlers` in order, then `next`. Stops at the first error. */
export function sequence(handlers: readonly RequestHandler[]): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    const step = (index: number, error?: unknown): void => {
      if (error !== undefined) {
        next(error);
        return;
      }
      const handler = handlers[index];
      if (handler === undefined) {
        next();
        return;
      }
      try {
        handler(req, res, (err?: unknown) => {
          step(index + 1, err);
        });
      } catch (thrown) {
        next(thrown);
      }
    };
    step(0);
  };
}

export function isPlatformAdmin(res: Response): boolean {
  return (
    accountContextOf(res)?.platformRoles.includes("PLATFORM_ADMIN") === true
  );
}

/** Who is reading: a Donor_Role member through the tenant scope, or a Platform_Admin under their own identity. */
export function readerOf(res: Response): DonationReader | undefined {
  const context = donorContextOf(res);
  if (context !== undefined) {
    return { kind: "DONOR", scope: context.scope, role: context.role };
  }
  const identity = identityOf(res);
  if (identity !== undefined && isPlatformAdmin(res)) {
    return { kind: "PLATFORM_ADMIN", userId: identity.userId };
  }
  return undefined;
}

export function registerReadRoutes(
  router: Router,
  deps: DonationsRouterDeps,
): void {
  // Donor members and Platform_Admins both read by id. A Platform_Admin holds no Membership, so when the
  // composition root supplies the two partial chains the tenant scope is skipped for that caller.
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

  // FR-100: the caller's own organization only.
  router.get(
    "/",
    ...deps.authChain,
    requireDonorRole(),
    (req: Request, res: Response, next: NextFunction): void => {
      const context = donorContextOf(res);
      if (context === undefined) {
        next(forbidden());
        return;
      }
      let query;
      try {
        query = parseListDonationsQuery(req.query);
      } catch (error) {
        next(error);
        return;
      }
      listDonations(
        { uow: deps.uow, policy: deps.policy },
        {
          scope: context.scope,
          ...(query.listingStatus !== undefined && {
            listingStatus: query.listingStatus,
          }),
          ...(query.availabilityStatus !== undefined && {
            availabilityStatus: query.availabilityStatus,
          }),
          ...(query.limit !== undefined && { limit: query.limit }),
          ...(query.cursor !== undefined && { cursor: query.cursor }),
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

  // FR-101, FR-103: owner or Platform_Admin shape, public location only.
  router.get(
    "/:id",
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
      const correlationId = getCorrelationId();
      readDonation(
        { uow: deps.uow },
        {
          reader,
          donationId,
          ...(correlationId !== undefined && { correlationId }),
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

  // FR-102: members of a VERIFIED NGO organization, PUBLISHED donations only.
  router.get(
    "/:id/public",
    ...deps.authChain,
    (req: Request, res: Response, next: NextFunction): void => {
      const context = donorContextOf(res);
      const donationId = req.params["id"];
      if (
        context === undefined ||
        typeof donationId !== "string" ||
        !UUID_PATTERN.test(donationId)
      ) {
        next(notFound());
        return;
      }
      const correlationId = getCorrelationId();
      getPublicView(
        { uow: deps.uow },
        {
          userId: context.scope.userId,
          role: context.role,
          organizationStatus: context.organizationStatus,
          donationId,
          ...(correlationId !== undefined && { correlationId }),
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

  // FR-104: status, quantity and revision rows, owner or Platform_Admin.
  router.get(
    "/:id/history",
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
      getHistory(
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
