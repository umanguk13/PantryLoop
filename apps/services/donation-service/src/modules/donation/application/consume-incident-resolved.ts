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
import { incidentEventSchema } from "./consume-incident-opened.ts";

/**
 * Consumes `IncidentResolved` (FR-087, AC-023). Records the resolution in the status history only. It never
 * releases the `FOOD_SAFETY_CONCERN` Hold, which only a Platform_Admin may release, and it changes neither the
 * donation row nor its version. An unknown donation and a duplicate event are ignored.
 */
export async function consumeIncidentResolved(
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

  return deps.uow.run(async ({ tx, repositories }) => {
    if (!(await recordInbox(tx, event.eventId, now))) {
      return { outcome: "IGNORED", reason: "DUPLICATE" } as const;
    }
    const row = await repositories.donations.findByIdForInternal(
      payload.donationId,
    );
    if (row === null) {
      return { outcome: "IGNORED", reason: "UNKNOWN_DONATION" } as const;
    }
    await repositories.history.appendStatusChangeForInternal(
      row.id,
      {
        fromListingStatus: row.listingStatus,
        toListingStatus: row.listingStatus,
        fromAvailabilityStatus: row.availabilityStatus,
        toAvailabilityStatus: row.availabilityStatus,
        reasonCode: "INCIDENT_RESOLVED",
      },
      FULFILLMENT_ACTOR,
    );
    return {
      outcome: "APPLIED",
      aggregateVersion: row.aggregateVersion,
    } as const;
  });
}
