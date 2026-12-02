import { notFound } from "@pantryloop/backend-common";
import { z } from "zod";
import {
  callJson,
  createServiceTokenProvider,
  dependencyUnavailable,
  DEFAULT_OUTBOUND_TIMEOUT_MS,
  type OutboundCallContext,
  type StubAvailability,
} from "./outbound-http.ts";
import type { ServiceIdentitySigner } from "@pantryloop/backend-common";

/** Reservability_Snapshot (design.md, Synchronous dependency ports). Held in memory for one request only (DO-005). */
export interface ReservabilitySnapshot {
  readonly donationId: string;
  /**
   * Owning donor organization. Stored on the reservation for tenant scoping (SEC-004). An identifier only,
   * never an address or contact. Added to the design's snapshot shape: the reservation row needs it and no
   * other port supplies it.
   */
  readonly donorOrganizationId: string;
  readonly status:
    "PUBLISHED" | "PAUSED" | "CANCELLED" | "EXPIRED" | "COMPLETED" | "RESERVED";
  /** ISO 8601 UTC. */
  readonly collectionDeadline: string;
  readonly quantity: number;
  readonly unit: string;
  readonly aggregateVersion: number;
}

/**
 * Port to Donation_Service. The Service_Token is minted inside the Http implementation (SEC-006), so callers
 * pass only the subject and an optional correlation context.
 */
export interface DonationServiceClient {
  getReservabilitySnapshot(
    donationId: string,
    context?: OutboundCallContext,
  ): Promise<ReservabilitySnapshot>;
}

export const DONATION_READ_RESERVABILITY_SCOPE = "donation:read-reservability";

const snapshotSchema = z.object({
  donationId: z.string().min(1),
  donorOrganizationId: z.string().min(1),
  status: z.enum([
    "PUBLISHED",
    "PAUSED",
    "CANCELLED",
    "EXPIRED",
    "COMPLETED",
    "RESERVED",
  ]),
  collectionDeadline: z.iso.datetime({ offset: true }),
  quantity: z.number().positive(),
  unit: z.string().min(1),
  aggregateVersion: z.number().int().min(0),
});

export interface HttpDonationServiceClientOptions {
  readonly baseUrl: string;
  readonly signer: Pick<ServiceIdentitySigner, "sign">;
  /** Audience of the outbound token (RESERVATION_DONATION_TOKEN_AUDIENCE). */
  readonly audience: string;
  readonly tokenTtlSeconds?: number;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
}

/** `GET /internal/v1/donations/{id}/reservability` with scope `donation:read-reservability`. */
export class HttpDonationServiceClient implements DonationServiceClient {
  private readonly options: HttpDonationServiceClientOptions;
  private readonly getToken: () => Promise<string>;

  constructor(options: HttpDonationServiceClientOptions) {
    this.options = options;
    this.getToken = createServiceTokenProvider({
      signer: options.signer,
      audience: options.audience,
      scopes: [DONATION_READ_RESERVABILITY_SCOPE],
      ...(options.tokenTtlSeconds !== undefined && {
        ttlSeconds: options.tokenTtlSeconds,
      }),
    });
  }

  async getReservabilitySnapshot(
    donationId: string,
    context?: OutboundCallContext,
  ): Promise<ReservabilitySnapshot> {
    const snapshot = await callJson({
      dependency: "donation",
      baseUrl: this.options.baseUrl,
      path: `/internal/v1/donations/${encodeURIComponent(donationId)}/reservability`,
      method: "GET",
      getToken: this.getToken,
      schema: snapshotSchema,
      timeoutMs: this.options.timeoutMs ?? DEFAULT_OUTBOUND_TIMEOUT_MS,
      fetchImpl: this.options.fetchImpl ?? fetch,
      context,
    });
    // A snapshot for a different donation is a broken contract, not data to trust.
    if (snapshot.donationId !== donationId) {
      throw dependencyUnavailable("donation");
    }
    return snapshot;
  }
}

/** Deterministic in-memory double. An unknown donation is NOT_FOUND, like the real route. */
export class StubDonationServiceClient
  implements DonationServiceClient, StubAvailability
{
  private readonly snapshots = new Map<string, ReservabilitySnapshot>();
  private unavailable = false;
  readonly requestedDonationIds: string[] = [];

  constructor(snapshots: readonly ReservabilitySnapshot[] = []) {
    for (const snapshot of snapshots) this.set(snapshot);
  }

  set(snapshot: ReservabilitySnapshot): void {
    this.snapshots.set(snapshot.donationId, snapshot);
  }

  setUnavailable(unavailable: boolean): void {
    this.unavailable = unavailable;
  }

  getReservabilitySnapshot(
    donationId: string,
    _context?: OutboundCallContext,
  ): Promise<ReservabilitySnapshot> {
    this.requestedDonationIds.push(donationId);
    if (this.unavailable) {
      return Promise.reject(dependencyUnavailable("donation"));
    }
    const snapshot = this.snapshots.get(donationId);
    return snapshot === undefined
      ? Promise.reject(notFound())
      : Promise.resolve(snapshot);
  }
}
