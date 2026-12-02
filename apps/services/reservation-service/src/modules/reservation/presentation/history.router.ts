/**
 * Status history route (FR-072, FR-073, FR-074, PRV-004).
 *
 * `GET /api/v1/reservations/{id}/status-history`: authentication and active account (SEC-001), then
 * `resolveReservationScope` (404 plus DENIED audit for an outsider, Platform_Admin allowed), then query
 * validation, then the use case. The reason is free text, so the response is `no-store`.
 */
import { unauthorized, type AuthProvider } from "@pantryloop/backend-common";
import express from "express";
import type { NextFunction, Request, Response, Router } from "express";
import type { ReadStatusHistoryUseCase } from "../application/read-status-history.ts";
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
import { parseStatusHistoryQuery } from "./schemas/read.schema.ts";

export interface HistoryRouterDeps {
  readonly auth: {
    readonly authProvider: AuthProvider;
    readonly accounts: AccountContextProvider;
  };
  readonly scope: ReservationScopeDeps;
  readonly readStatusHistory: ReadStatusHistoryUseCase;
}

export function createHistoryRouter(deps: HistoryRouterDeps): Router {
  const router = express.Router();
  const noStore = (_req: Request, res: Response, next: NextFunction): void => {
    setNoStore(res);
    next();
  };

  router.get(
    "/api/v1/reservations/:id/status-history",
    noStore,
    ...callerAuthentication(deps.auth),
    resolveReservationScope(deps.scope),
    async (req: Request, res: Response) => {
      const scope = reservationScopeOf(res);
      if (scope === undefined) throw unauthorized();
      const query = parseStatusHistoryQuery(req.query);
      const page = await deps.readStatusHistory({
        scope,
        ...(query.limit === undefined ? {} : { limit: query.limit }),
        ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
      });
      setNoStore(res);
      res.status(200).json(page);
    },
  );

  return router;
}
