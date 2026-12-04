import { z } from "zod";
import { upstreamUnavailable } from "../../presentation/errors.ts";
import type {
  AccountContext,
  AccountContextProvider,
} from "../../presentation/middleware/account-status.middleware.ts";

/** Only the two fields this service needs. Memberships and anything else in the snapshot are ignored. */
const snapshotSchema = z.object({
  accountStatus: z.enum(["ACTIVE", "DISABLED"]),
  platformRoles: z.array(z.literal("PLATFORM_ADMIN")),
});

export interface HttpAccountContextProviderOptions {
  /** Base URL of Organization_Service on the private network. */
  readonly baseUrl: string;
  /** Short-lived Service_Token with audience organization-service and scope organization:read-membership. */
  readonly getServiceToken: () => Promise<string>;
  readonly getCorrelationId?: () => string | undefined;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
}

const DEFAULT_TIMEOUT_MS = 3000;

/**
 * Reads the account status and platform roles from PL-003's
 * `GET /internal/v1/users/{userId}/membership-snapshot`. Every failure (network, timeout, non-2xx, malformed
 * body, token error) rejects with UPSTREAM_UNAVAILABLE, so the request fails closed (FR-113). Nothing is cached.
 */
export class HttpAccountContextProvider implements AccountContextProvider {
  private readonly options: HttpAccountContextProviderOptions;

  constructor(options: HttpAccountContextProviderOptions) {
    this.options = options;
  }

  async getAccountContext(userId: string): Promise<AccountContext> {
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
      // The cause is dropped on purpose: it could carry URLs or ids.
      throw upstreamUnavailable();
    }
  }
}
