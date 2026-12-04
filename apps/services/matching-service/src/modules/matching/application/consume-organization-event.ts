import type { EventEnvelope } from "@pantryloop/contracts";
import { validateEventPayload } from "@pantryloop/contracts";
import { z } from "zod";
import { MATCHING_INBOX_CONSUMER } from "../infrastructure/inbox/inbox-checker.ts";
import type { NgoProjectionRecord } from "../infrastructure/prisma/ngo-projection.repository.ts";
import { lockNgoProjection } from "../infrastructure/prisma/projection-lock.ts";
import type { MatchingUnitOfWork } from "../infrastructure/prisma/repositories.ts";
import {
  EVENT_CONSUMER_ACTOR,
  EventSchemaInvalidError,
  NonRetryableEventError,
  type ConsumeOutcome,
  type ProjectionOutcome,
} from "./consume-event-common.ts";

/**
 * The four Organization events consumed by PL-006 (EVT-001). `OrganizationReactivated` and
 * `OrganizationRejected` have registered schemas but are not in EVT-001, so they are not consumed here.
 */
export const ORGANIZATION_EVENT_TYPES = [
  "OrganizationVerified",
  "OrganizationSuspended",
  "NgoCapabilitiesChanged",
  "OrganizationServiceAreaChanged",
] as const;
export type OrganizationEventType = (typeof ORGANIZATION_EVENT_TYPES)[number];

export function isOrganizationEventType(
  value: string,
): value is OrganizationEventType {
  return (ORGANIZATION_EVENT_TYPES as readonly string[]).includes(value);
}

export interface ConsumeOrganizationEventDeps {
  readonly uow: MatchingUnitOfWork;
}

const identity = z.object({
  organizationId: z.uuid(),
  aggregateVersion: z.number().int().min(1),
});
const capabilitiesPayload = identity.extend({
  capabilityVersion: z.number().int().min(1),
  codes: z.array(z.string()),
});

export type MappedOrganizationEvent =
  | { readonly kind: "apply"; readonly record: NgoProjectionRecord }
  | {
      readonly kind: "needs-snapshot";
      readonly aggregateVersion: number;
      readonly reason: "NO_BASE_ROW" | "CONTENT_NOT_IN_EVENT";
    };

/**
 * Maps a validated Organization event onto the stored `NgoProjection` row (pure: no I/O, no clock).
 *
 * The events are patches. `OrganizationVerified` and `OrganizationSuspended` carry the new status,
 * `NgoCapabilitiesChanged` carries the capability codes and set version. `OrganizationServiceAreaChanged`
 * carries only the ids of the active areas, not their geometry, so it cannot be applied (`needs-snapshot`).
 * No event carries the organization type, so an NGO row is never created from an event: with no stored row
 * the event is `needs-snapshot` and the rebuild (which sees the type) creates the row.
 */
export function mapOrganizationEvent(
  event: EventEnvelope,
  stored: NgoProjectionRecord | undefined,
): MappedOrganizationEvent {
  const { aggregateVersion } = identity.parse(event.payload);
  if (stored === undefined) {
    return { kind: "needs-snapshot", aggregateVersion, reason: "NO_BASE_ROW" };
  }
  const base = {
    ...stored,
    aggregateVersion,
    sourceEventAt: new Date(event.occurredAt).toISOString(),
  };
  switch (event.eventType) {
    case "OrganizationVerified":
      return {
        kind: "apply",
        record: { ...base, verificationStatus: "VERIFIED" },
      };
    case "OrganizationSuspended":
      return {
        kind: "apply",
        record: { ...base, verificationStatus: "SUSPENDED" },
      };
    case "NgoCapabilitiesChanged": {
      const payload = capabilitiesPayload.parse(event.payload);
      return {
        kind: "apply",
        record: {
          ...base,
          capabilityCodes: payload.codes,
          capabilitySetVersion: payload.capabilityVersion,
        },
      };
    }
    case "OrganizationServiceAreaChanged":
      return {
        kind: "needs-snapshot",
        aggregateVersion,
        reason: "CONTENT_NOT_IN_EVENT",
      };
    default:
      throw new RangeError(
        `Unmapped organization event type: ${event.eventType}`,
      );
  }
}

/**
 * Applies one Organization event to `NgoProjection` (FR-004, FR-005, FR-006, EVT-001 to EVT-003, EVT-006).
 * `correlationId` is the value of the AMQP `correlationId` header. It is written to the audit record, and so
 * to the `AuditEventRecorded` event that record emits.
 *
 * Throws `EventSchemaInvalidError` before any database access when the payload does not match its schema.
 */
export async function consumeOrganizationEvent(
  deps: ConsumeOrganizationEventDeps,
  event: EventEnvelope,
  correlationId: string,
): Promise<ConsumeOutcome> {
  if (!isOrganizationEventType(event.eventType)) {
    throw new NonRetryableEventError(
      "EVENT_TYPE_UNSUPPORTED",
      "Not an organization event type consumed by matching-service",
    );
  }
  const check = validateEventPayload(
    event.eventType,
    event.schemaVersion,
    event.payload,
  );
  if (!check.valid)
    throw new EventSchemaInvalidError(event.eventType, check.errors);
  const { organizationId } = identity.parse(event.payload);
  return deps.uow.run(async (ctx): Promise<ConsumeOutcome> => {
    if (!(await ctx.inbox.claim(event.eventId, MATCHING_INBOX_CONSUMER))) {
      return { outcome: "DUPLICATE" };
    }
    await lockNgoProjection(ctx.tx, organizationId);
    const repository = ctx.repositories.ngoProjections;
    const mapped = mapOrganizationEvent(
      event,
      await repository.findById(organizationId),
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
      resource: `ngo_projection:${organizationId}`,
      outcome: result.outcome,
      correlationId,
      metadata: {
        eventId: event.eventId,
        eventType: event.eventType,
        projectionKind: "organization",
        organizationId,
        aggregateVersion: result.aggregateVersion,
      },
    });
    return result;
  });
}
