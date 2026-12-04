import assert from "node:assert/strict";
import { test } from "node:test";
import {
  PolicyIncompleteError,
  validatePolicyVersionCompleteness,
} from "../../src/modules/matching/domain/policy-version.ts";
import { makePolicy } from "../fixtures/matching-fixtures.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- tests mutate a JSON clone by path
type Payload = any;
const clone = (): Payload =>
  JSON.parse(JSON.stringify(makePolicy())) as Payload;

test("a complete policy has no missing fields", () => {
  assert.deepEqual(validatePolicyVersionCompleteness(makePolicy()), []);
});

test("an empty tieBreakers list is complete (OD-07 assumption)", () => {
  assert.deepEqual(
    validatePolicyVersionCompleteness(makePolicy({ tieBreakers: [] })),
    [],
  );
});

const REMOVALS: ReadonlyArray<readonly [string, (p: Payload) => void]> = [
  [
    "eligibilityParameters.acceptedCategoryCodes",
    (p) => delete p.eligibilityParameters.acceptedCategoryCodes,
  ],
  [
    "eligibilityParameters.serviceAreaRule.maxRadiusMeters",
    (p) => delete p.eligibilityParameters.serviceAreaRule.maxRadiusMeters,
  ],
  [
    "eligibilityParameters.capacityComparisonRule",
    (p) => delete p.eligibilityParameters.capacityComparisonRule,
  ],
  [
    "eligibilityParameters.handlingStorageMapping",
    (p) => delete p.eligibilityParameters.handlingStorageMapping,
  ],
  [
    "eligibilityParameters.readinessRequiresFlag",
    (p) => delete p.eligibilityParameters.readinessRequiresFlag,
  ],
  [
    "eligibilityParameters.minimumLeadTimeSeconds",
    (p) => delete p.eligibilityParameters.minimumLeadTimeSeconds,
  ],
  ["scoringWeights", (p) => delete p.scoringWeights],
  ["tieBreakers", (p) => delete p.tieBreakers],
  [
    "reasonCodeCatalog.SERVICE_AREA_INELIGIBLE",
    (p) => delete p.reasonCodeCatalog.SERVICE_AREA_INELIGIBLE,
  ],
];

for (const [path, remove] of REMOVALS) {
  test(`reports ${path} when it is missing`, () => {
    const candidate = clone();
    remove(candidate);
    assert.ok(validatePolicyVersionCompleteness(candidate).includes(path));
  });
}

test("reports every eligibility parameter when the section is missing", () => {
  const candidate = clone();
  delete candidate.eligibilityParameters;
  assert.equal(validatePolicyVersionCompleteness(candidate).length, 6);
});

test("rejects empty weights, a zero weight sum, a negative weight and bad tie-breakers", () => {
  const empty = clone();
  empty.scoringWeights = {};
  assert.ok(
    validatePolicyVersionCompleteness(empty).includes("scoringWeights"),
  );

  const zero = clone();
  zero.scoringWeights = { distance: 0 };
  assert.ok(validatePolicyVersionCompleteness(zero).includes("scoringWeights"));

  const negative = clone();
  negative.scoringWeights = { distance: -1, capacityMatch: 5 };
  assert.ok(
    validatePolicyVersionCompleteness(negative).includes(
      "scoringWeights.distance",
    ),
  );

  const breaker = clone();
  breaker.tieBreakers = [{ field: "distance", direction: "UP" }];
  assert.ok(
    validatePolicyVersionCompleteness(breaker).includes(
      "tieBreakers[0].direction",
    ),
  );
});

test("non-object candidates report every required section", () => {
  for (const candidate of [undefined, null, 5, "x", []]) {
    assert.ok(validatePolicyVersionCompleteness(candidate).length >= 10);
  }
});

test("PolicyIncompleteError carries paths only", () => {
  const error = new PolicyIncompleteError(["scoringWeights"]);
  assert.equal(error.name, "PolicyIncompleteError");
  assert.deepEqual(error.missingFields, ["scoringWeights"]);
});
