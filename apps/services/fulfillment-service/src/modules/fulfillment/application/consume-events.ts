import { z } from "zod";
import type { EventEnvelope } from "@pantryloop/contracts";
import { FulfillmentService, modeSchema } from "./fulfillment-service.ts";
import { partyInclude } from "../infrastructure/prisma/repositories.ts";

const uuid = z.uuid();
const payloadSchema = z.object({
  reservationId: uuid.optional(),
  donationId: uuid.optional(),
  ngoOrganizationId: uuid.optional(),
  donorOrganizationId: uuid.optional(),
  organizationId: uuid.optional(),
  userId: uuid.optional(),
  fulfillmentMode: modeSchema.optional(),
  aggregateVersion: z.number().int().positive().optional(),
  consentPolicyVersion: z.string().min(1).optional(),
  consentRecordId: uuid.optional(),
  action: z.enum(["ADDED", "REMOVED", "LEFT", "ROLE_CHANGED"]).optional(),
  role: z.string().optional(),
});
const acceptedSchema = payloadSchema.required({
  reservationId: true,
  donationId: true,
  ngoOrganizationId: true,
  donorOrganizationId: true,
  fulfillmentMode: true,
  aggregateVersion: true,
});
const consumerName = "fulfillment-service";
const terminal = ["COMPLETED", "CANCELLED", "FAILED_DELIVERY"];
const afterCustody = [
  "HANDED_OVER",
  "PICKED_UP",
  "DELIVERED",
  "RECEIPT_CONFIRMED",
];
const systemActor = {
  userId: "00000000-0000-0000-0000-000000000001",
  platformAdmin: true,
};
const acceptedEvents = new Set([
  "ReservationAccepted",
  "PickupDetailsAuthorized",
  "ReservationCancelled",
  "ReservationExpired",
  "DonationCancelled",
  "DonationPaused",
  "OrganizationSuspended",
  "MembershipChanged",
]);

export async function consumeFulfillmentEvent(
  service: FulfillmentService,
  event: EventEnvelope,
): Promise<void> {
  if (!acceptedEvents.has(event.eventType))
    throw new Error("Unsupported fulfillment input event.");
  if (
    await service.options.prisma.inbox.findUnique({
      where: {
        eventId_consumer: { eventId: event.eventId, consumer: consumerName },
      },
    })
  )
    return;
  const p = payloadSchema.parse(event.payload);
  const expectedProducer = event.eventType.startsWith("Donation")
    ? "donation-service"
    : ["MembershipChanged", "OrganizationSuspended"].includes(event.eventType)
      ? "organization-service"
      : "reservation-service";
  const expectedAggregate = event.eventType.startsWith("Donation")
    ? p.donationId
    : event.eventType === "OrganizationSuspended"
      ? p.organizationId
      : event.eventType === "MembershipChanged"
        ? undefined
        : p.reservationId;
  if (
    event.producer !== expectedProducer ||
    (expectedAggregate !== undefined && expectedAggregate !== event.aggregateId)
  ) {
    throw new Error("Source event identity does not match its contract.");
  }
  const donation =
    event.eventType === "ReservationAccepted"
      ? await service.options.clients.donation(
          acceptedSchema.parse(event.payload).donationId,
        )
      : null;
  if (
    donation &&
    (donation.donorOrganizationId !== p.donorOrganizationId ||
      donation.donationId !== p.donationId)
  )
    throw new Error("Reservation parties do not match the donation snapshot.");
  await service.uow.run(async ({ tx, audit }) => {
    const recorded = await tx.inbox.createMany({
      data: [{ eventId: event.eventId, consumer: consumerName }],
      skipDuplicates: true,
    });
    if (!recorded.count) return;
    // Independent reservation facts must survive an authorization arriving before acceptance.
    const membershipEvent = event.eventType === "MembershipChanged";
    const checkpointId = membershipEvent
      ? uuid.parse(p.userId)
      : event.aggregateId;
    const source = `${event.producer}:${event.eventType}${membershipEvent ? `:${uuid.parse(p.organizationId)}` : ""}`;
    const incomingVersion = p.aggregateVersion ?? 0;
    const occurredAt = new Date(event.occurredAt);
    if (!Number.isFinite(occurredAt.getTime()))
      throw new Error("Invalid source event time.");
    const checkpoint = await tx.sourceEventCheckpoint.findUnique({
      where: { source_aggregateId: { source, aggregateId: checkpointId } },
    });
    if (
      checkpoint &&
      (incomingVersion > 0 && checkpoint.version > 0
        ? incomingVersion <= checkpoint.version
        : occurredAt <= checkpoint.occurredAt)
    )
      return;
    const aggregateSource = `${event.producer}:aggregate${membershipEvent ? `:${uuid.parse(p.organizationId)}` : ""}`;
    const aggregate = await tx.sourceEventCheckpoint.findUnique({
      where: {
        source_aggregateId: {
          source: aggregateSource,
          aggregateId: checkpointId,
        },
      },
    });
    const independentFact = [
      "ReservationAccepted",
      "PickupDetailsAuthorized",
    ].includes(event.eventType);
    const olderThanAggregate =
      aggregate !== null &&
      (incomingVersion > 0 && aggregate.version > 0
        ? incomingVersion <= aggregate.version
        : occurredAt <= aggregate.occurredAt);
    if (olderThanAggregate && !independentFact) return;
    if (!olderThanAggregate)
      await tx.sourceEventCheckpoint.upsert({
        where: {
          source_aggregateId: {
            source: aggregateSource,
            aggregateId: checkpointId,
          },
        },
        create: {
          source: aggregateSource,
          aggregateId: checkpointId,
          version: incomingVersion,
          occurredAt,
        },
        update: { version: incomingVersion, occurredAt },
      });
    await tx.sourceEventCheckpoint.upsert({
      where: { source_aggregateId: { source, aggregateId: checkpointId } },
      create: {
        source,
        aggregateId: checkpointId,
        version: incomingVersion,
        occurredAt,
      },
      update: { version: incomingVersion, occurredAt },
    });
    if (event.eventType === "PickupDetailsAuthorized") {
      const reservationId = uuid.parse(p.reservationId);
      await tx.pickupAuthorization.upsert({
        where: { reservationId },
        create: {
          reservationId,
          policyVersion: z.string().min(1).parse(p.consentPolicyVersion),
          authorizedAt: occurredAt,
          consentReferenceId: p.consentRecordId ?? null,
        },
        update: {
          policyVersion: z.string().min(1).parse(p.consentPolicyVersion),
          authorizedAt: occurredAt,
          consentReferenceId: p.consentRecordId ?? null,
        },
      });
      return;
    }
    if (event.eventType === "ReservationAccepted") {
      const accepted = acceptedSchema.parse(event.payload);
      if (!donation) throw new Error("Missing donation snapshot.");
      const cancelled = await tx.sourceEventCheckpoint.findFirst({
        where: {
          source: {
            in: [
              `${event.producer}:ReservationCancelled`,
              `${event.producer}:ReservationExpired`,
            ],
          },
          aggregateId: event.aggregateId,
        },
      });
      const donationCancelled = await tx.sourceEventCheckpoint.findFirst({
        where: {
          source: { endsWith: ":DonationCancelled" },
          aggregateId: accepted.donationId,
        },
      });
      if (
        cancelled ||
        donationCancelled ||
        (await tx.fulfillment.findUnique({
          where: { reservationId: accepted.reservationId },
        }))
      )
        return;
      const paused = await tx.sourceEventCheckpoint.findFirst({
        where: {
          source: { endsWith: ":DonationPaused" },
          aggregateId: accepted.donationId,
        },
      });
      const row = await tx.fulfillment.create({
        data: {
          reservationId: accepted.reservationId,
          donationId: accepted.donationId,
          ngoOrganizationId: accepted.ngoOrganizationId,
          donorOrganizationId: accepted.donorOrganizationId,
          fulfillmentMode: accepted.fulfillmentMode,
          status:
            accepted.fulfillmentMode === "NGO_SELF_PICKUP"
              ? "CREATED"
              : "TASK_OPEN",
          reservedQuantity: donation.quantity,
          unitCode: donation.unitCode,
          donationPaused: paused !== null,
          isHeld: paused !== null,
          foodSummary: donation.foodSummary ?? null,
          pickupLocality: donation.pickupLocality ?? null,
          collectionDeadline: donation.collectionDeadline
            ? new Date(donation.collectionDeadline)
            : null,
          ...(accepted.fulfillmentMode === "DELIVERY_PARTNER"
            ? { deliveryTask: { create: {} } }
            : {}),
        },
        include: partyInclude,
      });
      await tx.fulfillmentStatusHistory.create({
        data: {
          fulfillmentId: row.id,
          fromStatus: null,
          toStatus: row.status,
          actor: event.producer,
          occurredAt: service.now(),
        },
      });
      await audit.record({
        actor: event.producer,
        action: "fulfillment.created",
        resource: row.id,
        outcome: "SUCCESS",
        correlationId: event.correlationId,
      });
      if (row.deliveryTask)
        await service.emit(
          tx,
          "DeliveryTaskCreated",
          row,
          {
            taskId: row.deliveryTask.id,
            fulfillmentId: row.id,
            donationId: row.donationId,
            occurredAt: service.now().toISOString(),
          },
          event.correlationId,
          event.eventId,
        );
      return;
    }
    if (
      event.eventType === "MembershipChanged" &&
      !["REMOVED", "LEFT", "ROLE_CHANGED"].includes(p.action ?? "")
    )
      return;
    const rows = await tx.fulfillment.findMany({
      where: {
        status: { notIn: terminal },
        ...(["ReservationCancelled", "ReservationExpired"].includes(
          event.eventType,
        )
          ? { reservationId: uuid.parse(p.reservationId) }
          : event.eventType.startsWith("Donation")
            ? { donationId: uuid.parse(p.donationId) }
            : {
                OR: [
                  { ngoOrganizationId: uuid.parse(p.organizationId) },
                  { donorOrganizationId: uuid.parse(p.organizationId) },
                  {
                    deliveryTask: {
                      assignments: {
                        some: {
                          partnerOrgId: uuid.parse(p.organizationId),
                          endedAt: null,
                        },
                      },
                    },
                  },
                ],
              }),
      },
      include: partyInclude,
    });
    for (const row of rows) {
      const ctx = service.context(
        tx,
        { actor: systemActor, memberships: [] },
        row,
        event.correlationId,
      );
      if (event.eventType === "DonationPaused") {
        await tx.fulfillment.update({
          where: { id: row.id },
          data: {
            donationPaused: true,
            isHeld: true,
            version: { increment: 1 },
          },
        });
        ctx.row = {
          ...row,
          donationPaused: true,
          isHeld: true,
          version: row.version + 1,
        };
        await service.revoke(ctx, "DONATION_PAUSED");
      } else if (
        [
          "ReservationCancelled",
          "ReservationExpired",
          "DonationCancelled",
        ].includes(event.eventType)
      ) {
        if (afterCustody.includes(row.status)) {
          await service.openIncident(
            ctx,
            "UPSTREAM_CANCELLED_AFTER_CUSTODY",
            "Upstream cancellation after custody.",
            systemActor.userId,
          );
        } else {
          await service.change(
            ctx,
            "cancelUpstream",
            event.producer,
            event.eventType,
          );
          await service.endAssignments(ctx, "CANCELLED");
          await service.revoke(ctx, "CANCELLED");
        }
      } else {
        const affected =
          event.eventType === "MembershipChanged"
            ? uuid.parse(p.userId)
            : undefined;
        const current = row.deliveryTask?.assignments[0];
        const roleChanged =
          event.eventType === "MembershipChanged" &&
          p.action === "ROLE_CHANGED";
        const operatorAffected =
          current &&
          (!roleChanged || p.role !== "DELIVERY_OPERATOR") &&
          (affected
            ? current.operatorUserId === affected &&
              current.partnerOrgId === p.organizationId
            : current.partnerOrgId === p.organizationId);
        const collectorAffected =
          row.collectorUserId !== null &&
          (!roleChanged ||
            !["NGO_ADMIN", "NGO_STAFF"].includes(p.role ?? "")) &&
          (affected
            ? row.collectorUserId === affected &&
              row.ngoOrganizationId === p.organizationId
            : row.ngoOrganizationId === p.organizationId);
        if (affected && !operatorAffected && !collectorAffected) {
          if (roleChanged) continue;
          await service.revoke(ctx, "MEMBERSHIP_CHANGED", affected);
          continue;
        }
        await service.revoke(
          ctx,
          event.eventType === "MembershipChanged"
            ? "MEMBERSHIP_CHANGED"
            : "ORGANIZATION_SUSPENDED",
          affected,
        );
        if (operatorAffected)
          await service.endAssignments(ctx, "OPERATOR_UNAVAILABLE");
        if (
          ["TASK_ASSIGNED", "OPERATOR_ACCEPTED"].includes(row.status) &&
          operatorAffected
        ) {
          await service.change(ctx, "adminUnassign", event.producer);
        } else if (row.status === "COLLECTOR_DESIGNATED" && collectorAffected) {
          await service.change(
            ctx,
            "removeCollector",
            event.producer,
            undefined,
            { collectorUserId: null },
          );
        } else if (["PICKUP_CONFIRMED", ...afterCustody].includes(row.status)) {
          await service.openIncident(
            ctx,
            "OPERATOR_UNAVAILABLE",
            "A participating account or organization became unavailable.",
            systemActor.userId,
          );
        }
      }
      await audit.record({
        actor: event.producer,
        action: `fulfillment.${event.eventType}`,
        resource: row.id,
        outcome: "SUCCESS",
        correlationId: event.correlationId,
      });
    }
  });
}
