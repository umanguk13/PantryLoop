/**
 * Pure predicates over the `/me` RequestContext.
 *
 * These are a UI convenience (menu filtering, `canMatch` chunk avoidance). They are NOT authorization:
 * the Gateway and every service re-check each request (Requirements 6.7, 17.7).
 *
 * Semantics: roles are per membership. When `activeOrganizationId` is set, only the membership of that
 * organization counts (fail closed when it is not among the memberships). Without an active organization,
 * all memberships count for role checks, and organization-status checks fail.
 * Unrestricted self-service routes remain available before the first membership exists.
 */
import type {
  Membership,
  PlatformRole,
  RequestContext,
} from "@pantryloop/frontend/shared/models";

export type OrganizationStatus = Membership["organizationStatus"];

/** Declarative access requirement. `FeatureRouteConfig` reuses this type. */
export interface RouteAccessRequirement {
  /** Any one of these roles grants the role check. Absent or empty means no role restriction. */
  readonly roles?: readonly PlatformRole[];
  /** Shorthand for requiring an active organization with status VERIFIED. */
  readonly requiresActiveOrganization?: boolean;
  /** Requires the active organization to have exactly this status. Implies an active organization. */
  readonly requiredOrganizationStatus?: OrganizationStatus;
}

function candidates(context: RequestContext): readonly Membership[] {
  if (context.activeOrganizationId === undefined) return context.memberships;
  return context.memberships.filter(
    (m) => m.organizationId === context.activeOrganizationId,
  );
}

function activeMembership(context: RequestContext): Membership | undefined {
  if (context.activeOrganizationId === undefined) return undefined;
  return candidates(context)[0];
}

function roleMatches(
  membership: Membership,
  roles: readonly PlatformRole[] | undefined,
): boolean {
  return (
    roles === undefined || roles.length === 0 || roles.includes(membership.role)
  );
}

/** True when a counted membership holds one of the roles. Empty `roles` never matches. */
export function hasRole(
  context: RequestContext | null | undefined,
  roles: PlatformRole | readonly PlatformRole[],
): boolean {
  if (context === null || context === undefined) return false;
  const wanted: readonly PlatformRole[] =
    typeof roles === "string" ? [roles] : roles;
  return (
    (wanted.includes("PLATFORM_ADMIN") &&
      context.platformRoles?.includes("PLATFORM_ADMIN") === true) ||
    candidates(context).some((m) => wanted.includes(m.role))
  );
}

/** True when the active organization has the required status (default VERIFIED). Suspended never passes VERIFIED. */
export function isOrganizationActive(
  context: RequestContext | null | undefined,
  requiredStatus: OrganizationStatus = "VERIFIED",
): boolean {
  if (context === null || context === undefined) return false;
  return activeMembership(context)?.organizationStatus === requiredStatus;
}

/** Evaluates a RouteAccessRequirement. A missing context denies. */
export function canAccessRoute(
  context: RequestContext | null | undefined,
  requirement: RouteAccessRequirement = {},
): boolean {
  if (context === null || context === undefined) return false;
  const status: OrganizationStatus | undefined =
    requirement.requiredOrganizationStatus ??
    (requirement.requiresActiveOrganization === true ? "VERIFIED" : undefined);
  if (
    status === undefined &&
    requirement.roles?.includes("PLATFORM_ADMIN") === true &&
    context.platformRoles?.includes("PLATFORM_ADMIN") === true
  )
    return true;
  // Registration and invitation acceptance must be reachable before the first membership exists.
  if (
    status === undefined &&
    (requirement.roles?.length ?? 0) === 0 &&
    context.activeOrganizationId === undefined
  )
    return true;
  return candidates(context).some(
    (m) =>
      roleMatches(m, requirement.roles) &&
      (status === undefined ||
        (context.activeOrganizationId !== undefined &&
          m.organizationStatus === status)),
  );
}
