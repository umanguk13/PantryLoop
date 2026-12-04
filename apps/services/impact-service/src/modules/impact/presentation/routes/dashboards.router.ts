// Dashboards API (tasks 10.1, 10.2): GET /api/v1/dashboards/{donor,ngo,delivery,
// platform}. Role scope is mandatory; the platform route additionally requires
// PLATFORM_ADMIN and audits the cross-organization read (FR-052, FR-060).
import { Router } from "express";
import type { Request, RequestHandler, Response } from "express";
import type { ImpactPolicyConfig } from "../../infrastructure/policy/policy-config.ts";
import type { PrismaClient } from "../../infrastructure/prisma/generated/client.ts";
import { deliveryDashboard } from "../../application/dashboards/delivery-dashboard.use-case.ts";
import { donorDashboard } from "../../application/dashboards/donor-dashboard.use-case.ts";
import { ngoDashboard } from "../../application/dashboards/ngo-dashboard.use-case.ts";
import { platformDashboard } from "../../application/dashboards/platform-dashboard.use-case.ts";
import { parseReportFilter } from "../report-range-validator.ts";
import {
  requirePlatformAdmin,
  requireRoleScope,
  userIdOf,
} from "../role-scope.ts";

const handle =
  (work: (req: Request, res: Response) => Promise<void>): RequestHandler =>
  (req, res, next) => {
    work(req, res).catch(next);
  };

export function createDashboardsRouter(deps: {
  readonly client: PrismaClient;
  readonly policy: ImpactPolicyConfig;
}): Router {
  const router = Router();
  const audiences = [
    ["donor", donorDashboard, "DONOR"],
    ["ngo", ngoDashboard, "NGO"],
    ["delivery", deliveryDashboard, "DELIVERY"],
  ] as const;
  for (const [path, useCase, audience] of audiences) {
    router.get(
      `/dashboards/${path}`,
      handle(async (req, res) => {
        const scope = requireRoleScope(res);
        const filter = parseReportFilter(req.query, deps.policy);
        const view = await useCase(deps, scope, filter);
        res.json({ audience, ...view });
      }),
    );
  }
  router.get(
    "/dashboards/platform",
    requirePlatformAdmin(),
    handle(async (req, res) => {
      const scope = requireRoleScope(res);
      const filter = parseReportFilter(req.query, deps.policy);
      const view = await platformDashboard(deps, scope, filter, userIdOf(res));
      res.json({ audience: "PLATFORM", ...view });
    }),
  );
  return router;
}
