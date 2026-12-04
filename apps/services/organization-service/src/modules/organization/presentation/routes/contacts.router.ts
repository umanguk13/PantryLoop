/**
 * Private contacts (FR-015, FR-016, PRV-001, SEC-012):
 * `GET|POST /api/v1/organizations/{id}/contacts` and `PATCH|DELETE .../contacts/{contactId}`.
 * Tenant-scoped route class, Admin_Role only. Every response is `Cache-Control: no-store`. Not
 * mounted into `app.ts` here (task 14.1).
 */
import {
  AppError,
  badRequest,
  correlationIdOf,
  notFound,
} from "@pantryloop/backend-common";
import express from "express";
import type {
  ErrorRequestHandler,
  NextFunction,
  Request,
  RequestHandler,
  Response,
  Router,
} from "express";
import { z } from "zod";
import type { ManageContacts } from "../../application/manage-contacts.ts";
import type { ContactRecord } from "../../infrastructure/prisma/contact.repository.ts";
import { UnitOfWorkUnavailableError } from "../../infrastructure/prisma/unit-of-work.ts";
import type { DenialAuditRecorder } from "../middleware/denial-audit.ts";
import {
  requireAdminRole,
  requireWritableOrganization,
} from "../middleware/require-admin-role.middleware.ts";
import {
  ROUTE_CLASS_LOCALS_KEY,
  authenticateCaller,
  type CallerAuthDeps,
} from "../middleware/self-service-route.ts";
import {
  resolveTenantScope,
  tenantContextOf,
  type TenantMembershipLookup,
} from "../middleware/tenant-scope.middleware.ts";
import { setNoStore } from "../no-store.ts";

export interface ContactsRouterDeps {
  readonly auth: CallerAuthDeps;
  readonly memberships: TenantMembershipLookup;
  readonly denialAudit: DenialAuditRecorder;
  readonly manageContacts: ManageContacts;
  /** Max JSON body size. Default 8kb. */
  readonly bodyLimit?: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const name = z.string().trim().min(1).max(200);
const phone = z.string().trim().min(3).max(50);
const email = z.string().trim().max(254).pipe(z.email());

const createSchema = z.strictObject({
  name,
  phone: phone.nullish(),
  email: email.nullish(),
});
const updateSchema = z
  .strictObject({
    name: name.optional(),
    phone: phone.nullable().optional(),
    email: email.nullable().optional(),
  })
  .refine(
    (v) =>
      v.name !== undefined || v.phone !== undefined || v.email !== undefined,
    { message: "at least one field" },
  );

/** Value-free issues only: the submitted value is never echoed. */
function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw badRequest("The request body is not valid.", {
      issues: result.error.issues.map((issue) => ({
        field: issue.path.map(String).join("."),
        code: issue.code,
      })),
    });
  }
  return result.data;
}

/** Only this shape ever carries contact fields, and only on Admin_Role responses. */
function toResponse(c: ContactRecord) {
  return {
    id: c.id,
    name: c.name,
    phone: c.phone,
    email: c.email,
    createdAt: c.createdAt.toISOString(),
  };
}

const noStoreFirst: RequestHandler = (_req, res, next) => {
  setNoStore(res);
  next();
};

const markTenantRoute: RequestHandler = (_req, res, next) => {
  res.locals[ROUTE_CLASS_LOCALS_KEY] = "tenant-scoped";
  next();
};

export function createContactsRouter(deps: ContactsRouterDeps): Router {
  const router = express.Router();
  const base = "/api/v1/organizations/:id/contacts";

  const read = [
    noStoreFirst,
    ...authenticateCaller(deps.auth),
    markTenantRoute,
    resolveTenantScope({
      paramName: "id",
      memberships: deps.memberships,
      audit: deps.denialAudit,
    }),
    requireAdminRole(deps.denialAudit),
  ];
  const write = [
    ...read,
    requireWritableOrganization(),
    express.json({ limit: deps.bodyLimit ?? "8kb" }),
  ];

  const ctxOf = (res: Response) => {
    const context = tenantContextOf(res);
    if (context === undefined) throw notFound();
    return { scope: context.scope, correlationId: correlationIdOf(res) };
  };
  const contactIdOf = (req: Request): string => {
    const raw = req.params["contactId"];
    if (typeof raw !== "string" || !UUID.test(raw)) throw notFound();
    return raw.toLowerCase();
  };
  const unavailable = (error: unknown): never => {
    if (error instanceof UnitOfWorkUnavailableError) {
      throw new AppError(
        503,
        "UPSTREAM_UNAVAILABLE",
        "The service is temporarily unavailable. Retry the request.",
      );
    }
    throw error;
  };

  router.get(base, ...read, async (_req: Request, res: Response) => {
    const contacts = await deps.manageContacts
      .list(ctxOf(res))
      .catch(unavailable);
    res.status(200).json({ items: contacts.map(toResponse) });
  });

  router.post(base, ...write, async (req: Request, res: Response) => {
    const body = parse(createSchema, req.body);
    const result = await deps.manageContacts
      .create(ctxOf(res), body)
      .catch(unavailable);
    res.status(201).json({
      ...toResponse(result.contact),
      organizationVersion: result.aggregateVersion,
    });
  });

  router.patch(
    `${base}/:contactId`,
    ...write,
    async (req: Request, res: Response) => {
      const contactId = contactIdOf(req);
      const body = parse(updateSchema, req.body);
      const result = await deps.manageContacts
        .update(ctxOf(res), contactId, body)
        .catch(unavailable);
      if (result.kind === "not_found") throw notFound();
      res.status(200).json({
        ...toResponse(result.contact),
        organizationVersion: result.aggregateVersion,
      });
    },
  );

  router.delete(
    `${base}/:contactId`,
    ...write,
    async (req: Request, res: Response) => {
      const contactId = contactIdOf(req);
      const result = await deps.manageContacts
        .remove(ctxOf(res), contactId)
        .catch(unavailable);
      if (result.kind === "not_found") throw notFound();
      res.status(200).json({ organizationVersion: result.aggregateVersion });
    },
  );

  const bodyParseErrors: ErrorRequestHandler = (
    error: unknown,
    _req: Request,
    _res: Response,
    next: NextFunction,
  ) => {
    const type = (error as { type?: unknown } | null)?.type;
    if (type === "entity.parse.failed" || type === "entity.too.large") {
      next(badRequest("The request body is not valid."));
      return;
    }
    next(error);
  };
  router.use(bodyParseErrors);

  return router;
}
