/**
 * `POST /api/v1/reservations/{id}/no-show/appeal` (FR-062, FR-064) and
 * `POST /api/v1/reservations/{id}/no-show/resolve` (FR-063, Platform_Admin only), AC-016.
 *
 * Order: no-store, authentication and active account, tenant scope (a Platform_Admin resolves to the
 * PLATFORM_ADMIN scope, an outsider gets 404), body validation, use case. Every response is `no-store`
 * because the request carries an appeal statement and the response describes a no-show record (PRV-004).
 */
import {
  correlationIdOf,
  unauthorized,
  type AuthProvider,
} from "@pantryloop/backend-common";
import express from "express";
import type { Request, RequestHandler, Response, Router } from "express";
import type {
  ResolveAppealUseCase,
  SubmitAppealUseCase,
} from "../application/no-show-appeal.ts";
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
import {
  parseAppealBody,
  parseResolveBody,
} from "./schemas/no-show-appeal.schema.ts";

export interface NoShowAppealRouterDeps {
  readonly auth: {
    readonly authProvider: AuthProvider;
    readonly accounts: AccountContextProvider;
  };
  readonly scope: ReservationScopeDeps;
  readonly submitAppeal: SubmitAppealUseCase;
  readonly resolveAppeal: ResolveAppealUseCase;
  /** Max JSON body size. Default 16kb. */
  readonly bodyLimit?: string;
}

const mapRetryExhausted = (error: unknown): never => {
  if (error instanceof TransactionRetryExhaustedError) {
    throw upstreamUnavailable();
  }
  throw error;
};

export function createNoShowAppealRouter(deps: NoShowAppealRouterDeps): Router {
  const router = express.Router();
  const noStore: RequestHandler = (_req, res, next) => {
    setNoStore(res);
    next();
  };
  const json = express.json({ limit: deps.bodyLimit ?? "16kb" });

  router.post(
    "/api/v1/reservations/:id/no-show/appeal",
    noStore,
    ...callerAuthentication(deps.auth),
    resolveReservationScope(deps.scope),
    json,
    async (req: Request, res: Response) => {
      const scope = reservationScopeOf(res);
      if (scope === undefined) throw unauthorized();
      const body = parseAppealBody(req.body);
      const result = await deps
        .submitAppeal({
          scope,
          statement: body.statement,
          correlationId: correlationIdOf(res),
        })
        .catch(mapRetryExhausted);
      setNoStore(res);
      res.status(result.status).json(result.body);
    },
  );

  router.post(
    "/api/v1/reservations/:id/no-show/resolve",
    noStore,
    ...callerAuthentication(deps.auth),
    resolveReservationScope(deps.scope),
    json,
    async (req: Request, res: Response) => {
      const scope = reservationScopeOf(res);
      if (scope === undefined) throw unauthorized();
      const body = parseResolveBody(req.body);
      const result = await deps
        .resolveAppeal({
          scope,
          decision: body.decision,
          correlationId: correlationIdOf(res),
        })
        .catch(mapRetryExhausted);
      setNoStore(res);
      res.status(result.status).json(result.body);
    },
  );

  return router;
}
