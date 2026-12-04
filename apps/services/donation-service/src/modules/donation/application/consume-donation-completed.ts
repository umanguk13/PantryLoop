import type { EventEnvelope } from "@pantryloop/contracts";
import {
  FULFILLMENT_ACTOR,
  SUPPORTED_CONSUMED_SCHEMA_VERSION,
  donationCompletedSchema,
  logOutcome,
  parsePayload,
  recordInbox,
  type ConsumeOutcome,
  type ConsumerDeps,
} from "./consumer-common.ts";

/**
 * Consumes `DonationCompleted` (FR-082, AC-021). A RESERVED donation becomes COMPLETED, which is terminal: the
 * reservation id is kept as the record of what completed it. A donation that is not RESERVED, an unknown
 * donation, a reservation id that differs from the stored one (when the event carries one) and a duplicate
 * event are ignored.
 */
export async function consumeDonationCompleted(
  deps: ConsumerDeps,
  event: EventEnvelope,
): Promise<ConsumeOutcome> {
  const result = await run(deps, event);
  logOutcome(deps.logger, event, result);
  return result;
}

async function run(
  deps: ConsumerDeps,
  event: EventEnvelope,
): Promise<ConsumeOutcome> {
  if (event.schemaVersion !== SUPPORTED_CONSUMED_SCHEMA_VERSION) {
    return { outcome: "IGNORED", reason: "UNSUPPORTED_SCHEMA_VERSION" };
  }
  const payload = parsePayload(donationCompletedSchema, event);
  const now = (deps.now ?? (() => new Date()))();

  return deps.uow.run(async ({ tx, repositories, audit }) => {
    if (!(await recordInbox(tx, event.eventId, now))) {
      return { outcome: "IGNORED", reason: "DUPLICATE" } as const;
    }
    const locked = await tx.$queryRaw<
      { id: string }[]
    >`SELECT id::text AS id FROM "donation"."donation" WHERE id = ${payload.donationId}::uuid FOR UPDATE`;
    if (locked.length === 0) {
      return { outcome: "IGNORED", reason: "UNKNOWN_DONATION" } as const;
    }
    const row = await repositories.donations.findByIdForInternal(
      payload.donationId,
    );
    if (row === null) {
      return { outcome: "IGNORED", reason: "UNKNOWN_DONATION" } as const;
    }
    if (row.availabilityStatus !== "RESERVED") {
      return { outcome: "IGNORED", reason: "NOT_RESERVED" } as const;
    }
    if (
      payload.reservationId !== undefined &&
      row.reservationId !== payload.reservationId
    ) {
      return { outcome: "IGNORED", reason: "RESERVATION_MISMATCH" } as const;
    }

    const updated = await repositories.donations.updateForInternal(
      row.id,
      row.aggregateVersion,
      { availabilityStatus: "COMPLETED" },
    );
    if (updated === null) {
      throw new Error("Donation changed while holding its row lock");
    }
    await repositories.history.appendStatusChangeForInternal(
      row.id,
      {
        fromAvailabilityStatus: row.availabilityStatus,
        toAvailabilityStatus: updated.availabilityStatus,
        reasonCode: "DONATION_COMPLETED",
      },
      FULFILLMENT_ACTOR,
    );
    await audit.record({
      actor: FULFILLMENT_ACTOR,
      action: "AVAILABILITY_CHANGED",
      resource: `donation:${row.id}`,
      outcome: "SUCCESS",
      correlationId: event.correlationId,
      metadata: {
        donationId: row.id,
        donorOrganizationId: row.donorOrganizationId,
        aggregateVersion: updated.aggregateVersion,
        availabilityStatus: updated.availabilityStatus,
        ...(row.reservationId === null
          ? {}
          : { reservationId: row.reservationId }),
        reasonCode: "DONATION_COMPLETED",
      },
    });
    return {
      outcome: "APPLIED",
      aggregateVersion: updated.aggregateVersion,
    } as const;
  });
}
