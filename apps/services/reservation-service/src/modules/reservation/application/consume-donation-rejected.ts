/**
 * Consumer for `ReservationRejectedByDonation` (FR-021, FR-022, EVT-004), the compensation step of the
 * reserve saga.
 *
 * In one transaction: record the eventId in the Inbox, and when the reservation is still `RESERVED`, move
 * it to `REJECTED`, append Status_History (actor `system:donation-service`, the event's reason) and write
 * an Audit_Event. No domain Outbox event is created (the audit writer's `AuditEventRecorded` is the only
 * outbox row). A replayed eventId, or a reservation in any other status, has no effect. The guarded
 * `UPDATE ... WHERE status = 'RESERVED'` is the stale-event protection: the event carries no
 * aggregateVersion, so a late event cannot overwrite a newer reservation status.
 */
import type { EventEnvelope } from "@pantryloop/contracts";
import { PLATFORM_ADMIN_BYPASS } from "../infrastructure/prisma/access.ts";
import type { InboxPort } from "../infrastructure/prisma/inbox.store.ts";
import type { ReservationRepository } from "../infrastructure/prisma/reservation.repository.ts";
import type { StatusHistoryRepository } from "../infrastructure/prisma/status-history.repository.ts";
import type { UnitOfWork } from "../infrastructure/prisma/unit-of-work.ts";

export const DONATION_REJECTED_ACTOR = "system:donation-service";
export const DONATION_REJECTED_CONSUMER =
  "reservation-service.donation-rejected";
export const MAX_REJECTION_REASON_LENGTH = 200;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Repositories this consumer needs inside its transaction. */
export interface DonationRejectedRepositories {
  readonly inbox: InboxPort;
  readonly reservations: Pick<ReservationRepository, "reject">;
  readonly statusHistory: Pick<StatusHistoryRepository, "append">;
}

export type DonationRejectedOutcome = "APPLIED" | "DUPLICATE" | "NO_EFFECT";

/** The event is malformed. Thrown so the message is retried and then dead-lettered, not silently dropped. */
export class InvalidConsumedEventError extends Error {
  constructor(eventType: string, reason: string) {
    super(`Invalid ${eventType} event: ${reason}`);
    this.name = "InvalidConsumedEventError";
  }
}

interface RejectedPayload {
  readonly reservationId: string;
  readonly reason: string;
}

function parsePayload(event: EventEnvelope): RejectedPayload {
  const { reservationId, reason } = event.payload;
  if (typeof reservationId !== "string" || !UUID_PATTERN.test(reservationId)) {
    throw new InvalidConsumedEventError(
      event.eventType,
      "reservationId must be a UUID",
    );
  }
  if (typeof reason !== "string" || reason.length === 0) {
    throw new InvalidConsumedEventError(
      event.eventType,
      "reason must be a non-empty string",
    );
  }
  return {
    reservationId,
    reason: reason.slice(0, MAX_REJECTION_REASON_LENGTH),
  };
}

export async function consumeDonationRejected<Tx>(
  uow: Pick<UnitOfWork<DonationRejectedRepositories, Tx>, "run">,
  event: EventEnvelope,
): Promise<DonationRejectedOutcome> {
  if (event.eventType !== "ReservationRejectedByDonation") {
    throw new InvalidConsumedEventError(
      event.eventType,
      "unexpected event type",
    );
  }
  const { reservationId, reason } = parsePayload(event);

  return uow.run(async (ctx) => {
    const { inbox, reservations, statusHistory } = ctx.repositories;
    const first = await inbox.tryRecord(
      event.eventId,
      DONATION_REJECTED_CONSUMER,
    );
    if (!first) return "DUPLICATE";

    const changed = await reservations.reject(
      PLATFORM_ADMIN_BYPASS,
      reservationId,
    );
    if (changed === 0) return "NO_EFFECT";

    await statusHistory.append(PLATFORM_ADMIN_BYPASS, reservationId, {
      fromStatus: "RESERVED",
      toStatus: "REJECTED",
      actor: DONATION_REJECTED_ACTOR,
      reason,
    });
    await ctx.audit.record({
      actor: DONATION_REJECTED_ACTOR,
      action: "reservation.reject",
      resource: `reservation:${reservationId}`,
      outcome: "SUCCESS",
      correlationId: event.correlationId,
      metadata: {
        reservationId,
        fromStatus: "RESERVED",
        toStatus: "REJECTED",
      },
    });
    return "APPLIED";
  });
}
