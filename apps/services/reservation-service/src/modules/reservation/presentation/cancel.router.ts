/**
 * `POST /api/v1/reservations/{id}/cancel` (FR-040 to FR-044, AC-012).
 *
 * Order: authentication and active account (SEC-001), tenant scope (the caller must be an active member of
 * the reserving NGO or the donating organization, else 404), body validation, use case. The caller's user
 * id and side come from the verified token and the scope, never from the body. The response carries a
 * reservation view only, and is `no-store` because the request carries free text (PRV-004).
 */
import {
  correlationIdOf,
  unauthorized,
  type AuthProvider,
} from "@pantryloop/backend-common";
import express from "express";
import type { Request, Response, Router } from "express";
import type { CancelUseCase } from "../application/cancel.ts";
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
import { parseCancelBody } from "./schemas/cancel.schema.ts";

export interface CancelRouterDeps {
  readonly auth: {
    readonly authProvider: AuthProvider;
    readonly accounts: AccountContextProvider;
  };
  readonly scope: ReservationScopeDeps;
  readonly cancel: CancelUseCase;
  /** Max JSON body size. Default 16kb. */
  readonly bodyLimit?: string;
}

export function createCancelRouter(deps: CancelRouterDeps): Router {
  const router = express.Router();

  router.post(
    "/api/v1/reservations/:id/cancel",
    // The reason is free text: no response from this route may be cached, errors included.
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

      const body = parseCancelBody(req.body);
      const result = await deps
        .cancel({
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
