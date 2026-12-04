import assert from "node:assert/strict";
import { test } from "node:test";
import { PolicyIncompleteError } from "../../src/modules/matching/domain/policy-version.ts";
import {
  NotEligibleError,
  SUPPORTED_SCORING_FACTORS,
  rankMatches,
  scoreMatch,
} from "../../src/modules/matching/domain/scoring.ts";
import type { ScoreResult } from "../../src/modules/matching/domain/scoring.ts";
import {
  NOW,
  makeDonation,
  makeOrg,
  makePolicy,
} from "../fixtures/matching-fixtures.ts";

const result = (score: number, distance?: number): ScoreResult => ({
  score,
  policyVersionId: "test-policy-v1",
  explanation:
    distance === undefined
      ? [{ factor: "capacityMatch", contribution: 1, description: "x" }]
      : [{ factor: "distance", contribution: distance, description: "x" }],
});

test("scoreMatch returns an integer 0-100, the policy id and a non-empty explanation", () => {
  const score = scoreMatch(makeDonation(), makeOrg(), makePolicy(), NOW);
  assert.ok(Number.isInteger(score.score));
  assert.ok(score.score >= 0 && score.score <= 100);
  assert.equal(score.policyVersionId, "test-policy-v1");
  assert.deepEqual(
    score.explanation.map((e) => e.factor),
    ["capacityMatch", "distance"],
  );
});

test("scoreMatch matches the documented formula on a fixed fixture", () => {
  // Donation at the area center: distance factor 1. Quantity 10 of capacity 20: capacityMatch 0.5.
  // (60 * 1 + 40 * 0.5) / 100 = 0.8
  const score = scoreMatch(makeDonation(), makeOrg(), makePolicy(), NOW);
  assert.equal(score.score, 80);
  assert.deepEqual(
    score.explanation.map((e) => [e.factor, e.contribution]),
    [
      ["capacityMatch", 20],
      ["distance", 60],
    ],
  );
});

test("scoreMatch is deterministic", () => {
  const a = scoreMatch(makeDonation(), makeOrg(), makePolicy(), NOW);
  const b = scoreMatch(makeDonation(), makeOrg(), makePolicy(), NOW);
  assert.deepEqual(a, b);
});

test("weight insertion order does not change the result", () => {
  const a = scoreMatch(
    makeDonation(),
    makeOrg(),
    makePolicy({ scoringWeights: { distance: 60, capacityMatch: 40 } }),
    NOW,
  );
  const b = scoreMatch(
    makeDonation(),
    makeOrg(),
    makePolicy({ scoringWeights: { capacityMatch: 40, distance: 60 } }),
    NOW,
  );
  assert.deepEqual(a, b);
});

test("scoreMatch refuses an INELIGIBLE pair", () => {
  assert.throws(
    () =>
      scoreMatch(
        makeDonation({ categoryCode: "test-cat-zzz" }),
        makeOrg(),
        makePolicy(),
        NOW,
      ),
    (error: unknown) =>
      error instanceof NotEligibleError &&
      error.failedChecks.includes("CATEGORY_NOT_ACCEPTED"),
  );
});

test("scoreMatch rejects missing weights and weights for unknown factors", () => {
  assert.throws(
    () =>
      scoreMatch(
        makeDonation(),
        makeOrg(),
        { ...makePolicy(), scoringWeights: {} },
        NOW,
      ),
    (error: unknown) =>
      error instanceof PolicyIncompleteError &&
      error.missingFields.includes("scoringWeights"),
  );
  assert.throws(
    () =>
      scoreMatch(
        makeDonation(),
        makeOrg(),
        makePolicy({ scoringWeights: { distance: 1, reliability: 5 } }),
        NOW,
      ),
    (error: unknown) =>
      error instanceof PolicyIncompleteError &&
      error.missingFields.includes("scoringWeights.reliability"),
  );
  assert.deepEqual(SUPPORTED_SCORING_FACTORS, ["capacityMatch", "distance"]);
});

test("rankMatches orders by score descending", () => {
  const ranked = rankMatches(
    [
      { organizationId: "b", score: result(50) },
      { organizationId: "a", score: result(70) },
    ],
    makePolicy({ tieBreakers: [] }),
  );
  assert.deepEqual(
    ranked.map((c) => c.organizationId),
    ["a", "b"],
  );
});

test("rankMatches falls back to organizationId ascending when no tie-breaker separates", () => {
  const ranked = rankMatches(
    [
      { organizationId: "c", score: result(50) },
      { organizationId: "a", score: result(50) },
      { organizationId: "b", score: result(50) },
    ],
    makePolicy({ tieBreakers: [] }),
  );
  assert.deepEqual(
    ranked.map((c) => c.organizationId),
    ["a", "b", "c"],
  );
});

test("rankMatches applies a tie-breaker in ASC and DESC direction", () => {
  const input = [
    { organizationId: "a", score: result(50, 10) },
    { organizationId: "b", score: result(50, 30) },
    { organizationId: "c", score: result(50, 20) },
  ];
  const asc = rankMatches(
    input,
    makePolicy({ tieBreakers: [{ field: "distance", direction: "ASC" }] }),
  );
  assert.deepEqual(
    asc.map((c) => c.organizationId),
    ["a", "c", "b"],
  );
  const desc = rankMatches(
    input,
    makePolicy({ tieBreakers: [{ field: "distance", direction: "DESC" }] }),
  );
  assert.deepEqual(
    desc.map((c) => c.organizationId),
    ["b", "c", "a"],
  );
});

test("a candidate without the tie-breaker factor sorts after one that has it", () => {
  const input = [
    { organizationId: "a", score: result(50) },
    { organizationId: "b", score: result(50, 5) },
  ];
  for (const direction of ["ASC", "DESC"] as const) {
    const ranked = rankMatches(
      input,
      makePolicy({ tieBreakers: [{ field: "distance", direction }] }),
    );
    assert.deepEqual(
      ranked.map((c) => c.organizationId),
      ["b", "a"],
    );
  }
});

test("organizationId can itself be a tie-breaker, with direction", () => {
  const input = [
    { organizationId: "a", score: result(50) },
    { organizationId: "b", score: result(50) },
  ];
  const ranked = rankMatches(
    input,
    makePolicy({
      tieBreakers: [{ field: "organizationId", direction: "DESC" }],
    }),
  );
  assert.deepEqual(
    ranked.map((c) => c.organizationId),
    ["b", "a"],
  );
});

test("rankMatches does not mutate its input and rejects malformed tie-breakers", () => {
  const input = [
    { organizationId: "b", score: result(1) },
    { organizationId: "a", score: result(2) },
  ];
  const copy = [...input];
  rankMatches(input, makePolicy());
  assert.deepEqual(input, copy);
  assert.throws(
    () =>
      rankMatches(input, {
        ...makePolicy(),
        tieBreakers: [{ field: "", direction: "ASC" }],
      }),
    PolicyIncompleteError,
  );
});
