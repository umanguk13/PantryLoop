/**
 * Consumer for `DonationUpdated`, `DonationCancelled` and `DonationExpired` (FR-022, FR-023, FR-080,
 * FR-081, EVT-004). Display-only: it never changes a Reservation_Status, never writes status history,
 * audit or outbox rows.
 *
 * In one transaction: record the eventId in the Inbox (a replay stops there), read the stored
 * `aggregateVersion` for the donation from `DonationProjectionCheckpoint`, discard the event when its
 * version is not newer, otherwise store the new version. A stale event is still recorded in the Inbox so
 * its redelivery is a cheap no-op.
 */
import type { EventEnvelope } from "@pantryloop/contracts";
import type { DonationProjectionCheckpointPort } from "../infrastructure/prisma/donation-projection-checkpoint.store.ts";
import type { InboxPort } from "../infrastructure/prisma/inbox.store.ts";
import type { UnitOfWork } from "../infrastructure/prisma/unit-of-work.ts";
import { InvalidConsumedEventError } from "./consume-donation-rejected.ts";

export const DONATION_PROJECTION_CONSUMER =
  "reservation-service.donation-projection";

export const DONATION_PROJECTION_EVENT_TYPES = [
  "DonationUpdated",
  "DonationCancelled",
  "DonationExpired",
] as const;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface DonationProjectionRepositories {
  readonly inbox: InboxPort;
  readonly checkpoints: DonationProjectionCheckpointPort;
}

export type DonationProjectionOutcome = "APPLIED" | "DUPLICATE" | "STALE";

export async function consumeDonationProjection<Tx>(
  uow: Pick<UnitOfWork<DonationProjectionRepositories, Tx>, "run">,
  event: EventEnvelope,
): Promise<DonationProjectionOutcome> {
  if (
    !(DONATION_PROJECTION_EVENT_TYPES as readonly string[]).includes(
      event.eventType,
    )
  ) {
    throw new InvalidConsumedEventError(
      event.eventType,
      "unexpected event type",
    );
  }
  const donationId = event.aggregateId;
  if (!UUID_PATTERN.test(donationId)) {
    throw new InvalidConsumedEventError(
      event.eventType,
      "aggregateId must be a UUID",
    );
  }
  const version = event.payload["aggregateVersion"];
  if (
    typeof version !== "number" ||
    !Number.isInteger(version) ||
    version < 1
  ) {
    throw new InvalidConsumedEventError(
      event.eventType,
      "aggregateVersion must be a positive integer",
    );
  }

  return uow.run(async (ctx) => {
    const { inbox, checkpoints } = ctx.repositories;
    const first = await inbox.tryRecord(
      event.eventId,
      DONATION_PROJECTION_CONSUMER,
    );
    if (!first) return "DUPLICATE";

    const stored = await checkpoints.getVersion(donationId);
    if (stored !== null && version <= stored) return "STALE";

    await checkpoints.saveVersion(donationId, version);
    return "APPLIED";
  });
}
