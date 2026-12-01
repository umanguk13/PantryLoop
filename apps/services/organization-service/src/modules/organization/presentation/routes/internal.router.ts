/**
 * `/internal/v1` read routes (FR-060 to FR-065, SEC-005): membership snapshot, membership check,
 * eligibility snapshot and paged bulk snapshots. Not mounted into `app.ts` here (task 14.1), and
 * never routed by the Gateway.
 *
 * Every request must carry a verified Service_Token for this audience (router-level fence), and
 * each route adds its own scope. A user token never passes. Responses are `no-store`.
 *
 * Route order matters: `/organizations/snapshots` is registered before `/organizations/:id/...`.
 */
import { AppError, badRequest } from "@pantryloop/backend-common";
import type { ServiceIdentityVerifier } from "@pantryloop/backend-common";
import express from "express";
import type { Request, RequestHandler, Response, Router } from "express";
import {
  parseSnapshotLimit,
  type ReadModels,
} from "../../application/read-models.ts";
import { UnitOfWorkUnavailableError } from "../../infrastructure/prisma/unit-of-work.ts";
import {
  createInternalAuth,
  requireInternalAudience,
} from "../middleware/internal-auth.middleware.ts";
import { setNoStore } from "../no-store.ts";

/** Scopes from the internal route inventory (requirements.md, API requirements). */
export const SCOPE_READ_MEMBERSHIP = "organization:read-membership";
export const SCOPE_READ_SNAPSHOT = "organization:read-snapshot";

export interface InternalRouterDeps {
  readonly verifier: ServiceIdentityVerifier;
  readonly readModels: ReadModels;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function uuidParam(value: unknown, field: string): string {
  if (typeof value !== "string" || !UUID.test(value)) {
    throw badRequest("The request is not valid.", {
      issues: [{ field, code: "invalid_string" }],
    });
  }
  return value.toLowerCase();
}

/** A query value that must be absent or one non-empty string. */
function optionalQuery(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value === "") {
    throw badRequest("The request is not valid.", {
      issues: [{ field, code: "invalid_string" }],
    });
  }
  return value;
}

export function createInternalRouter(deps: InternalRouterDeps): Router {
  const router = express.Router();
  const requireScope = createInternalAuth(deps.verifier);

  router.use("/internal/v1", requireInternalAudience(deps.verifier));

  const handle =
    (
      work: (req: Request) => Promise<unknown>,
    ): RequestHandler =>
    async (req: Request, res: Response): Promise<void> => {
      const body = await work(req).catch((error: unknown) => {
        if (error instanceof UnitOfWorkUnavailableError) {
          throw new AppError(
            503,
            "UPSTREAM_UNAVAILABLE",
            "The service is temporarily unavailable. Retry the request.",
          );
        }
        throw error;
      });
      setNoStore(res);
      res.status(200).json(body);
    };

  router.get(
    "/internal/v1/users/:userId/membership-snapshot",
    requireScope(SCOPE_READ_MEMBERSHIP),
    handle((req) =>
      deps.readModels.membershipSnapshot(
        uuidParam(req.params["userId"], "userId"),
      ),
    ),
  );

  router.get(
    "/internal/v1/organizations/snapshots",
    requireScope(SCOPE_READ_SNAPSHOT),
    handle((req) => {
      const cursor = optionalQuery(req.query["cursor"], "cursor");
      const limit = parseSnapshotLimit(req.query["limit"]);
      return deps.readModels.listSnapshots({
        ...(cursor === undefined ? {} : { cursor }),
        limit,
      });
    }),
  );

  router.get(
    "/internal/v1/organizations/:id/memberships/:userId",
    requireScope(SCOPE_READ_MEMBERSHIP),
    handle((req) =>
      deps.readModels.membershipCheck(
        uuidParam(req.params["id"], "id"),
        uuidParam(req.params["userId"], "userId"),
      ),
    ),
  );

  router.get(
    "/internal/v1/organizations/:id/eligibility-snapshot",
    requireScope(SCOPE_READ_SNAPSHOT),
    handle((req) => {
      const userId = optionalQuery(req.query["userId"], "userId");
      return deps.readModels.eligibilitySnapshot(
        uuidParam(req.params["id"], "id"),
        userId === undefined ? undefined : uuidParam(userId, "userId"),
      );
    }),
  );

  return router;
}
