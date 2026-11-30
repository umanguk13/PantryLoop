/**
 * Organization-context resolver (PL-002 task 8.3; R11, R12, R13, R31, N6).
 *
 * Caches membership snapshots per user for a short TTL and resolves the active organization
 * from the `X-Active-Organization-Id` header. Fails closed: dependency failures propagate
 * (`UPSTREAM_UNAVAILABLE`) and are never cached. A header value that is not one of the
 * caller's memberships is rejected with `FORBIDDEN` and never forwarded.
 */
import { forbidden } from "@pantryloop/backend-common";
import type {
  Membership,
  MembershipSnapshot,
  OrganizationServiceClient,
  PlatformRole,
} from "../clients/organization-service-client.ts";

export { ACTIVE_ORGANIZATION_HEADER } from "../middleware/cors.ts";

export interface OrganizationContext {
  readonly accountStatus: MembershipSnapshot["accountStatus"];
  readonly memberships: readonly Membership[];
  readonly activeOrganizationId: string | undefined;
  /** Roles held in the active organization plus `platformRoles`. Empty when neither exists. */
  readonly roles: readonly PlatformRole[];
  /** R47. Membership-less platform roles from the snapshot. */
  readonly platformRoles: MembershipSnapshot["platformRoles"];
}

export interface OrganizationContextResolverOptions {
  readonly client: OrganizationServiceClient;
  /** `ORGANIZATION_CONTEXT_CACHE_TTL_SECONDS`. 0 disables caching. */
  readonly cacheTtlSeconds: number;
  /** Injectable clock in epoch milliseconds, for tests. */
  readonly now?: () => number;
}

export interface ReadOptions {
  /** Bypass the TTL cache for this read (R67). Defaults to the cached read. */
  readonly fresh?: boolean;
}

interface CacheEntry {
  readonly snapshot: MembershipSnapshot;
  readonly expiresAt: number;
}

/**
 * Pure active-organization selection. `header` is the raw header value, `undefined` when absent.
 * A present value (including an empty one) must equal a membership's organizationId.
 */
export const resolveActiveOrganization = (
  memberships: readonly Membership[],
  header: string | readonly string[] | undefined,
): { activeOrganizationId: string | undefined; roles: PlatformRole[] } => {
  let activeOrganizationId: string | undefined;
  if (header !== undefined) {
    if (typeof header !== "string") throw forbidden();
    if (!memberships.some((m) => m.organizationId === header)) {
      throw forbidden();
    }
    activeOrganizationId = header;
  } else if (memberships.length === 1) {
    activeOrganizationId = memberships[0]?.organizationId;
  }
  const roles =
    activeOrganizationId === undefined
      ? []
      : [
          ...new Set(
            memberships
              .filter((m) => m.organizationId === activeOrganizationId)
              .map((m) => m.role),
          ),
        ];
  return { activeOrganizationId, roles };
};

export class OrganizationContextResolver {
  readonly #client: OrganizationServiceClient;
  readonly #ttlMs: number;
  readonly #now: () => number;
  readonly #cache = new Map<string, CacheEntry>();

  constructor(options: OrganizationContextResolverOptions) {
    this.#client = options.client;
    this.#ttlMs = Math.max(0, options.cacheTtlSeconds) * 1000;
    this.#now = options.now ?? Date.now;
  }

  /**
   * Returns a cached snapshot while fresh. Failures from the client are rethrown and not cached.
   * `fresh: true` skips the cache read and stores the new snapshot (R67, OD-15).
   */
  async getSnapshot(
    userId: string,
    options: ReadOptions = {},
  ): Promise<MembershipSnapshot> {
    const now = this.#now();
    const hit = this.#cache.get(userId);
    if (hit !== undefined) {
      if (options.fresh !== true && hit.expiresAt > now) return hit.snapshot;
      this.#cache.delete(userId);
    }
    const snapshot = await this.#client.getMembershipSnapshot(userId);
    if (this.#ttlMs > 0) {
      this.#cache.set(userId, { snapshot, expiresAt: now + this.#ttlMs });
    }
    return snapshot;
  }

  invalidate(userId: string): void {
    this.#cache.delete(userId);
  }

  async resolve(
    userId: string,
    activeOrganizationHeader: string | readonly string[] | undefined,
    options: ReadOptions = {},
  ): Promise<OrganizationContext> {
    const snapshot = await this.getSnapshot(userId, options);
    const { activeOrganizationId, roles } = resolveActiveOrganization(
      snapshot.memberships,
      activeOrganizationHeader,
    );
    // R68: platformRoles never select an active organization. They only add to roles.
    return {
      accountStatus: snapshot.accountStatus,
      memberships: snapshot.memberships,
      activeOrganizationId,
      roles: [...new Set<PlatformRole>([...roles, ...snapshot.platformRoles])],
      platformRoles: snapshot.platformRoles,
    };
  }
}
