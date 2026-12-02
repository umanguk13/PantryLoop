import type { FulfillmentStatus } from "./fulfillment-status.ts";

export type GrantPurpose =
  | "SELF_PICKUP_ADDRESS"
  | "DELIVERY_PICKUP_ADDRESS"
  | "DELIVERY_DROPOFF_ADDRESS";

export interface DisclosureContext {
  readonly callerUserId: string;
  readonly callerIsPartyOfFulfillment: boolean;
  readonly callerAccountActive: boolean;
  readonly callerMembershipActive: boolean;
  readonly callerRoleAllowed: boolean;
  readonly organizationStatus:
    "VERIFIED" | "PENDING" | "REJECTED" | "SUSPENDED";
  readonly reservationStatus: string;
  readonly fulfillmentStatus: FulfillmentStatus;
  readonly isHeld: boolean;
  readonly isDesignatedCollector: boolean;
  readonly isAssignedOperator: boolean;
  readonly purpose: GrantPurpose;
  readonly grant: {
    readonly exists: boolean;
    readonly authorizedUserId: string;
    readonly purpose: GrantPurpose;
    readonly revokedAt: Date | null;
    readonly expiresAt: Date;
    readonly hasConsentRecord: boolean;
  } | null;
  readonly now: Date;
}

export function decideDisclosure(
  ctx: DisclosureContext,
): "ALLOW" | "ACCESS_GRANT_INVALID" | "FULFILLMENT_ON_HOLD" | "FORBIDDEN" {
  if (!ctx.callerIsPartyOfFulfillment) return "FORBIDDEN";
  if (ctx.isHeld) return "FULFILLMENT_ON_HOLD";
  const grant = ctx.grant;
  if (
    !ctx.callerAccountActive ||
    !ctx.callerMembershipActive ||
    !ctx.callerRoleAllowed ||
    ctx.organizationStatus !== "VERIFIED" ||
    ctx.reservationStatus !== "ACCEPTED" ||
    !grant?.exists ||
    grant.authorizedUserId !== ctx.callerUserId ||
    grant.purpose !== ctx.purpose ||
    !grant.hasConsentRecord ||
    grant.revokedAt !== null ||
    !Number.isFinite(ctx.now.getTime()) ||
    !Number.isFinite(grant.expiresAt.getTime()) ||
    grant.expiresAt <= ctx.now
  ) {
    return "ACCESS_GRANT_INVALID";
  }
  switch (ctx.purpose) {
    case "SELF_PICKUP_ADDRESS":
      return ctx.isDesignatedCollector &&
        ["COLLECTOR_DESIGNATED", "PICKUP_CONFIRMED"].includes(
          ctx.fulfillmentStatus,
        )
        ? "ALLOW"
        : "ACCESS_GRANT_INVALID";
    case "DELIVERY_PICKUP_ADDRESS":
      return ctx.isAssignedOperator &&
        ["OPERATOR_ACCEPTED", "PICKUP_CONFIRMED"].includes(
          ctx.fulfillmentStatus,
        )
        ? "ALLOW"
        : "ACCESS_GRANT_INVALID";
    case "DELIVERY_DROPOFF_ADDRESS":
      return ctx.isAssignedOperator && ctx.fulfillmentStatus === "PICKED_UP"
        ? "ALLOW"
        : "ACCESS_GRANT_INVALID";
  }
}
