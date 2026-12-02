import type { EventEnvelope } from "@pantryloop/contracts";
import { validateEventPayload } from "@pantryloop/contracts";
import { z } from "zod";
import type { DonationProjectionRecord } from "../prisma/donation-projection.repository.ts";
import type { ListingStatus } from "../../domain/snapshot-types.ts";

/**
 * The one place that knows the shape of Donation events (task 7.2, A-14). Swap or extend only this file when
 * the Donation or Reservation contracts change.
 *
 * Real contracts (PL-004, `libs/contracts/events/<EventType>.v1.schema.json`): `DonationPublished`,
 * `DonationUpdated`, `DonationPaused`, `DonationCancelled`, `DonationExpired`.
 *
 * BLOCKED on PL-007 / PL-008: `DonationReserved` and `DonationCompleted` have no registered schema yet. They
 * are validated here against `FIXTURE_SCHEMAS`, a LOCAL fixture of the smallest shape this projection needs
 * (donation id and aggregate version). It is not a contract. Replace it with the registered schema and
 * `validateEventPayload` when the owning spec lands. Nothing is added to `libs/contracts`.
 *
 * The events carry state transitions, not the projection's content. They hold no approximate location, no
 * pickup window and no handling tags, and `DonationUpdated` lists changed field codes without values. So an
 * event is mapped as a patch over the stored projection row, and an event that cannot be applied that way is
 * reported as `needs-snapshot` (the projection is then refreshed by the rebuild, task 8.2). The mapper never
 * receives, stores or invents an address, an exact coordinate or a contact.
 */

export const DONATION_EVENT_TYPES = [
  "DonationPublished",
  "DonationUpdated",
  "DonationPaused",
  "DonationCancelled",
  "DonationExpired",
  "DonationReserved",
  "DonationCompleted",
] as const;
export type DonationEventType = (typeof DONATION_EVENT_TYPES)[number];

export function isDonationEventType(value: string): value is DonationEventType {
  return (DONATION_EVENT_TYPES as readonly string[]).includes(value);
}

/** Event types whose payload schema is registered in `libs/contracts/events`. */
const REGISTERED: ReadonlySet<DonationEventType> = new Set([
  "DonationPublished",
  "DonationUpdated",
  "DonationPaused",
  "DonationCancelled",
  "DonationExpired",
]);

const uuid = z.uuid();
const aggregateVersion = z.number().int().min(1);

/** BLOCKED on PL-007/PL-008. Local fixture, not a contract. */
const FIXTURE_SCHEMAS = {
  DonationReserved: z.strictObject({
    donationId: uuid,
    aggregateVersion,
    reservationId: uuid.optional(),
  }),
  DonationCompleted: z.strictObject({
    donationId: uuid,
    aggregateVersion,
    reservationId: uuid.optional(),
  }),
} as const;

export type PayloadCheck =
  | { readonly valid: true }
  | { readonly valid: false; readonly errors: readonly string[] };

/**
 * Validates the payload against the registered JSON Schema (EVT-002), or against the local fixture for the
 * two blocked event types. Errors name the JSON pointer and the rule only, never a value.
 */
export function validateDonationEventPayload(
  eventType: DonationEventType,
  schemaVersion: number,
  payload: unknown,
): PayloadCheck {
  if (REGISTERED.has(eventType)) {
    return validateEventPayload(eventType, schemaVersion, payload);
  }
  if (schemaVersion !== 1) {
    return { valid: false, errors: ["unsupported schemaVersion"] };
  }
  const schema = FIXTURE_SCHEMAS[eventType as keyof typeof FIXTURE_SCHEMAS];
  const result = schema.safeParse(payload);
  return result.success
    ? { valid: true }
    : {
        valid: false,
        errors: result.error.issues.map(
          (issue) => `/${issue.path.join("/")} ${issue.code}`,
        ),
      };
}

export type MappedDonationEvent =
  | {
      readonly kind: "apply";
      readonly donationId: string;
      readonly record: DonationProjectionRecord;
    }
  | {
      readonly kind: "needs-snapshot";
      readonly donationId: string;
      readonly aggregateVersion: number;
      readonly reason: "NO_BASE_ROW" | "CONTENT_NOT_IN_EVENT";
    };

const identity = z.object({ donationId: uuid, aggregateVersion });
const publishedPayload = identity.extend({
  categoryCode: z.string(),
  originalQuantity: z.string(),
  originalUnitCode: z.string(),
  collectionDeadlineAt: z.string(),
});

/** Donation id of a payload that already passed `validateDonationEventPayload`. */
export function donationIdOf(payload: unknown): string {
  return identity.parse(payload).donationId;
}

/** Listing status each state-only event sets. */
const STATUS_BY_EVENT: Partial<Record<DonationEventType, ListingStatus>> = {
  DonationPaused: "PAUSED",
  DonationCancelled: "CANCELLED",
  DonationExpired: "EXPIRED",
  DonationReserved: "RESERVED",
  DonationCompleted: "COMPLETED",
};

/**
 * Maps a validated event onto the stored projection row. `stored` is the current row, or undefined when the
 * donation has none. Pure: no I/O, no clock.
 */
export function mapDonationEvent(
  event: EventEnvelope,
  stored: DonationProjectionRecord | undefined,
): MappedDonationEvent {
  const eventType = event.eventType as DonationEventType;
  const { donationId, aggregateVersion: version } = identity.parse(
    event.payload,
  );
  const sourceEventAt = new Date(event.occurredAt).toISOString();
  if (stored === undefined) {
    return {
      kind: "needs-snapshot",
      donationId,
      aggregateVersion: version,
      reason: "NO_BASE_ROW",
    };
  }
  if (eventType === "DonationUpdated") {
    // Only field codes, no values: the new content comes from the snapshot.
    return {
      kind: "needs-snapshot",
      donationId,
      aggregateVersion: version,
      reason: "CONTENT_NOT_IN_EVENT",
    };
  }
  if (eventType === "DonationPublished") {
    const payload = publishedPayload.parse(event.payload);
    return {
      kind: "apply",
      donationId,
      record: {
        ...stored,
        aggregateVersion: version,
        sourceEventAt,
        listingStatus: "PUBLISHED",
        categoryCode: payload.categoryCode,
        quantity: Number(payload.originalQuantity),
        unit: payload.originalUnitCode,
        collectionDeadline: new Date(
          payload.collectionDeadlineAt,
        ).toISOString(),
      },
    };
  }
  const listingStatus = STATUS_BY_EVENT[eventType];
  if (listingStatus === undefined) {
    throw new RangeError(`Unmapped donation event type: ${eventType}`);
  }
  return {
    kind: "apply",
    donationId,
    record: {
      ...stored,
      aggregateVersion: version,
      sourceEventAt,
      listingStatus,
    },
  };
}
