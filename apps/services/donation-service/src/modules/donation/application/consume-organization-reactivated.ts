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
import { organizationEventSchema } from "./consume-organization-suspended.ts";
import { lockAndReadDonation } from "./place-hold.ts";
import { releaseHoldInTransaction } from "./release-hold.ts";

/**
 * Consumes `OrganizationReactivated` (FR-084, AC-022). Releases the `ORGANIZATION_SUSPENDED` Hold of every
 * donation of the organization and emits `DonationUpdated` for each donation whose Reservable state changed.
 * It releases only that Hold kind: a `FOOD_SAFETY_CONCERN` or `ADMIN_MODERATION` Hold on the same donation stays
 * active and the donation stays not Reservable (FR-087, FR-088).
 */
export async function consumeOrganizationReactivated(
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
      if (row === null) continue;
      const released = await releaseHoldInTransaction(ctx, row, {
        kind: "ORGANIZATION_SUSPENDED",
        actor: ORGANIZATION_ACTOR,
        releasedByUserId: null,
        correlationId: event.correlationId,
        causationId: event.eventId,
        now,
        emit: "IF_RESERVABLE_CHANGED",
      });
      if (released.released) {
        affected += 1;
        highestVersion = Math.max(highestVersion, released.aggregateVersion);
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
