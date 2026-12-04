import { AppError, forbidden } from "@pantryloop/backend-common";
import {
  decideDisclosure,
  type GrantPurpose,
} from "../domain/grant-decision.ts";
import { activeMemberships } from "../infrastructure/prisma/repositories.ts";
import { Prisma } from "../infrastructure/prisma/generated/client.ts";
import { FulfillmentService, statusSchema } from "./fulfillment-service.ts";
import * as errors from "../presentation/errors.ts";

export async function discloseLocation(
  service: FulfillmentService,
  actor: { userId: string; platformAdmin: boolean },
  id: string,
  task: boolean,
  correlationId: string,
): Promise<unknown> {
  const access = await service.access(actor);
  const audit = async (
    target: {
      resource: string;
      grantId: string | null;
      purpose?: GrantPurpose;
    },
    outcome: "DISCLOSED" | "DENIED",
    reasonCode?: string,
  ) =>
    service.uow.run(async ({ tx, audit: writer }) => {
      const deniedAttemptCount =
        outcome === "DENIED"
          ? (await tx.auditEvent.count({
              where: {
                actor: actor.userId,
                resource: target.resource,
                action: "fulfillment.disclosure",
                outcome: "DENIED",
                metadata: {
                  path: ["grantId"],
                  equals: target.grantId ?? Prisma.JsonNull,
                },
              },
            })) + 1
          : undefined;
      await writer.record({
        actor: actor.userId,
        action: "fulfillment.disclosure",
        resource: target.resource,
        outcome,
        correlationId,
        metadata: {
          grantId: target.grantId,
          ...(target.purpose ? { purpose: target.purpose } : {}),
          ...(reasonCode ? { reasonCode } : {}),
          ...(deniedAttemptCount ? { deniedAttemptCount } : {}),
        },
      });
    });
  const context = await service.uow
    .run(async ({ repositories }) => {
      const row = task
        ? await repositories.fulfillments.task(access, id)
        : await repositories.fulfillments.byReservation(access, id);
      const purpose: GrantPurpose = task
        ? row.status === "PICKED_UP"
          ? "DELIVERY_DROPOFF_ADDRESS"
          : "DELIVERY_PICKUP_ADDRESS"
        : "SELF_PICKUP_ADDRESS";
      const grant = await repositories
        .forScope(repositories.fulfillments.scope(access, row))
        .grants.latest(purpose, actor.userId);
      return { row, grant, purpose };
    })
    .catch(async (error: unknown) => {
      if (error instanceof AppError && error.code === "NOT_FOUND")
        await audit({ resource: id, grantId: null }, "DENIED", "NOT_FOUND");
      throw error;
    });
  const target = {
    resource: context.row.id,
    grantId: context.grant?.id ?? null,
    purpose: context.purpose,
  };
  try {
    const { row, grant, purpose } = context;
    const [liveAccess, reservation] = await Promise.all([
      service.access(actor),
      service.options.clients.reservation(row.donationId),
    ]);
    const membership = activeMemberships(liveAccess).find(
      (m) => m.organizationId === grant?.organizationId,
    );
    const roleAllowed =
      purpose === "SELF_PICKUP_ADDRESS"
        ? ["NGO_ADMIN", "NGO_STAFF"].includes(membership?.role ?? "")
        : membership?.role === "DELIVERY_OPERATOR";
    const decision = decideDisclosure({
      callerUserId: actor.userId,
      callerIsPartyOfFulfillment: true,
      callerAccountActive: true,
      callerMembershipActive: membership !== undefined,
      callerRoleAllowed: roleAllowed,
      organizationStatus: membership ? "VERIFIED" : "SUSPENDED",
      reservationStatus:
        reservation?.reservationId === row.reservationId
          ? reservation.status
          : "ABSENT",
      fulfillmentStatus: statusSchema.parse(row.status),
      isHeld: row.isHeld,
      isDesignatedCollector: row.collectorUserId === actor.userId,
      isAssignedOperator:
        row.deliveryTask?.assignments[0]?.operatorUserId === actor.userId,
      purpose,
      now: service.now(),
      grant: grant
        ? {
            exists: true,
            authorizedUserId: grant.authorizedUserId,
            purpose,
            revokedAt: grant.revokedAt,
            expiresAt: grant.expiresAt,
            hasConsentRecord: !!grant.consentRecord,
          }
        : null,
    });
    if (decision === "FULFILLMENT_ON_HOLD") throw errors.fulfillmentOnHold();
    if (decision === "FORBIDDEN") throw forbidden();
    if (decision !== "ALLOW" || !grant) throw errors.accessGrantInvalid();
    // Never cache the owner's private response. Recheck the grant immediately before the owner call.
    const current = await service.options.prisma.locationAccessGrant.findFirst({
      where: {
        id: grant.id,
        authorizedUserId: actor.userId,
        revokedAt: null,
        expiresAt: { gt: service.now() },
        fulfillment: { isHeld: false, status: row.status },
      },
    });
    if (!current) throw errors.accessGrantInvalid();
    const details =
      purpose === "DELIVERY_DROPOFF_ADDRESS"
        ? await service.options.clients.privateDropoff(
            row.ngoOrganizationId,
            grant.id,
          )
        : await service.options.clients.privatePickup(row.donationId, grant.id);
    await audit(target, "DISCLOSED");
    return details;
  } catch (error) {
    const reason =
      error !== null &&
      typeof error === "object" &&
      "code" in error &&
      typeof error.code === "string"
        ? error.code
        : "UPSTREAM_UNAVAILABLE";
    await audit(target, "DENIED", reason);
    throw error;
  }
}
