// Preferences API (task 9.6): GET/PUT /api/v1/preferences/me and
// GET/PUT /api/v1/preferences/organizations/{organizationId}. The organization-level
// routes additionally require Admin_Role membership of that organization (FR-045,
// SEC-002); UI hiding is never authoritative.
import { unauthorized } from "@pantryloop/backend-common";
import express, { Router } from "express";
import type { Request, RequestHandler, Response } from "express";
import { z } from "zod";
import {
  getOrganizationPreferences,
  getUserPreferences,
  putOrganizationPreference,
  putUserPreference,
} from "../../application/manage-preferences.ts";
import type { NotificationPolicyConfig } from "../../infrastructure/policy/policy-config.ts";
import type { RecipientScope } from "../../infrastructure/prisma/notification.repository.ts";
import type { UnitOfWork } from "../../infrastructure/prisma/unit-of-work.ts";
import {
  recipientContextOf,
  requireOrganizationAdmin,
} from "../middleware/recipient-scope.middleware.ts";

const writeSchema = z
  .object({
    category: z.enum(["RESERVATIONS", "VERIFICATION", "FULFILLMENT", "SYSTEM"]),
    channel: z.enum(["IN_APP", "EMAIL", "WHATSAPP", "PUSH", "SMS"]),
    enabled: z.boolean(),
  })
  .strict();

function scopeOf(res: Response): RecipientScope {
  const context = recipientContextOf(res);
  if (!context) throw unauthorized();
  return context.scope;
}

const handle =
  (work: (req: Request, res: Response) => Promise<void>): RequestHandler =>
  (req, res, next) => {
    work(req, res).catch(next);
  };

export function createPreferencesRouter(deps: {
  readonly uow: UnitOfWork;
  readonly policy: NotificationPolicyConfig;
}): Router {
  const router = Router();
  router.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });
  router.get(
    "/preferences/me",
    handle(async (_req, res) => {
      res.json({ items: await getUserPreferences(deps, scopeOf(res)) });
    }),
  );
  router.put(
    "/preferences/me",
    express.json({ limit: "16kb" }),
    handle(async (req, res) => {
      const input = writeSchema.parse(req.body ?? {});
      res.json(await putUserPreference(deps, scopeOf(res), input));
    }),
  );
  router.get(
    "/preferences/organizations/:organizationId",
    requireOrganizationAdmin(),
    handle(async (_req, res) => {
      res.json({ items: await getOrganizationPreferences(deps, scopeOf(res)) });
    }),
  );
  router.put(
    "/preferences/organizations/:organizationId",
    requireOrganizationAdmin(),
    express.json({ limit: "16kb" }),
    handle(async (req, res) => {
      const input = writeSchema.parse(req.body ?? {});
      res.json(await putOrganizationPreference(deps, scopeOf(res), input));
    }),
  );
  return router;
}
