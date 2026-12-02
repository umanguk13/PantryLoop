import { evaluateEligibility } from "../domain/eligibility.ts";
import type { PolicyVersion } from "../domain/policy-version.ts";
import { scoreMatch, type ScoreResult } from "../domain/scoring.ts";
import type {
  DonationSnapshot,
  OrganizationSnapshot,
} from "../domain/snapshot-types.ts";
import type { MatchingPolicyCatalogConfig } from "../infrastructure/policy/policy-catalog-port.ts";
import type { ScoreView } from "./marketplace-listing.ts";
import { encodeCursor } from "./pagination.ts";
import { withPolicyGuard } from "./policy-access.ts";
import type { MatchingStore } from "./ports/matching-store.ts";

/**
 * Shared parts of the two recommendation reads (FR-040 to FR-043, AC-014). A recommendation is advisory:
 * it is labelled as such, creates and references no reservation, and Reservation re-validates every check
 * on authoritative data (architecture.md, Reservation-time validation).
 */

/**
 * Upper bound on the candidates scored for one recommendation request. This is an engineering value (A-08
 * pattern), not business policy: it protects the database and the request from an unbounded scan. When the
 * bound cuts the candidate set short, the response says so (`candidatesTruncated`).
 */
export const DEFAULT_RECOMMENDATION_CANDIDATE_LIMIT = 500;

export interface RecommendationDeps {
  readonly store: MatchingStore;
  readonly catalog: MatchingPolicyCatalogConfig;
  readonly recommendationCandidateLimit?: number;
  /** Injected for tests. */
  readonly now?: () => Date;
}

/** The response label and metadata (FR-040, FR-041, FR-042, FR-043). */
export interface RecommendationEnvelope {
  readonly type: "RECOMMENDATION";
  readonly isReservation: false;
  readonly policyVersionId: string;
  /**
   * Observed Refresh_Lag of the projection rows this response is based on, in milliseconds (FR-042). Null
   * when none of the rows reports one. Informational only: it never blocks or authorizes anything (FR-008).
   */
  readonly refreshLag: { readonly maxMilliseconds: number | null };
  /** True when more candidates existed than the scan bound, so ranking covers only part of them. */
  readonly candidatesTruncated: boolean;
  readonly nextCursor: string | null;
}

export type { ScoreView };

export const nowOf = (deps: { readonly now?: () => Date }): Date =>
  (deps.now ?? (() => new Date()))();

export const candidateLimitOf = (deps: RecommendationDeps): number =>
  deps.recommendationCandidateLimit ?? DEFAULT_RECOMMENDATION_CANDIDATE_LIMIT;

export interface Scored<T> {
  /** Slot read by `rankMatches`. The NGO read puts a donation id here (see `query-recommendations-for-ngo.ts`). */
  readonly organizationId: string;
  readonly score: ScoreResult;
  readonly subject: T;
}

/** Evaluates every pair and scores only the ELIGIBLE ones (FR-030). `key` fills the ranking id slot. */
export function scoreEligible<T>(
  pairs: readonly {
    readonly key: string;
    readonly donation: DonationSnapshot;
    readonly org: OrganizationSnapshot;
    readonly subject: T;
  }[],
  policy: PolicyVersion,
  now: Date,
): Scored<T>[] {
  return withPolicyGuard(() => {
    const scored: Scored<T>[] = [];
    for (const pair of pairs) {
      const result = evaluateEligibility(pair.donation, pair.org, policy, now);
      if (result.status !== "ELIGIBLE") continue;
      scored.push({
        organizationId: pair.key,
        score: scoreMatch(pair.donation, pair.org, policy, now),
        subject: pair.subject,
      });
    }
    return scored;
  });
}

/** Takes one page by offset. The ranking is recomputed per request, so the cursor is an offset into it. */
export function pageOf<T>(
  ranked: readonly Scored<T>[],
  offset: number,
  limit: number,
): { readonly page: readonly Scored<T>[]; readonly nextCursor: string | null } {
  const page = ranked.slice(offset, offset + limit);
  const nextOffset = offset + limit;
  return {
    page,
    nextCursor:
      nextOffset < ranked.length ? encodeCursor([String(nextOffset)]) : null,
  };
}

export type { MatchingPolicyCatalogConfig, MatchingStore };
