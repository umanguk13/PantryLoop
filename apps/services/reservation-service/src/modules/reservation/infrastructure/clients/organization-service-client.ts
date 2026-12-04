import { notFound } from "@pantryloop/backend-common";
import type { ServiceIdentitySigner } from "@pantryloop/backend-common";
import { z } from "zod";
import {
  callJson,
  createServiceTokenProvider,
  dependencyUnavailable,
  DEFAULT_OUTBOUND_TIMEOUT_MS,
  type OutboundCallContext,
  type StubAvailability,
} from "./outbound-http.ts";

const geoPoint = z.object({ lat: z.number(), lng: z.number() });

/** Service area as PL-003 returns it. Only passed on to Matching, never interpreted here. */
const serviceAreaSchema = z.discriminatedUnion("kind", [
  z.object({
    id: z.string(),
    kind: z.literal("RADIUS"),
    center: geoPoint,
    radiusMeters: z.number().positive(),
  }),
  z.object({
    id: z.string(),
    kind: z.literal("POLYGON"),
    vertices: z.array(geoPoint),
  }),
]);
export type ServiceAreaSummary = z.infer<typeof serviceAreaSchema>;

/** Eligibility_Snapshot (design.md). Held in memory for one request only (DO-005). */
export interface EligibilitySnapshot {
  readonly organizationId: string;
  readonly organizationType: "DONOR" | "NGO" | "DELIVERY_PARTNER";
  readonly verificationStatus:
    "PENDING" | "VERIFIED" | "REJECTED" | "SUSPENDED";
  /** `null` when the caller has no active membership in the organization. */
  readonly callerMembership: { active: boolean; role: string } | null;
  readonly capabilityVersion: number;
  readonly serviceAreas: readonly ServiceAreaSummary[];
  readonly aggregateVersion: number;
}

/**
 * Membership-check result (PL-003 `GET /internal/v1/organizations/{id}/memberships/{userId}`).
 * An unknown organization or user yields `active: false`, never an error.
 */
export interface MembershipCheckResult {
  readonly organizationId: string;
  readonly userId: string;
  readonly active: boolean;
  readonly role: string | null;
  readonly organizationStatus: string | null;
}

export interface OrganizationServiceClient {
  checkMembership(
    organizationId: string,
    userId: string,
    context?: OutboundCallContext,
  ): Promise<MembershipCheckResult>;
  getEligibilitySnapshot(
    organizationId: string,
    userId: string,
    context?: OutboundCallContext,
  ): Promise<EligibilitySnapshot>;
}

/** Scope of PL-003's `GET /internal/v1/organizations/{id}/eligibility-snapshot`. */
export const ORGANIZATION_READ_SNAPSHOT_SCOPE = "organization:read-snapshot";

/** Scope of PL-003's `GET /internal/v1/organizations/{id}/memberships/{userId}`. */
export const ORGANIZATION_READ_MEMBERSHIP_SCOPE =
  "organization:read-membership";

const membershipWireSchema = z.object({
  organizationId: z.string().min(1),
  userId: z.string().min(1),
  active: z.boolean(),
  role: z.string().nullable(),
  organizationStatus: z.string().nullable(),
});

/** PL-003's real wire shape (organization-service `EligibilitySnapshot`), mapped to the design's port shape. */
const wireSchema = z.object({
  organizationId: z.string().min(1),
  organizationType: z.enum(["DONOR", "NGO", "DELIVERY_PARTNER"]),
  status: z.enum(["PENDING", "VERIFIED", "REJECTED", "SUSPENDED"]),
  aggregateVersion: z.number().int().min(0),
  callerMembership: z
    .object({ role: z.string().min(1), status: z.literal("ACTIVE") })
    .optional(),
  capabilityVersion: z.number().int().min(0),
  serviceAreas: z.array(serviceAreaSchema),
});

export interface HttpOrganizationServiceClientOptions {
  readonly baseUrl: string;
  readonly signer: Pick<ServiceIdentitySigner, "sign">;
  /** Audience of the outbound token (RESERVATION_ORGANIZATION_TOKEN_AUDIENCE). */
  readonly audience: string;
  readonly tokenTtlSeconds?: number;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
}

/** Calls PL-003's real route: `GET /internal/v1/organizations/{id}/eligibility-snapshot?userId=`. */
export class HttpOrganizationServiceClient implements OrganizationServiceClient {
  private readonly options: HttpOrganizationServiceClientOptions;
  private readonly getToken: () => Promise<string>;
  private readonly getMembershipToken: () => Promise<string>;

  constructor(options: HttpOrganizationServiceClientOptions) {
    this.options = options;
    this.getMembershipToken = createServiceTokenProvider({
      signer: options.signer,
      audience: options.audience,
      scopes: [ORGANIZATION_READ_MEMBERSHIP_SCOPE],
      ...(options.tokenTtlSeconds !== undefined && {
        ttlSeconds: options.tokenTtlSeconds,
      }),
    });
    this.getToken = createServiceTokenProvider({
      signer: options.signer,
      audience: options.audience,
      scopes: [ORGANIZATION_READ_SNAPSHOT_SCOPE],
      ...(options.tokenTtlSeconds !== undefined && {
        ttlSeconds: options.tokenTtlSeconds,
      }),
    });
  }

  async checkMembership(
    organizationId: string,
    userId: string,
    context?: OutboundCallContext,
  ): Promise<MembershipCheckResult> {
    const wire = await callJson({
      dependency: "organization",
      baseUrl: this.options.baseUrl,
      path: `/internal/v1/organizations/${encodeURIComponent(organizationId)}/memberships/${encodeURIComponent(userId)}`,
      method: "GET",
      getToken: this.getMembershipToken,
      schema: membershipWireSchema,
      timeoutMs: this.options.timeoutMs ?? DEFAULT_OUTBOUND_TIMEOUT_MS,
      fetchImpl: this.options.fetchImpl ?? fetch,
      context,
    });
    if (wire.organizationId !== organizationId || wire.userId !== userId) {
      throw dependencyUnavailable("organization");
    }
    return wire;
  }

  async getEligibilitySnapshot(
    organizationId: string,
    userId: string,
    context?: OutboundCallContext,
  ): Promise<EligibilitySnapshot> {
    const wire = await callJson({
      dependency: "organization",
      baseUrl: this.options.baseUrl,
      path: `/internal/v1/organizations/${encodeURIComponent(organizationId)}/eligibility-snapshot?userId=${encodeURIComponent(userId)}`,
      method: "GET",
      getToken: this.getToken,
      schema: wireSchema,
      timeoutMs: this.options.timeoutMs ?? DEFAULT_OUTBOUND_TIMEOUT_MS,
      fetchImpl: this.options.fetchImpl ?? fetch,
      context,
    });
    if (wire.organizationId !== organizationId) {
      throw dependencyUnavailable("organization");
    }
    return {
      organizationId: wire.organizationId,
      organizationType: wire.organizationType,
      verificationStatus: wire.status,
      callerMembership:
        wire.callerMembership === undefined
          ? null
          : { active: true, role: wire.callerMembership.role },
      capabilityVersion: wire.capabilityVersion,
      serviceAreas: wire.serviceAreas,
      aggregateVersion: wire.aggregateVersion,
    };
  }
}

/** Deterministic in-memory double. An unknown organization is NOT_FOUND, like the real route. */
export class StubOrganizationServiceClient
  implements OrganizationServiceClient, StubAvailability
{
  private readonly snapshots = new Map<string, EligibilitySnapshot>();
  private unavailable = false;
  readonly requests: { organizationId: string; userId: string }[] = [];

  constructor(snapshots: readonly EligibilitySnapshot[] = []) {
    for (const snapshot of snapshots) this.set(snapshot);
  }

  set(snapshot: EligibilitySnapshot): void {
    this.snapshots.set(snapshot.organizationId, snapshot);
  }

  setUnavailable(unavailable: boolean): void {
    this.unavailable = unavailable;
  }

  /** Derived from the eligibility snapshot's `callerMembership`; unknown organization is `active: false`. */
  checkMembership(
    organizationId: string,
    userId: string,
    _context?: OutboundCallContext,
  ): Promise<MembershipCheckResult> {
    this.requests.push({ organizationId, userId });
    if (this.unavailable) {
      return Promise.reject(dependencyUnavailable("organization"));
    }
    const snapshot = this.snapshots.get(organizationId);
    const membership = snapshot?.callerMembership ?? null;
    return Promise.resolve({
      organizationId,
      userId,
      active: membership?.active === true,
      role: membership?.role ?? null,
      organizationStatus: snapshot?.verificationStatus ?? null,
    });
  }

  getEligibilitySnapshot(
    organizationId: string,
    userId: string,
    _context?: OutboundCallContext,
  ): Promise<EligibilitySnapshot> {
    this.requests.push({ organizationId, userId });
    if (this.unavailable) {
      return Promise.reject(dependencyUnavailable("organization"));
    }
    const snapshot = this.snapshots.get(organizationId);
    return snapshot === undefined
      ? Promise.reject(notFound())
      : Promise.resolve(snapshot);
  }
}
