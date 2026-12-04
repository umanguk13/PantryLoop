// Feature: pl-006-marketplace-matching, Property 1: Eligibility result exactly reflects the six checks, in fixed order
// Feature: pl-006-marketplace-matching, Property 2: Precondition failure dominates the six checks
//
// Inputs are built from per-check pass/fail flags, so the expected result comes from construction and not
// from a second copy of the check logic. All values are TEST-ONLY (see fixtures).
//
// **Validates: Requirements FR-021, FR-022, FR-023, FR-024, FR-030**
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import { evaluateEligibility } from "../../src/modules/matching/domain/eligibility.ts";
import type { PolicyVersion } from "../../src/modules/matching/domain/policy-version.ts";
import {
  NotEligibleError,
  scoreMatch,
} from "../../src/modules/matching/domain/scoring.ts";
import type {
  EligibilityReasonCode,
  ListingStatus,
  VerificationStatus,
} from "../../src/modules/matching/domain/snapshot-types.ts";
import {
  DONATION_LAT,
  DONATION_LNG,
  NOW,
  iso,
  makeDonation,
  makeOrg,
  makePolicy,
} from "../fixtures/matching-fixtures.ts";

const NUM_RUNS = 200;

const flags = fc.record({
  area: fc.boolean(),
  category: fc.boolean(),
  capacity: fc.boolean(),
  handling: fc.boolean(),
  ready: fc.boolean(),
  deadline: fc.boolean(),
});

const scenario = fc.record({
  flags,
  quantity: fc.integer({ min: 1, max: 1000 }),
  headroom: fc.integer({ min: 0, max: 500 }),
  lead: fc.integer({ min: 2, max: 86_400 }),
  slack: fc.integer({ min: 0, max: 86_400 }),
  radius: fc.integer({ min: 100, max: 9_000 }),
});

type Scenario = typeof scenario extends fc.Arbitrary<infer T> ? T : never;

function build(s: Scenario): {
  donation: ReturnType<typeof makeDonation>;
  org: ReturnType<typeof makeOrg>;
  policy: PolicyVersion;
  expected: readonly EligibilityReasonCode[];
} {
  const base = makePolicy();
  const policy = makePolicy({
    eligibilityParameters: {
      ...base.eligibilityParameters,
      minimumLeadTimeSeconds: s.lead,
    },
  });
  const donation = makeDonation({
    categoryCode: s.flags.category ? "test-cat-a" : "test-cat-zzz",
    quantity: s.quantity,
    handlingStorageTags: ["test-tag-cold"],
    collectionDeadline: s.flags.deadline
      ? iso(s.lead + s.slack)
      : iso(s.lead - 1),
  });
  const org = makeOrg({
    serviceAreas: [
      {
        kind: "RADIUS",
        centerLat: s.flags.area ? DONATION_LAT : DONATION_LAT + 1,
        centerLng: DONATION_LNG,
        radiusMeters: s.radius,
      },
    ],
    capacityValue: s.flags.capacity ? s.quantity + s.headroom : s.quantity - 1,
    capabilityCodes: s.flags.handling ? ["test-cap-cold"] : [],
    readinessFlag: s.flags.ready,
  });
  const expected: EligibilityReasonCode[] = [];
  if (!s.flags.area) expected.push("SERVICE_AREA_INELIGIBLE");
  if (!s.flags.category) expected.push("CATEGORY_NOT_ACCEPTED");
  if (!s.flags.capacity) expected.push("QUANTITY_CAPACITY_INCOMPATIBLE");
  if (!s.flags.handling) expected.push("HANDLING_STORAGE_INCOMPATIBLE");
  if (!s.flags.ready) expected.push("NOT_COLLECTION_READY");
  if (!s.flags.deadline) expected.push("DEADLINE_NOT_SUITABLE");
  return { donation, org, policy, expected };
}

test("Property 1: failedChecks is exactly the failing checks in fixed order; score only when ELIGIBLE", () => {
  fc.assert(
    fc.property(scenario, (s) => {
      const { donation, org, policy, expected } = build(s);
      const result = evaluateEligibility(donation, org, policy, NOW);
      assert.deepEqual(result.failedChecks, expected);
      assert.equal(
        result.status,
        expected.length === 0 ? "ELIGIBLE" : "INELIGIBLE",
      );
      if (expected.length === 0) {
        assert.ok(
          scoreMatch(donation, org, policy, NOW).explanation.length > 0,
        );
      } else {
        assert.throws(
          () => scoreMatch(donation, org, policy, NOW),
          NotEligibleError,
        );
      }
    }),
    { numRuns: NUM_RUNS },
  );
});

const LISTING_STATUSES: readonly ListingStatus[] = [
  "DRAFT",
  "PUBLISHED",
  "PAUSED",
  "CANCELLED",
  "EXPIRED",
  "RESERVED",
  "COMPLETED",
];
const VERIFICATION: readonly VerificationStatus[] = [
  "PENDING",
  "VERIFIED",
  "REJECTED",
  "SUSPENDED",
];

test("Property 2: precondition failure yields exactly the precondition code, whatever the six checks or policy", () => {
  const failing = fc
    .record({
      s: scenario,
      listing: fc.constantFrom(...LISTING_STATUSES),
      verification: fc.constantFrom(...VERIFICATION),
      deadlineOffset: fc.integer({ min: -86_400, max: 86_400 }),
      useIncompletePolicy: fc.boolean(),
    })
    .filter(
      ({ listing, verification, deadlineOffset }) =>
        listing !== "PUBLISHED" ||
        verification !== "VERIFIED" ||
        deadlineOffset <= 0,
    );
  fc.assert(
    fc.property(
      failing,
      ({ s, listing, verification, deadlineOffset, useIncompletePolicy }) => {
        const built = build(s);
        // Force the precondition to fail through the chosen dimension.
        const donation = {
          ...built.donation,
          listingStatus: listing,
          collectionDeadline:
            listing === "PUBLISHED" && verification === "VERIFIED"
              ? iso(deadlineOffset)
              : built.donation.collectionDeadline,
        };
        const org = { ...built.org, verificationStatus: verification };
        const policy = useIncompletePolicy
          ? ({} as unknown as PolicyVersion)
          : built.policy;
        assert.deepEqual(evaluateEligibility(donation, org, policy, NOW), {
          status: "INELIGIBLE",
          failedChecks: ["ORG_NOT_VERIFIED_OR_DONATION_NOT_RESERVABLE"],
        });
      },
    ),
    { numRuns: NUM_RUNS },
  );
});
