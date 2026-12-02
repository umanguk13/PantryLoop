/**
 * Reservation list scope (SEC-003, FR-070 to FR-072).
 *
 * `ReservationTenantScope` is bound to one reservation id. A list has no single id, so it needs its own
 * branded scope: the side the caller acts as and the organization they were verified to belong to.
 * Only the list scope resolver (presentation) constructs one, after it has checked active membership
 * (or the Platform_Admin role). Pure: no framework or ORM imports.
 */
import type { ReservationActingAs } from "./tenant-scope.ts";

declare const listScopeBrand: unique symbol;

export interface ReservationListScope {
  readonly [listScopeBrand]: true;
  readonly callerUserId: string;
  readonly actingAs: ReservationActingAs;
  /** The verified NGO or donor organization. Empty for PLATFORM_ADMIN. */
  readonly organizationId: string;
}

export interface ReservationListScopeInput {
  readonly callerUserId: string;
  readonly actingAs: ReservationActingAs;
  readonly organizationId: string;
}

export function createReservationListScope(
  input: ReservationListScopeInput,
): ReservationListScope {
  return Object.freeze({
    callerUserId: input.callerUserId,
    actingAs: input.actingAs,
    organizationId: input.organizationId,
  }) as ReservationListScope;
}
