import multer from "multer";
import type {
  NextFunction,
  Request,
  RequestHandler,
  Response,
  Router,
} from "express";
import {
  badRequest,
  forbidden,
  getCorrelationId,
  identityOf,
  notFound,
} from "@pantryloop/backend-common";
import {
  accessImage,
  deleteImage,
  listImages,
  requireImagePolicy,
  uploadImage,
} from "../../application/manage-images.ts";
import type { ImageAccessCaller } from "../../application/manage-images.ts";
import { SharpImageReEncoder } from "../../infrastructure/storage/image-re-encoder.ts";
import { accountContextOf } from "../middleware/account-status.middleware.ts";
import { requireDonorRole } from "../middleware/require-donor-role.middleware.ts";
import { donorContextOf } from "../middleware/tenant-scope.middleware.ts";
import { imageRejected, payloadTooLarge } from "../errors.ts";
import { setNoStore } from "../no-store.ts";
import type { DonationsRouterDeps } from "./donations.router.ts";

/**
 * Image routes of `/api/v1/donations` (FR-050 to FR-058). `registerImageRoutes` is called by
 * `createDonationsRouter` and registers nothing when no storage adapter is supplied. Every response is
 * `Cache-Control: no-store`. A Signed_URL appears only in the access response body and is never logged.
 */

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const DONOR_ROLES: readonly string[] = ["DONOR_ADMIN", "DONOR_STAFF"];
const NGO_ROLES: readonly string[] = ["NGO_ADMIN", "NGO_STAFF"];

/** Runs `handlers` in order, then `next`. Stops at the first error. */
function sequence(handlers: readonly RequestHandler[]): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    const step = (index: number, error?: unknown): void => {
      if (error !== undefined) {
        next(error);
        return;
      }
      const handler = handlers[index];
      if (handler === undefined) {
        next();
        return;
      }
      try {
        handler(req, res, (err?: unknown) => {
          step(index + 1, err);
        });
      } catch (thrown) {
        next(thrown);
      }
    };
    step(0);
  };
}

function isPlatformAdmin(res: Response): boolean {
  return (
    accountContextOf(res)?.platformRoles.includes("PLATFORM_ADMIN") === true
  );
}

/** The FR-056 facts about the caller, all from live checks done by the auth chain. */
function accessCallerOf(res: Response): ImageAccessCaller | undefined {
  const identity = identityOf(res);
  if (identity === undefined) return undefined;
  const context = donorContextOf(res);
  const donorOrganizationId =
    context !== undefined && DONOR_ROLES.includes(context.role)
      ? context.scope.organizationId
      : undefined;
  return {
    userId: identity.userId,
    platformAdmin: isPlatformAdmin(res),
    ...(donorOrganizationId !== undefined && { donorOrganizationId }),
    verifiedNgoMember:
      context !== undefined &&
      NGO_ROLES.includes(context.role) &&
      context.organizationStatus === "VERIFIED",
  };
}

export function registerImageRoutes(
  router: Router,
  deps: DonationsRouterDeps,
): void {
  const storage = deps.storage;
  if (storage === undefined) return;
  const reEncoder = deps.reEncoder ?? new SharpImageReEncoder();
  const manage = {
    uow: deps.uow,
    policy: deps.policy,
    storage,
    reEncoder,
    ...(deps.now !== undefined && { now: deps.now }),
    ...(deps.onImageCleanupFailure !== undefined && {
      onCleanupFailure: deps.onImageCleanupFailure,
    }),
  };

  // FR-052: the policy is checked before the body is read, so an unset policy never parses a file.
  const requirePolicy: RequestHandler = (_req, _res, next): void => {
    try {
      requireImagePolicy(deps.policy);
      next();
    } catch (error) {
      next(error);
    }
  };

  // FR-050, FR-051: one `file` part in memory, never more than the configured size.
  const parseFile: RequestHandler = (req, res, next): void => {
    const maxBytes = deps.policy.imageMaxBytes;
    if (maxBytes === undefined) {
      next(imageRejected());
      return;
    }
    const upload = multer({
      storage: multer.memoryStorage(),
      limits: { fileSize: maxBytes, files: 1, fields: 0 },
    }).single("file");
    upload(req, res, (error: unknown) => {
      if (error === undefined || error === null) {
        next();
        return;
      }
      if (error instanceof multer.MulterError) {
        next(
          error.code === "LIMIT_FILE_SIZE"
            ? payloadTooLarge()
            : imageRejected(),
        );
        return;
      }
      next(badRequest("The upload is malformed."));
    });
  };

  // FR-056 audience: donor members, NGO members and Platform_Admins. A Platform_Admin holds no Membership,
  // so the tenant scope is skipped for that caller when the composition root supplies the split chains.
  const audience: readonly RequestHandler[] =
    deps.userAuthChain !== undefined && deps.tenantScopeChain !== undefined
      ? [
          ...deps.userAuthChain,
          ((req: Request, res: Response, next: NextFunction): void => {
            if (isPlatformAdmin(res)) {
              next();
              return;
            }
            sequence(deps.tenantScopeChain ?? [])(req, res, next);
          }) as RequestHandler,
        ]
      : deps.authChain;

  const idsOf = (
    req: Request,
  ): { donationId: string; imageId?: string } | undefined => {
    const donationId = req.params["id"];
    const imageId = req.params["imageId"];
    if (typeof donationId !== "string" || !UUID_PATTERN.test(donationId)) {
      return undefined;
    }
    if (imageId === undefined) return { donationId };
    if (typeof imageId !== "string" || !UUID_PATTERN.test(imageId)) {
      return undefined;
    }
    return { donationId, imageId };
  };

  // Every image response, errors included, is `no-store` (SEC-011). It is set before the auth chain runs.
  router.use(
    "/:id/images",
    (_req: Request, res: Response, next: NextFunction) => {
      setNoStore(res);
      next();
    },
  );

  router.post(
    "/:id/images",
    ...deps.authChain,
    requireDonorRole(),
    requirePolicy,
    parseFile,
    (req: Request, res: Response, next: NextFunction): void => {
      const context = donorContextOf(res);
      if (context === undefined) {
        next(forbidden());
        return;
      }
      const ids = idsOf(req);
      if (ids === undefined) {
        next(notFound());
        return;
      }
      const file = req.file;
      if (file === undefined) {
        next(imageRejected());
        return;
      }
      const correlationId = getCorrelationId();
      uploadImage(manage, {
        actor: {
          scope: context.scope,
          role: context.role,
          organizationStatus: context.organizationStatus,
        },
        donationId: ids.donationId,
        file: { bytes: file.buffer, declaredContentType: file.mimetype },
        ...(correlationId !== undefined && { correlationId }),
      }).then(
        (result) => {
          setNoStore(res).status(result.status).json(result.body);
        },
        (error: unknown) => {
          next(error);
        },
      );
    },
  );

  router.get(
    "/:id/images",
    ...audience,
    (req: Request, res: Response, next: NextFunction): void => {
      const caller = accessCallerOf(res);
      const ids = idsOf(req);
      if (caller === undefined || ids === undefined) {
        next(notFound());
        return;
      }
      const correlationId = getCorrelationId();
      listImages(manage, {
        caller,
        donationId: ids.donationId,
        ...(correlationId !== undefined && { correlationId }),
      }).then(
        (body) => {
          setNoStore(res).status(200).json(body);
        },
        (error: unknown) => {
          next(error);
        },
      );
    },
  );

  router.delete(
    "/:id/images/:imageId",
    ...deps.authChain,
    requireDonorRole(),
    (req: Request, res: Response, next: NextFunction): void => {
      const context = donorContextOf(res);
      if (context === undefined) {
        next(forbidden());
        return;
      }
      const ids = idsOf(req);
      if (ids?.imageId === undefined) {
        next(notFound());
        return;
      }
      const correlationId = getCorrelationId();
      deleteImage(manage, {
        actor: {
          scope: context.scope,
          role: context.role,
          organizationStatus: context.organizationStatus,
        },
        donationId: ids.donationId,
        imageId: ids.imageId,
        ...(correlationId !== undefined && { correlationId }),
      }).then(
        (result) => {
          setNoStore(res).status(result.status).json(result.body);
        },
        (error: unknown) => {
          next(error);
        },
      );
    },
  );

  router.get(
    "/:id/images/:imageId/access",
    ...audience,
    (req: Request, res: Response, next: NextFunction): void => {
      const caller = accessCallerOf(res);
      const ids = idsOf(req);
      if (caller === undefined || ids?.imageId === undefined) {
        next(notFound());
        return;
      }
      const correlationId = getCorrelationId();
      accessImage(manage, {
        caller,
        donationId: ids.donationId,
        imageId: ids.imageId,
        ...(correlationId !== undefined && { correlationId }),
      }).then(
        (body) => {
          setNoStore(res).status(200).json(body);
        },
        (error: unknown) => {
          next(error);
        },
      );
    },
  );
}
