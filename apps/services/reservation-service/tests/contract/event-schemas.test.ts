import assert from "node:assert/strict";
import { test } from "node:test";
import { findPrivateData, validateEventPayload } from "@pantryloop/contracts";
import {
  buildDonationReserved,
  buildPickupDetailsAuthorized,
  buildReservationAccepted,
  buildReservationCancelled,
  buildReservationExpired,
} from "../../src/messaging/events.ts";

const common = {
  reservationId: "11111111-1111-4111-8111-111111111111",
  donationId: "22222222-2222-4222-8222-222222222222",
  ngoOrganizationId: "33333333-3333-4333-8333-333333333333",
  aggregateVersion: 1,
};

const privateDetails = {
  pickupAddress: "1 Synthetic Road",
  contactPerson: "Demo Contact",
  phone: "+910000000000",
  email: "demo@example.test",
};

const cases = [
  {
    type: "DonationReserved",
    payload: buildDonationReserved({
      ...common,
      fulfillmentMode: "DELIVERY_PARTNER",
      occurredAt: "2030-01-02T00:00:00.000Z",
      ...privateDetails,
    }),
  },
  {
    type: "ReservationAccepted",
    payload: buildReservationAccepted({
      ...common,
      donorOrganizationId: "44444444-4444-4444-8444-444444444444",
      fulfillmentMode: "DELIVERY_PARTNER",
      ...privateDetails,
    }),
  },
  {
    type: "ReservationExpired",
    payload: buildReservationExpired({
      ...common,
      priorStatus: "RESERVED",
      ...privateDetails,
    }),
  },
  {
    type: "ReservationCancelled",
    payload: buildReservationCancelled({
      ...common,
      donorOrganizationId: "44444444-4444-4444-8444-444444444444",
      cancelledBy: "NGO",
      noShow: false,
      ...privateDetails,
    }),
  },
  {
    type: "PickupDetailsAuthorized",
    payload: buildPickupDetailsAuthorized({
      ...common,
      consentPolicyVersion: "policy-v1",
      ...privateDetails,
    }),
  },
] as const;

for (const { type, payload } of cases) {
  test(`${type} builder emits a valid, allowlisted payload`, () => {
    assert.equal(validateEventPayload(type, 1, payload).valid, true);
    assert.deepEqual(findPrivateData(payload), []);
    for (const key of Object.keys(privateDetails)) {
      assert.equal(Object.hasOwn(payload, key), false, `${key} leaked`);
    }
  });
}
