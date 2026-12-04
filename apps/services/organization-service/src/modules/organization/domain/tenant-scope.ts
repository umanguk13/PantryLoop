/**
 * TenantScope value type (FR-067, SEC-003).
 *
 * A TenantScope proves that the caller holds an ACTIVE Membership in `organizationId`.
 * Every organization-owned repository method takes one as its first argument.
 *
 * The type is branded with a module-private unique symbol, so an object literal cannot be
 * passed where a TenantScope is required. The only constructor is `createTenantScope`, which
 * only the tenant resolver (presentation/middleware/tenant-scope.middleware.ts) may call after
 * it has verified the caller's own ACTIVE Membership for the route's organization id.
 * Pure: no framework or ORM imports.
 */

import type { OrganizationRole } from "./role-compatibility.ts";

declare const tenantScopeBrand: unique symbol;

export interface TenantScope {
  readonly [tenantScopeBrand]: true;
  readonly organizationId: string;
  readonly callerUserId: string;
  readonly callerRole: OrganizationRole;
}

export interface TenantScopeFields {
  readonly organizationId: string;
  readonly callerUserId: string;
  readonly callerRole: OrganizationRole;
}

export class InvalidTenantScopeError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "InvalidTenantScopeError";
  }
}

function assertNonEmpty(value: unknown, name: string): void {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new InvalidTenantScopeError(`${name} must be a non-empty string`);
  }
}

/**
 * Tenant resolver only. Callers outside the resolver must not construct scopes.
 * @throws InvalidTenantScopeError when any field is empty.
 */
export function createTenantScope(fields: TenantScopeFields): TenantScope {
  assertNonEmpty(fields.organizationId, "organizationId");
  assertNonEmpty(fields.callerUserId, "callerUserId");
  assertNonEmpty(fields.callerRole, "callerRole");
  return Object.freeze({
    organizationId: fields.organizationId,
    callerUserId: fields.callerUserId,
    callerRole: fields.callerRole,
  }) as TenantScope;
}
