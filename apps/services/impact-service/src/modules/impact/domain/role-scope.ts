// Role_Scope (design "Role scoping"). Derived only from validated facts: never from a
// client-supplied organization id alone (SEC-002, FR-050). Pure type + resolver.
export interface RoleScope {
  readonly isPlatformAdmin: boolean;
  /** ACTIVE memberships only, from the Membership_Snapshot facts. */
  readonly organizationIds: readonly string[];
  /** True when any membership carries an Admin_Role (FR-024 estimate gating). */
  readonly hasAdminRole: boolean;
}

export interface MembershipSnapshotFacts {
  readonly accountStatus: "ACTIVE" | "DISABLED";
  readonly isPlatformAdmin: boolean;
  readonly memberships: readonly {
    readonly organizationId: string;
    readonly role?: string | undefined;
    readonly status?: "ACTIVE" | "SUSPENDED" | undefined;
  }[];
}

const ADMIN_ROLES = new Set(["DONOR_ADMIN", "NGO_ADMIN", "DELIVERY_ADMIN"]);

/** A DISABLED account resolves to no scope at all; the middleware rejects it. */
export function resolveRoleScope(facts: MembershipSnapshotFacts): RoleScope {
  if (facts.accountStatus !== "ACTIVE") {
    return { isPlatformAdmin: false, organizationIds: [], hasAdminRole: false };
  }
  const active = facts.memberships.filter(
    (membership) => (membership.status ?? "ACTIVE") === "ACTIVE",
  );
  return {
    isPlatformAdmin: facts.isPlatformAdmin,
    organizationIds: active.map((membership) => membership.organizationId),
    hasAdminRole: active.some(
      (membership) =>
        membership.role !== undefined && ADMIN_ROLES.has(membership.role),
    ),
  };
}
