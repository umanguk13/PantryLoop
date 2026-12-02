// Feature: pl-006-marketplace-matching, Property 3: Match score is in range and deterministic
// Feature: pl-006-marketplace-matching, Property 4: Ranking respects score order, tie-breakers, then organization id
//
// All weights, radii and quantities are TEST-ONLY generated values.
//
// **Validates: Requirements FR-030, FR-031, FR-032, FR-033, FR-034**
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import { evaluateEligibility } from "../../src/modules/matching/domain/eligibility.ts";
import {
  rankMatches,
  scoreMatch,
} from "../../src/modules/matching/domain/scoring.ts";
import type { RankCandidate } from "../../src/modules/matching/domain/scoring.ts";
import {
  DONATION_LAT,
  DONATION_LNG,
  METERS_PER_DEGREE_LAT,
  NOW,
  makeDonation,
  makeOrg,
  makePolicy,
} from "../fixtures/matching-fixtures.ts";

const NUM_RUNS = 200;

test("Property 3: eligible pairs score an integer 0-100, deterministically, with a non-empty explanation", () => {
  const input = fc
    .record({
      quantity: fc.integer({ min: 1, max: 500 }),
      headroom: fc.integer({ min: 0, max: 500 }),
      radius: fc.integer({ min: 100, max: 9_000 }),
      offsetFraction: fc.double({ min: 0, max: 1, noNaN: true }),
      wDistance: fc.double({ min: 0, max: 1000, noNaN: true }),
      wCapacity: fc.double({ min: 0, max: 1000, noNaN: true }),
      policyId: fc.uuid(),
    })
    .filter((v) => v.wDistance + v.wCapacity > 0);
  fc.assert(
    fc.property(input, (v) => {
      const policy = makePolicy({
        id: v.policyId,
        scoringWeights: { distance: v.wDistance, capacityMatch: v.wCapacity },
      });
      const donation = makeDonation({ quantity: v.quantity });
      const org = makeOrg({
        capacityValue: v.quantity + v.headroom,
        serviceAreas: [
          {
            kind: "RADIUS",
            centerLat:
              DONATION_LAT +
              (v.offsetFraction * v.radius * 0.99) / METERS_PER_DEGREE_LAT,
            centerLng: DONATION_LNG,
            radiusMeters: v.radius,
          },
        ],
      });
      assert.equal(
        evaluateEligibility(donation, org, policy, NOW).status,
        "ELIGIBLE",
      );
      const first = scoreMatch(donation, org, policy, NOW);
      const second = scoreMatch(donation, org, policy, NOW);
      assert.ok(Number.isInteger(first.score));
      assert.ok(first.score >= 0 && first.score <= 100);
      assert.ok(first.explanation.length > 0);
      assert.equal(first.policyVersionId, v.policyId);
      assert.deepEqual(first, second);
    }),
    { numRuns: NUM_RUNS },
  );
});

const candidates = fc.uniqueArray(
  fc.record({
    organizationId: fc.string({ minLength: 1, maxLength: 6 }),
    score: fc.integer({ min: 0, max: 4 }), // narrow range forces many score ties
    distance: fc.option(fc.integer({ min: 0, max: 3 }), { nil: undefined }),
    capacityMatch: fc.option(fc.integer({ min: 0, max: 3 }), {
      nil: undefined,
    }),
  }),
  { selector: (c) => c.organizationId, minLength: 0, maxLength: 12 },
);
const breakers = fc.array(
  fc.record({
    field: fc.constantFrom("distance", "capacityMatch", "organizationId"),
    direction: fc.constantFrom("ASC", "DESC"),
  }),
  { maxLength: 3 },
);

test("Property 4: ranking is by score desc, then each tie-breaker in order, then organizationId asc", () => {
  fc.assert(
    fc.property(candidates, breakers, (rows, tieBreakers) => {
      const policy = makePolicy({ tieBreakers });
      const input: RankCandidate[] = rows.map((row) => ({
        organizationId: row.organizationId,
        score: {
          score: row.score,
          policyVersionId: policy.id,
          explanation: [
            ...(row.distance === undefined
              ? []
              : [
                  {
                    factor: "distance",
                    contribution: row.distance,
                    description: "t",
                  },
                ]),
            ...(row.capacityMatch === undefined
              ? []
              : [
                  {
                    factor: "capacityMatch",
                    contribution: row.capacityMatch,
                    description: "t",
                  },
                ]),
          ],
        },
      }));
      const ranked = rankMatches(input, policy);

      // Same members, input untouched.
      assert.equal(ranked.length, input.length);
      assert.deepEqual(
        [...ranked.map((c) => c.organizationId)].sort(),
        input.map((c) => c.organizationId).sort(),
      );
      // Order is independent of input order (total order, ids are unique).
      assert.deepEqual(
        rankMatches([...input].reverse(), policy).map((c) => c.organizationId),
        ranked.map((c) => c.organizationId),
      );
      // Every adjacent pair respects the documented precedence.
      for (let i = 0; i + 1 < ranked.length; i += 1) {
        const a = ranked[i] as RankCandidate;
        const b = ranked[i + 1] as RankCandidate;
        if (a.score.score !== b.score.score) {
          assert.ok(a.score.score > b.score.score);
          continue;
        }
        let decided = false;
        for (const { field, direction } of tieBreakers) {
          const sign = direction === "ASC" ? 1 : -1;
          if (field === "organizationId") {
            if (a.organizationId !== b.organizationId) {
              assert.ok(
                sign * (a.organizationId < b.organizationId ? -1 : 1) <= 0,
              );
              decided = true;
              break;
            }
            continue;
          }
          const left = a.score.explanation.find(
            (e) => e.factor === field,
          )?.contribution;
          const right = b.score.explanation.find(
            (e) => e.factor === field,
          )?.contribution;
          if (left === right) continue;
          if (left === undefined)
            assert.fail(
              "a candidate lacking the factor must not precede one that has it",
            );
          if (right !== undefined) assert.ok(sign * (left - right) <= 0);
          decided = true;
          break;
        }
        if (!decided) assert.ok(a.organizationId < b.organizationId);
      }
    }),
    { numRuns: NUM_RUNS },
  );
});
