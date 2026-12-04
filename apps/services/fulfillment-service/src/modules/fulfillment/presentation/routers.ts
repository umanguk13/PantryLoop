import {
  badRequest,
  notFound,
  forbidden,
  requireServiceIdentity,
  rateLimited,
  type AuthProvider,
  type ServiceIdentityVerifier,
} from "@pantryloop/backend-common";
import express, {
  type RequestHandler,
  type Response,
  type Router,
} from "express";
import multer from "multer";
import { z } from "zod";
import { findPrivateData } from "@pantryloop/contracts";
import type { ServiceConfig } from "../../../config/config.ts";
import {
  FulfillmentService,
  statusSchema,
  type CommandName,
  type CommandBody,
} from "../application/fulfillment-service.ts";
import {
  readFulfillment,
  listFulfillments,
  snapshot,
} from "../application/read-fulfillment.ts";
import { discloseLocation } from "../application/disclose-location.ts";
import { authenticateUser } from "./middleware/auth.ts";
import type { Actor } from "../infrastructure/clients/ports.ts";
import { partyInclude } from "../infrastructure/prisma/repositories.ts";
import { idempotencyKeyRequired, policyNotConfigured } from "./errors.ts";
import { setNoStore } from "./no-store.ts";

const reason = z
  .string()
  .trim()
  .min(1)
  .max(2000)
  .refine(
    (value) => findPrivateData({ reason: value }).length === 0,
    "Private data is not allowed.",
  );
const quantity = z.string().regex(/^\d{1,9}(\.\d{1,3})?$/);
const empty = z.object({}).strict();
export const commandSchemas = {
  collector: z.object({ collectorUserId: z.uuid() }).strict(),
  consents: z
    .object({
      kind: z.enum(["DONOR_PICKUP_CONSENT", "NGO_DROPOFF_CONSENT"]),
      policyVersion: z.string().trim().min(1).max(64),
    })
    .strict(),
  otp: z.object({ purpose: z.enum(["PICKUP", "DROPOFF"]) }).strict(),
  "pickup-confirmation": z
    .object({ code: z.string().max(64).default("") })
    .strict(),
  handover: z.object({ quantity, reason: reason.optional() }).strict(),
  receipt: z.object({ quantity, reason: reason.optional() }).strict(),
  "quantity-correction": z.object({ quantity, reason }).strict(),
  incidents: z
    .object({
      type: z.enum([
        "FOOD_SAFETY_CONCERN",
        "QUANTITY_DISCREPANCY",
        "FAILED_PICKUP",
        "FAILED_DELIVERY",
        "OPERATOR_UNAVAILABLE",
        "UPSTREAM_CANCELLED_AFTER_CUSTODY",
        "OTHER",
      ]),
      reason,
    })
    .strict(),
  resolve: z
    .object({ outcome: z.enum(["RESUME", "TERMINATE"]), reason })
    .strict(),
  failure: z.object({ stage: z.enum(["PICKUP", "DELIVERY"]), reason }).strict(),
  claim: z.object({ partnerOrgId: z.uuid().optional() }).strict(),
  assign: z
    .object({ operatorUserId: z.uuid(), partnerOrgId: z.uuid().optional() })
    .strict(),
  reassign: z
    .object({
      operatorUserId: z.uuid(),
      partnerOrgId: z.uuid().optional(),
      reason,
    })
    .strict(),
  accept: empty,
  decline: z.object({ reason }).strict(),
  reopen: z.object({ reason }).strict(),
  pickup: z.object({ quantity, reason: reason.optional() }).strict(),
  deliver: z
    .object({
      quantity,
      code: z.string().max(64).default(""),
      reason: reason.optional(),
    })
    .strict(),
} satisfies Record<CommandName, z.ZodType>;
const querySchema = z
  .object({
    cursor: z.string().max(2048).optional(),
    limit: z.coerce.number().int().positive().optional(),
    status: statusSchema.optional(),
  })
  .strict();
const actorSchema = z.object({ userId: z.uuid(), platformAdmin: z.boolean() });
const getActor = (res: Response): Actor =>
  actorSchema.parse(res.locals["fulfillmentActor"]);
function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success)
    throw badRequest("The request is not valid.", {
      issues: parsed.error.issues.map((i) => ({
        field: i.path.join("."),
        code: i.code,
      })),
    });
  return parsed.data;
}
function keyOf(header: string | undefined) {
  if (!header || !/^[A-Za-z0-9._:-]{1,128}$/.test(header))
    throw idempotencyKeyRequired();
  return header;
}
const cid = (res: Response) => String(res.getHeader("x-correlation-id"));

export function sensitiveLimiter(
  config: ServiceConfig,
  now: () => number = Date.now,
): RequestHandler {
  const counters = new Map<string, { expiresAt: number; count: number }>();
  return (_req, res, next) => {
    const max = config.RATE_LIMIT_SENSITIVE_MAX;
    const seconds = config.RATE_LIMIT_SENSITIVE_WINDOW_SECONDS;
    if (max === undefined || seconds === undefined) {
      next(policyNotConfigured());
      return;
    }
    const at = now();
    for (const [key, count] of counters)
      if (count.expiresAt <= at) counters.delete(key);
    const user = getActor(res).userId;
    const counter = counters.get(user) ?? {
      expiresAt: at + seconds * 1000,
      count: 0,
    };
    counter.count += 1;
    counters.set(user, counter);
    if (counter.count > max) {
      res.setHeader(
        "Retry-After",
        Math.max(1, Math.ceil((counter.expiresAt - at) / 1000)),
      );
      next(rateLimited());
    } else next();
  };
}

export function createFulfillmentRouters(deps: {
  service: FulfillmentService;
  auth: AuthProvider;
  verifier: ServiceIdentityVerifier;
  config: ServiceConfig;
}): Router[] {
  const { service } = deps;
  const router = express.Router();
  const internal = express.Router();
  const authenticate = authenticateUser(deps.auth, service.options.clients);
  const sensitive = sensitiveLimiter(deps.config);
  const noStore: RequestHandler = (_req, res, next) => {
    setNoStore(res);
    next();
  };
  router.use("/api/v1", noStore, authenticate, express.json({ limit: "64kb" }));
  for (const tasks of [false, true]) {
    const base = tasks ? "/api/v1/delivery-tasks" : "/api/v1/fulfillments";
    router.get(base, async (req, res) =>
      res.json(
        await listFulfillments(
          service,
          getActor(res),
          parse(querySchema, req.query),
          tasks,
        ),
      ),
    );
    router.get(`${base}/:id`, async (req, res) =>
      res.json(
        await readFulfillment(
          service,
          getActor(res),
          parse(z.uuid(), req.params["id"]),
          "detail",
          tasks,
        ),
      ),
    );
    const commands: readonly CommandName[] = tasks
      ? [
          "claim",
          "assign",
          "reassign",
          "accept",
          "decline",
          "pickup",
          "deliver",
          "reopen",
        ]
      : [
          "collector",
          "consents",
          "otp",
          "pickup-confirmation",
          "handover",
          "receipt",
          "quantity-correction",
          "incidents",
          "failure",
        ];
    for (const name of commands) {
      router.post(
        `${base}/:id/${name}`,
        ...(["otp", "pickup-confirmation", "deliver"].includes(name)
          ? [sensitive]
          : []),
        async (req, res) => {
          const body = parse<CommandBody>(commandSchemas[name], req.body ?? {});
          res.json(
            await service.command(
              getActor(res),
              parse(z.uuid(), req.params["id"]),
              name,
              body,
              keyOf(req.header("Idempotency-Key")),
              cid(res),
              tasks,
            ),
          );
        },
      );
    }
  }
  for (const area of ["history", "tracking", "incidents", "evidence"]) {
    router.get(`/api/v1/fulfillments/:id/${area}`, async (req, res) =>
      res.json(
        await readFulfillment(
          service,
          getActor(res),
          parse(z.uuid(), req.params["id"]),
          area,
          false,
          parse(querySchema.omit({ status: true }), req.query),
        ),
      ),
    );
  }
  router.post(
    "/api/v1/fulfillments/:id/incidents/:incidentId/resolve",
    async (req, res) => {
      const body = parse(commandSchemas.resolve, req.body);
      res.json(
        await service.command(
          getActor(res),
          parse(z.uuid(), req.params["id"]),
          "resolve",
          { ...body, incidentId: parse(z.uuid(), req.params["incidentId"]) },
          keyOf(req.header("Idempotency-Key")),
          cid(res),
        ),
      );
    },
  );
  const upload: RequestHandler = (req, res, next) => {
    const policy = service.options.policy.evidence;
    if (!policy) {
      next(policyNotConfigured());
      return;
    }
    multer({
      storage: multer.memoryStorage(),
      limits: {
        fileSize: policy.maxSizeBytes,
        files: 1,
        fields: 1,
        fieldSize: 64,
      },
    }).single("file")(req, res, (error: unknown) =>
      error ? next(badRequest("The evidence upload is invalid.")) : next(),
    );
  };
  router.post(
    "/api/v1/fulfillments/:id/evidence",
    sensitive,
    upload,
    async (req, res) => {
      if (!req.file) throw badRequest("An evidence file is required.");
      const step = parse(
        z.enum(["HANDOVER", "PARTNER_PICKUP", "DROPOFF", "RECEIPT"]),
        req.body["step"],
      );
      res.json(
        await service.uploadEvidence(
          getActor(res),
          parse(z.uuid(), req.params["id"]),
          keyOf(req.header("Idempotency-Key")),
          { bytes: req.file.buffer, contentType: req.file.mimetype, step },
          cid(res),
        ),
      );
    },
  );
  router.get(
    "/api/v1/reservations/:id/pickup-details",
    sensitive,
    async (req, res) =>
      res.json(
        await discloseLocation(
          service,
          getActor(res),
          parse(z.uuid(), req.params["id"]),
          false,
          cid(res),
        ),
      ),
  );
  router.get(
    "/api/v1/delivery-tasks/:id/route-details",
    sensitive,
    async (req, res) =>
      res.json(
        await discloseLocation(
          service,
          getActor(res),
          parse(z.uuid(), req.params["id"]),
          true,
          cid(res),
        ),
      ),
  );

  internal.use(noStore);
  internal.use((req, _res, next) => {
    const encoded = /^Bearer\s+\S+\.([^.]+)\.[^.]+$/i.exec(
      req.header("authorization") ?? "",
    )?.[1];
    if (encoded) {
      try {
        const claims = z
          .record(z.string(), z.unknown())
          .safeParse(
            JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")),
          );
        if (
          claims.success &&
          !("caller" in claims.data) &&
          (claims.data["role"] === "authenticated" ||
            claims.data["aud"] === "authenticated")
        ) {
          next(forbidden("A service identity is required."));
          return;
        }
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        // The verifier below rejects malformed tokens uniformly.
      }
    }
    next();
  });
  const guard = requireServiceIdentity(deps.verifier, {
    audience: "fulfillment-service",
    scopes: ["fulfillment:read-snapshot"],
  });
  internal.get(
    "/internal/v1/fulfillments/by-reservation/:reservationId",
    guard,
    async (req, res) => {
      const row = await service.options.prisma.fulfillment.findUnique({
        where: { reservationId: parse(z.uuid(), req.params["reservationId"]) },
        include: partyInclude,
      });
      if (!row) throw notFound();
      res.json(snapshot(row));
    },
  );
  internal.get("/internal/v1/fulfillments/snapshots", guard, async (req, res) =>
    res.json(
      await listFulfillments(service, null, parse(querySchema, req.query)),
    ),
  );
  return [router, internal];
}
