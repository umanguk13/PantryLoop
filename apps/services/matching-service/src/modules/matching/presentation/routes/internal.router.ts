import express, { Router } from "express";
import {
  evaluateEligibilityFromSnapshots,
  getActivePolicyId,
  type EvaluateEligibilityDeps,
} from "../../application/evaluate-eligibility.ts";
import {
  MATCHING_INTERNAL_SCOPES,
  type createInternalAuth,
} from "../middleware/internal-auth.middleware.ts";
import { parseEvaluateBody } from "../schemas/internal-eligibility.schema.ts";
import { handle, noStoreMiddleware } from "./handle.ts";

export interface InternalRouterDeps extends EvaluateEligibilityDeps {
  readonly internalAuth: ReturnType<typeof createInternalAuth>;
}

/** Largest evaluate body accepted: two snapshots with bounded arrays. */
const EVALUATE_BODY_LIMIT = "256kb";

/**
 * `/internal/v1` (SEC-003, NFR-009, FR-025, FR-051). The gateway never routes these paths. Every route
 * verifies the Service_Token (audience and scope) itself, and a user token is refused with 403. Every
 * response, errors included, is `Cache-Control: no-store` (SEC-008).
 */
export function createInternalRouter(deps: InternalRouterDeps): Router {
  const router = Router();
  router.use(noStoreMiddleware());

  router.post(
    "/eligibility/evaluate",
    deps.internalAuth.requireScopes(MATCHING_INTERNAL_SCOPES.evaluate),
    express.json({ limit: EVALUATE_BODY_LIMIT }),
    handle(async (req, res) => {
      const command = parseEvaluateBody(req.body);
      const response = await evaluateEligibilityFromSnapshots(deps, command);
      res.status(200).json(response);
    }),
  );

  router.get(
    "/match-policies/active",
    deps.internalAuth.requireScopes(MATCHING_INTERNAL_SCOPES.readPolicy),
    handle(async (_req, res) => {
      res.status(200).json(await getActivePolicyId(deps));
    }),
  );

  return router;
}
