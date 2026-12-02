import type {
  AuthProvider,
  ServiceIdentityVerifier,
} from "@pantryloop/backend-common";
import type { Router } from "express";
import type { DonationOwnershipChecker } from "../application/ports/donation-ownership-checker.ts";
import type { MatchingStore } from "../application/ports/matching-store.ts";
import type { NgoProjectionReader } from "../application/ports/ngo-projection-reader.ts";
import type { PlatformAccountReader } from "../application/ports/platform-account-reader.ts";
import type { RebuildProjectionFunction } from "../application/ports/rebuild-projection-port.ts";
import type { MatchingPolicyCatalogConfig } from "../infrastructure/policy/policy-catalog-port.ts";
import { createInternalAuth } from "./middleware/internal-auth.middleware.ts";
import { createInternalRouter } from "./routes/internal.router.ts";
import { createMarketplaceRouter } from "./routes/marketplace.router.ts";
import { createMatchPoliciesRouter } from "./routes/match-policies.router.ts";
import { createMatchesRouter } from "./routes/matches.router.ts";

/** Everything the matching routers need. The composition root builds each member. */
export interface MatchingRoutersDeps {
  /** The unit of work from `createMatchingRuntime`, or any `MatchingStore`. */
  readonly store: MatchingStore;
  /** List limits and the geographic radius ceiling (`policyCatalogFromConfig(config)`). */
  readonly catalog: MatchingPolicyCatalogConfig;
  /** Verifies user tokens (`buildAuthProvider(config)`). */
  readonly authProvider: AuthProvider;
  /** Verifies inbound service tokens (`buildServiceIdentityVerifier(config)`). */
  readonly serviceIdentityVerifier: ServiceIdentityVerifier;
  /** Membership plus projected verification status of the calling NGO user. */
  readonly ngoProjectionReader: NgoProjectionReader;
  /** Account status and platform roles of the calling user. */
  readonly platformAccountReader: PlatformAccountReader;
  /** The projection rebuild behind `POST /api/v1/match-policies/rebuild-projections`. */
  readonly rebuildProjection: RebuildProjectionFunction;
  /**
   * Donor-side ownership check for `GET /api/v1/matches/for-donation/{id}`. Without it only a
   * Platform_Admin can use that route (fail closed).
   */
  readonly donationOwnership?: DonationOwnershipChecker;
  /** Bound on candidates scored per recommendation request. Defaults to 500. */
  readonly recommendationCandidateLimit?: number;
  /** Injected for tests. */
  readonly now?: () => Date;
}

/** Mount points. The gateway routes only the three public prefixes. `/internal/v1` is never routed by it. */
export const MATCHING_ROUTE_PREFIXES = {
  marketplace: "/api/v1/marketplace",
  matches: "/api/v1/matches",
  matchPolicies: "/api/v1/match-policies",
  internal: "/internal/v1",
} as const;

export interface MatchingRouters {
  /** Mount at `MATCHING_ROUTE_PREFIXES.marketplace`. */
  readonly marketplace: Router;
  /** Mount at `MATCHING_ROUTE_PREFIXES.matches`. */
  readonly matches: Router;
  /** Mount at `MATCHING_ROUTE_PREFIXES.matchPolicies`. */
  readonly matchPolicies: Router;
  /** Mount at `MATCHING_ROUTE_PREFIXES.internal`. */
  readonly internal: Router;
}

/**
 * Builds the four routers (FR-010 to FR-056, API-001, API-002, API-005). The routers carry their own
 * authentication and authorization, so each is safe to mount on its own. Nothing here touches `app.ts`.
 */
export function createMatchingRouters(
  deps: MatchingRoutersDeps,
): MatchingRouters {
  const now = deps.now === undefined ? {} : { now: deps.now };
  const candidateLimit =
    deps.recommendationCandidateLimit === undefined
      ? {}
      : { recommendationCandidateLimit: deps.recommendationCandidateLimit };
  return {
    marketplace: createMarketplaceRouter({
      store: deps.store,
      catalog: deps.catalog,
      authProvider: deps.authProvider,
      ngoProjectionReader: deps.ngoProjectionReader,
      ...now,
    }),
    matches: createMatchesRouter({
      store: deps.store,
      catalog: deps.catalog,
      authProvider: deps.authProvider,
      ngoProjectionReader: deps.ngoProjectionReader,
      platformAccountReader: deps.platformAccountReader,
      ...(deps.donationOwnership !== undefined && {
        donationOwnership: deps.donationOwnership,
      }),
      ...candidateLimit,
      ...now,
    }),
    matchPolicies: createMatchPoliciesRouter({
      store: deps.store,
      catalog: deps.catalog,
      authProvider: deps.authProvider,
      platformAccountReader: deps.platformAccountReader,
      rebuildProjection: deps.rebuildProjection,
      ...now,
    }),
    internal: createInternalRouter({
      store: deps.store,
      internalAuth: createInternalAuth({
        verifier: deps.serviceIdentityVerifier,
      }),
      ...now,
    }),
  };
}
