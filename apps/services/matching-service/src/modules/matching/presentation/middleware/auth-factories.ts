import {
  AuthProviderUnavailableError,
  JwksAuthProvider,
  JwtServiceIdentityVerifier,
} from "@pantryloop/backend-common";
import type {
  AuthProvider,
  ServiceIdentityVerifier,
} from "@pantryloop/backend-common";
import type { ServiceConfig } from "../../../../config/config.ts";

/** Rejects every verification as "provider unavailable" (503). Used when user-token settings are incomplete. */
const unconfiguredAuthProvider: AuthProvider = {
  verifyAccessToken: () => Promise.reject(new AuthProviderUnavailableError()),
};

/** User-token verifier from configuration. Incomplete settings fail closed, never open. */
export function buildAuthProvider(config: ServiceConfig): AuthProvider {
  if (
    config.SUPABASE_JWKS_URL === undefined ||
    config.SUPABASE_JWT_ISSUER === undefined ||
    config.SUPABASE_JWT_AUDIENCE === undefined ||
    config.JWT_ALGORITHMS_ALLOWED === undefined ||
    config.JWKS_CACHE_TTL_SECONDS === undefined
  ) {
    return unconfiguredAuthProvider;
  }
  return new JwksAuthProvider({
    jwksUrl: config.SUPABASE_JWKS_URL,
    issuer: config.SUPABASE_JWT_ISSUER,
    audience: config.SUPABASE_JWT_AUDIENCE,
    algorithms: config.JWT_ALGORITHMS_ALLOWED,
    clockSkewSeconds: config.JWT_CLOCK_SKEW_SECONDS ?? 0,
    cacheTtlSeconds: config.JWKS_CACHE_TTL_SECONDS,
    nodeEnv: config.NODE_ENV,
    ...(config.JWKS_REFRESH_MIN_INTERVAL_SECONDS !== undefined && {
      minRefreshIntervalSeconds: config.JWKS_REFRESH_MIN_INTERVAL_SECONDS,
    }),
    ...(config.JWKS_FETCH_TIMEOUT_MS !== undefined && {
      fetchTimeoutMs: config.JWKS_FETCH_TIMEOUT_MS,
    }),
  });
}

/** Verifier of service tokens. With no public keys configured it knows no caller, so every token is refused. */
export function buildServiceIdentityVerifier(
  config: ServiceConfig,
): ServiceIdentityVerifier {
  return new JwtServiceIdentityVerifier({
    publicKeys: config.SERVICE_IDENTITY_PUBLIC_KEYS ?? {},
  });
}
