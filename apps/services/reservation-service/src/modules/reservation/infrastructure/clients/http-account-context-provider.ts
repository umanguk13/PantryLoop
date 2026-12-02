import {
  getCorrelationId,
  ServiceIdentitySigner,
} from "@pantryloop/backend-common";
import type { ServiceIdentitySigner as ServiceIdentitySignerType } from "@pantryloop/backend-common";
import { z } from "zod";
import type { ServiceConfig } from "../../../../config/config.ts";
import type {
  AccountContext,
  AccountContextProvider,
} from "../../presentation/middleware/account-status.middleware.ts";
import { upstreamUnavailable } from "../../presentation/errors.ts";
import {
  createServiceTokenProvider,
  DEFAULT_OUTBOUND_TIMEOUT_MS,
} from "./outbound-http.ts";
import { ORGANIZATION_READ_MEMBERSHIP_SCOPE } from "./organization-service-client.ts";

const accountContextSchema = z.object({
  accountStatus: z.enum(["ACTIVE", "DISABLED"]),
  platformRoles: z.array(z.literal("PLATFORM_ADMIN")),
});

export class HttpAccountContextProvider implements AccountContextProvider {
  private readonly baseUrl: string;
  private readonly getToken: () => Promise<string>;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: {
    readonly baseUrl: string;
    readonly signer: Pick<ServiceIdentitySignerType, "sign">;
    readonly audience: string;
    readonly tokenTtlSeconds?: number;
    readonly timeoutMs?: number;
    readonly fetchImpl?: typeof fetch;
  }) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.getToken = createServiceTokenProvider({
      signer: options.signer,
      audience: options.audience,
      scopes: [ORGANIZATION_READ_MEMBERSHIP_SCOPE],
      ...(options.tokenTtlSeconds === undefined
        ? {}
        : { ttlSeconds: options.tokenTtlSeconds }),
    });
    this.timeoutMs = options.timeoutMs ?? DEFAULT_OUTBOUND_TIMEOUT_MS;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async getAccountContext(userId: string): Promise<AccountContext> {
    const url = `${this.baseUrl}/internal/v1/users/${encodeURIComponent(userId)}/membership-snapshot`;
    try {
      const headers: Record<string, string> = {
        authorization: `Bearer ${await this.getToken()}`,
        accept: "application/json",
      };
      const correlationId = getCorrelationId();
      if (correlationId) headers["x-correlation-id"] = correlationId;
      const response = await this.fetchImpl(url, {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!response.ok) throw new Error("unexpected upstream status");
      return accountContextSchema.parse(await response.json());
    } catch {
      throw upstreamUnavailable();
    }
  }
}

export function buildAccountContextProvider(
  config: ServiceConfig,
): AccountContextProvider {
  const { ORGANIZATION_SERVICE_URL, SERVICE_IDENTITY_PRIVATE_KEY } = config;
  const audience = config.RESERVATION_ORGANIZATION_TOKEN_AUDIENCE;
  if (
    ORGANIZATION_SERVICE_URL === undefined ||
    SERVICE_IDENTITY_PRIVATE_KEY === undefined ||
    audience === undefined
  ) {
    return {
      getAccountContext: () => Promise.reject(upstreamUnavailable()),
    };
  }
  return new HttpAccountContextProvider({
    baseUrl: ORGANIZATION_SERVICE_URL,
    signer: new ServiceIdentitySigner({
      privateKeyPem: SERVICE_IDENTITY_PRIVATE_KEY,
    }),
    audience,
    ...(config.INTERNAL_TOKEN_TTL_SECONDS === undefined
      ? {}
      : { tokenTtlSeconds: config.INTERNAL_TOKEN_TTL_SECONDS }),
  });
}
