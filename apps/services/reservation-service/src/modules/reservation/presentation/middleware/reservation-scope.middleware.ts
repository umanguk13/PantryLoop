import {
  AppError,
  identityOf,
  notFound,
  unauthorized,
} from "@pantryloop/backend-common";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import {
  createReservationTenantScope,
  type ReservationTenantScope,
} from "../../domain/tenant-scope.ts";
import type { AuditEntry } from "../../infrastructure/prisma/unit-of-work.ts";
import type { MembershipCheckResult } from "../../infrastructure/clients/organization-service-client.ts";
import type { OutboundCallContext } from "../../infrastructure/clients/outbound-http.ts";
import { upstreamUnavailable } from "../errors.ts";
import { accountContextOf } from "./account-status.middleware.ts";

/**
 * Reservation tenant-scope resolver (SEC-003, SEC-004, FR-070 to FR-072).
 *
 * Loads the reservation, asks Organization_Service whether the caller is an active member of the
 * reservation's NGO organization and of its donation's donor organization, and resolves which side the
 * caller acts as. This is the only place (besides the domain file) that calls `createReservationTenantScope`.
 *
 * - A Platform_Admin (from the account context) acts as PLATFORM_ADMIN on any existing reservation.
 * - A caller on exactly one side gets that side. A caller on neither side, or on both sides (ambiguous,
 *   a conflict of interest), gets `404 NOT_FOUND` and a `DENIED` audit, never `403`, so "not a party" cannot
 *   be told apart from "does not exist" (SEC-004).
 * - A dependency failure fails closed with `UPSTREAM_UNAVAILABLE` (FS-014).
 */

/** The parties of one reservation, as the scope resolver needs them. */
export interface ReservationParties {
  readonly reservationId: string;
  readonly ngoOrganizationId: string;
  readonly donorOrganizationId: string;
}

/** Loads a reservation's parties by id alone. Backed by the repository with the explicit admin bypass. */
export interface ReservationPartiesLookup {
  findParties(reservationId: string): Promise<ReservationParties | null>;
}

/** The membership-check slice of the Organization_Service client. */
export interface MembershipChecker {
  checkMembership(
    organizationId: string,
    userId: string,
    context?: OutboundCallContext,
  ): Promise<MembershipCheckResult>;
}

/** Records a `DENIED` audit row outside any reservation write (its own short transaction). */
export interface DeniedAuditRecorder {
  record(entry: AuditEntry): Promise<void>;
}

export interface ReservationScopeDeps {
  readonly reservations: ReservationPartiesLookup;
  readonly organizations: MembershipChecker;
  readonly audit: DeniedAuditRecorder;
  /** Route parameter holding the reservation id. Defaults to `id`. */
  readonly idParam?: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SCOPE_KEY = "reservationTenantScope";

/** The scope attached by `resolveReservationScope`, if any. */
export function reservationScopeOf(
  res: Response,
): ReservationTenantScope | undefined {
  const value: unknown = res.locals[SCOPE_KEY];
  return value === undefined ? undefined : (value as ReservationTenantScope);
}

type DenialReason =
  | "RESERVATION_NOT_FOUND"
  | "NOT_A_PARTY"
  | "AMBIGUOUS_PARTY"
  | "INVALID_RESERVATION_ID";

/**
 * Must run after `callerAuthentication` (user token, active account). Mount on routes that address one
 * reservation by id.
 */
export function resolveReservationScope(
  deps: ReservationScopeDeps,
): RequestHandler {
  const idParam = deps.idParam ?? "id";

  const deny = async (
    userId: string,
    reservationId: string,
    reason: DenialReason,
    correlationId: string | undefined,
  ): Promise<never> => {
    try {
      await deps.audit.record({
        actor: userId,
        action: "access.denied",
        resource: UUID.test(reservationId)
          ? `reservation:${reservationId.toLowerCase()}`
          : "reservation:invalid",
        outcome: "DENIED",
        ...(correlationId === undefined ? {} : { correlationId }),
        metadata: { denialReason: reason },
      });
    } catch {
      // The caller still gets the same 404; the audit gap must not turn into a distinguishable response.
    }
    throw notFound();
  };

  const resolve = async (req: Request, res: Response): Promise<void> => {
    const identity = identityOf(res);
    if (identity === undefined) throw unauthorized();
    const account = accountContextOf(res);
    if (account === undefined) throw unauthorized();

    const rawId = req.params[idParam];
    const reservationId = typeof rawId === "string" ? rawId : "";
    const correlationId = req.header("x-correlation-id") ?? undefined;
    const context: OutboundCallContext =
      correlationId === undefined ? {} : { correlationId };

    if (!UUID.test(reservationId)) {
      return deny(
        identity.userId,
        reservationId,
        "INVALID_RESERVATION_ID",
        correlationId,
      );
    }

    const parties = await loadParties(deps, reservationId.toLowerCase());
    if (parties === null) {
      return deny(
        identity.userId,
        reservationId,
        "RESERVATION_NOT_FOUND",
        correlationId,
      );
    }

    if (account.platformRoles.includes("PLATFORM_ADMIN")) {
      // The admin bypass is by role, not by organization: no organization applies.
      res.locals[SCOPE_KEY] = createReservationTenantScope({
        reservationId: parties.reservationId,
        callerUserId: identity.userId,
        actingAs: "PLATFORM_ADMIN",
        organizationId: "",
      });
      return;
    }

    const [ngo, donor] = await Promise.all([
      isActiveMember(deps, parties.ngoOrganizationId, identity.userId, context),
      isActiveMember(
        deps,
        parties.donorOrganizationId,
        identity.userId,
        context,
      ),
    ]);

    if (ngo && donor) {
      return deny(
        identity.userId,
        reservationId,
        "AMBIGUOUS_PARTY",
        correlationId,
      );
    }
    if (!ngo && !donor) {
      return deny(identity.userId, reservationId, "NOT_A_PARTY", correlationId);
    }
    res.locals[SCOPE_KEY] = createReservationTenantScope({
      reservationId: parties.reservationId,
      callerUserId: identity.userId,
      actingAs: ngo ? "NGO" : "DONOR",
      organizationId: ngo
        ? parties.ngoOrganizationId
        : parties.donorOrganizationId,
    });
  };

  return (req: Request, res: Response, next: NextFunction): void => {
    resolve(req, res).then(
      () => {
        next();
      },
      (error: unknown) => {
        next(error instanceof AppError ? error : upstreamUnavailable());
      },
    );
  };
}

async function loadParties(
  deps: ReservationScopeDeps,
  reservationId: string,
): Promise<ReservationParties | null> {
  try {
    return await deps.reservations.findParties(reservationId);
  } catch {
    throw upstreamUnavailable();
  }
}

/** Fails closed: any error other than an AppError from the client becomes UPSTREAM_UNAVAILABLE. */
async function isActiveMember(
  deps: ReservationScopeDeps,
  organizationId: string,
  userId: string,
  context: OutboundCallContext,
): Promise<boolean> {
  try {
    const result = await deps.organizations.checkMembership(
      organizationId,
      userId,
      context,
    );
    return result.active;
  } catch (error) {
    // The route reports an unknown organization as `active: false`; a NOT_FOUND here means the same.
    if (error instanceof AppError && error.code === "NOT_FOUND") return false;
    throw upstreamUnavailable();
  }
}
