/**
 * `POST /api/v1/reservations` (FR-001 to FR-013, API-003).
 *
 * Authentication and the active-account check run first (SEC-001). The `Idempotency-Key` header is checked
 * before the body, so a missing key is always IDEMPOTENCY_KEY_REQUIRED (FR-008). The caller's user id comes
 * from the verified token, never from the body. Membership in the NGO organization named in the body is
 * verified by the use case against Organization_Service (FR-013).
 */
import {
  correlationIdOf,
  identityOf,
  unauthorized,
} from "@pantryloop/backend-common";
import express from "express";
import type { Request, Response, Router } from "express";
import type { ReserveUseCase } from "../application/reserve.ts";
import { TransactionRetryExhaustedError } from "../infrastructure/prisma/unit-of-work.ts";
import { upstreamUnavailable } from "./errors.ts";
import {
  callerAuthentication,
  type AccountContextProvider,
} from "./middleware/account-status.middleware.ts";
import {
  parseIdempotencyKeyHeader,
  parseReserveBody,
} from "./schemas/reservation.schema.ts";
import type { AuthProvider } from "@pantryloop/backend-common";

export interface ReservationsRouterDeps {
  readonly auth: {
    readonly authProvider: AuthProvider;
    readonly accounts: AccountContextProvider;
  };
  readonly reserve: ReserveUseCase;
  /** Max JSON body size. Default 16kb. */
  readonly bodyLimit?: string;
}

export function createReservationsRouter(deps: ReservationsRouterDeps): Router {
  const router = express.Router();

  router.post(
    "/api/v1/reservations",
    ...callerAuthentication(deps.auth),
    express.json({ limit: deps.bodyLimit ?? "16kb" }),
    async (req: Request, res: Response) => {
      const identity = identityOf(res);
      if (identity === undefined) throw unauthorized();

      const key = parseIdempotencyKeyHeader(req.header("idempotency-key"));
      const body = parseReserveBody(req.body);
      const result = await deps
        .reserve({
          donationId: body.donationId,
          organizationId: body.organizationId,
          fulfillmentMode: body.fulfillmentMode,
          idempotencyKey: key,
          callerUserId: identity.userId,
          correlationId: correlationIdOf(res),
        })
        .catch((error: unknown) => {
          // Bounded retries on serialization failure are exhausted: fail closed, the client retries.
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
