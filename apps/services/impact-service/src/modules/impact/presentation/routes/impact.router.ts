// Impact reports API (tasks 11.1, 11.2): summary, time-series, geography,
// completed-donations and the Platform_Admin-only exceptions route. Every handler
// resolves RoleScope first and validates filters before any query (AC-008, AC-009).
import { badRequest } from "@pantryloop/backend-common";
import { Router } from "express";
import type { Request, RequestHandler, Response } from "express";
import { z } from "zod";
import { writeAuditEvent } from "../../infrastructure/audit/audit-writer.ts";
import type { ImpactPolicyConfig } from "../../infrastructure/policy/policy-config.ts";
import type { PrismaClient } from "../../infrastructure/prisma/generated/client.ts";
import {
  completedDonations,
  unreconciledExceptions,
} from "../../application/reports/completed-donations.use-case.ts";
import { impactGeography } from "../../application/reports/impact-geography.use-case.ts";
import { impactSummary } from "../../application/reports/impact-summary.use-case.ts";
import { impactTimeSeries } from "../../application/reports/impact-time-series.use-case.ts";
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

const granularitySchema = z.enum(["day", "week", "month"]);
const pageSchema = z.object({
  limit: z.coerce.number().int().positive().optional(),
  cursor: z.string().min(1).max(1024).optional(),
});

export function createImpactRouter(deps: {
  readonly client: PrismaClient;
  readonly policy: ImpactPolicyConfig;
}): Router {
  const router = Router();

  const parsePage = (req: Request) => {
    const parsed = pageSchema.safeParse(req.query);
    if (!parsed.success) throw badRequest("The request is invalid.");
    const limit = parsed.data.limit ?? deps.policy.listDefaultLimit;
    if (limit > deps.policy.listMaxLimit) {
      throw badRequest("The requested limit is too large.");
    }
    return { limit, cursor: parsed.data.cursor };
  };

  /** FR-060: a platform-admin cross-organization read is audited. */
  const auditCrossOrgRead = async (res: Response, route: string) => {
    const scope = requireRoleScope(res);
    if (!scope.isPlatformAdmin) return;
    await deps.client.$transaction((tx) =>
      writeAuditEvent(tx, {
        actor: userIdOf(res),
        outcome: "SUCCESS",
        entry: {
          action: "CROSS_ORG_REPORT_READ",
          resource: "impact-report",
          metadata: { route },
        },
      }),
    );
  };

  router.get(
    "/impact/summary",
    handle(async (req, res) => {
      const scope = requireRoleScope(res);
      const filter = parseReportFilter(req.query, deps.policy);
      const view = await impactSummary(deps, scope, filter);
      await auditCrossOrgRead(res, "/api/v1/impact/summary");
      res.json(view);
    }),
  );
  router.get(
    "/impact/time-series",
    handle(async (req, res) => {
      const scope = requireRoleScope(res);
      const filter = parseReportFilter(req.query, deps.policy);
      const granularity = granularitySchema.safeParse(
        req.query["granularity"] ?? "day",
      );
      if (!granularity.success) throw badRequest("The request is invalid.");
      const view = await impactTimeSeries(
        deps,
        scope,
        filter,
        granularity.data,
      );
      await auditCrossOrgRead(res, "/api/v1/impact/time-series");
      res.json(view);
    }),
  );
  router.get(
    "/impact/geography",
    handle(async (req, res) => {
      const scope = requireRoleScope(res);
      const filter = parseReportFilter(req.query, deps.policy);
      const view = await impactGeography(deps, scope, filter);
      await auditCrossOrgRead(res, "/api/v1/impact/geography");
      res.json(view);
    }),
  );
  router.get(
    "/impact/completed-donations",
    handle(async (req, res) => {
      const scope = requireRoleScope(res);
      const filter = parseReportFilter(req.query, deps.policy);
      const view = await completedDonations(
        deps,
        scope,
        filter,
        parsePage(req),
      );
      await auditCrossOrgRead(res, "/api/v1/impact/completed-donations");
      res.json(view);
    }),
  );
  router.get(
    "/impact/exceptions",
    requirePlatformAdmin(),
    handle(async (req, res) => {
      const scope = requireRoleScope(res);
      const filter = parseReportFilter(req.query, deps.policy);
      const view = await unreconciledExceptions(
        deps,
        scope,
        filter,
        parsePage(req),
      );
      await auditCrossOrgRead(res, "/api/v1/impact/exceptions");
      res.json(view);
    }),
  );
  return router;
}
