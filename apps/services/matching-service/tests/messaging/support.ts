// Shared builders and cleanup for the PL-006 event-consumption tests (tasks 7.4, 7.5).
import { randomUUID } from "node:crypto";
import type { EventEnvelope } from "@pantryloop/contracts";
import type { DonationProjectionRecord } from "../../src/modules/matching/infrastructure/prisma/donation-projection.repository.ts";
import type { NgoProjectionRecord } from "../../src/modules/matching/infrastructure/prisma/ngo-projection.repository.ts";
import type { Harness } from "../helpers/runtime.ts";

/** Every audit row these tests cause is found through this actor prefix match on the consumer actor. */
export const CONSUMER_AUDIT_ACTOR = "system:matching-event-consumer";

const PRODUCER_OF: Readonly<Record<string, string>> = {
  OrganizationVerified: "organization-service",
  OrganizationSuspended: "organization-service",
  NgoCapabilitiesChanged: "organization-service",
  OrganizationServiceAreaChanged: "organization-service",
  DonationPublished: "donation-service",
  DonationUpdated: "donation-service",
  DonationPaused: "donation-service",
  DonationCancelled: "donation-service",
  DonationExpired: "donation-service",
  DonationReserved: "reservation-service",
  DonationCompleted: "fulfillment-service",
};

export function envelope(
  h: Pick<Harness, "newEventId">,
  eventType: string,
  aggregateId: string,
  payload: Record<string, unknown>,
  overrides: Partial<EventEnvelope> = {},
): EventEnvelope {
  return {
    eventId: h.newEventId(),
    eventType,
    schemaVersion: 1,
    occurredAt: "2026-11-27T10:00:00.000Z",
    correlationId: "it-msg-envelope",
    causationId: null,
    producer: PRODUCER_OF[eventType] ?? "donation-service",
    aggregateId,
    payload,
    ...overrides,
  };
}

/** A valid payload per event type for the given aggregate and version. */
export function validPayload(
  eventType: string,
  id: string,
  aggregateVersion: number,
): Record<string, unknown> {
  switch (eventType) {
    case "OrganizationVerified":
    case "OrganizationServiceAreaChanged":
      return eventType === "OrganizationVerified"
        ? { organizationId: id, aggregateVersion }
        : {
            organizationId: id,
            aggregateVersion,
            activeServiceAreaIds: [randomUUID()],
          };
    case "OrganizationSuspended":
      return {
        organizationId: id,
        aggregateVersion,
        previousStatus: "VERIFIED",
      };
    case "NgoCapabilitiesChanged":
      return {
        organizationId: id,
        aggregateVersion,
        capabilityVersion: 2,
        codes: ["COLD_STORAGE"],
      };
    case "DonationPublished":
      return {
        donationId: id,
        donorOrganizationId: randomUUID(),
        aggregateVersion,
        categoryCode: "COOKED",
        originalQuantity: "12.500",
        originalUnitCode: "kg",
        collectionDeadlineAt: "2020-01-01T12:00:00.000Z",
      };
    case "DonationUpdated":
      return {
        donationId: id,
        aggregateVersion,
        reservable: true,
        changedFieldCodes: ["foodName"],
      };
    case "DonationPaused":
      return {
        donationId: id,
        aggregateVersion,
        pauseKind: "DONOR",
        reservable: false,
      };
    case "DonationCancelled":
      return {
        donationId: id,
        donorOrganizationId: randomUUID(),
        aggregateVersion,
        reasonCode: "DONOR_REQUEST",
      };
    case "DonationExpired":
    case "DonationReserved":
    case "DonationCompleted":
      return { donationId: id, aggregateVersion };
    default:
      throw new RangeError(`no valid payload for ${eventType}`);
  }
}

/** A payload that fails its schema for every event type: the version is not an integer. */
export function malformedPayload(
  eventType: string,
  id: string,
): Record<string, unknown> {
  return {
    ...validPayload(eventType, id, 5),
    aggregateVersion: "not-a-number",
  };
}

/**
 * These tests share the local database with suites that list the whole marketplace. Their rows therefore sit far
 * from any demo location and have a collection deadline in the past, so they are never reservable or nearby.
 */
export const FAR_LAT = -45;
export const FAR_LNG = 170;
export const PAST_DEADLINE = "2020-01-01T10:00:00.000Z";

export const ORGANIZATION_TYPES = [
  "OrganizationVerified",
  "OrganizationSuspended",
  "NgoCapabilitiesChanged",
  "OrganizationServiceAreaChanged",
] as const;

export const DONATION_TYPES = [
  "DonationPublished",
  "DonationUpdated",
  "DonationPaused",
  "DonationCancelled",
  "DonationExpired",
  "DonationReserved",
  "DonationCompleted",
] as const;

export function donationRecord(
  donationId: string,
  overrides: Partial<DonationProjectionRecord> = {},
): DonationProjectionRecord {
  return {
    donationId,
    aggregateVersion: 1,
    sourceEventAt: "2026-11-27T09:00:00.000Z",
    listingStatus: "PUBLISHED",
    categoryCode: "BAKERY",
    quantity: 4,
    unit: "kg",
    collectionDeadline: PAST_DEADLINE,
    pickupWindow: {
      from: "2020-01-01T08:00:00.000Z",
      to: PAST_DEADLINE,
    },
    handlingStorageTags: ["AMBIENT"],
    approxLat: FAR_LAT,
    approxLng: FAR_LNG,
    approxPrecisionMeters: 500,
    ...overrides,
  };
}

export function ngoRecord(
  organizationId: string,
  overrides: Partial<NgoProjectionRecord> = {},
): NgoProjectionRecord {
  return {
    organizationId,
    aggregateVersion: 1,
    sourceEventAt: "2026-11-27T09:00:00.000Z",
    organizationType: "NGO",
    verificationStatus: "PENDING",
    serviceAreas: [
      {
        kind: "RADIUS",
        centerLat: FAR_LAT,
        centerLng: FAR_LNG,
        radiusMeters: 5000,
      },
    ],
    capabilityCodes: ["AMBIENT"],
    ...overrides,
  };
}

/**
 * Removes the audit and outbox rows the consumers wrote for these aggregates. The runtime role cannot delete
 * them, so the migration role does. Call before `Harness.cleanup()`.
 */
export async function cleanupConsumerRows(
  h: Harness,
  ids: readonly string[],
): Promise<void> {
  const resources = ids.flatMap((id) => [
    `donation_projection:${id}`,
    `ngo_projection:${id}`,
  ]);
  await h.mig.query(
    `DELETE FROM matching.outbox
      WHERE payload->>'aggregateId' IN
            (SELECT id::text FROM matching.audit_event WHERE resource = ANY($1::text[]))`,
    [resources],
  );
  await h.mig.query(
    `DELETE FROM matching.audit_event WHERE resource = ANY($1::text[])`,
    [resources],
  );
}
