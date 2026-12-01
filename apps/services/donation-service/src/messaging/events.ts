import { randomUUID } from "node:crypto";
import { validateEventPayload } from "@pantryloop/contracts";
import type { EventEnvelope } from "@pantryloop/contracts";
import { createPayloadSchemaRegistry } from "../modules/donation/infrastructure/outbox/outbox-writer.ts";
import type {
  PayloadSchemaRegistry,
  PayloadValidator,
} from "../modules/donation/infrastructure/outbox/outbox-writer.ts";

/**
 * Typed builders for the events donation-service produces (EVT-002, EVT-003, EVT-005). Payload shapes match
 * `libs/contracts/events/<EventType>.v1.schema.json`. No payload carries an address, contact, coordinate,
 * instruction, URL or declaration text.
 */

export const DONATION_EVENT_PRODUCER = "donation-service";
export const DONATION_EVENT_SCHEMA_VERSION = 1;

export type HoldKind =
  "ORGANIZATION_SUSPENDED" | "FOOD_SAFETY_CONCERN" | "ADMIN_MODERATION";

export interface DonationPublishedPayload {
  donationId: string;
  donorOrganizationId: string;
  aggregateVersion: number;
  categoryCode: string;
  /** Positive decimal string, for example "12.500". */
  originalQuantity: string;
  originalUnitCode: string;
  /** ISO 8601 UTC. */
  collectionDeadlineAt: string;
}

export interface DonationUpdatedPayload {
  donationId: string;
  aggregateVersion: number;
  reservable: boolean;
  changedFieldCodes: string[];
}

export type DonationPausedPayload =
  | {
      donationId: string;
      aggregateVersion: number;
      pauseKind: "DONOR";
      reservable: boolean;
    }
  | {
      donationId: string;
      aggregateVersion: number;
      pauseKind: "HOLD";
      holdKind: HoldKind;
      reservable: boolean;
    };

export interface DonationCancelledPayload {
  donationId: string;
  donorOrganizationId: string;
  aggregateVersion: number;
  reasonCode: string;
}

export interface DonationExpiredPayload {
  donationId: string;
  aggregateVersion: number;
}

export interface ReservationRejectedByDonationPayload {
  donationId: string;
  reservationId: string;
  aggregateVersion: number;
  reasonCode: string;
}

export interface EventContext {
  /** Defaults to a new UUID. */
  eventId?: string;
  /** ISO 8601 UTC. Defaults to now. */
  occurredAt?: string;
  /** The OutboxWriter stamps one when this is not a valid correlation ID. */
  correlationId: string;
  /** eventId of the causing event, or null for a root event. */
  causationId?: string | null;
}

function envelope<P extends object>(
  eventType: string,
  aggregateId: string,
  payload: P,
  ctx: EventContext,
): EventEnvelope {
  return {
    eventId: ctx.eventId ?? randomUUID(),
    eventType,
    schemaVersion: DONATION_EVENT_SCHEMA_VERSION,
    occurredAt: ctx.occurredAt ?? new Date().toISOString(),
    correlationId: ctx.correlationId,
    causationId: ctx.causationId ?? null,
    producer: DONATION_EVENT_PRODUCER,
    aggregateId,
    payload: { ...payload } as Record<string, unknown>,
  };
}

export const buildDonationPublished = (
  payload: DonationPublishedPayload,
  ctx: EventContext,
): EventEnvelope =>
  envelope("DonationPublished", payload.donationId, payload, ctx);

export const buildDonationUpdated = (
  payload: DonationUpdatedPayload,
  ctx: EventContext,
): EventEnvelope =>
  envelope("DonationUpdated", payload.donationId, payload, ctx);

export const buildDonationPaused = (
  payload: DonationPausedPayload,
  ctx: EventContext,
): EventEnvelope =>
  envelope("DonationPaused", payload.donationId, payload, ctx);

export const buildDonationCancelled = (
  payload: DonationCancelledPayload,
  ctx: EventContext,
): EventEnvelope =>
  envelope("DonationCancelled", payload.donationId, payload, ctx);

export const buildDonationExpired = (
  payload: DonationExpiredPayload,
  ctx: EventContext,
): EventEnvelope =>
  envelope("DonationExpired", payload.donationId, payload, ctx);

export const buildReservationRejectedByDonation = (
  payload: ReservationRejectedByDonationPayload,
  ctx: EventContext,
): EventEnvelope =>
  envelope("ReservationRejectedByDonation", payload.donationId, payload, ctx);

/** Event types with a schema file in `libs/contracts/events`. `AuditEventRecorded` has none yet. */
export const PRODUCED_EVENT_TYPES = [
  "DonationPublished",
  "DonationUpdated",
  "DonationPaused",
  "DonationCancelled",
  "DonationExpired",
  "ReservationRejectedByDonation",
] as const;

export type ProducedEventType = (typeof PRODUCED_EVENT_TYPES)[number];

/** Registry for the OutboxWriter: payload validators for every produced event type at schema version 1. */
export function createDonationPayloadSchemaRegistry(): PayloadSchemaRegistry {
  const validators: Record<string, PayloadValidator> = {};
  for (const eventType of PRODUCED_EVENT_TYPES) {
    validators[`${eventType}@${String(DONATION_EVENT_SCHEMA_VERSION)}`] = (
      payload,
    ) =>
      validateEventPayload(eventType, DONATION_EVENT_SCHEMA_VERSION, payload);
  }
  return createPayloadSchemaRegistry(validators);
}
