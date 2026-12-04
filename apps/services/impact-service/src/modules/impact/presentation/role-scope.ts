// Role-scope middleware (task 7.1, SEC-001, SEC-002, FR-050, FR-052). Derives the
// caller's RoleScope from the validated token identity plus Membership_Snapshot
// facts; a DISABLED account is rejected before any handler runs (FS-003).
import {
  forbidden,
  identityOf,
  unauthorized,
} from "@pantryloop/backend-common";
import type { RequestHandler, Response } from "express";
import { resolveRoleScope } from "../domain/role-scope.ts";
import type {
  MembershipSnapshotFacts,
  RoleScope,
} from "../domain/role-scope.ts";
import type { MembershipFactsReader } from "../infrastructure/organization/http-membership-facts-reader.ts";

const ROLE_SCOPE = "impactRoleScope";

export function roleScopeOf(res: Response): RoleScope | undefined {
  const scope: unknown = res.locals[ROLE_SCOPE];
  return scope === undefined ? undefined : (scope as RoleScope);
}

export function requireRoleScope(res: Response): RoleScope {
  const scope = roleScopeOf(res);
  if (scope === undefined) throw unauthorized();
  return scope;
}

export function userIdOf(res: Response): string {
  const identity = identityOf(res);
  if (!identity || !identity.userId) throw unauthorized();
  return identity.userId;
}

export function roleScopeMiddleware(deps: {
  readonly memberships: MembershipFactsReader;
}): RequestHandler {
  return (_req, res, next): void => {
    const identity = identityOf(res);
    if (!identity || !identity.userId) {
      next(unauthorized());
      return;
    }
    deps.memberships
      .getMembershipFacts(identity.userId)
      .then((facts: MembershipSnapshotFacts) => {
        if (facts.accountStatus !== "ACTIVE") throw forbidden();
        res.locals[ROLE_SCOPE] = resolveRoleScope(facts);
        next();
      }, next)
      .catch(next);
  };
}

/** Platform-only routes (FR-052): UI hiding is never authoritative. */
export function requirePlatformAdmin(): RequestHandler {
  return (_req, res, next): void => {
    const scope = roleScopeOf(res);
    if (scope === undefined) {
      next(unauthorized());
      return;
    }
    if (!scope.isPlatformAdmin) {
      next(forbidden());
      return;
    }
    next();
  };
}
