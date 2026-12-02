import { policyNotConfigured } from "../../presentation/errors.ts";

/**
 * Technical settings of the matching policy catalog port (design.md). Business
 * policy (weights, category allowlist, distance rule, tie-breakers) is NOT here:
 * it lives in versioned `PolicyVersion` rows.
 */
export interface MatchingPolicyCatalogConfig {
  /** Engineering value, may carry a default (A-08 pattern). */
  readonly listDefaultLimit?: number;
  /** Engineering value, may carry a default (A-08 pattern). */
  readonly listMaxLimit?: number;
  /** OD-02 ceiling on a caller-supplied search radius. No default: unset fails the dependent query. */
  readonly geoSearchMaxRadiusMeters?: number;
}

/** The slice of the validated service configuration this port reads. */
export interface MatchingPolicyCatalogEnv {
  readonly MATCHING_LIST_DEFAULT_LIMIT?: number | undefined;
  readonly MATCHING_LIST_MAX_LIMIT?: number | undefined;
  readonly MATCHING_GEO_SEARCH_MAX_RADIUS_METERS?: number | undefined;
}

/** Policy catalog view of a validated configuration. Unset values stay undefined. */
export const toMatchingPolicyCatalogConfig = (
  config: MatchingPolicyCatalogEnv,
): MatchingPolicyCatalogConfig => ({
  ...(config.MATCHING_LIST_DEFAULT_LIMIT === undefined
    ? {}
    : { listDefaultLimit: config.MATCHING_LIST_DEFAULT_LIMIT }),
  ...(config.MATCHING_LIST_MAX_LIMIT === undefined
    ? {}
    : { listMaxLimit: config.MATCHING_LIST_MAX_LIMIT }),
  ...(config.MATCHING_GEO_SEARCH_MAX_RADIUS_METERS === undefined
    ? {}
    : {
        geoSearchMaxRadiusMeters: config.MATCHING_GEO_SEARCH_MAX_RADIUS_METERS,
      }),
});

/**
 * Returns the radius ceiling for a geographic search.
 * @throws AppError POLICY_NOT_CONFIGURED (503) when it is unset (NFR-010, FR-054).
 */
export function requireGeoSearchMaxRadiusMeters(
  catalog: MatchingPolicyCatalogConfig,
): number {
  if (catalog.geoSearchMaxRadiusMeters === undefined) {
    throw policyNotConfigured();
  }
  return catalog.geoSearchMaxRadiusMeters;
}
