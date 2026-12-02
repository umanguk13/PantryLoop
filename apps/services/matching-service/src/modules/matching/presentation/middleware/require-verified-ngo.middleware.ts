import {
  AppError,
  forbidden,
  identityOf,
  unauthorized,
} from "@pantryloop/backend-common";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { NgoProjectionReader } from "../../application/ports/ngo-projection-reader.ts";
import { ngoNotVerified, upstreamUnavailable } from "../errors.ts";

/**
 * Verified-NGO gate for marketplace and recommendation reads (FR-018, SEC-002).
 * The active organization arrives in a header the client controls, so it is
 * only a claim. It is accepted only when the port confirms that the user from
 * the verified token holds an active membership in it, and that the NGO's own
 * projection says VERIFIED.
 */

export const ACTIVE_ORGANIZATION_HEADER = "x-active-organization-id";

export interface VerifiedNgoContext {
  readonly userId: string;
  readonly organizationId: string;
}

const VERIFIED_NGO_CONTEXT_KEY = "matchingVerifiedNgoContext";
const MAX_ORGANIZATION_ID_LENGTH = 128;

/** The context attached by `requireVerifiedNgo`, if any. */
export function verifiedNgoContextOf(
  res: Response,
): VerifiedNgoContext | undefined {
  const value: unknown = res.locals[VERIFIED_NGO_CONTEXT_KEY];
  return value === undefined ? undefined : (value as VerifiedNgoContext);
}

function readActiveOrganizationId(req: Request): string | undefined {
  const raw = req.headers[ACTIVE_ORGANIZATION_HEADER];
  if (typeof raw !== "string") return undefined;
  const value = raw.trim();
  if (value.length === 0 || value.length > MAX_ORGANIZATION_ID_LENGTH) {
    return undefined;
  }
  return value;
}

/**
 * Must run after `userTokenMiddleware`. A missing or oversized header gives
 * 403 `FORBIDDEN`. No active membership, no projection row, or any status other
 * than VERIFIED gives 403 `NGO_NOT_VERIFIED` (FS-003), so a caller learns
 * nothing about organizations they do not belong to. A failing port gives 503
 * `UPSTREAM_UNAVAILABLE` and the request fails closed (FS-012).
 */
export function requireVerifiedNgo(
  reader: NgoProjectionReader,
): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    const identity = identityOf(res);
    if (identity === undefined) {
      next(unauthorized());
      return;
    }
    const organizationId = readActiveOrganizationId(req);
    if (organizationId === undefined) {
      next(forbidden());
      return;
    }
    const userId = identity.userId;
    reader.findActiveMembership(userId, organizationId).then(
      (membership) => {
        if (
          membership === undefined ||
          membership.organizationId !== organizationId ||
          membership.verificationStatus !== "VERIFIED"
        ) {
          next(ngoNotVerified());
          return;
        }
        const context: VerifiedNgoContext = { userId, organizationId };
        res.locals[VERIFIED_NGO_CONTEXT_KEY] = context;
        next();
      },
      (error: unknown) => {
        next(error instanceof AppError ? error : upstreamUnavailable());
      },
    );
  };
}
