import type { NextFunction, Request, RequestHandler, Response } from "express";
import {
  AppError,
  forbidden,
  identityOf,
  notFound,
  unauthorized,
} from "@pantryloop/backend-common";
import { createTenantScope } from "../../domain/tenant-scope.ts";
import type { TenantScope } from "../../domain/tenant-scope.ts";
import type {
  DonorRole,
  OrganizationContextClient,
  OrganizationStatus,
} from "../../infrastructure/organization-context/organization-context-client.ts";
import { upstreamUnavailable } from "../errors.ts";

/**
 * Tenant resolver (FR-106, FR-112, FR-113, SEC-001, SEC-002, SEC-004).
 * This is the only module that calls `createTenantScope`.
 */

export const ACTIVE_ORGANIZATION_HEADER = "x-active-organization-id";

/** Records a `DENIED` Audit_Event. It must carry no private data (FR-121). */
export interface DeniedAuditRecorder {
  recordDenied(entry: {
    readonly actor: string;
    readonly resourceType: string;
    readonly reasonCode: string;
    readonly correlationId?: string;
  }): Promise<void>;
}

export interface DonorContext {
  readonly scope: TenantScope;
  readonly role: DonorRole;
  /** Live organization status, for the use case's own suspended/rejected checks. */
  readonly organizationStatus: OrganizationStatus;
}

const DONOR_CONTEXT_KEY = "donationDonorContext";
const MAX_ORGANIZATION_ID_LENGTH = 128;

/** The donor context attached by `tenantScopeMiddleware`, if any. */
export function donorContextOf(res: Response): DonorContext | undefined {
  const value: unknown = res.locals[DONOR_CONTEXT_KEY];
  return value === undefined ? undefined : (value as DonorContext);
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

function correlationIdOf(req: Request): string | undefined {
  const raw = req.headers["x-correlation-id"];
  return typeof raw === "string" ? raw : undefined;
}

export interface TenantScopeMiddlewareOptions {
  readonly organizationContext: OrganizationContextClient;
  readonly audit: DeniedAuditRecorder;
}

/**
 * Must run after the user-token and account-status middleware. Checks the
 * caller's membership in the header organization live on every request, with no
 * cache. A missing header gives FORBIDDEN. A caller with no active membership
 * in that organization gets NOT_FOUND and a DENIED audit event, so an
 * organization the caller cannot see is indistinguishable from one that does
 * not exist (SEC-004). Dependency failure gives UPSTREAM_UNAVAILABLE (FR-113).
 */
export function tenantScopeMiddleware(
  options: TenantScopeMiddlewareOptions,
): RequestHandler {
  const { organizationContext, audit } = options;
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

    const run = async (): Promise<void> => {
      let result;
      try {
        result = await organizationContext.checkMembership(
          userId,
          organizationId,
        );
      } catch (error) {
        throw error instanceof AppError ? error : upstreamUnavailable();
      }
      if (!result.active) {
        await audit.recordDenied({
          actor: userId,
          resourceType: "TENANT",
          reasonCode: "NO_ACTIVE_MEMBERSHIP",
          ...(correlationIdOf(req) !== undefined && {
            correlationId: correlationIdOf(req) as string,
          }),
        });
        throw notFound();
      }
      const context: DonorContext = {
        scope: createTenantScope({ organizationId, userId }),
        role: result.role,
        organizationStatus: result.organizationStatus,
      };
      res.locals[DONOR_CONTEXT_KEY] = context;
    };

    run().then(
      () => {
        next();
      },
      (error: unknown) => {
        next(error);
      },
    );
  };
}
