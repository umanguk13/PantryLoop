import {
  AppError,
  AuthProviderUnavailableError,
  JwksAuthProvider,
} from "@pantryloop/backend-common";
import type { AuthProvider } from "@pantryloop/backend-common";
import type { ServiceConfig } from "./config/config.ts";
import { HttpMembershipSnapshotReader } from "./modules/notification/infrastructure/organization/http-membership-snapshot-reader.ts";
import { createPrismaClient } from "./modules/notification/infrastructure/prisma/client.ts";
import { UnitOfWork } from "./modules/notification/infrastructure/prisma/unit-of-work.ts";
import type { MembershipSnapshotReader } from "./modules/notification/presentation/middleware/recipient-scope.middleware.ts";

export function buildAuthProvider(config: ServiceConfig): AuthProvider {
  if (
    config.SUPABASE_JWKS_URL === undefined ||
    config.SUPABASE_JWT_ISSUER === undefined ||
    config.SUPABASE_JWT_AUDIENCE === undefined ||
    config.JWT_ALGORITHMS_ALLOWED === undefined ||
    config.JWKS_CACHE_TTL_SECONDS === undefined
  )
    return {
      verifyAccessToken: () =>
        Promise.reject(new AuthProviderUnavailableError()),
    };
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

export function buildNotificationRuntime(config: ServiceConfig) {
  if (config.NOTIFICATION_DATABASE_URL === undefined) return undefined;
  const client = createPrismaClient(config.NOTIFICATION_DATABASE_URL);
  const memberships: MembershipSnapshotReader =
    config.ORGANIZATION_SERVICE_URL !== undefined &&
    config.SERVICE_IDENTITY_PRIVATE_KEY !== undefined &&
    config.INTERNAL_TOKEN_TTL_SECONDS !== undefined
      ? new HttpMembershipSnapshotReader({
          baseUrl: config.ORGANIZATION_SERVICE_URL,
          privateKeyPem: config.SERVICE_IDENTITY_PRIVATE_KEY,
          tokenTtlSeconds: config.INTERNAL_TOKEN_TTL_SECONDS,
        })
      : {
          getMembershipSnapshot: () =>
            Promise.reject(
              new AppError(
                503,
                "UPSTREAM_UNAVAILABLE",
                "A required service is temporarily unavailable.",
              ),
            ),
        };
  return {
    auth: buildAuthProvider(config),
    memberships,
    uow: new UnitOfWork(client),
    close: () => client.$disconnect(),
  };
}
