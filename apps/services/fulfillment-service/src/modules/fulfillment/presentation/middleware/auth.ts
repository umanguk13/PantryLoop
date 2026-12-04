import {
  AuthProviderUnavailableError,
  JwksAuthProvider,
  JwtServiceIdentityVerifier,
  forbidden,
  identityOf,
  unauthorized,
  userTokenMiddleware,
} from "@pantryloop/backend-common";
import type {
  AuthProvider,
  ServiceIdentityVerifier,
} from "@pantryloop/backend-common";
import type { RequestHandler } from "express";
import type { ServiceConfig } from "../../../../config/config.ts";
import type { OwnerClients } from "../../infrastructure/clients/ports.ts";
import { upstreamUnavailable } from "../errors.ts";

export function buildAuthProvider(config: ServiceConfig): AuthProvider {
  if (
    !config.SUPABASE_JWKS_URL ||
    !config.SUPABASE_JWT_ISSUER ||
    !config.SUPABASE_JWT_AUDIENCE ||
    !config.JWT_ALGORITHMS_ALLOWED ||
    !config.JWKS_CACHE_TTL_SECONDS
  ) {
    return {
      verifyAccessToken: () =>
        Promise.reject(new AuthProviderUnavailableError()),
    };
  }
  return new JwksAuthProvider({
    jwksUrl: config.SUPABASE_JWKS_URL,
    issuer: config.SUPABASE_JWT_ISSUER,
    audience: config.SUPABASE_JWT_AUDIENCE,
    algorithms: config.JWT_ALGORITHMS_ALLOWED,
    cacheTtlSeconds: config.JWKS_CACHE_TTL_SECONDS,
    clockSkewSeconds: config.JWT_CLOCK_SKEW_SECONDS ?? 0,
    nodeEnv: config.NODE_ENV,
    ...(config.JWKS_REFRESH_MIN_INTERVAL_SECONDS === undefined
      ? {}
      : {
          minRefreshIntervalSeconds: config.JWKS_REFRESH_MIN_INTERVAL_SECONDS,
        }),
    ...(config.JWKS_FETCH_TIMEOUT_MS === undefined
      ? {}
      : { fetchTimeoutMs: config.JWKS_FETCH_TIMEOUT_MS }),
  });
}

export function buildServiceIdentityVerifier(
  config: ServiceConfig,
): ServiceIdentityVerifier {
  return new JwtServiceIdentityVerifier({
    publicKeys: config.SERVICE_IDENTITY_PUBLIC_KEYS ?? {},
  });
}

export function authenticateUser(
  auth: AuthProvider,
  clients: OwnerClients,
): RequestHandler {
  const authenticate = userTokenMiddleware(auth);
  return (req, res, next) => {
    authenticate(req, res, (error?: unknown) => {
      if (error) {
        next(error);
        return;
      }
      const identity = identityOf(res);
      if (!identity) {
        next(unauthorized());
        return;
      }
      Promise.resolve()
        .then(() => clients.account(identity.userId))
        .then(
          (account) => {
            if (
              typeof account.active !== "boolean" ||
              typeof account.platformAdmin !== "boolean"
            ) {
              next(upstreamUnavailable());
              return;
            }
            if (!account.active) {
              next(forbidden("The account is disabled."));
              return;
            }
            res.locals["fulfillmentActor"] = {
              userId: identity.userId,
              platformAdmin: account.platformAdmin,
            };
            next();
          },
          () => next(upstreamUnavailable()),
        );
    });
  };
}
