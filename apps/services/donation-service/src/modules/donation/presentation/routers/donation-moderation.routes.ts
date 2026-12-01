import express from "express";
import type { NextFunction, Request, Response, Router } from "express";
import {
  forbidden,
  getCorrelationId,
  identityOf,
  notFound,
} from "@pantryloop/backend-common";
import {
  placeHold,
  placeModerationHoldBodySchema,
} from "../../application/place-hold.ts";
import {
  releaseHold,
  releaseHoldKindSchema,
} from "../../application/release-hold.ts";
import { requirePlatformAdmin } from "../middleware/require-platform-admin.middleware.ts";
import { setNoStore } from "../no-store.ts";
import type { DonationsRouterDeps } from "./donations.router.ts";

/**
 * Moderation routes of `/api/v1/donations` (FR-086, FR-087, FS-025). Platform_Admin only, acting under their own
 * identity: a Platform_Admin holds no Membership, so these use the user-level auth chain (no tenant scope),
 * then `requirePlatformAdmin`. Any other caller, including a donor member, gets FORBIDDEN.
 *
 *   POST   /:id/holds         body { reasonCode }  places an ADMIN_MODERATION Hold
 *   DELETE /:id/holds/:kind   kind FOOD_SAFETY_CONCERN | ADMIN_MODERATION, releases it
 */

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function registerModerationRoutes(
  router: Router,
  deps: DonationsRouterDeps,
): void {
  const chain = deps.userAuthChain ?? deps.authChain;
  const clock = deps.now !== undefined ? { now: deps.now } : {};

  router.post(
    "/:id/holds",
    ...chain,
    requirePlatformAdmin(),
    express.json({ limit: "8kb" }),
    (req: Request, res: Response, next: NextFunction): void => {
      const identity = identityOf(res);
      const donationId = req.params["id"];
      if (identity === undefined) {
        next(forbidden());
        return;
      }
      if (typeof donationId !== "string" || !UUID_PATTERN.test(donationId)) {
        next(notFound());
        return;
      }
      let reasonCode: string;
      try {
        reasonCode = placeModerationHoldBodySchema.parse(req.body).reasonCode;
      } catch (error) {
        next(error);
        return;
      }
      const correlationId = getCorrelationId();
      placeHold(
        { uow: deps.uow, ...clock },
        {
          adminUserId: identity.userId,
          donationId,
          reasonCode,
          ...(correlationId !== undefined && { correlationId }),
        },
      ).then(
        (result) => {
          setNoStore(res).status(result.status).json(result.body);
        },
        (error: unknown) => {
          next(error);
        },
      );
    },
  );

  router.delete(
    "/:id/holds/:kind",
    ...chain,
    requirePlatformAdmin(),
    (req: Request, res: Response, next: NextFunction): void => {
      const identity = identityOf(res);
      const donationId = req.params["id"];
      if (identity === undefined) {
        next(forbidden());
        return;
      }
      if (typeof donationId !== "string" || !UUID_PATTERN.test(donationId)) {
        next(notFound());
        return;
      }
      let holdKind;
      try {
        holdKind = releaseHoldKindSchema.parse(req.params["kind"]);
      } catch (error) {
        next(error);
        return;
      }
      const correlationId = getCorrelationId();
      releaseHold(
        { uow: deps.uow, ...clock },
        {
          adminUserId: identity.userId,
          donationId,
          holdKind,
          ...(correlationId !== undefined && { correlationId }),
        },
      ).then(
        (result) => {
          setNoStore(res).status(result.status).json(result.body);
        },
        (error: unknown) => {
          next(error);
        },
      );
    },
  );
}
