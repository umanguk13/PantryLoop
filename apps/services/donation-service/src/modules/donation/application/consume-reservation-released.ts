import type { EventEnvelope } from "@pantryloop/contracts";
import {
  RESERVATION_ACTOR,
  SUPPORTED_CONSUMED_SCHEMA_VERSION,
  logOutcome,
  parsePayload,
  recordInbox,
  reservationReleasedSchema,
  type ConsumeOutcome,
  type ConsumerDeps,
} from "./consumer-common.ts";

export const RESERVATION_RELEASE_EVENT_TYPES = [
  "ReservationCancelled",
  "ReservationExpired",
] as const;

const REASON_CODE: Readonly<Record<string, string>> = {
  ReservationCancelled: "RESERVATION_CANCELLED",
  ReservationExpired: "RESERVATION_EXPIRED",
};

/**
 * Consumes `ReservationCancelled` and `ReservationExpired` (FR-081, AC-021). When the donation is RESERVED and
 * its stored reservation id equals the event's, availability returns to AVAILABLE and the reservation id is
 * cleared. Only those two columns change, so every content field stays as it was. A different reservation id,
 * a donation that is not RESERVED, an unknown donation and a duplicate event are ignored.
 */
export async function consumeReservationReleased(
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
  const payload = parsePayload(reservationReleasedSchema, event);
  const now = (deps.now ?? (() => new Date()))();
  const reasonCode = REASON_CODE[event.eventType] ?? "RESERVATION_RELEASED";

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
    if (row.reservationId !== payload.reservationId) {
      return { outcome: "IGNORED", reason: "RESERVATION_MISMATCH" } as const;
    }

    const updated = await repositories.donations.updateForInternal(
      row.id,
      row.aggregateVersion,
      { availabilityStatus: "AVAILABLE", reservationId: null },
    );
    if (updated === null) {
      throw new Error("Donation changed while holding its row lock");
    }
    await repositories.history.appendStatusChangeForInternal(
      row.id,
      {
        fromAvailabilityStatus: row.availabilityStatus,
        toAvailabilityStatus: updated.availabilityStatus,
        reasonCode,
      },
      RESERVATION_ACTOR,
    );
    await audit.record({
      actor: RESERVATION_ACTOR,
      action: "AVAILABILITY_CHANGED",
      resource: `donation:${row.id}`,
      outcome: "SUCCESS",
      correlationId: event.correlationId,
      metadata: {
        donationId: row.id,
        donorOrganizationId: row.donorOrganizationId,
        aggregateVersion: updated.aggregateVersion,
        availabilityStatus: updated.availabilityStatus,
        reservationId: payload.reservationId,
        reasonCode,
      },
    });
    return {
      outcome: "APPLIED",
      aggregateVersion: updated.aggregateVersion,
    } as const;
  });
}
