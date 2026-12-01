import { z } from "zod";
import type { EventEnvelope } from "@pantryloop/contracts";
import {
  FULFILLMENT_ACTOR,
  SUPPORTED_CONSUMED_SCHEMA_VERSION,
  logOutcome,
  parsePayload,
  recordInbox,
  type ConsumeOutcome,
  type ConsumerDeps,
} from "./consumer-common.ts";
import { lockAndReadDonation, placeHoldInTransaction } from "./place-hold.ts";

export const incidentEventSchema = z.object({
  incidentId: z.uuid(),
  donationId: z.uuid(),
});

/**
 * Consumes `IncidentOpened` (FR-085, AC-023). Places a `FOOD_SAFETY_CONCERN` Hold on the named donation and
 * emits `DonationPaused` (pause kind HOLD) unless another Hold was already active. Availability and listing
 * status stay as they were. An unknown donation, or a donation that already carries this Hold, is ignored.
 */
export async function consumeIncidentOpened(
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
  const payload = parsePayload(incidentEventSchema, event);
  const now = (deps.now ?? (() => new Date()))();

  return deps.uow.run(async (ctx) => {
    if (!(await recordInbox(ctx.tx, event.eventId, now))) {
      return { outcome: "IGNORED", reason: "DUPLICATE" } as const;
    }
    const row = await lockAndReadDonation(ctx, payload.donationId);
    if (row === null) {
      return { outcome: "IGNORED", reason: "UNKNOWN_DONATION" } as const;
    }
    const placed = await placeHoldInTransaction(ctx, row, {
      kind: "FOOD_SAFETY_CONCERN",
      reasonCode: "INCIDENT_OPENED",
      actor: FULFILLMENT_ACTOR,
      placedByUserId: null,
      correlationId: event.correlationId,
      causationId: event.eventId,
      now,
      emit: "UNLESS_ALREADY_HELD",
    });
    if (!placed.placed) {
      return { outcome: "IGNORED", reason: "ALREADY_APPLIED" } as const;
    }
    return {
      outcome: "APPLIED",
      aggregateVersion: placed.aggregateVersion,
    } as const;
  });
}
