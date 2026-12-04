import { effectiveRadiusMeters, evaluateEligibility } from "./eligibility.ts";
import { haversineMeters, vertexCentroid } from "./geo.ts";
import {
  PolicyIncompleteError,
  assertPolicySections,
} from "./policy-version.ts";
import type { PolicyVersion } from "./policy-version.ts";
import type {
  DonationSnapshot,
  EligibilityReasonCode,
  OrganizationSnapshot,
} from "./snapshot-types.ts";

export interface MatchExplanationEntry {
  readonly factor: string;
  /** Points this factor adds to the 0-100 score, rounded to two decimals. */
  readonly contribution: number;
  readonly description: string;
}

export interface ScoreResult {
  /** Integer 0-100 inclusive (FR-030). */
  readonly score: number;
  readonly policyVersionId: string;
  /** Non-empty, ordered by factor name ascending (FR-034). */
  readonly explanation: readonly MatchExplanationEntry[];
}

export interface RankCandidate {
  readonly organizationId: string;
  readonly score: ScoreResult;
}

/** Thrown when `scoreMatch` is called for a pair that is not ELIGIBLE (FR-030). */
export class NotEligibleError extends Error {
  readonly failedChecks: readonly EligibilityReasonCode[];
  constructor(failedChecks: readonly EligibilityReasonCode[]) {
    super("A match score is computed only for an eligible organization.");
    this.name = "NotEligibleError";
    this.failedChecks = failedChecks;
  }
}

const clamp01 = (value: number): number =>
  Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;

const round2 = (value: number): number => Math.round(value * 100) / 100;

type FactorFn = (
  donation: DonationSnapshot,
  org: OrganizationSnapshot,
  policy: PolicyVersion,
) => number;

/**
 * Factor value functions, each returning 0..1. The policy supplies only the
 * weight per factor name (OD-08). A weight for a name that is not listed here is
 * rejected, never ignored. The shapes below are an engineering choice that the
 * Product Owner confirms with OD-08.
 */
const FACTORS: Readonly<Record<string, FactorFn>> = {
  /** Closeness to the NGO: 1 at the area center, 0 at its edge. Best of the areas that contain the donation. */
  distance(donation, org, policy) {
    const point = { lat: donation.approxLat, lng: donation.approxLng };
    let best = 0;
    for (const area of org.serviceAreas) {
      if (area.kind === "RADIUS") {
        const radius = effectiveRadiusMeters(area, policy);
        const distance = haversineMeters(
          { lat: area.centerLat, lng: area.centerLng },
          point,
        );
        best = Math.max(best, radius > 0 ? clamp01(1 - distance / radius) : 1);
      } else {
        const center = vertexCentroid(area.vertices);
        const reach = Math.max(
          ...area.vertices.map((vertex) => haversineMeters(center, vertex)),
        );
        const distance = haversineMeters(center, point);
        best = Math.max(best, reach > 0 ? clamp01(1 - distance / reach) : 1);
      }
    }
    return best;
  },
  /** Fit of the donation to the declared capacity: 1 when quantity equals capacity. */
  capacityMatch(donation, org) {
    const capacity = org.capacityValue;
    return capacity !== undefined && capacity > 0
      ? clamp01(donation.quantity / capacity)
      : 0;
  },
};

/** Factor names `scoreMatch` can compute. */
export const SUPPORTED_SCORING_FACTORS: readonly string[] =
  Object.keys(FACTORS).sort();

/**
 * Pure and deterministic (FR-030, FR-031). Computes the score only for an
 * ELIGIBLE pair, so it re-runs `evaluateEligibility` with the same inputs.
 * score = round(100 * sum(weight * factorValue) / sum(weight)).
 *
 * @throws NotEligibleError when the pair is not ELIGIBLE.
 * @throws PolicyIncompleteError when the policy lacks eligibility parameters or
 * weights, or has a weight for a factor this code cannot compute.
 */
export function scoreMatch(
  donation: DonationSnapshot,
  org: OrganizationSnapshot,
  policy: PolicyVersion,
  now: Date,
): ScoreResult {
  const eligibility = evaluateEligibility(donation, org, policy, now);
  if (eligibility.status !== "ELIGIBLE") {
    throw new NotEligibleError(eligibility.failedChecks);
  }
  assertPolicySections(policy, ["scoringWeights"]);
  const names = Object.keys(policy.scoringWeights).sort();
  const unsupported = names.filter((name) => !Object.hasOwn(FACTORS, name));
  if (unsupported.length > 0) {
    throw new PolicyIncompleteError(
      unsupported.map((name) => `scoringWeights.${name}`),
    );
  }
  const totalWeight = names.reduce(
    (sum, name) => sum + (policy.scoringWeights[name] as number),
    0,
  );
  let weighted = 0;
  const explanation: MatchExplanationEntry[] = names.map((name) => {
    const weight = policy.scoringWeights[name] as number;
    const value = clamp01((FACTORS[name] as FactorFn)(donation, org, policy));
    weighted += weight * value;
    return {
      factor: name,
      contribution: round2((100 * weight * value) / totalWeight),
      description: `${name}: factor value ${round2(value)} at weight ${weight} of ${totalWeight}.`,
    };
  });
  const score = Math.min(
    100,
    Math.max(0, Math.round((100 * weighted) / totalWeight)),
  );
  return { score, policyVersionId: policy.id, explanation };
}

const contributionOf = (
  candidate: RankCandidate,
  factor: string,
): number | undefined =>
  candidate.score.explanation.find((entry) => entry.factor === factor)
    ?.contribution;

const compareText = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0;

/**
 * Pure (FR-033). Returns a new array ordered by score descending, then by each
 * policy tie-breaker in order, then by organizationId ascending.
 *
 * A tie-breaker `field` is either `organizationId` (string comparison) or a
 * factor name, compared on that factor's explanation `contribution`. A
 * candidate without that factor sorts after one that has it, whatever the
 * direction, and two candidates without it tie on that breaker.
 *
 * @throws PolicyIncompleteError when `policy.tieBreakers` is malformed.
 */
export function rankMatches<C extends RankCandidate>(
  candidates: readonly C[],
  policy: PolicyVersion,
): readonly C[] {
  assertPolicySections(policy, ["tieBreakers"]);
  const compare = (a: C, b: C): number => {
    if (a.score.score !== b.score.score) return b.score.score - a.score.score;
    for (const { field, direction } of policy.tieBreakers) {
      const sign = direction === "ASC" ? 1 : -1;
      if (field === "organizationId") {
        const byId = compareText(a.organizationId, b.organizationId);
        if (byId !== 0) return sign * byId;
        continue;
      }
      const left = contributionOf(a, field);
      const right = contributionOf(b, field);
      if (left === right) continue;
      if (left === undefined) return 1;
      if (right === undefined) return -1;
      return sign * (left - right);
    }
    return compareText(a.organizationId, b.organizationId);
  };
  return [...candidates].sort(compare);
}
