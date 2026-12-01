/**
 * Role compatibility (FR-040, FR-041, FR-043) and last-admin protection (FR-053).
 * Pure domain logic: no I/O and no framework or ORM imports.
 */

export type OrganizationType = "DONOR" | "NGO" | "DELIVERY_PARTNER";

export type OrganizationRole =
  | "DONOR_ADMIN"
  | "DONOR_STAFF"
  | "NGO_ADMIN"
  | "NGO_STAFF"
  | "DELIVERY_ADMIN"
  | "DELIVERY_OPERATOR";

export const ORGANIZATION_TYPES: readonly OrganizationType[] = [
  "DONOR",
  "NGO",
  "DELIVERY_PARTNER",
];

/** Organization_Type x Organization_Role table (FR-040). */
export const ROLES_BY_ORGANIZATION_TYPE: Readonly<
  Record<OrganizationType, readonly OrganizationRole[]>
> = Object.freeze({
  DONOR: Object.freeze(["DONOR_ADMIN", "DONOR_STAFF"] as const),
  NGO: Object.freeze(["NGO_ADMIN", "NGO_STAFF"] as const),
  DELIVERY_PARTNER: Object.freeze([
    "DELIVERY_ADMIN",
    "DELIVERY_OPERATOR",
  ] as const),
});

/** Admin_Role members of an Organization (FR-053). */
export const ADMIN_ROLES: readonly OrganizationRole[] = [
  "DONOR_ADMIN",
  "NGO_ADMIN",
  "DELIVERY_ADMIN",
];

export function isAdminRole(role: string): boolean {
  return (ADMIN_ROLES as readonly string[]).includes(role);
}

/**
 * True only when `role` is one of the two roles allowed for `type` (FR-040).
 * Any other value, including `PLATFORM_ADMIN`, is incompatible (FR-043).
 */
export function isRoleCompatible(role: string, type: string): boolean {
  if (!Object.prototype.hasOwnProperty.call(ROLES_BY_ORGANIZATION_TYPE, type))
    return false;
  return (
    ROLES_BY_ORGANIZATION_TYPE[type as OrganizationType] as readonly string[]
  ).includes(role);
}

export interface MembershipView {
  readonly membershipId: string;
  readonly status: "ACTIVE" | "REMOVED" | string;
  readonly role: OrganizationRole | string;
}

/** A proposed change to one Membership: role change, removal or leave. */
export type MembershipChange =
  | {
      readonly kind: "CHANGE_ROLE";
      readonly membershipId: string;
      readonly newRole: string;
    }
  | { readonly kind: "REMOVE"; readonly membershipId: string }
  | { readonly kind: "LEAVE"; readonly membershipId: string };

/**
 * FR-053: true when applying `change` would leave the Organization with no ACTIVE
 * Admin_Role member. Pure over the member list; callers must evaluate it on rows
 * locked within the transaction to be safe under concurrency.
 */
export function wouldLoseLastAdmin(
  members: readonly MembershipView[],
  change: MembershipChange,
): boolean {
  const target = members.find((m) => m.membershipId === change.membershipId);
  // Changing a non-active or unknown membership cannot remove an active admin.
  if (!target || target.status !== "ACTIVE" || !isAdminRole(target.role))
    return false;

  const targetStaysAdmin =
    change.kind === "CHANGE_ROLE" && isAdminRole(change.newRole);
  if (targetStaysAdmin) return false;

  const otherActiveAdmins = members.filter(
    (m) =>
      m.membershipId !== change.membershipId &&
      m.status === "ACTIVE" &&
      isAdminRole(m.role),
  ).length;
  return otherActiveAdmins === 0;
}
