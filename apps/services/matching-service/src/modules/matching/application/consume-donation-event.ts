import type { EventEnvelope } from "@pantryloop/contracts";
import {
  donationIdOf,
  isDonationEventType,
  mapDonationEvent,
  validateDonationEventPayload,
} from "../infrastructure/adapters/donation-event-mapper.ts";
import { MATCHING_INBOX_CONSUMER } from "../infrastructure/inbox/inbox-checker.ts";
import { lockDonationProjection } from "../infrastructure/prisma/projection-lock.ts";
import type { MatchingUnitOfWork } from "../infrastructure/prisma/repositories.ts";
import {
  EVENT_CONSUMER_ACTOR,
  EventSchemaInvalidError,
  NonRetryableEventError,
  type ConsumeOutcome,
  type ProjectionOutcome,
} from "./consume-event-common.ts";

export interface ConsumeDonationEventDeps {
  readonly uow: MatchingUnitOfWork;
}

/**
 * Applies one Donation event to `DonationProjection` (FR-003, FR-005, FR-006, EVT-001 to EVT-003, EVT-006).
 * `correlationId` is the value of the AMQP `correlationId` header. It is written to the audit record, and so
 * to the `AuditEventRecorded` event that record emits.
 *
 * Throws `EventSchemaInvalidError` before any database access when the payload does not match its schema.
 */
export async function consumeDonationEvent(
  deps: ConsumeDonationEventDeps,
  event: EventEnvelope,
  correlationId: string,
): Promise<ConsumeOutcome> {
  if (!isDonationEventType(event.eventType)) {
    throw new NonRetryableEventError(
      "EVENT_TYPE_UNSUPPORTED",
      "Not a donation event type consumed by matching-service",
    );
  }
  const check = validateDonationEventPayload(
    event.eventType,
    event.schemaVersion,
    event.payload,
  );
  if (!check.valid)
    throw new EventSchemaInvalidError(event.eventType, check.errors);
  const donationId = donationIdOf(event.payload);
  return deps.uow.run(async (ctx): Promise<ConsumeOutcome> => {
    if (!(await ctx.inbox.claim(event.eventId, MATCHING_INBOX_CONSUMER))) {
      return { outcome: "DUPLICATE" };
    }
    await lockDonationProjection(ctx.tx, donationId);
    const repository = ctx.repositories.donationProjections;
    const mapped = mapDonationEvent(
      event,
      await repository.findById(donationId),
    );
    let result: ProjectionOutcome;
    if (mapped.kind === "needs-snapshot") {
      result = {
        outcome: "NEEDS_SNAPSHOT",
        reason: mapped.reason,
        aggregateVersion: mapped.aggregateVersion,
      };
    } else {
      const { applied } = await repository.upsertIfNewer(mapped.record);
      result = {
        outcome: applied ? "APPLIED" : "STALE",
        aggregateVersion: mapped.record.aggregateVersion,
      };
    }
    await ctx.audit.record({
      actor: EVENT_CONSUMER_ACTOR,
      action: "PROJECTION_EVENT_APPLIED",
      resource: `donation_projection:${donationId}`,
      outcome: result.outcome,
      correlationId,
      metadata: {
        eventId: event.eventId,
        eventType: event.eventType,
        projectionKind: "donation",
        donationId,
        aggregateVersion: result.aggregateVersion,
      },
    });
    return result;
  });
}
