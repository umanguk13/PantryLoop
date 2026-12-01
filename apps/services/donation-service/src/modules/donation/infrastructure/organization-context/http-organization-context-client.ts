import { z } from "zod";
import { upstreamUnavailable } from "../../presentation/errors.ts";
import type {
  MembershipCheckResult,
  OrganizationContextClient,
} from "./organization-context-client.ts";

/** Scope the Service_Token must carry for this call (design.md). */
export const ORGANIZATION_READ_MEMBERSHIP_SCOPE =
  "organization:read-membership";

const membershipResponseSchema = z.discriminatedUnion("active", [
  z.object({
    active: z.literal(true),
    role: z.enum(["DONOR_ADMIN", "DONOR_STAFF"]),
    organizationStatus: z.enum([
      "PENDING",
      "VERIFIED",
      "REJECTED",
      "SUSPENDED",
    ]),
  }),
  z.object({ active: z.literal(false) }),
]);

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
 * Shell client for PL-003's Internal_API. Every failure (network, timeout,
 * non-2xx other than 404, malformed body, token error) rejects with
 * UPSTREAM_UNAVAILABLE. Nothing is cached (FR-113).
 * A 404 means the caller has no membership in that organization.
 */
export class HttpOrganizationContextClient implements OrganizationContextClient {
  private readonly options: HttpOrganizationContextClientOptions;

  constructor(options: HttpOrganizationContextClientOptions) {
    this.options = options;
  }

  async checkMembership(
    userId: string,
    organizationId: string,
  ): Promise<MembershipCheckResult> {
    const fetchImpl = this.options.fetchImpl ?? fetch;
    const base = this.options.baseUrl.replace(/\/+$/, "");
    const url = `${base}/internal/v1/organizations/${encodeURIComponent(organizationId)}/memberships/${encodeURIComponent(userId)}`;
    try {
      const token = await this.options.getServiceToken();
      const headers: Record<string, string> = {
        authorization: `Bearer ${token}`,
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
      if (response.status === 404) return { active: false };
      if (!response.ok) throw new Error("unexpected upstream status");
      return membershipResponseSchema.parse(await response.json());
    } catch {
      // The cause is dropped on purpose: it could carry URLs or ids.
      throw upstreamUnavailable();
    }
  }
}
