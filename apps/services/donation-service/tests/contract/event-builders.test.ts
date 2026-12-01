import assert from "node:assert/strict";
import { test } from "node:test";
import {
  findPrivateData,
  validateEventEnvelope,
  validateEventPayload,
} from "@pantryloop/contracts";
import type { EventEnvelope } from "@pantryloop/contracts";
import fc from "fast-check";
import {
  PRODUCED_EVENT_TYPES,
  buildDonationCancelled,
  buildDonationExpired,
  buildDonationPaused,
  buildDonationPublished,
  buildDonationUpdated,
  buildReservationRejectedByDonation,
  createDonationPayloadSchemaRegistry,
} from "../../src/messaging/events.ts";
import { CONSUMED_EVENT_FIXTURES } from "../fixtures/consumed-events.ts";

const D = "22222222-2222-4222-8222-222222222222";
const O = "11111111-1111-4111-8111-111111111111";
const R = "44444444-4444-4444-8444-444444444444";
const ctx = { correlationId: "corr-1" };

const samples: EventEnvelope[] = [
  buildDonationPublished(
    {
      donationId: D,
      donorOrganizationId: O,
      aggregateVersion: 2,
      categoryCode: "COOKED_MEAL",
      originalQuantity: "12.500",
      originalUnitCode: "KG",
      collectionDeadlineAt: "2026-11-27T10:00:00.000Z",
    },
    ctx,
  ),
  buildDonationUpdated(
    {
      donationId: D,
      aggregateVersion: 3,
      reservable: true,
      changedFieldCodes: ["foodName", "currentQuantity"],
    },
    ctx,
  ),
  buildDonationPaused(
    {
      donationId: D,
      aggregateVersion: 4,
      pauseKind: "DONOR",
      reservable: false,
    },
    ctx,
  ),
  buildDonationPaused(
    {
      donationId: D,
      aggregateVersion: 4,
      pauseKind: "HOLD",
      holdKind: "FOOD_SAFETY_CONCERN",
      reservable: false,
    },
    ctx,
  ),
  buildDonationCancelled(
    {
      donationId: D,
      donorOrganizationId: O,
      aggregateVersion: 5,
      reasonCode: "DONOR_CANCELLED",
    },
    ctx,
  ),
  buildDonationExpired({ donationId: D, aggregateVersion: 6 }, ctx),
  buildReservationRejectedByDonation(
    {
      donationId: D,
      reservationId: R,
      aggregateVersion: 7,
      reasonCode: "STALE_VERSION",
    },
    ctx,
  ),
];

test("every produced event type has a builder sample", () => {
  assert.deepEqual(
    [...new Set(samples.map((s) => s.eventType))].sort(),
    [...PRODUCED_EVENT_TYPES].sort(),
  );
});

test("builder output validates against its schema, the envelope and the private-data guard", () => {
  for (const event of samples) {
    const payload = validateEventPayload(
      event.eventType,
      event.schemaVersion,
      event.payload,
    );
    assert.deepEqual(payload, { valid: true }, event.eventType);
    assert.deepEqual(findPrivateData(event.payload), [], event.eventType);
    assert.equal(validateEventEnvelope(event).valid, true, event.eventType);
    assert.equal(event.producer, "donation-service");
    assert.equal(event.aggregateId, D);
  }
});

test("schemas reject extra fields, bad values and an inconsistent hold", () => {
  const bad: [string, unknown][] = [
    [
      "DonationExpired",
      { donationId: D, aggregateVersion: 1, exactAddress: "x" },
    ],
    ["DonationExpired", { donationId: "nope", aggregateVersion: 1 }],
    ["DonationExpired", { donationId: D, aggregateVersion: 0 }],
    [
      "DonationPaused",
      {
        donationId: D,
        aggregateVersion: 1,
        pauseKind: "HOLD",
        reservable: false,
      },
    ],
    [
      "DonationPaused",
      {
        donationId: D,
        aggregateVersion: 1,
        pauseKind: "DONOR",
        holdKind: "ADMIN_MODERATION",
        reservable: false,
      },
    ],
    [
      "DonationUpdated",
      {
        donationId: D,
        aggregateVersion: 1,
        reservable: true,
        changedFieldCodes: [],
      },
    ],
  ];
  for (const [type, payload] of bad)
    assert.equal(validateEventPayload(type, 1, payload).valid, false, type);
  assert.equal(validateEventPayload("NoSuchEvent", 1, {}).valid, false);
});

test("the outbox registry has a validator for every produced type", () => {
  const registry = createDonationPayloadSchemaRegistry();
  for (const type of PRODUCED_EVENT_TYPES)
    assert.ok(registry.validatorFor(type, 1), type);
  assert.equal(registry.validatorFor("AuditEventRecorded", 1), undefined);
  const validate = registry.validatorFor("DonationExpired", 1);
  assert.equal(validate?.({ donationId: D }).valid, false);
});

test("consumed-event fixtures are valid envelopes without private data", () => {
  for (const [name, event] of Object.entries(CONSUMED_EVENT_FIXTURES)) {
    assert.equal(event.eventType, name);
    assert.equal(validateEventEnvelope(event).valid, true, name);
    assert.deepEqual(findPrivateData(event.payload), [], name);
  }
});

test("property: any valid published payload round-trips through builder and schema", () => {
  const uuid = fc.uuid({ version: 4 });
  fc.assert(
    fc.property(
      uuid,
      uuid,
      fc.integer({ min: 1, max: 1_000_000 }),
      fc.integer({ min: 1, max: 999_999_999 }),
      fc.integer({ min: 0, max: 999 }),
      (donationId, orgId, version, whole, frac) => {
        const event = buildDonationPublished(
          {
            donationId,
            donorOrganizationId: orgId,
            aggregateVersion: version,
            categoryCode: "BAKERY",
            originalQuantity: `${String(whole)}.${String(frac).padStart(3, "0")}`,
            originalUnitCode: "KG",
            collectionDeadlineAt: "2026-11-27T10:00:00.000Z",
          },
          ctx,
        );
        assert.equal(
          validateEventPayload("DonationPublished", 1, event.payload).valid,
          true,
        );
        assert.equal(findPrivateData(event.payload).length, 0);
      },
    ),
  );
});
