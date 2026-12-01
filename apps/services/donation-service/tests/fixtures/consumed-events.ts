import type { EventEnvelope } from "@pantryloop/contracts";

/**
 * Version-pinned fixtures for events donation-service consumes. They are test input only: the producers
 * (Reservation, Fulfillment, Organization) own the real schemas. Only `DonationReserved` has a documented
 * shape (design.md, Event payloads). The other payloads are the minimum this service needs and are an
 * assumption until the producing specs publish theirs; a mismatch is a contract change request.
 */

const DONATION_ID = "22222222-2222-4222-8222-222222222222";
const RESERVATION_ID = "44444444-4444-4444-8444-444444444444";
const ORG_ID = "11111111-1111-4111-8111-111111111111";
const INCIDENT_ID = "55555555-5555-4555-8555-555555555555";
const OCCURRED_AT = "2026-11-26T10:00:00.000Z";

function fixture(
  eventType: string,
  producer: string,
  aggregateId: string,
  payload: Record<string, unknown>,
  eventId: string,
): EventEnvelope {
  return {
    eventId,
    eventType,
    schemaVersion: 1,
    occurredAt: OCCURRED_AT,
    correlationId: "corr-consumed-1",
    causationId: null,
    producer,
    aggregateId,
    payload,
  };
}

export const CONSUMED_EVENT_FIXTURES = {
  DonationReserved: fixture(
    "DonationReserved",
    "reservation-service",
    RESERVATION_ID,
    {
      donationId: DONATION_ID,
      reservationId: RESERVATION_ID,
      validatedDonationVersion: 3,
      correlationId: "corr-consumed-1",
    },
    "a0000000-0000-4000-8000-000000000001",
  ),
  ReservationCancelled: fixture(
    "ReservationCancelled",
    "reservation-service",
    RESERVATION_ID,
    { donationId: DONATION_ID, reservationId: RESERVATION_ID },
    "a0000000-0000-4000-8000-000000000002",
  ),
  ReservationExpired: fixture(
    "ReservationExpired",
    "reservation-service",
    RESERVATION_ID,
    { donationId: DONATION_ID, reservationId: RESERVATION_ID },
    "a0000000-0000-4000-8000-000000000003",
  ),
  DonationCompleted: fixture(
    "DonationCompleted",
    "fulfillment-service",
    DONATION_ID,
    { donationId: DONATION_ID, reservationId: RESERVATION_ID },
    "a0000000-0000-4000-8000-000000000004",
  ),
  OrganizationSuspended: fixture(
    "OrganizationSuspended",
    "organization-service",
    ORG_ID,
    { organizationId: ORG_ID },
    "a0000000-0000-4000-8000-000000000005",
  ),
  OrganizationReactivated: fixture(
    "OrganizationReactivated",
    "organization-service",
    ORG_ID,
    { organizationId: ORG_ID },
    "a0000000-0000-4000-8000-000000000006",
  ),
  IncidentOpened: fixture(
    "IncidentOpened",
    "fulfillment-service",
    INCIDENT_ID,
    {
      incidentId: INCIDENT_ID,
      donationId: DONATION_ID,
      reservationId: RESERVATION_ID,
      categoryCode: "FOOD_SAFETY_CONCERN",
    },
    "a0000000-0000-4000-8000-000000000007",
  ),
  IncidentResolved: fixture(
    "IncidentResolved",
    "fulfillment-service",
    INCIDENT_ID,
    {
      incidentId: INCIDENT_ID,
      donationId: DONATION_ID,
      reservationId: RESERVATION_ID,
    },
    "a0000000-0000-4000-8000-000000000008",
  ),
} as const satisfies Record<string, EventEnvelope>;
