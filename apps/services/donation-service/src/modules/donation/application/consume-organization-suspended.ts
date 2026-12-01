import { z } from "zod";
import type { EventEnvelope } from "@pantryloop/contracts";
import {
  ORGANIZATION_ACTOR,
  SUPPORTED_CONSUMED_SCHEMA_VERSION,
  logOutcome,
  parsePayload,
  recordInbox,
  type ConsumeOutcome,
  type ConsumerDeps,
} from "./consumer-common.ts";
import { lockAndReadDonation, placeHoldInTransaction } from "./place-hold.ts";

export const organizationEventSchema = z.object({
  organizationId: z.uuid(),
});

/**
 * Consumes `OrganizationSuspended` (FR-083, AC-022). In one transaction it records the inbox row and, for every
 * PUBLISHED or PAUSED donation of the organization (locked in id order), places an `ORGANIZATION_SUSPENDED` Hold
 * and emits `DonationPaused` (pause kind HOLD) once. Listing and availability status do not change, so a
 * RESERVED donation keeps its reservation and is only marked not Reservable. A donation that already carries
 * the Hold is skipped, so a replay changes nothing.
 */
export async function consumeOrganizationSuspended(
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
  const payload = parsePayload(organizationEventSchema, event);
  const now = (deps.now ?? (() => new Date()))();

  return deps.uow.run(async (ctx) => {
    if (!(await recordInbox(ctx.tx, event.eventId, now))) {
      return { outcome: "IGNORED", reason: "DUPLICATE" } as const;
    }
    const ids =
      await ctx.repositories.donations.listIdsByOrganizationForInternal(
        payload.organizationId,
      );
    let affected = 0;
    let highestVersion = 0;
    for (const id of ids) {
      const row = await lockAndReadDonation(ctx, id);
      if (
        row === null ||
        (row.listingStatus !== "PUBLISHED" && row.listingStatus !== "PAUSED")
      ) {
        continue;
      }
      const placed = await placeHoldInTransaction(ctx, row, {
        kind: "ORGANIZATION_SUSPENDED",
        reasonCode: "ORGANIZATION_SUSPENDED",
        actor: ORGANIZATION_ACTOR,
        placedByUserId: null,
        correlationId: event.correlationId,
        causationId: event.eventId,
        now,
        emit: "ALWAYS",
      });
      if (placed.placed) {
        affected += 1;
        highestVersion = Math.max(highestVersion, placed.aggregateVersion);
      }
    }
    if (affected === 0) {
      return { outcome: "IGNORED", reason: "ALREADY_APPLIED" } as const;
    }
    return {
      outcome: "APPLIED",
      aggregateVersion: highestVersion,
      affected,
    } as const;
  });
}
