import { rankMatches } from "../domain/scoring.ts";
import type { NgoProjectionRecord } from "../infrastructure/prisma/ngo-projection.repository.ts";
import { readRefreshLagMilliseconds } from "../infrastructure/read-models/refresh-lag.ts";
import { projectionNotFound } from "../presentation/errors.ts";
import { toScoreView, type ScoreView } from "./marketplace-listing.ts";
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

export interface DonationRecommendationItem {
  readonly rank: number;
  readonly organizationId: string;
  readonly score: ScoreView;
}

export interface DonationRecommendations extends RecommendationEnvelope {
  readonly items: readonly DonationRecommendationItem[];
}

/** NGOs fetched per query while walking the VERIFIED NGOs. A technical batch size, not policy. */
const NGO_BATCH_SIZE = 200;

/**
 * ELIGIBLE VERIFIED NGOs for one donation, ranked (FR-041). Whether the caller may see them (owner or
 * Platform_Admin) is decided before this runs. A donation that is not reservable now has no eligible NGO,
 * because the precondition fails for every NGO, so its list is empty.
 */
export async function queryRecommendationsForDonation(
  deps: RecommendationDeps,
  input: {
    readonly donationId: string;
    readonly cursor?: string;
    readonly limit?: number;
  },
): Promise<DonationRecommendations> {
  const now = nowOf(deps);
  const cap = candidateLimitOf(deps);
  return deps.store.run(async (ctx) => {
    const policy = await requireActivePolicy(ctx);
    const limit = resolvePageLimit(input.limit, deps.catalog);
    const offset =
      input.cursor === undefined ? 0 : decodeOffsetCursor(input.cursor);
    const donation = await ctx.repositories.donationProjections.findById(
      input.donationId,
    );
    if (donation === undefined) throw projectionNotFound();
    // Walk VERIFIED NGOs by keyset. One row past the bound tells whether the bound cut the set short.
    const organizations: NgoProjectionRecord[] = [];
    let after: string | undefined;
    while (organizations.length <= cap) {
      const want = Math.min(NGO_BATCH_SIZE, cap + 1 - organizations.length);
      const batch = await ctx.repositories.ngoProjections.listVerified({
        limit: want,
        ...(after !== undefined && { afterOrganizationId: after }),
      });
      organizations.push(...batch);
      if (batch.length < want) break;
      after = batch[batch.length - 1]?.organizationId;
    }
    const truncated = organizations.length > cap;
    const considered = truncated ? organizations.slice(0, cap) : organizations;
    const scored = scoreEligible(
      considered.map((org) => ({
        key: org.organizationId,
        donation,
        org,
        subject: org,
      })),
      policy,
      now,
    );
    const ranked = withPolicyGuard(() => rankMatches(scored, policy));
    const { page, nextCursor } = pageOf(ranked, offset, limit);
    const lag = await readRefreshLagMilliseconds(ctx.tx, {
      donationIds: [donation.donationId],
      organizationIds: page.map((entry) => entry.subject.organizationId),
    });
    return {
      type: "RECOMMENDATION",
      isReservation: false,
      policyVersionId: policy.id,
      refreshLag: { maxMilliseconds: lag },
      candidatesTruncated: truncated,
      nextCursor,
      items: page.map((entry, index) => ({
        rank: offset + index + 1,
        organizationId: entry.subject.organizationId,
        score: toScoreView(entry.score),
      })),
    };
  });
}
