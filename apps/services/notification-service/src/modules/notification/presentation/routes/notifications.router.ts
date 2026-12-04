import {
  AppError,
  badRequest,
  notFound,
  rateLimited,
  unauthorized,
} from "@pantryloop/backend-common";
import { findPrivateData } from "@pantryloop/contracts";
import express, { Router } from "express";
import type { Request, RequestHandler, Response } from "express";
import { z } from "zod";
import type { ServiceConfig } from "../../../../config/config.ts";
import type { RecipientScope } from "../../infrastructure/prisma/notification.repository.ts";
import type { UnitOfWork } from "../../infrastructure/prisma/unit-of-work.ts";
import { recipientContextOf } from "../middleware/recipient-scope.middleware.ts";
import { policyNotConfigured } from "../errors.ts";

const categorySchema = z.enum([
  "RESERVATIONS",
  "VERIFICATION",
  "FULFILLMENT",
  "SYSTEM",
]);
const stateSchema = z.enum(["UNREAD", "READ"]);
const cursorSchema = z
  .object({ createdAt: z.iso.datetime(), id: z.uuid() })
  .strict();
const listSchema = z
  .object({
    limit: z.coerce.number().int().positive().optional(),
    cursor: z.string().min(1).max(1024).optional(),
    category: categorySchema.optional(),
    readState: stateSchema.optional(),
  })
  .strict();
const readAllSchema = z
  .object({ category: categorySchema.optional() })
  .strict();
const idSchema = z.uuid();

function scopeOf(res: Response): RecipientScope {
  const context = recipientContextOf(res);
  if (!context) throw unauthorized();
  return context.scope;
}

function decodeCursor(cursor: string) {
  try {
    const bytes = Buffer.from(cursor, "base64url");
    if (bytes.toString("base64url") !== cursor)
      throw new Error("Invalid cursor");
    const value = cursorSchema.parse(
      JSON.parse(bytes.toString("utf8")) as unknown,
    );
    return { id: value.id, createdAt: new Date(value.createdAt) };
  } catch {
    throw badRequest("The pagination cursor is invalid.");
  }
}

function encodeCursor(row: { id: string; createdAt: Date }): string {
  return Buffer.from(
    JSON.stringify({ id: row.id, createdAt: row.createdAt.toISOString() }),
  ).toString("base64url");
}

type NotificationRow = {
  id: string;
  notificationType: string;
  category: string;
  title: string;
  body: string;
  deepLink: string;
  readState: string;
  readAt: Date | null;
  createdAt: Date;
};

const staticDeepLinks = new Set([
  "/organizations",
  "/organizations/profile",
  "/organizations/members",
  "/organizations/verification",
  "/organizations/review",
  "/donations",
  "/marketplace",
  "/reservations",
  "/fulfillment",
  "/delivery-operations",
]);

function isSafeDeepLink(value: string): boolean {
  if (staticDeepLinks.has(value)) return true;
  const parts = value.split("/");
  return (
    parts.length === 3 &&
    parts[0] === "" &&
    ["donations", "marketplace", "reservations", "fulfillment"].includes(
      parts[1] ?? "",
    ) &&
    idSchema.safeParse(parts[2]).success
  );
}

function present(row: NotificationRow) {
  const category = categorySchema.safeParse(row.category);
  const readState = stateSchema.safeParse(row.readState);
  if (
    !category.success ||
    !readState.success ||
    !isSafeDeepLink(row.deepLink) ||
    findPrivateData({
      title: row.title,
      body: row.body,
      deepLink: row.deepLink,
    }).length > 0
  ) {
    throw new AppError(
      500,
      "INVALID_NOTIFICATION_CONTENT",
      "A notification cannot be displayed safely.",
    );
  }
  return {
    id: row.id,
    notificationType: row.notificationType,
    category: category.data,
    title: row.title,
    body: row.body,
    deepLink: row.deepLink,
    readState: readState.data,
    readAt: row.readAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

const handle =
  (work: (req: Request, res: Response) => Promise<void>): RequestHandler =>
  (req, res, next) => {
    work(req, res).catch(next);
  };

function sensitiveLimiter(config: ServiceConfig): RequestHandler {
  const counters = new Map<string, { expiresAt: number; count: number }>();
  return (_req, res, next) => {
    const max = config.RATE_LIMIT_SENSITIVE_MAX;
    const seconds = config.RATE_LIMIT_SENSITIVE_WINDOW_SECONDS;
    if (max === undefined || seconds === undefined) {
      next(policyNotConfigured());
      return;
    }
    const now = Date.now();
    for (const [key, count] of counters)
      if (count.expiresAt <= now) counters.delete(key);
    const key = scopeOf(res).userId;
    const counter = counters.get(key) ?? {
      expiresAt: now + seconds * 1000,
      count: 0,
    };
    counter.count++;
    counters.set(key, counter);
    if (counter.count > max) {
      res.setHeader(
        "Retry-After",
        Math.max(1, Math.ceil((counter.expiresAt - now) / 1000)),
      );
      next(rateLimited());
      return;
    }
    next();
  };
}

export function createNotificationRouter(deps: {
  uow: UnitOfWork;
  config: ServiceConfig;
}): Router {
  const router = Router();
  router.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });
  const list = handle(async (req, res) => {
    const query = listSchema.parse(req.query);
    const limit = query.limit ?? deps.config.NOTIFICATION_LIST_DEFAULT_LIMIT;
    if (limit > deps.config.NOTIFICATION_LIST_MAX_LIMIT)
      throw badRequest("The requested limit is too large.");
    const scope = scopeOf(res);
    const rows = await deps.uow.run(({ notifications }) =>
      notifications.list(scope, {
        limit: limit + 1,
        ...(query.category !== undefined && { category: query.category }),
        ...(query.readState !== undefined && { readState: query.readState }),
        ...(query.cursor !== undefined && {
          cursor: decodeCursor(query.cursor),
        }),
      }),
    );
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    res.json({
      items: page.map(present),
      nextCursor: rows.length > limit && last ? encodeCursor(last) : null,
    });
  });
  router.get("/activity", list);
  router.get("/notifications", list);
  router.get(
    "/notifications/unread-count",
    handle(async (_req, res) => {
      const scope = scopeOf(res);
      const rows = await deps.uow.run(({ notifications }) =>
        notifications.unreadCounts(scope),
      );
      const byCategory = {
        RESERVATIONS: 0,
        VERIFICATION: 0,
        FULFILLMENT: 0,
        SYSTEM: 0,
      };
      for (const row of rows) {
        const category = categorySchema.safeParse(row.category);
        if (!category.success) {
          throw new AppError(
            500,
            "INVALID_NOTIFICATION_CONTENT",
            "A notification cannot be displayed safely.",
          );
        }
        byCategory[category.data] = row._count._all;
      }
      res.json({
        total: rows.reduce((sum, row) => sum + row._count._all, 0),
        byCategory,
      });
    }),
  );
  router.post(
    "/notifications/read-all",
    sensitiveLimiter(deps.config),
    express.json({ limit: "16kb" }),
    handle(async (req, res) => {
      const input = readAllSchema.parse(req.body ?? {});
      const scope = scopeOf(res);
      const result = await deps.uow.run(({ notifications }) =>
        notifications.markAllRead(scope, new Date(), input.category),
      );
      res.json({ updatedCount: result.count });
    }),
  );
  const findOrDeny = async (
    scope: RecipientScope,
    id: string,
    mark: boolean,
  ) => {
    const row = await deps.uow.run(({ notifications }) =>
      mark
        ? notifications.markRead(scope, id, new Date())
        : notifications.find(scope, id),
    );
    if (!row) {
      await deps.uow.run(({ denialAudit }) => denialAudit.record(scope.userId));
      throw notFound();
    }
    return present(row);
  };
  router.get(
    "/notifications/:id",
    handle(async (req, res) => {
      res.json(
        await findOrDeny(scopeOf(res), idSchema.parse(req.params["id"]), false),
      );
    }),
  );
  router.post(
    "/notifications/:id/read",
    handle(async (req, res) => {
      res.json(
        await findOrDeny(scopeOf(res), idSchema.parse(req.params["id"]), true),
      );
    }),
  );
  return router;
}
