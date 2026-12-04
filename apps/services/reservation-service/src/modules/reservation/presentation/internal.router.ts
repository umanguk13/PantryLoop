/**
 * Internal routes (API-002, SEC-005, OD-09). The Gateway never
 * routes `/internal/v1`.
 *
 * - `GET /internal/v1/reservations/{donationId}/active`: the Active_Reservation of a donation for Donation,
 *   Matching and Fulfillment. Requires a Service_Token with audience `reservation-service` and scope
 *   `reservation:read-snapshot`; a user token is rejected before any read. The body is an allowlist
 *   (`reservationId`, `status`, `ngoOrganizationId`, `fulfillmentMode`, `aggregateVersion`), never a reason,
 *   address or contact. `404 NOT_FOUND` when the donation has no active reservation. Always `no-store`.
 */
import { badRequest } from "@pantryloop/backend-common";
import express from "express";
import type { Request, Response, Router } from "express";
import { z } from "zod";
import type { ReadActiveReservationUseCase } from "../application/read-active-reservation.ts";
import {
  INTERNAL_SCOPES,
  type createInternalAuth,
} from "./middleware/internal-auth.middleware.ts";
import { setNoStore } from "./no-store.ts";

export interface InternalRouterDeps {
  readonly internalAuth: ReturnType<typeof createInternalAuth>;
  readonly readActiveReservation: ReadActiveReservationUseCase;
}

const donationIdSchema = z.uuid();

export function createInternalRouter(deps: InternalRouterDeps): Router {
  const router = express.Router();

  router.get(
    "/internal/v1/reservations/:donationId/active",
    (_req: Request, res: Response, next) => {
      setNoStore(res);
      next();
    },
    deps.internalAuth.requireScopes(INTERNAL_SCOPES.readSnapshot),
    async (req: Request, res: Response) => {
      const parsed = donationIdSchema.safeParse(req.params["donationId"]);
      if (!parsed.success) {
        throw badRequest("The request is not valid.", {
          issues: [{ field: "donationId", code: "invalid_format" }],
        });
      }
      const snapshot = await deps.readActiveReservation(
        parsed.data.toLowerCase(),
      );
      setNoStore(res);
      res.status(200).json(snapshot);
    },
  );

  return router;
}
