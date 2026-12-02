import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateEligibility } from "../../src/modules/matching/domain/eligibility.ts";
import { PolicyIncompleteError } from "../../src/modules/matching/domain/policy-version.ts";
import type { PolicyVersion } from "../../src/modules/matching/domain/policy-version.ts";
import {
  DONATION_LAT,
  DONATION_LNG,
  METERS_PER_DEGREE_LAT,
  NOW,
  TEST_LEAD_SECONDS,
  iso,
  makeDonation,
  makeOrg,
  makePolicy,
} from "../fixtures/matching-fixtures.ts";

const PRECONDITION = "ORG_NOT_VERIFIED_OR_DONATION_NOT_RESERVABLE";

test("a fully compatible pair is ELIGIBLE with no failed checks", () => {
  assert.deepEqual(
    evaluateEligibility(makeDonation(), makeOrg(), makePolicy(), NOW),
    { status: "ELIGIBLE", failedChecks: [] },
  );
});

// Precondition (FR-022)
test("unverified organization fails the precondition only", () => {
  for (const status of ["PENDING", "REJECTED", "SUSPENDED"] as const) {
    const result = evaluateEligibility(
      makeDonation({ categoryCode: "test-cat-zzz" }),
      makeOrg({ verificationStatus: status }),
      makePolicy(),
      NOW,
    );
    assert.deepEqual(result, {
      status: "INELIGIBLE",
      failedChecks: [PRECONDITION],
    });
  }
});

test("a non-PUBLISHED donation fails the precondition", () => {
  for (const listingStatus of [
    "DRAFT",
    "PAUSED",
    "CANCELLED",
    "EXPIRED",
    "RESERVED",
    "COMPLETED",
  ] as const) {
    const result = evaluateEligibility(
      makeDonation({ listingStatus }),
      makeOrg(),
      makePolicy(),
      NOW,
    );
    assert.deepEqual(result.failedChecks, [PRECONDITION]);
  }
});

test("a deadline at or before now, or unparseable, fails the precondition", () => {
  for (const collectionDeadline of [NOW.toISOString(), iso(-1), "not-a-date"]) {
    const result = evaluateEligibility(
      makeDonation({ collectionDeadline }),
      makeOrg(),
      makePolicy(),
      NOW,
    );
    assert.deepEqual(result.failedChecks, [PRECONDITION]);
  }
});

test("precondition failure does not read the policy", () => {
  const result = evaluateEligibility(
    makeDonation(),
    makeOrg({ verificationStatus: "SUSPENDED" }),
    {} as unknown as PolicyVersion,
    NOW,
  );
  assert.deepEqual(result.failedChecks, [PRECONDITION]);
});

// Check 1: service area
test("service area: inside passes, outside fails, boundary is inclusive", () => {
  const farLat = DONATION_LAT + 1; // about 111 km away
  const outside = makeOrg({
    serviceAreas: [
      {
        kind: "RADIUS",
        centerLat: farLat,
        centerLng: DONATION_LNG,
        radiusMeters: 5000,
      },
    ],
  });
  assert.deepEqual(
    evaluateEligibility(makeDonation(), outside, makePolicy(), NOW)
      .failedChecks,
    ["SERVICE_AREA_INELIGIBLE"],
  );
  const offsetDegrees = 2000 / METERS_PER_DEGREE_LAT;
  const inside = makeOrg({
    serviceAreas: [
      {
        kind: "RADIUS",
        centerLat: DONATION_LAT + offsetDegrees,
        centerLng: DONATION_LNG,
        radiusMeters: 5000,
      },
    ],
  });
  assert.equal(
    evaluateEligibility(makeDonation(), inside, makePolicy(), NOW).status,
    "ELIGIBLE",
  );
  const boundary = makeOrg({
    serviceAreas: [
      {
        kind: "RADIUS",
        centerLat: DONATION_LAT,
        centerLng: DONATION_LNG,
        radiusMeters: 0,
      },
    ],
  });
  assert.equal(
    evaluateEligibility(makeDonation(), boundary, makePolicy(), NOW).status,
    "ELIGIBLE",
  );
});

test("service area: the policy radius ceiling caps a larger declared radius", () => {
  const far = makeOrg({
    serviceAreas: [
      {
        kind: "RADIUS",
        centerLat: DONATION_LAT + 5000 / METERS_PER_DEGREE_LAT,
        centerLng: DONATION_LNG,
        radiusMeters: 50_000,
      },
    ],
  });
  const capped = makePolicy({
    eligibilityParameters: {
      ...makePolicy().eligibilityParameters,
      serviceAreaRule: { maxRadiusMeters: 1000 },
    },
  });
  assert.deepEqual(
    evaluateEligibility(makeDonation(), far, capped, NOW).failedChecks,
    ["SERVICE_AREA_INELIGIBLE"],
  );
  assert.equal(
    evaluateEligibility(makeDonation(), far, makePolicy(), NOW).status,
    "ELIGIBLE",
  );
});

test("service area: polygon containment and no areas", () => {
  const square = [
    { lat: DONATION_LAT - 0.1, lng: DONATION_LNG - 0.1 },
    { lat: DONATION_LAT - 0.1, lng: DONATION_LNG + 0.1 },
    { lat: DONATION_LAT + 0.1, lng: DONATION_LNG + 0.1 },
    { lat: DONATION_LAT + 0.1, lng: DONATION_LNG - 0.1 },
  ];
  assert.equal(
    evaluateEligibility(
      makeDonation(),
      makeOrg({ serviceAreas: [{ kind: "POLYGON", vertices: square }] }),
      makePolicy(),
      NOW,
    ).status,
    "ELIGIBLE",
  );
  const shifted = square.map((v) => ({ lat: v.lat + 2, lng: v.lng }));
  assert.deepEqual(
    evaluateEligibility(
      makeDonation(),
      makeOrg({ serviceAreas: [{ kind: "POLYGON", vertices: shifted }] }),
      makePolicy(),
      NOW,
    ).failedChecks,
    ["SERVICE_AREA_INELIGIBLE"],
  );
  assert.deepEqual(
    evaluateEligibility(
      makeDonation(),
      makeOrg({ serviceAreas: [] }),
      makePolicy(),
      NOW,
    ).failedChecks,
    ["SERVICE_AREA_INELIGIBLE"],
  );
});

// Check 2: category
test("category: allowlisted passes, other fails", () => {
  assert.equal(
    evaluateEligibility(
      makeDonation({ categoryCode: "test-cat-b" }),
      makeOrg(),
      makePolicy(),
      NOW,
    ).status,
    "ELIGIBLE",
  );
  assert.deepEqual(
    evaluateEligibility(
      makeDonation({ categoryCode: "test-cat-zzz" }),
      makeOrg(),
      makePolicy(),
      NOW,
    ).failedChecks,
    ["CATEGORY_NOT_ACCEPTED"],
  );
});

// Check 3: quantity and capacity
test("capacity: equal passes, lower, other unit or missing capacity fails", () => {
  assert.equal(
    evaluateEligibility(
      makeDonation({ quantity: 20 }),
      makeOrg(),
      makePolicy(),
      NOW,
    ).status,
    "ELIGIBLE",
  );
  const failing = [makeDonation({ quantity: 21 })];
  for (const donation of failing) {
    assert.deepEqual(
      evaluateEligibility(donation, makeOrg(), makePolicy(), NOW).failedChecks,
      ["QUANTITY_CAPACITY_INCOMPATIBLE"],
    );
  }
  assert.deepEqual(
    evaluateEligibility(
      makeDonation(),
      makeOrg({ capacityUnit: "other-unit" }),
      makePolicy(),
      NOW,
    ).failedChecks,
    ["QUANTITY_CAPACITY_INCOMPATIBLE"],
  );
  const noCapacity = makeOrg({
    capacityValue: undefined as unknown as number,
    capacityUnit: undefined as unknown as string,
  });
  assert.deepEqual(
    evaluateEligibility(makeDonation(), noCapacity, makePolicy(), NOW)
      .failedChecks,
    ["QUANTITY_CAPACITY_INCOMPATIBLE"],
  );
});

// Check 4: handling and storage
test("handling: mapped capability passes, missing or unmapped tag fails", () => {
  assert.equal(
    evaluateEligibility(
      makeDonation({ handlingStorageTags: ["test-tag-hot"] }),
      makeOrg({ capabilityCodes: ["test-cap-hot-alt"] }),
      makePolicy(),
      NOW,
    ).status,
    "ELIGIBLE",
  );
  assert.equal(
    evaluateEligibility(
      makeDonation({ handlingStorageTags: [] }),
      makeOrg({ capabilityCodes: [] }),
      makePolicy(),
      NOW,
    ).status,
    "ELIGIBLE",
  );
  assert.deepEqual(
    evaluateEligibility(
      makeDonation(),
      makeOrg({ capabilityCodes: ["test-cap-hot"] }),
      makePolicy(),
      NOW,
    ).failedChecks,
    ["HANDLING_STORAGE_INCOMPATIBLE"],
  );
  assert.deepEqual(
    evaluateEligibility(
      makeDonation({ handlingStorageTags: ["test-tag-unmapped"] }),
      makeOrg(),
      makePolicy(),
      NOW,
    ).failedChecks,
    ["HANDLING_STORAGE_INCOMPATIBLE"],
  );
});

// Check 5: readiness
test("readiness: flag required and set passes, unset or false fails, not required passes", () => {
  assert.deepEqual(
    evaluateEligibility(
      makeDonation(),
      makeOrg({ readinessFlag: false }),
      makePolicy(),
      NOW,
    ).failedChecks,
    ["NOT_COLLECTION_READY"],
  );
  const unset = makeOrg({ readinessFlag: undefined as unknown as boolean });
  assert.deepEqual(
    evaluateEligibility(makeDonation(), unset, makePolicy(), NOW).failedChecks,
    ["NOT_COLLECTION_READY"],
  );
  const relaxed = makePolicy({
    eligibilityParameters: {
      ...makePolicy().eligibilityParameters,
      readinessRequiresFlag: false,
    },
  });
  assert.equal(
    evaluateEligibility(makeDonation(), unset, relaxed, NOW).status,
    "ELIGIBLE",
  );
});

// Check 6: deadline
test("deadline: lead time exactly met passes, one second short fails", () => {
  assert.equal(
    evaluateEligibility(
      makeDonation({ collectionDeadline: iso(TEST_LEAD_SECONDS) }),
      makeOrg(),
      makePolicy(),
      NOW,
    ).status,
    "ELIGIBLE",
  );
  assert.deepEqual(
    evaluateEligibility(
      makeDonation({ collectionDeadline: iso(TEST_LEAD_SECONDS - 1) }),
      makeOrg(),
      makePolicy(),
      NOW,
    ).failedChecks,
    ["DEADLINE_NOT_SUITABLE"],
  );
});

test("several failures are reported in the fixed order", () => {
  const result = evaluateEligibility(
    makeDonation({
      categoryCode: "test-cat-zzz",
      quantity: 999,
      collectionDeadline: iso(10),
    }),
    makeOrg({ serviceAreas: [], readinessFlag: false, capabilityCodes: [] }),
    makePolicy(),
    NOW,
  );
  assert.deepEqual(result.failedChecks, [
    "SERVICE_AREA_INELIGIBLE",
    "CATEGORY_NOT_ACCEPTED",
    "QUANTITY_CAPACITY_INCOMPATIBLE",
    "HANDLING_STORAGE_INCOMPATIBLE",
    "NOT_COLLECTION_READY",
    "DEADLINE_NOT_SUITABLE",
  ]);
});

test("a missing eligibility parameter throws PolicyIncompleteError naming the field", () => {
  const params = makePolicy().eligibilityParameters;
  const cases: ReadonlyArray<
    readonly [string, Partial<Record<string, unknown>>]
  > = [
    [
      "eligibilityParameters.acceptedCategoryCodes",
      { acceptedCategoryCodes: undefined },
    ],
    [
      "eligibilityParameters.serviceAreaRule.maxRadiusMeters",
      { serviceAreaRule: undefined },
    ],
    [
      "eligibilityParameters.capacityComparisonRule",
      { capacityComparisonRule: undefined },
    ],
    [
      "eligibilityParameters.handlingStorageMapping",
      { handlingStorageMapping: undefined },
    ],
    [
      "eligibilityParameters.readinessRequiresFlag",
      { readinessRequiresFlag: undefined },
    ],
    [
      "eligibilityParameters.minimumLeadTimeSeconds",
      { minimumLeadTimeSeconds: undefined },
    ],
  ];
  for (const [path, patch] of cases) {
    const policy = makePolicy({
      eligibilityParameters: {
        ...params,
        ...patch,
      } as PolicyVersion["eligibilityParameters"],
    });
    assert.throws(
      () => evaluateEligibility(makeDonation(), makeOrg(), policy, NOW),
      (error: unknown) =>
        error instanceof PolicyIncompleteError &&
        error.missingFields.includes(path),
      path,
    );
  }
});

test("evaluation does not mutate its inputs", () => {
  const donation = makeDonation();
  const org = makeOrg();
  const policy = makePolicy();
  const before = JSON.stringify([donation, org, policy]);
  evaluateEligibility(donation, org, policy, NOW);
  assert.equal(JSON.stringify([donation, org, policy]), before);
});
