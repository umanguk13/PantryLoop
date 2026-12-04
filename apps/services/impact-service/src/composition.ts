// Composition of the impact runtime (task 16.1): Prisma client, the shared
// JwksAuthProvider, the Organization membership-facts reader, policy and the
// optional messaging runtime. Missing settings fail closed; nothing is invented.
import {
  AppError,
  AuthProviderUnavailableError,
  JwksAuthProvider,
} from "@pantryloop/backend-common";
import type { AuthProvider, Logger } from "@pantryloop/backend-common";
import type { ServiceConfig } from "./config/config.ts";
import { policyFromConfig } from "./config/config.ts";
import { HttpMembershipFactsReader } from "./modules/impact/infrastructure/organization/http-membership-facts-reader.ts";
import type { MembershipFactsReader } from "./modules/impact/infrastructure/organization/http-membership-facts-reader.ts";
import { createPrismaClient } from "./modules/impact/infrastructure/prisma/client.ts";
import { PrismaOutboxStore } from "./modules/impact/infrastructure/prisma/prisma-outbox-store.ts";
import {
  ImpactMessagingRuntime,
  messagingOptionsFromConfig,
} from "./messaging/runtime.ts";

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
  });
}

export function buildImpactRuntime(config: ServiceConfig, logger: Logger) {
  if (config.IMPACT_DATABASE_URL === undefined) return undefined;
  const client = createPrismaClient(config.IMPACT_DATABASE_URL);
  const memberships: MembershipFactsReader =
    config.ORGANIZATION_SERVICE_URL !== undefined &&
    config.SERVICE_IDENTITY_PRIVATE_KEY !== undefined &&
    config.INTERNAL_TOKEN_TTL_SECONDS !== undefined
      ? new HttpMembershipFactsReader({
          baseUrl: config.ORGANIZATION_SERVICE_URL,
          privateKeyPem: config.SERVICE_IDENTITY_PRIVATE_KEY,
          tokenTtlSeconds: config.INTERNAL_TOKEN_TTL_SECONDS,
        })
      : {
          getMembershipFacts: () =>
            Promise.reject(
              new AppError(
                503,
                "UPSTREAM_UNAVAILABLE",
                "A required service is temporarily unavailable.",
              ),
            ),
        };
  const messagingOptions = messagingOptionsFromConfig(config, {
    client,
    logger,
    outboxStore: new PrismaOutboxStore(client),
  });
  const messaging =
    messagingOptions === undefined
      ? undefined
      : new ImpactMessagingRuntime({
          ...messagingOptions,
          ...(config.CONSUMER_MAX_RETRIES !== undefined &&
          config.CONSUMER_BACKOFF_MS !== undefined
            ? {
                retry: {
                  maxAttempts: config.CONSUMER_MAX_RETRIES,
                  baseDelayMs: config.CONSUMER_BACKOFF_MS,
                },
              }
            : {}),
        });
  return {
    auth: buildAuthProvider(config),
    memberships,
    client,
    policy: policyFromConfig(config),
    messaging,
    close: () => client.$disconnect(),
  };
}

export type ImpactRuntime = NonNullable<ReturnType<typeof buildImpactRuntime>>;
