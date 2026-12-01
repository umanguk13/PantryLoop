import type { EventEnvelope } from "@pantryloop/contracts";
import { decideReservation } from "../domain/reservation-saga.ts";
import { buildReservationRejectedByDonation } from "../../../messaging/events.ts";
import {
  RESERVATION_ACTOR,
  SUPPORTED_CONSUMED_SCHEMA_VERSION,
  donationReservedSchema,
  logOutcome,
  parsePayload,
  recordInbox,
  type ConsumeOutcome,
  type ConsumerDeps,
} from "./consumer-common.ts";

/**
 * Consumes `DonationReserved` (FR-080, AC-020). In one transaction it records the inbox row, locks the donation
 * row, applies the pure saga decision on the authoritative row, and either sets RESERVED (storing the
 * reservation id and appending status history) or leaves the donation unchanged and emits
 * `ReservationRejectedByDonation`. A stale `validatedDonationVersion` is a rejection (VERSION_MISMATCH), not a
 * silent drop, so Reservation can release its side. Unknown donations, replays of an already-applied
 * reservation and unsupported schema versions are ignored.
 */
export async function consumeDonationReserved(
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
  const payload = parsePayload(donationReservedSchema, event);
  const now = (deps.now ?? (() => new Date()))();

  return deps.uow.run(async ({ tx, repositories, audit, outbox }) => {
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
    if (
      row.availabilityStatus === "RESERVED" &&
      row.reservationId === payload.reservationId
    ) {
      return { outcome: "IGNORED", reason: "ALREADY_APPLIED" } as const;
    }

    const holds = await repositories.holds.listActiveForInternal(row.id);
    const decision = decideReservation(
      {
        version: row.aggregateVersion,
        listingStatus: row.listingStatus,
        availabilityStatus: row.availabilityStatus,
        activeHolds: holds.map((hold) => hold.kind),
        // A missing deadline or quantity cannot be reserved: fail closed.
        collectionDeadline: row.collectionDeadlineAt ?? new Date(0),
        currentQuantity:
          row.currentQuantity === null ? 0 : Number(row.currentQuantity),
      },
      payload,
      now,
    );

    if (decision.outcome === "REJECTED") {
      await outbox.add(
        buildReservationRejectedByDonation(
          {
            donationId: row.id,
            reservationId: payload.reservationId,
            aggregateVersion: row.aggregateVersion,
            reasonCode: decision.reasonCode,
          },
          {
            correlationId: event.correlationId,
            causationId: event.eventId,
            occurredAt: now.toISOString(),
          },
        ),
      );
      return {
        outcome: "REJECTED",
        reasonCode: decision.reasonCode,
      } as const;
    }

    const updated = await repositories.donations.updateForInternal(
      row.id,
      row.aggregateVersion,
      { availabilityStatus: "RESERVED", reservationId: payload.reservationId },
    );
    if (updated === null) {
      // Cannot happen under the row lock. Roll back so the delivery is retried.
      throw new Error("Donation changed while holding its row lock");
    }
    await repositories.history.appendStatusChangeForInternal(
      row.id,
      {
        fromAvailabilityStatus: row.availabilityStatus,
        toAvailabilityStatus: updated.availabilityStatus,
        reasonCode: "RESERVATION_CREATED",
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
        reasonCode: "RESERVATION_CREATED",
      },
    });
    return {
      outcome: "APPLIED",
      aggregateVersion: updated.aggregateVersion,
    } as const;
  });
}
