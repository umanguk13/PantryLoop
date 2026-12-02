import { z } from "zod";
import { upstreamUnavailable } from "../../presentation/errors.ts";
import type {
  OrganizationContextClient,
  OrganizationMembershipSnapshot,
} from "./organization-context-client.ts";

/** Scope the Service_Token must carry for this call (PL-003 Internal_API). */
export const ORGANIZATION_READ_MEMBERSHIP_SCOPE =
  "organization:read-membership";

/** Extra fields in the snapshot are ignored. Missing or malformed ones fail closed. */
const snapshotSchema = z.object({
  accountStatus: z.enum(["ACTIVE", "DISABLED"]),
  platformRoles: z.array(z.literal("PLATFORM_ADMIN")),
  memberships: z.array(
    z.object({
      organizationId: z.string().min(1),
      organizationType: z.enum(["DONOR", "NGO", "DELIVERY_PARTNER"]),
      role: z.string().min(1),
      organizationStatus: z.enum([
        "PENDING",
        "VERIFIED",
        "REJECTED",
        "SUSPENDED",
      ]),
    }),
  ),
});

export interface HttpOrganizationContextClientOptions {
  /** Base URL of Organization_Service on the private network, no trailing path. */
  readonly baseUrl: string;
  /** Returns a short-lived Service_Token with audience organization-service and the read-membership scope. */
  readonly getServiceToken: () => Promise<string>;
  /** Returns the current correlation ID, if any, to forward as x-correlation-id. */
  readonly getCorrelationId?: () => string | undefined;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
}

const DEFAULT_TIMEOUT_MS = 3000;

/**
 * Client for PL-003's `GET /internal/v1/users/{userId}/membership-snapshot`. Every failure (network,
 * timeout, any non-2xx, malformed body, token error) rejects with UPSTREAM_UNAVAILABLE, so the request fails
 * closed. The cause is dropped on purpose because it could carry URLs or ids. Nothing is cached.
 * The endpoint always answers 200: an unknown user is an active account with no memberships.
 */
export class HttpOrganizationContextClient implements OrganizationContextClient {
  private readonly options: HttpOrganizationContextClientOptions;

  constructor(options: HttpOrganizationContextClientOptions) {
    this.options = options;
  }

  async getMembershipSnapshot(
    userId: string,
  ): Promise<OrganizationMembershipSnapshot> {
    const fetchImpl = this.options.fetchImpl ?? fetch;
    const base = this.options.baseUrl.replace(/\/+$/, "");
    const url = `${base}/internal/v1/users/${encodeURIComponent(userId)}/membership-snapshot`;
    try {
      const headers: Record<string, string> = {
        authorization: `Bearer ${await this.options.getServiceToken()}`,
        accept: "application/json",
      };
      const correlationId = this.options.getCorrelationId?.();
      if (correlationId) headers["x-correlation-id"] = correlationId;
      const response = await fetchImpl(url, {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(
          this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        ),
      });
      if (!response.ok) throw new Error("unexpected upstream status");
      return snapshotSchema.parse(await response.json());
    } catch {
      throw upstreamUnavailable();
    }
  }
}
