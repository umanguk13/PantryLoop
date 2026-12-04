import {
  identityOf,
  unauthorized,
  userTokenMiddleware,
} from "@pantryloop/backend-common";
import type { AuthProvider } from "@pantryloop/backend-common";
import express, { Router } from "express";
import { z } from "zod";
import {
  activatePolicyVersion,
  createPolicyVersion,
  getPolicyVersion,
  listPolicyVersions,
  type ManagePolicyDeps,
} from "../../application/manage-policy-versions.ts";
import { isUuid } from "../../application/pagination.ts";
import type { PlatformAccountReader } from "../../application/ports/platform-account-reader.ts";
import type { RebuildProjectionFunction } from "../../application/ports/rebuild-projection-port.ts";
import { requirePlatformAdmin } from "../middleware/require-platform-admin.middleware.ts";
import { parsePageQuery } from "../schemas/matches.schema.ts";
import {
  parseCreatePolicyBody,
  parseRebuildQuery,
} from "../schemas/match-policies.schema.ts";
import { parseInput } from "../schemas/parse.ts";
import { handle, noStoreMiddleware } from "./handle.ts";

export interface MatchPoliciesRouterDeps extends ManagePolicyDeps {
  readonly authProvider: AuthProvider;
  readonly platformAccountReader: PlatformAccountReader;
  /**
   * Runs the projection rebuild for `POST /rebuild-projections` (FR-007, task 8.3). The composition root
   * passes the function built from `application/rebuild-projection.ts`.
   */
  readonly rebuildProjection: RebuildProjectionFunction;
}

const policyIdSchema = z.string().refine(isUuid);

/** Largest policy body accepted. A policy is a few kilobytes of numbers and codes. */
const POLICY_BODY_LIMIT = "64kb";

/**
 * `/api/v1/match-policies` (FR-050 to FR-056, FR-007). Every route is Platform_Admin only: the user token
 * is re-validated and the role is read live from Organization's membership snapshot (OD-13: weights are
 * visible to administrators only). Admins act under their own identity, and creation, activation and
 * rebuild requests are audited.
 */
export function createMatchPoliciesRouter(
  deps: MatchPoliciesRouterDeps,
): Router {
  const router = Router();
  router.use(
    noStoreMiddleware(),
    userTokenMiddleware(deps.authProvider),
    requirePlatformAdmin(deps.platformAccountReader),
  );

  router.get(
    "/",
    handle(async (req, res) => {
      const page = parsePageQuery(req.query);
      res.status(200).json(await listPolicyVersions(deps, page));
    }),
  );

  router.post(
    "/",
    express.json({ limit: POLICY_BODY_LIMIT }),
    handle(async (req, res) => {
      const actor = actorOf(res);
      const input = parseCreatePolicyBody(req.body);
      res.status(201).json(await createPolicyVersion(deps, actor, input));
    }),
  );

  // Fixed path, registered before the `/:id` routes.
  router.post(
    "/rebuild-projections",
    handle(async (req, res) => {
      const actor = actorOf(res);
      const target = parseRebuildQuery(req.query);
      // The rebuild use case writes PROJECTION_REBUILD_REQUESTED and _COMPLETED itself.
      await deps.rebuildProjection(target, actor);
      res.status(202).json({ target, status: "ACCEPTED" });
    }),
  );

  router.get(
    "/:id",
    handle(async (req, res) => {
      const id = parseInput(policyIdSchema, req.params["id"]);
      res.status(200).json(await getPolicyVersion(deps, id));
    }),
  );

  router.post(
    "/:id/activate",
    handle(async (req, res) => {
      const actor = actorOf(res);
      const id = parseInput(policyIdSchema, req.params["id"]);
      const outcome = await activatePolicyVersion(deps, actor, id);
      res.status(200).json(outcome.policy);
    }),
  );

  return router;
}

function actorOf(res: Parameters<typeof identityOf>[0]): { userId: string } {
  const identity = identityOf(res);
  if (identity === undefined) throw unauthorized();
  return { userId: identity.userId };
}
