/**
 * `POST /api/v1/reservations/{id}/no-show` (FR-060, FR-061, FR-064, AC-015).
 *
 * Order: no-store, authentication and active account (SEC-001), tenant scope (active member of the
 * reserving NGO or the donating organization, else 404), body validation, use case. The caller and side
 * come from the verified token and scope, never from the body. Every response is `no-store` because the
 * request carries a free-text reason (PRV-004).
 */
import {
  correlationIdOf,
  unauthorized,
  type AuthProvider,
} from "@pantryloop/backend-common";
import express from "express";
import type { Request, Response, Router } from "express";
import type { NoShowUseCase } from "../application/no-show.ts";
import { TransactionRetryExhaustedError } from "../infrastructure/prisma/unit-of-work.ts";
import { upstreamUnavailable } from "./errors.ts";
import {
  callerAuthentication,
  type AccountContextProvider,
} from "./middleware/account-status.middleware.ts";
import {
  reservationScopeOf,
  resolveReservationScope,
  type ReservationScopeDeps,
} from "./middleware/reservation-scope.middleware.ts";
import { setNoStore } from "./no-store.ts";
import { parseNoShowBody } from "./schemas/no-show.schema.ts";

export interface NoShowRouterDeps {
  readonly auth: {
    readonly authProvider: AuthProvider;
    readonly accounts: AccountContextProvider;
  };
  readonly scope: ReservationScopeDeps;
  readonly noShow: NoShowUseCase;
  /** Max JSON body size. Default 16kb. */
  readonly bodyLimit?: string;
}

export function createNoShowRouter(deps: NoShowRouterDeps): Router {
  const router = express.Router();

  router.post(
    "/api/v1/reservations/:id/no-show",
    (_req: Request, res: Response, next) => {
      setNoStore(res);
      next();
    },
    ...callerAuthentication(deps.auth),
    resolveReservationScope(deps.scope),
    express.json({ limit: deps.bodyLimit ?? "16kb" }),
    async (req: Request, res: Response) => {
      const scope = reservationScopeOf(res);
      if (scope === undefined) throw unauthorized();

      const body = parseNoShowBody(req.body);
      const result = await deps
        .noShow({
          scope,
          reason: body.reason,
          correlationId: correlationIdOf(res),
        })
        .catch((error: unknown) => {
          if (error instanceof TransactionRetryExhaustedError) {
            throw upstreamUnavailable();
          }
          throw error;
        });
      setNoStore(res);
      res.status(result.status).json(result.body);
    },
  );

  return router;
}
