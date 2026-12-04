// Audit-history API (task 13.2): GET /api/v1/impact/audit-events, Platform_Admin
// only, cursor-paginated, Cache-Control: no-store (FR-061, SEC-005, API-006).
import { badRequest } from "@pantryloop/backend-common";
import { Router } from "express";
import type { Request, RequestHandler, Response } from "express";
import { z } from "zod";
import { auditHistory } from "../../application/reports/audit-history.use-case.ts";
import type { ImpactPolicyConfig } from "../../infrastructure/policy/policy-config.ts";
import type { PrismaClient } from "../../infrastructure/prisma/generated/client.ts";
import { noStore } from "../no-store.ts";
import { requirePlatformAdmin } from "../role-scope.ts";

const pageSchema = z.object({
  limit: z.coerce.number().int().positive().optional(),
  cursor: z.string().min(1).max(1024).optional(),
});

const handle =
  (work: (req: Request, res: Response) => Promise<void>): RequestHandler =>
  (req, res, next) => {
    work(req, res).catch(next);
  };

export function createAuditRouter(deps: {
  readonly client: PrismaClient;
  readonly policy: ImpactPolicyConfig;
}): Router {
  const router = Router();
  router.get(
    "/impact/audit-events",
    requirePlatformAdmin(),
    noStore(),
    handle(async (req, res) => {
      const parsed = pageSchema.safeParse(req.query);
      if (!parsed.success) throw badRequest("The request is invalid.");
      const limit = parsed.data.limit ?? deps.policy.listDefaultLimit;
      if (limit > deps.policy.listMaxLimit) {
        throw badRequest("The requested limit is too large.");
      }
      res.json(await auditHistory(deps, { limit, cursor: parsed.data.cursor }));
    }),
  );
  return router;
}
