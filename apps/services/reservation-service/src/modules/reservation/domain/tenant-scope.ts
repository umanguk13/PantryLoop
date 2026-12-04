/**
 * Reservation tenant scope (SEC-003).
 *
 * Every reservation-owned repository method takes a `ReservationTenantScope` (or an explicit
 * Platform_Admin bypass flag) first. The type is branded with a module-private unique symbol, so
 * object literals do not type-check: the only way to obtain a value is
 * `createReservationTenantScope`, which only the scope resolver middleware calls after it has
 * verified the caller's membership. Pure: no framework or ORM imports.
 */
export type ReservationActingAs = "NGO" | "DONOR" | "PLATFORM_ADMIN";

declare const scopeBrand: unique symbol;

export interface ReservationTenantScope {
  readonly [scopeBrand]: true;
  readonly reservationId: string;
  readonly callerUserId: string;
  readonly actingAs: ReservationActingAs;
  /** The NGO or donor organization the caller belongs to. */
  readonly organizationId: string;
}

export interface ReservationTenantScopeInput {
  readonly reservationId: string;
  readonly callerUserId: string;
  readonly actingAs: ReservationActingAs;
  readonly organizationId: string;
}

/** Construct a scope. Call only from the reservation scope resolver. */
export function createReservationTenantScope(
  input: ReservationTenantScopeInput,
): ReservationTenantScope {
  return Object.freeze({
    reservationId: input.reservationId,
    callerUserId: input.callerUserId,
    actingAs: input.actingAs,
    organizationId: input.organizationId,
  }) as ReservationTenantScope;
}
