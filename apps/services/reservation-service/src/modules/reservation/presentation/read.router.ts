/**
 * Read routes (FR-065, FR-070 to FR-074, AC-017 read half).
 *
 * - `GET /api/v1/reservations`: paginated list. A Platform_Admin lists all. Any other caller names the side
 *   (`side=NGO|DONOR`) and their organization (`organizationId`); active membership is verified against
 *   Organization_Service on every request (SEC-003), so the organization id is a claim to check, never trust.
 *   A caller who is not an active member gets `404` plus a `DENIED` audit, the same as an unknown
 *   organization (SEC-004).
 * - `GET /api/v1/reservations/no-show-patterns`: Platform_Admin only, read only, counts and timestamps (FR-065).
 *   Declared before `/:id` so the literal segment is not read as an id.
 * - `GET /api/v1/reservations/{id}`: one reservation, scoped by `resolveReservationScope`.
 *
 * Order on every route: authentication and active account (SEC-001), then scope or role, then query
 * validation, then the use case. Every response is `no-store`: the no-show surface may carry free-text
 * derived data, and reservation reads follow the same rule so one policy covers the router (PRV-004).
 */
import {
  AppError,
  badRequest,
  forbidden,
  identityOf,
  notFound,
  unauthorized,
  type AuthProvider,
} from "@pantryloop/backend-common";
import express from "express";
import type { NextFunction, Request, Response, Router } from "express";
import type { ListNoShowPatternsUseCase } from "../application/list-no-show-patterns.ts";
import type { ListReservationsUseCase } from "../application/list-reservations.ts";
import type { ReadReservationUseCase } from "../application/read-reservation.ts";
import {
  createReservationListScope,
  type ReservationListScope,
} from "../domain/list-scope.ts";
import { PLATFORM_ADMIN_BYPASS } from "../infrastructure/prisma/access.ts";
import { upstreamUnavailable } from "./errors.ts";
import {
  accountContextOf,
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
  parseListReservationsQuery,
  parseNoShowPatternsQuery,
} from "./schemas/read.schema.ts";

export interface ReadRouterDeps {
  readonly auth: {
    readonly authProvider: AuthProvider;
    readonly accounts: AccountContextProvider;
  };
  /** Same dependencies as the per-reservation scope resolver (membership checker and DENIED audit). */
  readonly scope: ReservationScopeDeps;
  readonly listReservations: ListReservationsUseCase;
  readonly readReservation: ReadReservationUseCase;
  readonly listNoShowPatterns: ListNoShowPatternsUseCase;
}

export function createReadRouter(deps: ReadRouterDeps): Router {
  const router = express.Router();
  const noStore = (_req: Request, res: Response, next: NextFunction): void => {
    setNoStore(res);
    next();
  };

  const denyList = async (
    userId: string,
    organizationId: string | undefined,
    correlationId: string | undefined,
  ): Promise<never> => {
    try {
      await deps.scope.audit.record({
        actor: userId,
        action: "access.denied",
        resource:
          organizationId === undefined
            ? "reservation:list"
            : `organization:${organizationId.toLowerCase()}`,
        outcome: "DENIED",
        ...(correlationId === undefined ? {} : { correlationId }),
        metadata: { denialReason: "NOT_A_MEMBER" },
      });
    } catch {
      // The caller still gets the same 404; an audit gap must not become a distinguishable response.
    }
    throw notFound();
  };

  router.get(
    "/api/v1/reservations",
    noStore,
    ...callerAuthentication(deps.auth),
    async (req: Request, res: Response) => {
      const identity = identityOf(res);
      const account = accountContextOf(res);
      if (identity === undefined || account === undefined) {
        throw unauthorized();
      }
      const query = parseListReservationsQuery(req.query);
      const isAdmin = account.platformRoles.includes("PLATFORM_ADMIN");

      let scope: ReservationListScope;
      if (isAdmin) {
        scope = createReservationListScope({
          callerUserId: identity.userId,
          actingAs: "PLATFORM_ADMIN",
          organizationId: "",
        });
      } else {
        const { side, organizationId } = query;
        if (side === undefined || organizationId === undefined) {
          throw badRequest("The query is not valid.", {
            issues: [
              {
                field: side === undefined ? "side" : "organizationId",
                code: "invalid_type",
              },
            ],
          });
        }
        const correlationId = req.header("x-correlation-id") ?? undefined;
        let active: boolean;
        try {
          active = (
            await deps.scope.organizations.checkMembership(
              organizationId,
              identity.userId,
              correlationId === undefined ? {} : { correlationId },
            )
          ).active;
        } catch (error) {
          if (error instanceof AppError && error.code === "NOT_FOUND") {
            active = false;
          } else {
            throw upstreamUnavailable();
          }
        }
        if (!active) {
          return denyList(identity.userId, organizationId, correlationId);
        }
        scope = createReservationListScope({
          callerUserId: identity.userId,
          actingAs: side,
          organizationId: organizationId.toLowerCase(),
        });
      }

      const page = await deps.listReservations({
        scope,
        ...(query.status === undefined ? {} : { status: query.status }),
        ...(query.donationId === undefined
          ? {}
          : { donationId: query.donationId }),
        ...(query.limit === undefined ? {} : { limit: query.limit }),
        ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
      });
      setNoStore(res);
      res.status(200).json(page);
    },
  );

  router.get(
    "/api/v1/reservations/no-show-patterns",
    noStore,
    ...callerAuthentication(deps.auth),
    async (req: Request, res: Response) => {
      const account = accountContextOf(res);
      if (account === undefined) throw unauthorized();
      if (!account.platformRoles.includes("PLATFORM_ADMIN")) {
        throw forbidden("Only a platform administrator may view patterns.");
      }
      const query = parseNoShowPatternsQuery(req.query);
      const page = await deps.listNoShowPatterns({
        access: PLATFORM_ADMIN_BYPASS,
        ...(query.minCount === undefined ? {} : { minCount: query.minCount }),
        ...(query.limit === undefined ? {} : { limit: query.limit }),
        ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
      });
      setNoStore(res);
      res.status(200).json(page);
    },
  );

  router.get(
    "/api/v1/reservations/:id",
    noStore,
    ...callerAuthentication(deps.auth),
    resolveReservationScope(deps.scope),
    async (_req: Request, res: Response) => {
      const scope = reservationScopeOf(res);
      if (scope === undefined) throw unauthorized();
      const view = await deps.readReservation(scope);
      setNoStore(res);
      res.status(200).json(view);
    },
  );

  return router;
}
