import express from "express";
import type {
  NextFunction,
  Request,
  RequestHandler,
  Response,
  Router,
} from "express";
import {
  AppError,
  forbidden,
  getCorrelationId,
  notFound,
} from "@pantryloop/backend-common";
import {
  createDonation,
  requireIdempotencyKey,
} from "../../application/create-donation.ts";
import { cancelDonation } from "../../application/cancel-donation.ts";
import { editDonation } from "../../application/edit-donation.ts";
import { getPrivateLocation } from "../../application/get-private-location.ts";
import { getReferenceData } from "../../application/get-reference-data.ts";
import { pauseDonation } from "../../application/pause-donation.ts";
import { publishDonation } from "../../application/publish-donation.ts";
import { resumeDonation } from "../../application/resume-donation.ts";
import { setPickupLocation } from "../../application/set-pickup-location.ts";
import type { DonationUnitOfWork } from "../../infrastructure/prisma/repositories.ts";
import type { DonationPolicyConfig } from "../../infrastructure/policy/policy-config.ts";
import { donorContextOf } from "../middleware/tenant-scope.middleware.ts";
import { requireDonorRole } from "../middleware/require-donor-role.middleware.ts";
import { setNoStore } from "../no-store.ts";
import { registerImageRoutes } from "./donation-images.routes.ts";
import { registerAuditRoutes } from "./donation-audit.routes.ts";
import { registerModerationRoutes } from "./donation-moderation.routes.ts";
import { registerReadRoutes } from "./donation-reads.routes.ts";
import type { ImageReEncoderPort } from "../../infrastructure/storage/image-re-encoder.ts";
import type { ImageStoragePort } from "../../infrastructure/storage/image-storage.ts";
import {
  parseCancelDonationBody,
  parseCreateDonationBody,
  parseEditDonationBody,
  parsePublishDonationBody,
  parseSetPickupLocationBody,
  parseVersionOnlyBody,
} from "../schemas/donation.schema.ts";

export interface DonationsRouterDeps {
  readonly uow: DonationUnitOfWork;
  readonly policy: DonationPolicyConfig;
  /**
   * Middleware that runs first on every route, in order: user token, account status, tenant scope. The
   * composition root (task 16.1) supplies them, so the router never builds a tenant scope itself.
   */
  readonly authChain: readonly RequestHandler[];
  /** Optional chain for routes open to any authenticated user (user token, account status; no tenant scope). Defaults to `authChain`. */
  readonly userAuthChain?: readonly RequestHandler[];
  /**
   * Optional tenant-scope step alone. With `userAuthChain`, the read routes open to a Platform_Admin (who holds
   * no Membership) run `userAuthChain`, then this chain for every caller who is not a Platform_Admin.
   */
  readonly tenantScopeChain?: readonly RequestHandler[];
  /** Private image bucket. The image routes (FR-050 to FR-058) are registered only when this is supplied. */
  readonly storage?: ImageStoragePort;
  /** Defaults to the sharp implementation. */
  readonly reEncoder?: ImageReEncoderPort;
  /** Receives the opaque key of an object that could not be removed, for reconciliation. */
  readonly onImageCleanupFailure?: (key: string) => void;
  readonly now?: () => Date;
}

const MAX_BODY_BYTES = "64kb";

/** Router for `/api/v1/donations`. Not mounted by `app.ts` yet (task 16.1). */
export function createDonationsRouter(deps: DonationsRouterDeps): Router {
  const router = express.Router();

  // FR-105: registered before every `/:id` route so that "reference-data" is never read as an id.
  // Any authenticated user may read it, so it uses `userAuthChain` (no tenant scope) when supplied.
  router.get(
    "/reference-data",
    ...(deps.userAuthChain ?? deps.authChain),
    (_req: Request, res: Response): void => {
      setNoStore(res).status(200).json(getReferenceData(deps.policy));
    },
  );

  // FR-100 to FR-104: list, read, public view, history. Defined in donation-reads.routes.ts.
  registerReadRoutes(router, deps);

  // FR-122: audit events of one donation, DONOR_ADMIN of the owner or Platform_Admin. Defined in donation-audit.routes.ts.
  registerAuditRoutes(router, deps);

  // FR-050 to FR-058: image upload, list, delete and access. Defined in donation-images.routes.ts.
  registerImageRoutes(router, deps);

  // FR-086, FR-087: Platform_Admin moderation holds. Defined in donation-moderation.routes.ts.
  registerModerationRoutes(router, deps);

  router.post(
    "/",
    ...deps.authChain,
    requireDonorRole(),
    // API-003: the key is checked before the body is read, so a missing key is always IDEMPOTENCY_KEY_REQUIRED.
    (req: Request, _res: Response, next: NextFunction): void => {
      try {
        requireIdempotencyKey(req.get("idempotency-key"));
        next();
      } catch (error) {
        next(error);
      }
    },
    express.json({ limit: MAX_BODY_BYTES }),
    (req: Request, res: Response, next: NextFunction): void => {
      const context = donorContextOf(res);
      if (context === undefined) {
        next(forbidden());
        return;
      }
      const correlationId = getCorrelationId();
      createDonation(
        {
          uow: deps.uow,
          policy: deps.policy,
          ...(deps.now !== undefined && { now: deps.now }),
        },
        {
          actor: {
            scope: context.scope,
            role: context.role,
            organizationStatus: context.organizationStatus,
          },
          idempotencyKey: req.get("idempotency-key"),
          input: parseCreateDonationBody(req.body),
          ...(correlationId !== undefined && { correlationId }),
        },
      ).then(
        (result) => {
          setNoStore(res).status(result.status).json(result.body);
        },
        (error: unknown) => {
          next(error);
        },
      );
    },
  );

  // FR-010 to FR-017: edit content fields. Registered after the fixed paths above.
  router.patch(
    "/:id",
    ...deps.authChain,
    requireDonorRole(),
    express.json({ limit: MAX_BODY_BYTES }),
    (req: Request, res: Response, next: NextFunction): void => {
      const context = donorContextOf(res);
      if (context === undefined) {
        next(forbidden());
        return;
      }
      const donationId = req.params["id"];
      // A malformed id cannot name a donation, so it answers like an unknown one.
      if (typeof donationId !== "string" || !UUID_PATTERN.test(donationId)) {
        next(notFound());
        return;
      }
      const correlationId = getCorrelationId();
      editDonation(
        {
          uow: deps.uow,
          policy: deps.policy,
          ...(deps.now !== undefined && { now: deps.now }),
        },
        {
          actor: {
            scope: context.scope,
            role: context.role,
            organizationStatus: context.organizationStatus,
          },
          donationId,
          input: parseEditDonationBody(req.body),
          ...(correlationId !== undefined && { correlationId }),
        },
      ).then(
        (result) => {
          setNoStore(res).status(result.status).json(result.body);
        },
        (error: unknown) => {
          next(error);
        },
      );
    },
  );

  // FR-060 to FR-066: lifecycle actions. Each parses its body, then runs one use case.
  const lifecycle = (
    action: "publish" | "pause" | "resume" | "cancel",
  ): void => {
    router.post(
      `/:id/${action}`,
      ...deps.authChain,
      requireDonorRole(),
      express.json({ limit: MAX_BODY_BYTES }),
      (req: Request, res: Response, next: NextFunction): void => {
        const context = donorContextOf(res);
        if (context === undefined) {
          next(forbidden());
          return;
        }
        const donationId = req.params["id"];
        if (typeof donationId !== "string" || !UUID_PATTERN.test(donationId)) {
          next(notFound());
          return;
        }
        const correlationId = getCorrelationId();
        const base = {
          actor: {
            scope: context.scope,
            role: context.role,
            organizationStatus: context.organizationStatus,
          },
          donationId,
          ...(correlationId !== undefined && { correlationId }),
        };
        const clock = deps.now !== undefined ? { now: deps.now } : {};
        let run: Promise<{ status: number; body: unknown }>;
        try {
          switch (action) {
            case "publish":
              run = publishDonation(
                { uow: deps.uow, policy: deps.policy, ...clock },
                { ...base, input: parsePublishDonationBody(req.body) },
              );
              break;
            case "pause":
              run = pauseDonation(
                { uow: deps.uow, ...clock },
                { ...base, input: parseVersionOnlyBody(req.body) },
              );
              break;
            case "resume":
              run = resumeDonation(
                { uow: deps.uow, policy: deps.policy, ...clock },
                { ...base, input: parseVersionOnlyBody(req.body) },
              );
              break;
            case "cancel":
              run = cancelDonation(
                { uow: deps.uow, ...clock },
                { ...base, input: parseCancelDonationBody(req.body) },
              );
              break;
          }
        } catch (error) {
          next(error);
          return;
        }
        run.then(
          (result) => {
            setNoStore(res).status(result.status).json(result.body);
          },
          (error: unknown) => {
            next(error);
          },
        );
      },
    );
  };
  lifecycle("publish");
  lifecycle("pause");
  lifecycle("resume");
  lifecycle("cancel");
  // FR-040 to FR-048: write the pickup location. The response carries the public location only.
  router.put(
    "/:id/pickup-location",
    ...deps.authChain,
    requireDonorRole(),
    express.json({ limit: MAX_BODY_BYTES }),
    (req: Request, res: Response, next: NextFunction): void => {
      const context = donorContextOf(res);
      if (context === undefined) {
        next(forbidden());
        return;
      }
      const donationId = req.params["id"];
      if (typeof donationId !== "string" || !UUID_PATTERN.test(donationId)) {
        next(notFound());
        return;
      }
      const correlationId = getCorrelationId();
      let input;
      try {
        input = parseSetPickupLocationBody(req.body);
      } catch (error) {
        next(error);
        return;
      }
      setPickupLocation(
        {
          uow: deps.uow,
          policy: deps.policy,
          ...(deps.now !== undefined && { now: deps.now }),
        },
        {
          actor: {
            scope: context.scope,
            role: context.role,
            organizationStatus: context.organizationStatus,
          },
          donationId,
          input,
          ...(correlationId !== undefined && { correlationId }),
        },
      ).then(
        (result) => {
          setNoStore(res).status(result.status).json(result.body);
        },
        (error: unknown) => {
          next(error);
        },
      );
    },
  );

  // FR-044, FR-045: private read for the owning Donor_Role only. Every other caller gets NOT_FOUND, so
  // a FORBIDDEN from the auth chain (no donor membership context) is mapped to NOT_FOUND on this route.
  router.get(
    "/:id/pickup-location",
    ...deps.authChain,
    (req: Request, res: Response, next: NextFunction): void => {
      const context = donorContextOf(res);
      const donationId = req.params["id"];
      if (
        context === undefined ||
        typeof donationId !== "string" ||
        !UUID_PATTERN.test(donationId)
      ) {
        next(notFound());
        return;
      }
      const correlationId = getCorrelationId();
      getPrivateLocation(
        { uow: deps.uow },
        {
          scope: context.scope,
          role: context.role,
          donationId,
          ...(correlationId !== undefined && { correlationId }),
        },
      ).then(
        (body) => {
          setNoStore(res).status(200).json(body);
        },
        (error: unknown) => {
          next(error);
        },
      );
    },
    (
      error: unknown,
      _req: Request,
      _res: Response,
      next: NextFunction,
    ): void => {
      next(
        error instanceof AppError && error.code === "FORBIDDEN"
          ? notFound()
          : error,
      );
    },
  );
  return router;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
