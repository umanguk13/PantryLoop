/**
 * `POST /api/v1/reservations/{id}/donor-approval` (FR-031 to FR-035, PRV-002).
 *
 * Order: authentication and active account (SEC-001), tenant-scope resolution (non-parties get 404, SEC-004),
 * then the use case, which requires the donor side. The body is `{ "approved": boolean }` and nothing else.
 */
import {
  badRequest,
  correlationIdOf,
  unauthorized,
} from "@pantryloop/backend-common";
import type { AuthProvider } from "@pantryloop/backend-common";
import express from "express";
import type { Request, Response, Router } from "express";
import { z } from "zod";
import type { DonorApprovalUseCase } from "../application/donor-approval.ts";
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

const donorApprovalBodySchema = z.strictObject({ approved: z.boolean() });

/** Parses the body or throws `VALIDATION_FAILED` with value-free issues. */
export function parseDonorApprovalBody(input: unknown): {
  readonly approved: boolean;
} {
  const result = donorApprovalBodySchema.safeParse(input);
  if (!result.success) {
    const issues = result.error.issues.map((issue) => ({
      field: issue.path.map(String).join("."),
      code: issue.code,
    }));
    throw badRequest("The request body is not valid.", { issues });
  }
  return { approved: result.data.approved };
}

export interface DonorApprovalRouterDeps {
  readonly auth: {
    readonly authProvider: AuthProvider;
    readonly accounts: AccountContextProvider;
  };
  readonly scope: ReservationScopeDeps;
  readonly donorApproval: DonorApprovalUseCase;
  /** Max JSON body size. Default 1kb. */
  readonly bodyLimit?: string;
}

export function createDonorApprovalRouter(
  deps: DonorApprovalRouterDeps,
): Router {
  const router = express.Router();

  router.post(
    "/api/v1/reservations/:id/donor-approval",
    ...callerAuthentication(deps.auth),
    resolveReservationScope(deps.scope),
    express.json({ limit: deps.bodyLimit ?? "1kb" }),
    async (req: Request, res: Response) => {
      const scope = reservationScopeOf(res);
      if (scope === undefined) throw unauthorized();
      const body = parseDonorApprovalBody(req.body);
      const result = await deps
        .donorApproval({
          scope,
          approved: body.approved,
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
