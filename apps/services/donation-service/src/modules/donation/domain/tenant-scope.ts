/**
 * TenantScope (FR-106). Pure: no framework or ORM imports.
 *
 * Every donor-owned repository method takes a TenantScope as its first parameter. The brand
 * symbol is not exported, so object literals cannot satisfy the type. Only the tenant resolver
 * (presentation/middleware/tenant-scope.middleware.ts) may call `createTenantScope`, after it has
 * validated the caller's active membership live. No other module may import the factory.
 */

declare const tenantScopeBrand: unique symbol;

export interface TenantScope {
  readonly [tenantScopeBrand]: true;
  readonly organizationId: string;
  readonly userId: string;
}

export class InvalidTenantScopeError extends Error {
  constructor() {
    super("INVALID_TENANT_SCOPE");
    this.name = "InvalidTenantScopeError";
  }
}

/** Tenant resolver only. */
export function createTenantScope(input: {
  readonly organizationId: string;
  readonly userId: string;
}): TenantScope {
  if (
    typeof input.organizationId !== "string" ||
    input.organizationId.trim().length === 0 ||
    typeof input.userId !== "string" ||
    input.userId.trim().length === 0
  ) {
    throw new InvalidTenantScopeError();
  }
  return Object.freeze({
    organizationId: input.organizationId,
    userId: input.userId,
  }) as TenantScope;
}
