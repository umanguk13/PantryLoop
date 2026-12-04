import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { findPrivateData } from "@pantryloop/contracts";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import fc from "fast-check";
import * as ev from "../src/messaging/events.ts";

const repoRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../..",
);
const ajv = new Ajv2020({ allErrors: true, strict: true });
(addFormats as unknown as (instance: Ajv2020) => void)(ajv);
const validators = new Map(
  ev.RESERVATION_EVENT_TYPES.map((t) => [
    t,
    ajv.compile(
      JSON.parse(
        readFileSync(resolve(repoRoot, ev.eventSchemaPath(t)), "utf8"),
      ) as object,
    ),
  ]),
);

const id = fc.uuid();
const version = fc.integer({ min: 1, max: 1_000_000 });
const mode = fc.constantFrom("NGO_SELF_PICKUP", "DELIVERY_PARTNER");

const arbitraries = {
  DonationReserved: fc.record({
    reservationId: id,
    donationId: id,
    ngoOrganizationId: id,
    fulfillmentMode: mode,
    aggregateVersion: version,
    occurredAt: fc
      .date({
        min: new Date("2020-01-01"),
        max: new Date("2040-01-01"),
        noInvalidDate: true,
      })
      .map((d) => d.toISOString()),
  }),
  ReservationAccepted: fc.record({
    reservationId: id,
    donationId: id,
    ngoOrganizationId: id,
    donorOrganizationId: id,
    fulfillmentMode: mode,
    aggregateVersion: version,
  }),
  ReservationExpired: fc.record({
    reservationId: id,
    donationId: id,
    ngoOrganizationId: id,
    priorStatus: fc.constantFrom("RESERVED", "ACCEPTED"),
    aggregateVersion: version,
  }),
  ReservationCancelled: fc.record({
    reservationId: id,
    donationId: id,
    ngoOrganizationId: id,
    donorOrganizationId: id,
    cancelledBy: fc.constantFrom("NGO", "DONOR", "SYSTEM"),
    noShow: fc.boolean(),
    aggregateVersion: version,
  }),
  PickupDetailsAuthorized: fc.record({
    reservationId: id,
    donationId: id,
    ngoOrganizationId: id,
    consentPolicyVersion: fc.constantFrom("v1", "2025-01"),
    aggregateVersion: version,
  }),
};

const builders = {
  DonationReserved: ev.buildDonationReserved,
  ReservationAccepted: ev.buildReservationAccepted,
  ReservationExpired: ev.buildReservationExpired,
  ReservationCancelled: ev.buildReservationCancelled,
  PickupDetailsAuthorized: ev.buildPickupDetailsAuthorized,
} as const;

for (const type of ev.RESERVATION_EVENT_TYPES) {
  // Feature: pl-007-reservation-management, Property: event payloads validate and carry no private data
  // **Validates: Requirements EVT-002, EVT-003, EVT-005, EVT-006**
  test(`${type}: builder output validates against its schema with no private data`, () => {
    const validate = validators.get(type);
    assert.ok(validate);
    fc.assert(
      fc.property(arbitraries[type] as fc.Arbitrary<never>, (input) => {
        const payload = (builders[type] as (i: never) => object)(input);
        assert.equal(validate(payload), true, JSON.stringify(validate.errors));
        assert.deepEqual(findPrivateData(payload), []);
      }),
      { numRuns: 100 },
    );
  });

  test(`${type}: extra input fields never reach the payload`, () => {
    const sample = fc.sample(
      arbitraries[type] as fc.Arbitrary<object>,
      1,
    )[0] as object;
    const polluted = {
      ...sample,
      address: "1 Main St",
      contactPhone: "+911234567890",
      email: "a@b.co",
    };
    const payload = (builders[type] as (i: never) => object)(polluted as never);
    assert.deepEqual(Object.keys(payload).sort(), Object.keys(sample).sort());
    assert.deepEqual(findPrivateData(payload), []);
  });

  test(`Property 22: arbitrary private values on builder inputs never enter ${type}`, () => {
    fc.assert(
      fc.property(
        arbitraries[type] as fc.Arbitrary<object>,
        fc.record({
          address: fc.string(),
          contactPhone: fc.string(),
          privateLocation: fc.string(),
          email: fc.string(),
        }),
        (input, privateFields) => {
          const payload = (builders[type] as (i: never) => object)({
            ...input,
            ...privateFields,
          } as never);
          assert.deepEqual(findPrivateData(payload), []);
          assert.deepEqual(
            Object.keys(payload).sort(),
            Object.keys(input).sort(),
          );
        },
      ),
      { numRuns: 100 },
    );
  });
}
