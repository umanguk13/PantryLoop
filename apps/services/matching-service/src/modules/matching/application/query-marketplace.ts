import { badRequest, notFound } from "@pantryloop/backend-common";
import { evaluateEligibility } from "../domain/eligibility.ts";
import { scoreMatch } from "../domain/scoring.ts";
import {
  requireGeoSearchMaxRadiusMeters,
  type MatchingPolicyCatalogConfig,
} from "../infrastructure/policy/policy-catalog-port.ts";
import type { MarketplaceSearchFilters } from "../infrastructure/prisma/geo-query.ts";
import { projectionNotFound } from "../presentation/errors.ts";
import {
  isReservableProjection,
  toEligibilityView,
  toMarketplaceListing,
  toScoreView,
  type EligibilityView,
  type MarketplaceListing,
  type ScoreView,
} from "./marketplace-listing.ts";
import {
  decodeTimestampIdCursor,
  encodeCursor,
  resolvePageLimit,
} from "./pagination.ts";
import { requireActivePolicy, withPolicyGuard } from "./policy-access.ts";
import type { MatchingStore } from "./ports/matching-store.ts";

export interface MarketplaceDeps {
  readonly store: MatchingStore;
  readonly catalog: MatchingPolicyCatalogConfig;
  /** Injected for tests. */
  readonly now?: () => Date;
}

export interface MarketplaceQuery {
  /** From the verified-NGO gate, never from the client alone. */
  readonly callerOrganizationId: string;
  readonly categoryCodes?: readonly string[];
  readonly geo?:
    | {
        readonly kind: "CENTER";
        readonly lat: number;
        readonly lng: number;
        readonly radiusMeters: number;
      }
    | { readonly kind: "OWN_SERVICE_AREAS" };
  readonly pickupWindow?: { readonly from: Date; readonly to: Date };
  readonly quantity?: { readonly min?: number; readonly max?: number };
  readonly requiredHandlingStorageTags?: readonly string[];
  readonly cursor?: string;
  readonly limit?: number;
}

export interface MarketplacePage {
  readonly items: readonly MarketplaceListing[];
  readonly nextCursor: string | null;
}

/**
 * Marketplace search (FR-010 to FR-017). Reads only Matching's own projections (NFR-011). The Active
 * policy must exist even though the list itself does not score: with no active policy every marketplace
 * request answers 503 POLICY_NOT_CONFIGURED (FR-054, AC-009). Every supplied filter is ANDed in SQL
 * (FR-016). Each item is built through `toMarketplaceListing`, so no private field can leave (FR-017).
 */
export async function queryMarketplace(
  deps: MarketplaceDeps,
  query: MarketplaceQuery,
): Promise<MarketplacePage> {
  const now = (deps.now ?? (() => new Date()))();
  return deps.store.run(async (ctx) => {
    await requireActivePolicy(ctx);
    const limit = resolvePageLimit(query.limit, deps.catalog);
    const after =
      query.cursor === undefined
        ? undefined
        : decodeTimestampIdCursor(query.cursor);
    const filters: MarketplaceSearchFilters = {
      asOf: now,
      ...(query.categoryCodes !== undefined && {
        categoryCodes: query.categoryCodes,
      }),
      ...(query.geo !== undefined && {
        geo: geoFilter(query.geo, query.callerOrganizationId, deps.catalog),
      }),
      ...(query.pickupWindow !== undefined && {
        pickupWindow: query.pickupWindow,
      }),
      ...(query.quantity !== undefined && { quantity: query.quantity }),
      ...(query.requiredHandlingStorageTags !== undefined && {
        requiredHandlingStorageTags: query.requiredHandlingStorageTags,
      }),
      ...(after !== undefined && {
        after: { collectionDeadline: after.at, donationId: after.id },
      }),
      limit,
    };
    const page =
      await ctx.repositories.donationProjections.searchMarketplace(filters);
    return {
      items: page.items.map(toMarketplaceListing),
      nextCursor:
        page.next === null
          ? null
          : encodeCursor([
              page.next.collectionDeadline.toISOString(),
              page.next.donationId,
            ]),
    };
  });
}

function geoFilter(
  geo: NonNullable<MarketplaceQuery["geo"]>,
  callerOrganizationId: string,
  catalog: MatchingPolicyCatalogConfig,
): NonNullable<MarketplaceSearchFilters["geo"]> {
  if (geo.kind === "OWN_SERVICE_AREAS") {
    return { withinOwnServiceAreasOf: callerOrganizationId };
  }
  // OD-02: the ceiling has no default. Unset fails this query with POLICY_NOT_CONFIGURED.
  const ceiling = requireGeoSearchMaxRadiusMeters(catalog);
  if (geo.radiusMeters > ceiling) {
    throw badRequest("The search radius is larger than allowed.");
  }
  return {
    center: { lat: geo.lat, lng: geo.lng },
    radiusMeters: geo.radiusMeters,
  };
}

export interface MarketplaceListingDetail {
  readonly listing: MarketplaceListing;
  /** The caller NGO's own result, computed from projections by the same function Reservation uses (FR-026). */
  readonly eligibility: EligibilityView;
  /** Present only when the caller NGO is ELIGIBLE (FR-030). */
  readonly score?: ScoreView;
  readonly policyVersionId: string;
}

/**
 * Listing detail with the caller NGO's own eligibility and score (task 10.1). Uses the caller's own
 * `NgoProjection` row, the named donation's `DonationProjection` row and the Active policy. Display only:
 * Reservation re-evaluates on authoritative data (DO-003).
 * A donation that has no row answers PROJECTION_NOT_FOUND (FS-009). A row that is not reservable now
 * answers NOT_FOUND, because the marketplace shows reservable listings only.
 */
export async function getMarketplaceListing(
  deps: MarketplaceDeps,
  input: { readonly callerOrganizationId: string; readonly donationId: string },
): Promise<MarketplaceListingDetail> {
  const now = (deps.now ?? (() => new Date()))();
  return deps.store.run(async (ctx) => {
    const policy = await requireActivePolicy(ctx);
    const donation = await ctx.repositories.donationProjections.findById(
      input.donationId,
    );
    if (donation === undefined) throw projectionNotFound();
    if (!isReservableProjection(donation, now)) throw notFound();
    const org = await ctx.repositories.ngoProjections.findById(
      input.callerOrganizationId,
    );
    if (org === undefined) throw projectionNotFound();
    const result = withPolicyGuard(() =>
      evaluateEligibility(donation, org, policy, now),
    );
    const score =
      result.status === "ELIGIBLE"
        ? withPolicyGuard(() => scoreMatch(donation, org, policy, now))
        : undefined;
    return {
      listing: toMarketplaceListing(donation),
      eligibility: toEligibilityView(result, policy),
      ...(score !== undefined && { score: toScoreView(score) }),
      policyVersionId: policy.id,
    };
  });
}
