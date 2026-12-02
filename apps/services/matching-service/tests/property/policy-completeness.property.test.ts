// Feature: pl-006-marketplace-matching, Property 14: Policy version creation rejects any missing required field
//
// All generated values are TEST-ONLY.
//
// **Validates: Requirements FR-055**
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import { validatePolicyVersionCompleteness } from "../../src/modules/matching/domain/policy-version.ts";
import { ELIGIBILITY_REASON_CODES } from "../../src/modules/matching/domain/snapshot-types.ts";

const word = fc
  .string({ minLength: 1, maxLength: 8 })
  .filter((s) => s.trim().length > 0);

const completePayload = fc.record({
  eligibilityParameters: fc.record({
    acceptedCategoryCodes: fc.array(word, { minLength: 1, maxLength: 5 }),
    serviceAreaRule: fc.record({
      maxRadiusMeters: fc.integer({ min: 1, max: 1_000_000 }),
    }),
    capacityComparisonRule: fc.constant("UNIT_EXACT"),
    handlingStorageMapping: fc.dictionary(
      word.filter((s) => s !== "__proto__"),
      fc.array(word, { maxLength: 3 }),
      { maxKeys: 4 },
    ),
    readinessRequiresFlag: fc.boolean(),
    minimumLeadTimeSeconds: fc.integer({ min: 0, max: 1_000_000 }),
  }),
  scoringWeights: fc
    .dictionary(
      word.filter((s) => s !== "__proto__"),
      fc.integer({ min: 0, max: 100 }),
      { minKeys: 1, maxKeys: 4 },
    )
    .map((weights) => ({ ...weights, "test-positive": 1 })),
  tieBreakers: fc.array(
    fc.record({ field: word, direction: fc.constantFrom("ASC", "DESC") }),
    { maxLength: 3 },
  ),
  reasonCodeCatalog: fc.constant(
    Object.fromEntries(
      ELIGIBILITY_REASON_CODES.map((code) => [code, `test ${code}`]),
    ),
  ),
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test deletes keys by path
type Payload = any;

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
    "eligibilityParameters.serviceAreaRule.maxRadiusMeters",
    (p) => delete p.eligibilityParameters.serviceAreaRule,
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
  ...ELIGIBILITY_REASON_CODES.map(
    (code): readonly [string, (p: Payload) => void] => [
      `reasonCodeCatalog.${code}`,
      (p) => delete p.reasonCodeCatalog[code],
    ],
  ),
];

test("Property 14: a complete payload is accepted", () => {
  fc.assert(
    fc.property(completePayload, (payload) => {
      assert.deepEqual(validatePolicyVersionCompleteness(payload), []);
    }),
    { numRuns: 200 },
  );
});

test("Property 14: removing any required field is reported with that field's path", () => {
  fc.assert(
    fc.property(
      completePayload,
      fc.constantFrom(...REMOVALS),
      (payload, [path, remove]) => {
        const candidate = structuredClone(payload) as Payload;
        remove(candidate);
        const missing = validatePolicyVersionCompleteness(candidate);
        assert.ok(missing.length >= 1);
        assert.ok(
          missing.includes(path),
          `expected ${path} in ${JSON.stringify(missing)}`,
        );
      },
    ),
    { numRuns: 200 },
  );
});
