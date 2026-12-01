import { z } from "zod";
import type { EventEnvelope } from "@pantryloop/contracts";
import type { Logger } from "@pantryloop/backend-common";
import type { DonationUnitOfWork } from "../infrastructure/prisma/repositories.ts";
import type { SqlTransaction } from "../infrastructure/prisma/unit-of-work.ts";

/** Inbox consumer key for every handler in this service (one row per (eventId, consumer), EVT-007). */
export const DONATION_INBOX_CONSUMER = "donation-service";
/** Actor recorded in history and audit for consumer-driven transitions. */
export const RESERVATION_ACTOR = "reservation-service";
export const FULFILLMENT_ACTOR = "fulfillment-service";
export const ORGANIZATION_ACTOR = "organization-service";

/** Why a consumed event changed nothing. */
export type IgnoredReason =
  | "DUPLICATE"
  | "UNSUPPORTED_SCHEMA_VERSION"
  | "UNKNOWN_DONATION"
  | "RESERVATION_MISMATCH"
  | "NOT_RESERVED"
  | "ALREADY_APPLIED";

export type ConsumeOutcome =
  | {
      readonly outcome: "APPLIED";
      readonly aggregateVersion: number;
      /** Organization-wide events: how many donations changed. */
      readonly affected?: number;
    }
  | { readonly outcome: "REJECTED"; readonly reasonCode: string }
  | { readonly outcome: "IGNORED"; readonly reason: IgnoredReason };

export interface ConsumerDeps {
  readonly uow: DonationUnitOfWork;
  readonly now?: () => Date;
  readonly logger?: Logger;
}

/** The only envelope schema version this service understands for consumed events. */
export const SUPPORTED_CONSUMED_SCHEMA_VERSION = 1;

/** Thrown for a payload that fails validation. The consumer retries, then dead-letters it (EVT-007). */
export class ConsumedPayloadInvalidError extends Error {
  readonly eventType: string;
  constructor(eventType: string) {
    super(`Consumed ${eventType} payload is invalid`);
    this.name = "ConsumedPayloadInvalidError";
    this.eventType = eventType;
  }
}

const uuid = z.uuid();

export const donationReservedSchema = z.object({
  donationId: uuid,
  reservationId: uuid,
  validatedDonationVersion: z.number().int().min(1),
});
export const reservationReleasedSchema = z.object({
  donationId: uuid,
  reservationId: uuid,
});
export const donationCompletedSchema = z.object({
  donationId: uuid,
  reservationId: uuid.optional(),
});

export function parsePayload<S extends z.ZodType>(
  schema: S,
  event: EventEnvelope,
): z.infer<S> {
  const result = schema.safeParse(event.payload);
  if (!result.success) throw new ConsumedPayloadInvalidError(event.eventType);
  return result.data;
}

/**
 * Records `(eventId, consumer)` in the inbox on the handler's own transaction, so the record and the state
 * change commit or roll back together. Returns false when the event was already recorded. A concurrent
 * duplicate blocks on the primary key until the first transaction ends, then also sees false.
 */
export async function recordInbox(
  tx: SqlTransaction,
  eventId: string,
  now: Date,
): Promise<boolean> {
  const rows = await tx.$queryRaw<
    { event_id: string }[]
  >`INSERT INTO "donation"."inbox" ("event_id", "consumer", "processed_at")
    VALUES (${eventId}::uuid, ${DONATION_INBOX_CONSUMER}, ${now}::timestamptz)
    ON CONFLICT ("event_id", "consumer") DO NOTHING
    RETURNING "event_id"::text AS "event_id"`;
  return rows.length > 0;
}

export function logOutcome(
  logger: Logger | undefined,
  event: EventEnvelope,
  result: ConsumeOutcome,
): void {
  logger?.info("donation event consumed", {
    eventId: event.eventId,
    eventType: event.eventType,
    correlationId: event.correlationId,
    outcome: result.outcome,
    ...(result.outcome === "IGNORED" ? { reason: result.reason } : {}),
    ...(result.outcome === "REJECTED" ? { reasonCode: result.reasonCode } : {}),
  });
}
