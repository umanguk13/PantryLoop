import type { ReservationTenantScope } from "../../domain/tenant-scope.ts";

/**
 * Explicit bypass of tenant filtering (SEC-003). Only Platform_Admin flows and system flows
 * (expiry scheduler, consumed-event handlers) pass it. It is a separate, named type so a call
 * site that skips the tenant scope is visible in review and in the contract test (4.7).
 */
export interface PlatformAdminBypass {
  readonly platformAdminBypass: true;
}

export const PLATFORM_ADMIN_BYPASS: PlatformAdminBypass = Object.freeze({
  platformAdminBypass: true,
});

const NIL_UUID = "00000000-0000-0000-0000-000000000000";

/** First parameter of every reservation-owned repository method. */
export type ReservationAccess = ReservationTenantScope | PlatformAdminBypass;

export function isBypass(
  access: ReservationAccess,
): access is PlatformAdminBypass {
  return "platformAdminBypass" in access;
}

/**
 * Prisma `where` fragment for the `reservation` table that restricts rows to the caller's side.
 * `reservationId` is the id the caller asks for. A scope only ever reaches the one reservation it
 * was resolved for, so a different id yields a clause that matches nothing (the caller sees "not
 * found", SEC-004). The bypass restricts nothing beyond the id.
 */
export function reservationAccessWhere(
  access: ReservationAccess,
  reservationId: string,
): { id: string; ngoOrganizationId?: string; donorOrganizationId?: string } {
  if (isBypass(access)) return { id: reservationId };
  if (access.reservationId !== reservationId) {
    // Matches no row: the nil UUID is never generated.
    return { id: NIL_UUID };
  }
  switch (access.actingAs) {
    case "NGO":
      return { id: reservationId, ngoOrganizationId: access.organizationId };
    case "DONOR":
      return { id: reservationId, donorOrganizationId: access.organizationId };
    case "PLATFORM_ADMIN":
      return { id: reservationId };
    default: {
      const unreachable: never = access.actingAs;
      void unreachable;
      return { id: NIL_UUID };
    }
  }
}
