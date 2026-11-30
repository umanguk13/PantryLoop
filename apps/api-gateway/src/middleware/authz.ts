/**
 * Gateway AuthZ middleware (PL-002 task 10.1, extended by Amendment A1 task 21.2;
 * R14, R15, R16, R17, R31, R46, R47, R48).
 *
 * The route comes from the registry (`resolveRoute`, A1.D2) and the decision follows A1.D4:
 *  0. disabled account            -> FORBIDDEN (R31). Skipped for `PUBLIC`.
 *  1. `PUBLIC` skips authentication. Every other mode without identity -> UNAUTHENTICATED.
 *  2. access mode:
 *     - `ANY_AUTHENTICATED` passes,
 *     - `ROLES` passes when a role held in the active organization or in `platformRoles` is listed,
 *     - `PLATFORM_ADMIN` passes when `platformRoles` contains `PLATFORM_ADMIN`.
 *     Otherwise FORBIDDEN.
 *  3. active organization SUSPENDED -> ORGANIZATION_SUSPENDED. `BLOCK_ALL` (default, R17) for
 *     every method, `BLOCK_UNSAFE_METHODS` (R48) only for methods other than GET, HEAD, OPTIONS.
 *  4. `activeOrganization` is always `OPTIONAL` in Phase 1 (the registry type allows no other
 *     value), so there is nothing to check. The Gateway never requires an active organization.
 *
 * Only role, organization-status and authentication gates live here. Business rules stay in
 * the owning services. A request with no registry entry is answered 404 (default-deny, R14).
 * The path is the normalized path of task 20.2 when that middleware ran, else `req.path`.
 * Mounting and middleware order are defined in `app.ts` (task 28).
 */
import {
  AppError,
  forbidden,
  identityOf,
  notFound,
  organizationSuspended,
  unauthorized,
} from "@pantryloop/backend-common";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { OrganizationContext } from "../authorization/organization-context.ts";
import {
  ROUTE_ENTRY_LOCALS_KEY,
  resolveRoute,
} from "../authorization/route-registry.ts";
import type { RouteEntry } from "../authorization/route-registry.ts";
import { recordAuthorizationDecision } from "./access-log.ts";
import { normalizedPathOf } from "./path-normalization.ts";
import { organizationContextOf } from "./request-context.ts";

/** Methods that `BLOCK_UNSAFE_METHODS` lets through for a suspended organization (R48). */
const SAFE_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Pure decision. Returns the error to raise, or undefined when the request is allowed.
 * `method` is the upper-case HTTP method.
 */
export function evaluateAuthorization(input: {
  readonly entry: Pick<RouteEntry, "access" | "suspendedMode">;
  readonly method: string;
  readonly hasIdentity: boolean;
  readonly organization: OrganizationContext | undefined;
}): Error | undefined {
  const { entry, method, hasIdentity, organization } = input;
  const { access } = entry;

  // 1. PUBLIC skips authentication and the account check.
  if (access.kind === "PUBLIC") return undefined;

  // 0. A disabled account is refused before any role check.
  if (organization?.accountStatus === "DISABLED") return forbidden();

  // 1. Every other mode needs a verified identity.
  if (!hasIdentity) return unauthorized();

  // 2. Access mode.
  const platformRoles = organization?.platformRoles ?? [];
  if (access.kind === "PLATFORM_ADMIN") {
    if (!platformRoles.includes("PLATFORM_ADMIN")) return forbidden();
  } else if (access.kind === "ROLES") {
    const held = [...(organization?.roles ?? []), ...platformRoles];
    if (!access.roles.some((role) => held.includes(role))) return forbidden();
  }

  // 3. Suspended active organization.
  const activeId = organization?.activeOrganizationId;
  const active =
    activeId === undefined
      ? undefined
      : organization?.memberships.find((m) => m.organizationId === activeId);
  if (
    active?.organizationStatus === "SUSPENDED" &&
    (entry.suspendedMode === "BLOCK_ALL" || !SAFE_METHODS.has(method))
  ) {
    return organizationSuspended();
  }
  return undefined;
}

export interface AuthzOptions {
  /** Route lookup. Defaults to the shared registry (`resolveRoute`). */
  readonly resolve?: (
    method: string,
    normalizedPath: string,
  ) => RouteEntry | undefined;
  /** Best-effort audit hook, called for authorized requests with the caller's roles (R29). */
  readonly onAuthorized?: (
    req: Request,
    res: Response,
    roles: readonly string[],
  ) => void;
}

export function authz(options: AuthzOptions = {}): RequestHandler {
  const resolve = options.resolve ?? resolveRoute;
  return (req: Request, res: Response, next: NextFunction): void => {
    const entry = resolve(req.method, normalizedPathOf(res) ?? req.path);
    if (entry === undefined) {
      next(notFound("The route was not found."));
      return;
    }
    res.locals[ROUTE_ENTRY_LOCALS_KEY] = entry;
    const error = evaluateAuthorization({
      entry,
      method: req.method,
      hasIdentity: identityOf(res) !== undefined,
      organization: organizationContextOf(res),
    });
    recordAuthorizationDecision(res, {
      accessMode: entry.access.kind,
      outcome: error === undefined ? "ALLOW" : "DENY",
      reasonCode:
        error === undefined
          ? "OK"
          : error instanceof AppError
            ? error.code
            : "UNKNOWN",
    });
    if (error !== undefined) {
      next(error);
      return;
    }
    try {
      options.onAuthorized?.(req, res, organizationContextOf(res)?.roles ?? []);
    } catch {
      // audit is best effort
    }
    next();
  };
}
