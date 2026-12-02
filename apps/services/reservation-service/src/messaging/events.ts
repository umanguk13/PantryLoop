// Typed payload builders for reservation-service events (PL-007 EVT-002, EVT-003, EVT-005, EVT-006).
// Every builder names each payload field explicitly. Input objects are never spread or copied, so
// a stray address or contact field on a caller's object cannot reach an event payload.
// Schemas: libs/contracts/events/<EventType>.v1.schema.json. The envelope is added by the outbox writer.

export const RESERVATION_EVENT_TYPES = [
  "DonationReserved",
  "ReservationAccepted",
  "ReservationExpired",
  "ReservationCancelled",
  "PickupDetailsAuthorized",
] as const;
export type ReservationEventType = (typeof RESERVATION_EVENT_TYPES)[number];

/** Repo-relative path of an event's payload schema. */
export const eventSchemaPath = (type: ReservationEventType): string =>
  `libs/contracts/events/${type}.v1.schema.json`;

type FulfillmentModeValue = "NGO_SELF_PICKUP" | "DELIVERY_PARTNER";

export interface DonationReservedPayload {
  readonly reservationId: string;
  readonly donationId: string;
  readonly ngoOrganizationId: string;
  readonly fulfillmentMode: FulfillmentModeValue;
  readonly aggregateVersion: number;
  readonly occurredAt: string;
}

export interface ReservationAcceptedPayload {
  readonly reservationId: string;
  readonly donationId: string;
  readonly ngoOrganizationId: string;
  readonly donorOrganizationId: string;
  readonly fulfillmentMode: FulfillmentModeValue;
  readonly aggregateVersion: number;
}

export interface ReservationExpiredPayload {
  readonly reservationId: string;
  readonly donationId: string;
  readonly ngoOrganizationId: string;
  readonly priorStatus: "RESERVED" | "ACCEPTED";
  readonly aggregateVersion: number;
}

export interface ReservationCancelledPayload {
  readonly reservationId: string;
  readonly donationId: string;
  readonly ngoOrganizationId: string;
  readonly donorOrganizationId: string;
  readonly cancelledBy: "NGO" | "DONOR" | "SYSTEM";
  readonly noShow: boolean;
  readonly aggregateVersion: number;
}

export interface PickupDetailsAuthorizedPayload {
  readonly reservationId: string;
  readonly donationId: string;
  readonly ngoOrganizationId: string;
  readonly consentPolicyVersion: string;
  readonly consentRecordId?: string;
  readonly aggregateVersion: number;
}

export function buildDonationReserved(
  input: DonationReservedPayload,
): DonationReservedPayload {
  return {
    reservationId: input.reservationId,
    donationId: input.donationId,
    ngoOrganizationId: input.ngoOrganizationId,
    fulfillmentMode: input.fulfillmentMode,
    aggregateVersion: input.aggregateVersion,
    occurredAt: input.occurredAt,
  };
}

export function buildReservationAccepted(
  input: ReservationAcceptedPayload,
): ReservationAcceptedPayload {
  return {
    reservationId: input.reservationId,
    donationId: input.donationId,
    ngoOrganizationId: input.ngoOrganizationId,
    donorOrganizationId: input.donorOrganizationId,
    fulfillmentMode: input.fulfillmentMode,
    aggregateVersion: input.aggregateVersion,
  };
}

export function buildReservationExpired(
  input: ReservationExpiredPayload,
): ReservationExpiredPayload {
  return {
    reservationId: input.reservationId,
    donationId: input.donationId,
    ngoOrganizationId: input.ngoOrganizationId,
    priorStatus: input.priorStatus,
    aggregateVersion: input.aggregateVersion,
  };
}

export function buildReservationCancelled(
  input: ReservationCancelledPayload,
): ReservationCancelledPayload {
  return {
    reservationId: input.reservationId,
    donationId: input.donationId,
    ngoOrganizationId: input.ngoOrganizationId,
    donorOrganizationId: input.donorOrganizationId,
    cancelledBy: input.cancelledBy,
    noShow: input.noShow,
    aggregateVersion: input.aggregateVersion,
  };
}

export function buildPickupDetailsAuthorized(
  input: PickupDetailsAuthorizedPayload,
): PickupDetailsAuthorizedPayload {
  return {
    reservationId: input.reservationId,
    donationId: input.donationId,
    ngoOrganizationId: input.ngoOrganizationId,
    consentPolicyVersion: input.consentPolicyVersion,
    ...(input.consentRecordId === undefined
      ? {}
      : { consentRecordId: input.consentRecordId }),
    aggregateVersion: input.aggregateVersion,
  };
}
