/**
 * Production adapter for the tenant resolver's `TenantMembershipLookup` (FR-067, SEC-002).
 *
 * One read of the caller's own ACTIVE membership in the organization named by the route, joined
 * with the organization status. It returns null when there is no ACTIVE membership or no such
 * organization, which the resolver turns into the same NOT_FOUND for both. It runs with the runtime
 * role against this service's own schema only.
 */
import type { TenantMembershipLookup } from "../../presentation/middleware/tenant-scope.middleware.ts";
import type { PrismaClient } from "./client.ts";

export function createPrismaTenantMembershipLookup(
  db: Pick<PrismaClient, "membership">,
): TenantMembershipLookup {
  return {
    async findActiveMembership(organizationId, userId) {
      const membership = await db.membership.findFirst({
        where: { organizationId, userId, status: "ACTIVE" },
        select: { role: true, organization: { select: { status: true } } },
      });
      return membership === null
        ? null
        : {
            role: membership.role,
            organizationStatus: membership.organization.status,
          };
    },
  };
}
