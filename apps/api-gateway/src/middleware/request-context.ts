/**
 * Request context builder (PL-002 task 9.1; R3, R11, R12).
 *
 * Builds the canonical `RequestContext` from the verified identity (`res.locals.identity`,
 * set by `authn`) and the organization context resolved from the membership snapshot and the
 * `X-Active-Organization-Id` header. The result is attached to `res.locals.requestContext`;
 * the full `OrganizationContext` (including `accountStatus`, which authz needs) is attached
 * to `res.locals.organizationContext`.
 *
 * Without an identity (public route) the context is anonymous and the Organization Service
 * is not called. Resolution failures (`FORBIDDEN` for a header outside the caller's
 * memberships, `UPSTREAM_UNAVAILABLE`) go to the error handler, so nothing is guessed.
 * Mounting and order are defined in task 10.1.
 */
import { correlationIdOf, identityOf } from "@pantryloop/backend-common";
import type { VerifiedIdentity } from "@pantryloop/backend-common";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import { ACTIVE_ORGANIZATION_HEADER } from "../authorization/organization-context.ts";
import type {
  OrganizationContext,
  OrganizationContextResolver,
} from "../authorization/organization-context.ts";
import type {
  Membership,
  PlatformRole,
} from "../clients/organization-service-client.ts";

export const REQUEST_CONTEXT_LOCALS_KEY = "requestContext";
export const ORGANIZATION_CONTEXT_LOCALS_KEY = "organizationContext";

export interface RequestContext {
  readonly userId: string | undefined;
  readonly provider: string | undefined;
  readonly memberships: readonly Membership[];
  readonly activeOrganizationId: string | undefined;
  /** Roles held in the active organization plus platformRoles (R47). */
  readonly roles: readonly PlatformRole[];
  /** R47. Membership-less platform roles. */
  readonly platformRoles: OrganizationContext["platformRoles"];
  /** Derived from roles by a policy function, never hardcoded here. */
  readonly permissions: readonly string[];
  readonly requestId: string;
  readonly authStatus: "authenticated" | "anonymous";
}

/**
 * Maps the caller's roles to permission names. Phase 1 declares no permission catalogue
 * (design OD-10), so the default derives an empty set. A later spec supplies a real mapper.
 */
export type PermissionDeriver = (
  roles: readonly PlatformRole[],
) => readonly string[];

export const derivePermissionsPhase1: PermissionDeriver = () => [];

export interface RequestContextOptions {
  readonly resolver: OrganizationContextResolver;
  readonly derivePermissions?: PermissionDeriver;
  /**
   * R67 (OD-15). When it returns true for a request, the membership snapshot is read from the
   * Organization Service instead of the TTL cache. Omitted means always the cached read.
   */
  readonly fresh?: (req: Request) => boolean;
}

/** Pure builder, exported for tests. */
export function buildRequestContext(input: {
  readonly identity: VerifiedIdentity | undefined;
  readonly organization: OrganizationContext | undefined;
  readonly requestId: string;
  readonly derivePermissions?: PermissionDeriver;
}): RequestContext {
  const { identity, organization, requestId } = input;
  if (identity === undefined || organization === undefined) {
    return {
      userId: undefined,
      provider: undefined,
      memberships: [],
      activeOrganizationId: undefined,
      roles: [],
      platformRoles: [],
      permissions: [],
      requestId,
      authStatus: "anonymous",
    };
  }
  const derive = input.derivePermissions ?? derivePermissionsPhase1;
  return {
    userId: identity.userId,
    provider: identity.provider,
    memberships: organization.memberships,
    activeOrganizationId: organization.activeOrganizationId,
    roles: organization.roles,
    platformRoles: organization.platformRoles,
    permissions: derive(organization.roles),
    requestId,
    authStatus: "authenticated",
  };
}

export function requestContextOf(res: Response): RequestContext | undefined {
  const value: unknown = res.locals[REQUEST_CONTEXT_LOCALS_KEY];
  return value === undefined ? undefined : (value as RequestContext);
}

export function organizationContextOf(
  res: Response,
): OrganizationContext | undefined {
  const value: unknown = res.locals[ORGANIZATION_CONTEXT_LOCALS_KEY];
  return value === undefined ? undefined : (value as OrganizationContext);
}

export function requestContext(options: RequestContextOptions): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    const identity = identityOf(res);
    const requestId = correlationIdOf(res);
    const deriveOpt =
      options.derivePermissions === undefined
        ? {}
        : { derivePermissions: options.derivePermissions };
    if (identity === undefined) {
      res.locals[REQUEST_CONTEXT_LOCALS_KEY] = buildRequestContext({
        identity,
        organization: undefined,
        requestId,
        ...deriveOpt,
      });
      next();
      return;
    }
    options.resolver
      .resolve(
        identity.userId,
        req.headers[ACTIVE_ORGANIZATION_HEADER.toLowerCase()],
        { fresh: options.fresh?.(req) === true },
      )
      .then(
        (organization) => {
          res.locals[ORGANIZATION_CONTEXT_LOCALS_KEY] = organization;
          res.locals[REQUEST_CONTEXT_LOCALS_KEY] = buildRequestContext({
            identity,
            organization,
            requestId,
            ...deriveOpt,
          });
          next();
        },
        (error: unknown) => {
          next(error);
        },
      );
  };
}
