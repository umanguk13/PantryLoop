import { rankMatches } from "../domain/scoring.ts";
import { readRefreshLagMilliseconds } from "../infrastructure/read-models/refresh-lag.ts";
import { projectionNotFound } from "../presentation/errors.ts";
import {
  toMarketplaceListing,
  toScoreView,
  type MarketplaceListing,
  type ScoreView,
} from "./marketplace-listing.ts";
import { decodeOffsetCursor, resolvePageLimit } from "./pagination.ts";
import { requireActivePolicy, withPolicyGuard } from "./policy-access.ts";
import {
  candidateLimitOf,
  nowOf,
  pageOf,
  scoreEligible,
  type RecommendationDeps,
  type RecommendationEnvelope,
} from "./recommendation-shared.ts";

export interface NgoRecommendationItem {
  readonly rank: number;
  readonly listing: MarketplaceListing;
  readonly score: ScoreView;
}

export interface NgoRecommendations extends RecommendationEnvelope {
  readonly items: readonly NgoRecommendationItem[];
}

/**
 * ELIGIBLE donations for the caller's own NGO, ranked (FR-040). Computed from the caller's own
 * `NgoProjection` and the reservable `DonationProjection` rows under the Active policy.
 *
 * Donations are ranked with the policy's `rankMatches`, which orders organizations. The donation id fills
 * the organization-id slot, so the final fallback orders by donation id ascending, and a tie-breaker field
 * `organizationId` compares donation ids here. A tie-breaker that names a scoring factor works as for NGOs.
 */
export async function queryRecommendationsForNgo(
  deps: RecommendationDeps,
  input: {
    readonly callerOrganizationId: string;
    readonly cursor?: string;
    readonly limit?: number;
  },
): Promise<NgoRecommendations> {
  const now = nowOf(deps);
  const cap = candidateLimitOf(deps);
  return deps.store.run(async (ctx) => {
    const policy = await requireActivePolicy(ctx);
    const limit = resolvePageLimit(input.limit, deps.catalog);
    const offset =
      input.cursor === undefined ? 0 : decodeOffsetCursor(input.cursor);
    const org = await ctx.repositories.ngoProjections.findById(
      input.callerOrganizationId,
    );
    if (org === undefined) throw projectionNotFound();
    const candidates =
      await ctx.repositories.donationProjections.searchMarketplace({
        asOf: now,
        limit: cap,
      });
    const scored = scoreEligible(
      candidates.items.map((donation) => ({
        key: donation.donationId,
        donation,
        org,
        subject: donation,
      })),
      policy,
      now,
    );
    const ranked = withPolicyGuard(() => rankMatches(scored, policy));
    const { page, nextCursor } = pageOf(ranked, offset, limit);
    const lag = await readRefreshLagMilliseconds(ctx.tx, {
      donationIds: page.map((entry) => entry.subject.donationId),
      organizationIds: [org.organizationId],
    });
    return {
      type: "RECOMMENDATION",
      isReservation: false,
      policyVersionId: policy.id,
      refreshLag: { maxMilliseconds: lag },
      candidatesTruncated: candidates.next !== null,
      nextCursor,
      items: page.map((entry, index) => ({
        rank: offset + index + 1,
        listing: toMarketplaceListing(entry.subject),
        score: toScoreView(entry.score),
      })),
    };
  });
}
