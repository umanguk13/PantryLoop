/**
 * Tenant resolver (FR-067, SEC-002, SEC-004).
 *
 * Builds a `TenantScope` from the caller's own ACTIVE Membership in the organization named by the
 * route parameter. Any client-supplied organization id elsewhere (body, query, header) is never
 * read. When the caller has no ACTIVE membership, the organization does not exist, or the id is
 * malformed, the answer is the same: `NOT_FOUND` plus a `DENIED` audit event, so a caller cannot
 * tell "not a member" from "does not exist". This is the only module that calls
 * `createTenantScope`.
 */
import {
  correlationIdOf,
  identityOf,
  notFound,
  unauthorized,
} from "@pantryloop/backend-common";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { OrganizationStatus } from "../../domain/organization-status.ts";
import type { OrganizationRole } from "../../domain/role-compatibility.ts";
import { createTenantScope } from "../../domain/tenant-scope.ts";
import type { TenantScope } from "../../domain/tenant-scope.ts";
import type { DenialAuditRecorder } from "./denial-audit.ts";

export const TENANT_CONTEXT_LOCALS_KEY = "tenantContext";

export interface TenantContext {
  readonly scope: TenantScope;
  readonly organizationStatus: OrganizationStatus;
}

export interface ActiveMembershipView {
  readonly role: OrganizationRole;
  readonly organizationStatus: OrganizationStatus;
}

/**
 * Reads the caller's own ACTIVE membership together with the organization status. Returns null
 * when there is no ACTIVE membership or no such organization.
 */
export interface TenantMembershipLookup {
  findActiveMembership(
    organizationId: string,
    userId: string,
  ): Promise<ActiveMembershipView | null>;
}

export interface TenantScopeDeps {
  readonly paramName: string;
  readonly memberships: TenantMembershipLookup;
  readonly audit: DenialAuditRecorder;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The context set by `resolveTenantScope`, if any. */
export function tenantContextOf(res: Response): TenantContext | undefined {
  const value: unknown = res.locals[TENANT_CONTEXT_LOCALS_KEY];
  return value === undefined ? undefined : (value as TenantContext);
}

export function resolveTenantScope(deps: TenantScopeDeps): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    const identity = identityOf(res);
    if (identity === undefined) {
      next(unauthorized());
      return;
    }
    const raw: unknown = req.params[deps.paramName];
    const organizationId =
      typeof raw === "string" && UUID.test(raw) ? raw.toLowerCase() : undefined;

    const run = async (): Promise<void> => {
      const membership =
        organizationId === undefined
          ? null
          : await deps.memberships.findActiveMembership(
              organizationId,
              identity.userId,
            );
      if (organizationId === undefined || membership === null) {
        await deps.audit.recordDenied({
          actorUserId: identity.userId,
          reason: "NOT_A_MEMBER",
          correlationId: correlationIdOf(res),
          ...(organizationId === undefined ? {} : { organizationId }),
        });
        throw notFound();
      }
      const context: TenantContext = {
        scope: createTenantScope({
          organizationId,
          callerUserId: identity.userId,
          callerRole: membership.role,
        }),
        organizationStatus: membership.organizationStatus,
      };
      res.locals[TENANT_CONTEXT_LOCALS_KEY] = context;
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
