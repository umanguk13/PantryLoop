import { ServiceIdentitySigner } from "@pantryloop/backend-common";

/** Audience of the Organization Service internal API (PL-003). */
export const ORGANIZATION_SERVICE_AUDIENCE = "organization-service";
export const MATCHING_SERVICE_CALLER = "matching-service";

export interface ServiceTokenProviderOptions {
  /** PKCS8 PEM private key (SERVICE_IDENTITY_PRIVATE_KEY). Never logged. */
  readonly privateKeyPem: string;
  readonly audience: string;
  readonly scopes: readonly string[];
  /** Token lifetime. Short on purpose (security.md, Internal calls). */
  readonly ttlSeconds?: number;
  /** Tokens are re-signed this many seconds before they expire. */
  readonly refreshMarginSeconds?: number;
  readonly caller?: string;
  readonly keyId?: string;
  /** Epoch milliseconds, injected for tests. */
  readonly now?: () => number;
}

/** Lifetime of an outbound service token when `INTERNAL_TOKEN_TTL_SECONDS` is unset. */
export const DEFAULT_SERVICE_TOKEN_TTL_SECONDS = 60;
const DEFAULT_TTL_SECONDS = DEFAULT_SERVICE_TOKEN_TTL_SECONDS;
const DEFAULT_REFRESH_MARGIN_SECONDS = 10;

/**
 * Short-lived Service_Token source for outbound internal calls. The token is cached until shortly before it
 * expires, so a busy service does not sign on every request.
 */
export function createServiceTokenProvider(
  options: ServiceTokenProviderOptions,
): () => Promise<string> {
  const ttl = options.ttlSeconds ?? DEFAULT_TTL_SECONDS;
  const margin = Math.min(
    options.refreshMarginSeconds ?? DEFAULT_REFRESH_MARGIN_SECONDS,
    Math.floor(ttl / 2),
  );
  const now = options.now ?? Date.now;
  const signer = new ServiceIdentitySigner({
    privateKeyPem: options.privateKeyPem,
    ...(options.keyId !== undefined && { keyId: options.keyId }),
    now,
  });
  let cached: { token: string; refreshAtMs: number } | undefined;
  let inFlight: Promise<string> | undefined;
  const sign = async (): Promise<string> => {
    const token = await signer.sign(
      {
        caller: options.caller ?? MATCHING_SERVICE_CALLER,
        audience: options.audience,
        scopes: [...options.scopes],
      },
      ttl,
    );
    cached = {
      token,
      refreshAtMs: now() + Math.max(0, ttl - margin) * 1000,
    };
    return token;
  };
  return async () => {
    if (cached !== undefined && now() < cached.refreshAtMs) return cached.token;
    inFlight ??= sign().finally(() => {
      inFlight = undefined;
    });
    return inFlight;
  };
}
