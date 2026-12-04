import { AppError } from "@pantryloop/backend-common";
import type { Logger } from "@pantryloop/backend-common";
import { z } from "zod";

export const PLATFORM_ROLES = [
  "PLATFORM_ADMIN",
  "DONOR_ADMIN",
  "DONOR_STAFF",
  "NGO_ADMIN",
  "NGO_STAFF",
  "DELIVERY_ADMIN",
  "DELIVERY_OPERATOR",
] as const;

export type PlatformRole = (typeof PLATFORM_ROLES)[number];

/** The only platform-level role in Phase 1 (R47). */
export type PlatformAdminRole = "PLATFORM_ADMIN";

export interface Membership {
  readonly organizationId: string;
  readonly organizationType: "DONOR" | "NGO" | "DELIVERY_PARTNER";
  readonly role: PlatformRole;
  readonly organizationStatus:
    "PENDING" | "VERIFIED" | "REJECTED" | "SUSPENDED";
}

export interface MembershipSnapshot {
  /** R31. The source of the flag is open decision OD-9. */
  readonly accountStatus: "ACTIVE" | "DISABLED";
  readonly memberships: readonly Membership[];
  /** R47. Membership-less platform roles. Empty when none. */
  readonly platformRoles: readonly PlatformAdminRole[];
}

export interface OrganizationServiceClient {
  /** Fails closed: when the answer is unknown it throws `UPSTREAM_UNAVAILABLE`. */
  getMembershipSnapshot(userId: string): Promise<MembershipSnapshot>;
}

const membershipSchema = z.object({
  organizationId: z.string().min(1),
  organizationType: z.enum(["DONOR", "NGO", "DELIVERY_PARTNER"]),
  role: z.enum(PLATFORM_ROLES),
  organizationStatus: z.enum(["PENDING", "VERIFIED", "REJECTED", "SUSPENDED"]),
});

const snapshotSchema = z.object({
  accountStatus: z.enum(["ACTIVE", "DISABLED"]),
  memberships: z.array(membershipSchema),
  // An absent field parses as an empty array (R47).
  platformRoles: z.array(z.literal("PLATFORM_ADMIN")).default([]),
});

export const upstreamUnavailable = (): AppError =>
  new AppError(
    503,
    "UPSTREAM_UNAVAILABLE",
    "The service is temporarily unavailable.",
  );

export interface HttpOrganizationServiceClientOptions {
  /** Origin of the Organization Service, for example `http://organization-service:3001`. */
  readonly baseUrl: string;
  readonly timeoutMs: number;
  readonly logger: Logger;
  /**
   * Returns a short-lived service token (audience `organization-service`, scope
   * `organization:read-membership`). Wired to the service identity signer once PL-003 exists.
   */
  readonly serviceToken: () => Promise<string>;
}

/**
 * Calls the Organization Service internal snapshot endpoint. Any error, timeout, non-2xx
 * status or malformed body raises `UPSTREAM_UNAVAILABLE`. It never returns an empty snapshot
 * to mean "unknown". Nothing from the request or response is logged except a reason code.
 */
export class HttpOrganizationServiceClient implements OrganizationServiceClient {
  readonly #options: HttpOrganizationServiceClientOptions;

  constructor(options: HttpOrganizationServiceClientOptions) {
    this.#options = options;
  }

  async getMembershipSnapshot(userId: string): Promise<MembershipSnapshot> {
    const { baseUrl, timeoutMs, logger, serviceToken } = this.#options;
    try {
      const url = new URL(
        `/internal/v1/users/${encodeURIComponent(userId)}/membership-snapshot`,
        baseUrl,
      );
      const response = await fetch(url, {
        method: "GET",
        headers: {
          accept: "application/json",
          authorization: `Bearer ${await serviceToken()}`,
        },
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) {
        logger.warn("Organization snapshot call failed", {
          reason: "STATUS",
          status: response.status,
        });
        throw upstreamUnavailable();
      }
      const parsed = snapshotSchema.safeParse(await response.json());
      if (!parsed.success) {
        logger.warn("Organization snapshot call failed", {
          reason: "MALFORMED",
        });
        throw upstreamUnavailable();
      }
      return parsed.data;
    } catch (error) {
      if (error instanceof AppError) throw error;
      const name = error instanceof Error ? error.name : "UNKNOWN";
      logger.warn("Organization snapshot call failed", {
        reason:
          name === "TimeoutError" || name === "AbortError"
            ? "TIMEOUT"
            : "NETWORK",
      });
      throw upstreamUnavailable();
    }
  }
}

/** In-memory contract double. Unknown users get a snapshot with an active account and no memberships. */
export class StubOrganizationServiceClient implements OrganizationServiceClient {
  readonly #snapshots = new Map<string, MembershipSnapshot>();
  #failure: AppError | undefined;
  calls = 0;

  setSnapshot(userId: string, snapshot: MembershipSnapshot): this {
    this.#snapshots.set(userId, snapshot);
    return this;
  }

  setDisabled(userId: string): this {
    return this.setSnapshot(userId, {
      accountStatus: "DISABLED",
      memberships: [],
      platformRoles: [],
    });
  }

  /** A caller with only platform roles: no memberships, so no active organization (R68). */
  setPlatformAdmin(userId: string): this {
    return this.setSnapshot(userId, {
      accountStatus: "ACTIVE",
      memberships: [],
      platformRoles: ["PLATFORM_ADMIN"],
    });
  }

  setNoMemberships(userId: string): this {
    return this.setSnapshot(userId, {
      accountStatus: "ACTIVE",
      memberships: [],
      platformRoles: [],
    });
  }

  /** Make every later call fail like the HTTP client does when the dependency is down. */
  failWithUnavailable(): this {
    this.#failure = upstreamUnavailable();
    return this;
  }

  recover(): this {
    this.#failure = undefined;
    return this;
  }

  getMembershipSnapshot(userId: string): Promise<MembershipSnapshot> {
    this.calls += 1;
    if (this.#failure !== undefined) return Promise.reject(this.#failure);
    return Promise.resolve(
      this.#snapshots.get(userId) ?? {
        accountStatus: "ACTIVE",
        memberships: [],
        platformRoles: [],
      },
    );
  }
}
