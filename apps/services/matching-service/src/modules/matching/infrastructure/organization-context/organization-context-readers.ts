import { getCorrelationId } from "@pantryloop/backend-common";
import type { ServiceConfig } from "../../../../config/config.ts";
import type { MatchingStore } from "../../application/ports/matching-store.ts";
import type {
  NgoMembershipView,
  NgoProjectionReader,
  NgoVerificationStatus,
} from "../../application/ports/ngo-projection-reader.ts";
import type {
  PlatformAccountContext,
  PlatformAccountReader,
} from "../../application/ports/platform-account-reader.ts";
import { upstreamUnavailable } from "../../presentation/errors.ts";
import {
  HttpOrganizationContextClient,
  ORGANIZATION_READ_MEMBERSHIP_SCOPE,
} from "./http-organization-context-client.ts";
import type { OrganizationContextClient } from "./organization-context-client.ts";
import {
  ORGANIZATION_SERVICE_AUDIENCE,
  createServiceTokenProvider,
} from "./service-token-provider.ts";

/** Reads one NGO's verification status from Matching's own `NgoProjection` row. Resolves undefined when there is no row. */
export type NgoProjectionStatusLookup = (
  organizationId: string,
) => Promise<NgoVerificationStatus | undefined>;

/** Projection lookup backed by the unit of work (`ngoProjections.findById`). */
export function createNgoProjectionStatusLookup(
  store: MatchingStore,
): NgoProjectionStatusLookup {
  return (organizationId) =>
    store.run(async (ctx) => {
      const row =
        await ctx.repositories.ngoProjections.findById(organizationId);
      return row?.verificationStatus;
    });
}

/**
 * `NgoProjectionReader` for the verified-NGO gate (FR-018, SEC-002).
 *
 * Two sources are combined, and the stricter answer wins:
 * 1. The LIVE membership snapshot from Organization_Service decides whether the caller holds an active
 *    membership in that organization, that the organization is an NGO, and that the account is ACTIVE. This
 *    is read on every request, so a removed member or disabled account loses access immediately (the
 *    projection holds no memberships).
 * 2. Matching's own `NgoProjection` row supplies the verification status, as FR-018 requires ("read from its
 *    own Ngo_Projection"). A missing row means "not a verified NGO yet" (fail closed).
 *
 * The result is VERIFIED only when the projection AND the live snapshot both say VERIFIED. If the projection
 * is behind a suspension, the live status still blocks the caller. If the projection is behind a
 * verification, the caller stays blocked until the event or a rebuild catches up. The projection is never
 * used to authorize a state change elsewhere.
 */
export class OrganizationNgoProjectionReader implements NgoProjectionReader {
  private readonly client: OrganizationContextClient;
  private readonly projectedStatus: NgoProjectionStatusLookup;

  constructor(
    client: OrganizationContextClient,
    projectedStatus: NgoProjectionStatusLookup,
  ) {
    this.client = client;
    this.projectedStatus = projectedStatus;
  }

  async findActiveMembership(
    userId: string,
    organizationId: string,
  ): Promise<NgoMembershipView | undefined> {
    const snapshot = await this.client.getMembershipSnapshot(userId);
    if (snapshot.accountStatus !== "ACTIVE") return undefined;
    const wanted = organizationId.toLowerCase();
    const membership = snapshot.memberships.find(
      (item) =>
        item.organizationId.toLowerCase() === wanted &&
        item.organizationType === "NGO",
    );
    if (membership === undefined) return undefined;
    const projected = await this.projectedStatus(organizationId);
    if (projected === undefined) return undefined;
    const verificationStatus: NgoVerificationStatus =
      projected !== "VERIFIED" ? projected : membership.organizationStatus;
    return { organizationId, verificationStatus };
  }
}

/** `PlatformAccountReader` over the same snapshot. Matching keeps no platform-role data of its own. */
export class OrganizationPlatformAccountReader implements PlatformAccountReader {
  private readonly client: OrganizationContextClient;

  constructor(client: OrganizationContextClient) {
    this.client = client;
  }

  async getAccountContext(userId: string): Promise<PlatformAccountContext> {
    const snapshot = await this.client.getMembershipSnapshot(userId);
    return {
      accountStatus: snapshot.accountStatus,
      platformRoles: snapshot.platformRoles,
    };
  }
}

/** Client that refuses every call. Used when the Organization URL or signing key is not configured (fail closed). */
const unavailableClient: OrganizationContextClient = {
  getMembershipSnapshot: () => Promise.reject(upstreamUnavailable()),
};

/**
 * HTTP client of Organization_Service with a short-lived service token. Needs ORGANIZATION_SERVICE_URL and
 * SERVICE_IDENTITY_PRIVATE_KEY. Without either, every call fails with UPSTREAM_UNAVAILABLE (503).
 */
export function buildOrganizationContextClient(
  config: Pick<
    ServiceConfig,
    | "ORGANIZATION_SERVICE_URL"
    | "SERVICE_IDENTITY_PRIVATE_KEY"
    | "INTERNAL_TOKEN_TTL_SECONDS"
  >,
): OrganizationContextClient {
  const baseUrl = config.ORGANIZATION_SERVICE_URL;
  const privateKeyPem = config.SERVICE_IDENTITY_PRIVATE_KEY;
  if (baseUrl === undefined || privateKeyPem === undefined) {
    return unavailableClient;
  }
  const getServiceToken = createServiceTokenProvider({
    privateKeyPem,
    audience: ORGANIZATION_SERVICE_AUDIENCE,
    scopes: [ORGANIZATION_READ_MEMBERSHIP_SCOPE],
    ...(config.INTERNAL_TOKEN_TTL_SECONDS !== undefined && {
      ttlSeconds: config.INTERNAL_TOKEN_TTL_SECONDS,
    }),
  });
  return new HttpOrganizationContextClient({
    baseUrl,
    getServiceToken,
    getCorrelationId,
  });
}

export interface OrganizationContextReaders {
  readonly ngoProjectionReader: NgoProjectionReader;
  readonly platformAccountReader: PlatformAccountReader;
}

/** Both readers over one client. `store` is the unit of work used to read the NGO projection. */
export function buildOrganizationContextReaders(
  config: Parameters<typeof buildOrganizationContextClient>[0],
  store: MatchingStore,
  client: OrganizationContextClient = buildOrganizationContextClient(config),
): OrganizationContextReaders {
  return {
    ngoProjectionReader: new OrganizationNgoProjectionReader(
      client,
      createNgoProjectionStatusLookup(store),
    ),
    platformAccountReader: new OrganizationPlatformAccountReader(client),
  };
}
