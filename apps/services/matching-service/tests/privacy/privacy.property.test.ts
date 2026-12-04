// Feature: pl-006-marketplace-matching, Property 10: No private field ever appears in a public-facing shape
// Feature: pl-006-marketplace-matching, Property 11: Approximate location is a pass-through, never a refinement
//
// Task 12.2. Property 10 runs the public-shape builders and the internal evaluate parser over generated inputs
// that carry private properties. Property 11 runs against the real PostGIS container through the real routers
// with generated coordinates of up to twelve decimals. All values are TEST-ONLY and synthetic.
//
// **Validates: Requirements PRV-001, PRV-002**
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import fc from "fast-check";
import { toMarketplaceListing } from "../../src/modules/matching/application/marketplace-listing.ts";
import type { DonationProjectionRecord } from "../../src/modules/matching/infrastructure/prisma/donation-projection.repository.ts";
import { parseEvaluateBody } from "../../src/modules/matching/presentation/schemas/internal-eligibility.schema.ts";
import {
  CAT_A,
  TAG_COLD,
  UNIT,
  createApiHarness,
  hours,
  newUserId,
  type ApiHarness,
} from "../helpers/api-harness.ts";
import {
  CANARY,
  PRIVATE_EXTRAS,
  assertNoPrivateData,
  decimalPlaces,
  keysOf,
} from "./support.ts";

const NUM_RUNS = 100;

/** The parts of an evaluate body the property mutates. */
interface EvaluateBodyCopy extends Record<string, unknown> {
  donation: Record<string, unknown> & { pickupWindow: Record<string, unknown> };
  organization: Record<string, unknown> & {
    serviceAreas: Record<string, unknown>[];
  };
}

const LISTING_KEYS = [
  "approxLocation",
  "categoryCode",
  "collectionDeadline",
  "donationId",
  "handlingStorageTags",
  "pickupWindow",
  "quantity",
  "unit",
];

const privateKey = fc.constantFrom(...Object.keys(PRIVATE_EXTRAS));
const privateValue = fc.oneof(
  fc.constant(CANARY.address),
  fc.constant(CANARY.phone),
  fc.constant(CANARY.email),
  fc.constant(CANARY.exactLat),
  fc.record({ exactLat: fc.constant(CANARY.exactLat) }),
);

/** Catalog codes look like words, never like a phone number or an e-mail address. */
const code = fc.stringMatching(/^[a-z][a-z-]{0,14}$/);

const projectionRecord: fc.Arbitrary<DonationProjectionRecord> = fc.record({
  donationId: fc.uuid(),
  aggregateVersion: fc.integer({ min: 1, max: 1000 }),
  sourceEventAt: fc.constant("2040-01-01T00:00:00.000Z"),
  listingStatus: fc.constant("PUBLISHED" as const),
  categoryCode: code,
  quantity: fc.double({ min: 0.001, max: 10_000, noNaN: true }),
  unit: code,
  collectionDeadline: fc.constant("2040-01-02T00:00:00.000Z"),
  pickupWindow: fc.constant({
    from: "2040-01-01T01:00:00.000Z",
    to: "2040-01-02T00:00:00.000Z",
  }),
  handlingStorageTags: fc.array(code, { maxLength: 5 }),
  approxLat: fc.double({ min: -90, max: 90, noNaN: true }),
  approxLng: fc.double({ min: -180, max: 180, noNaN: true }),
  approxPrecisionMeters: fc.integer({ min: 1, max: 5000 }),
});

describe("Property 10: no private field ever appears in a public-facing shape", () => {
  test("a listing is built field by field, so private properties on its source never reach it", () => {
    fc.assert(
      fc.property(
        projectionRecord,
        fc.dictionary(privateKey, privateValue, { minKeys: 1 }),
        (record, extras) => {
          // A projection row that (wrongly) carried private properties still yields the fixed shape.
          const listing = toMarketplaceListing({
            ...record,
            ...extras,
          } as DonationProjectionRecord);
          assert.deepEqual(Object.keys(listing).sort(), LISTING_KEYS);
          assert.deepEqual(Object.keys(listing.approxLocation).sort(), [
            "lat",
            "lng",
          ]);
          const text = JSON.stringify(listing);
          assertNoPrivateData("listing", text);
          assert.deepEqual(
            keysOf(listing).filter((key) => key in extras),
            [],
          );
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  test("an evaluate body with any private or unknown property, at any level, is refused without echoing it", () => {
    const base = {
      donation: {
        donationId: "d-1",
        aggregateVersion: 1,
        listingStatus: "PUBLISHED",
        categoryCode: "c",
        quantity: 1,
        unit: "u",
        collectionDeadline: "2040-01-02T00:00:00.000Z",
        pickupWindow: {
          from: "2040-01-01T01:00:00.000Z",
          to: "2040-01-02T00:00:00.000Z",
        },
        handlingStorageTags: [],
        approxLat: 1,
        approxLng: 1,
        approxPrecisionMeters: 500,
      },
      organization: {
        organizationId: "o-1",
        aggregateVersion: 1,
        organizationType: "NGO",
        verificationStatus: "VERIFIED",
        serviceAreas: [
          { kind: "RADIUS", centerLat: 1, centerLng: 1, radiusMeters: 100 },
        ],
        capabilityCodes: [],
      },
    };
    assert.doesNotThrow(() => parseEvaluateBody(base));
    const level = fc.constantFrom(
      "top",
      "donation",
      "pickupWindow",
      "organization",
      "serviceArea",
    );
    fc.assert(
      fc.property(
        level,
        fc.oneof(
          privateKey,
          fc
            .string({ minLength: 1, maxLength: 12 })
            .filter((key) => /^[A-Za-z][A-Za-z0-9]*$/.test(key))
            .map((key) => `zz${key}`),
        ),
        privateValue,
        (where, key, value) => {
          const body = structuredClone(base) as unknown as EvaluateBodyCopy;
          const target: Record<string, unknown> =
            where === "top"
              ? body
              : where === "donation"
                ? body.donation
                : where === "pickupWindow"
                  ? body.donation.pickupWindow
                  : where === "organization"
                    ? body.organization
                    : (body.organization.serviceAreas[0] ?? {});
          target[key] = value;
          try {
            parseEvaluateBody(body);
            assert.fail("a body with an unknown property was accepted");
          } catch (error) {
            const text = JSON.stringify({
              message: (error as Error).message,
              details: (error as { details?: unknown }).details,
            });
            assertNoPrivateData("evaluate error", text);
          }
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});

describe("Property 11: approximate location is a pass-through, never a refinement", () => {
  let api: ApiHarness;
  let headers: Record<string, string>;

  before(async () => {
    api = await createApiHarness();
    await api.policies.seedActive();
    const ngo = await api.seedNgo({
      serviceAreas: [
        { kind: "RADIUS", centerLat: -55, centerLng: 105, radiusMeters: 100 },
      ],
    });
    headers = await api.asNgoMember(newUserId(), ngo.organizationId);
  });

  after(async () => {
    await api.close();
  });

  test("a listing found by the PostGIS center filter carries exactly the stored coordinates", async () => {
    const coordinate = (min: number, max: number) =>
      fc
        .tuple(
          fc.double({ min, max, noNaN: true }),
          fc.integer({ min: 0, max: 12 }),
        )
        .map(([value, places]) => Number(value.toFixed(places)));
    await fc.assert(
      fc.asyncProperty(
        coordinate(-60, -50),
        coordinate(100, 110),
        async (lat, lng) => {
          const donation = await api.seedDonation({
            approxLat: lat,
            approxLng: lng,
            categoryCode: CAT_A,
            unit: UNIT,
            handlingStorageTags: [TAG_COLD],
            collectionDeadline: hours(30),
            pickupWindow: { from: hours(1), to: hours(30) },
          });
          const reply = await api.request(
            "GET",
            `/api/v1/marketplace?centerLat=${String(lat)}&centerLng=${String(lng)}&radiusMeters=50&limit=50`,
            { headers },
          );
          assert.equal(reply.status, 200);
          const items = (
            reply.json as {
              items: {
                donationId: string;
                approxLocation: { lat: number; lng: number };
              }[];
            }
          ).items;
          const found = items.find(
            (item) => item.donationId === donation.donationId,
          );
          assert.ok(found !== undefined, "the listing was not found");
          assert.ok(Object.is(found.approxLocation.lat, lat));
          assert.ok(Object.is(found.approxLocation.lng, lng));
          assert.ok(
            decimalPlaces(found.approxLocation.lat) <= decimalPlaces(lat),
          );
          assert.ok(
            decimalPlaces(found.approxLocation.lng) <= decimalPlaces(lng),
          );
          assertNoPrivateData("listing", reply.text);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
