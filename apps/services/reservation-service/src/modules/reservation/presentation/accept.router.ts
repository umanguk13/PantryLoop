/**
 * `POST /api/v1/reservations/{id}/accept` (FR-030, FR-034, NFR-006, API-003).
 *
 * Order: authentication and active account (SEC-001), `Idempotency-Key` header (FR-008), then the tenant
 * scope resolver (SEC-003, SEC-004). The use case enforces that the caller acts as the reserving NGO.
 * The request has no body.
 */
import { correlationIdOf, unauthorized } from "@pantryloop/backend-common";
import type { AuthProvider } from "@pantryloop/backend-common";
import express from "express";
import type { NextFunction, Request, Response, Router } from "express";
import type { AcceptUseCase } from "../application/accept.ts";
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
import { parseIdempotencyKeyHeader } from "./schemas/reservation.schema.ts";

export interface AcceptRouterDeps {
  readonly auth: {
    readonly authProvider: AuthProvider;
    readonly accounts: AccountContextProvider;
  };
  readonly scope: ReservationScopeDeps;
  readonly accept: AcceptUseCase;
}

export function createAcceptRouter(deps: AcceptRouterDeps): Router {
  const router = express.Router();

  router.post(
    "/api/v1/reservations/:id/accept",
    ...callerAuthentication(deps.auth),
    (req: Request, _res: Response, next: NextFunction) => {
      try {
        parseIdempotencyKeyHeader(req.header("idempotency-key"));
        next();
      } catch (error) {
        next(error);
      }
    },
    resolveReservationScope(deps.scope),
    async (req: Request, res: Response) => {
      const scope = reservationScopeOf(res);
      if (scope === undefined) throw unauthorized();

      const key = parseIdempotencyKeyHeader(req.header("idempotency-key"));
      const correlationId = correlationIdOf(res);
      const result = await deps
        .accept({
          scope,
          idempotencyKey: key,
          ...(correlationId === undefined ? {} : { correlationId }),
        })
        .catch((error: unknown) => {
          if (error instanceof TransactionRetryExhaustedError) {
            throw upstreamUnavailable();
          }
          throw error;
        });
      res.setHeader("Cache-Control", "no-store");
      res.status(result.status).json(result.body);
    },
  );

  return router;
}
