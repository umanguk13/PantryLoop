import {
  AuthProviderUnavailableError,
  JwksAuthProvider,
  JwtServiceIdentityVerifier,
  getCorrelationId,
  userTokenMiddleware,
} from "@pantryloop/backend-common";
import type {
  AuthProvider,
  Logger,
  ServiceIdentityVerifier,
} from "@pantryloop/backend-common";
import {
  hasEventPayloadSchema,
  validateEventPayload,
} from "@pantryloop/contracts";
import type { RequestHandler } from "express";
import { policyFromConfig } from "./config/config.ts";
import type { ServiceConfig } from "./config/config.ts";
import { MessagingRuntime } from "./messaging/runtime.ts";
import { runExpirationSweep } from "./modules/donation/application/run-expiration-sweep.ts";
import { AuditWriter } from "./modules/donation/infrastructure/audit/audit-writer.ts";
import { createDeniedAuditRecorder } from "./modules/donation/infrastructure/audit/denied-audit-recorder.ts";
import { ExpirationSweeper } from "./modules/donation/infrastructure/jobs/expiration-sweeper.ts";
import { HttpAccountContextProvider } from "./modules/donation/infrastructure/organization-context/http-account-context-provider.ts";
import {
  HttpOrganizationContextClient,
  ORGANIZATION_READ_MEMBERSHIP_SCOPE,
} from "./modules/donation/infrastructure/organization-context/http-organization-context-client.ts";
import type { OrganizationContextClient } from "./modules/donation/infrastructure/organization-context/organization-context-client.ts";
import {
  ORGANIZATION_SERVICE_AUDIENCE,
  createServiceTokenProvider,
} from "./modules/donation/infrastructure/organization-context/service-token-provider.ts";
import { OutboxWriter } from "./modules/donation/infrastructure/outbox/outbox-writer.ts";
import type {
  PayloadSchemaRegistry,
  PayloadValidator,
} from "./modules/donation/infrastructure/outbox/outbox-writer.ts";
import { PrismaOutboxStore } from "./modules/donation/infrastructure/outbox/prisma-outbox-store.ts";
import {
  asTransactionalClient,
  createPrismaClient,
} from "./modules/donation/infrastructure/prisma/client.ts";
import {
  createRepositories,
  type DonationRepositories,
  type DonationUnitOfWork,
} from "./modules/donation/infrastructure/prisma/repositories.ts";
import type { DonationTx } from "./modules/donation/infrastructure/prisma/tenant-guard.ts";
import { UnitOfWork } from "./modules/donation/infrastructure/prisma/unit-of-work.ts";
import { HttpSupabaseStorage } from "./modules/donation/infrastructure/storage/http-supabase-storage.ts";
import type { ImageReEncoderPort } from "./modules/donation/infrastructure/storage/image-re-encoder.ts";
import { SharpImageReEncoder } from "./modules/donation/infrastructure/storage/image-re-encoder.ts";
import {
  StorageUnavailableError,
  type ImageStoragePort,
} from "./modules/donation/infrastructure/storage/image-storage.ts";
import { upstreamUnavailable } from "./modules/donation/presentation/errors.ts";
import {
  accountStatusMiddleware,
  type AccountContextProvider,
} from "./modules/donation/presentation/middleware/account-status.middleware.ts";
import { createInternalAuth } from "./modules/donation/presentation/middleware/internal-auth.middleware.ts";
import { tenantScopeMiddleware } from "./modules/donation/presentation/middleware/tenant-scope.middleware.ts";
import type { DonationsRouterDeps } from "./modules/donation/presentation/routers/donations.router.ts";
import type { InternalRouterDeps } from "./modules/donation/presentation/routers/internal.router.ts";

/**
 * Composition root of donation-service (task 16.1). Every function here only builds objects: nothing connects
 * until `DonationRuntime.start()`. Unconfigured integrations fail closed with a stable error, they never fall
 * back to a stub or to an unauthenticated mode.
 *
 * The private-location internal router (`internal-private-location.router.ts`) is deliberately NOT mounted
 * until ADR-0002 (OD-14) is Accepted.
 */

/** Rejects every verification as "provider unavailable" (503). Used when user-token settings are incomplete. */
const unconfiguredAuthProvider: AuthProvider = {
  verifyAccessToken: () => Promise.reject(new AuthProviderUnavailableError()),
};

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

export interface OrganizationIntegration {
  readonly organizationContext: OrganizationContextClient;
  readonly accounts: AccountContextProvider;
}

const unavailableOrganization: OrganizationIntegration = {
  organizationContext: {
    checkMembership: () => Promise.reject(upstreamUnavailable()),
  },
  accounts: { getAccountContext: () => Promise.reject(upstreamUnavailable()) },
};

/**
 * HTTP clients of Organization_Service with a short-lived service token. Needs ORGANIZATION_SERVICE_URL and
 * SERVICE_IDENTITY_PRIVATE_KEY. Without them every protected request fails with UPSTREAM_UNAVAILABLE (FR-113).
 */
export function buildOrganizationIntegration(
  config: ServiceConfig,
): OrganizationIntegration {
  const baseUrl = config.ORGANIZATION_SERVICE_URL;
  const privateKeyPem = config.SERVICE_IDENTITY_PRIVATE_KEY;
  if (baseUrl === undefined || privateKeyPem === undefined) {
    return unavailableOrganization;
  }
  const getServiceToken = createServiceTokenProvider({
    privateKeyPem,
    audience: ORGANIZATION_SERVICE_AUDIENCE,
    scopes: [ORGANIZATION_READ_MEMBERSHIP_SCOPE],
  });
  return {
    organizationContext: new HttpOrganizationContextClient({
      baseUrl,
      getServiceToken,
      getCorrelationId,
    }),
    accounts: new HttpAccountContextProvider({
      baseUrl,
      getServiceToken,
      getCorrelationId,
    }),
  };
}

/** Storage that refuses every call with STORAGE_UNAVAILABLE. Keeps the image routes reachable and fail-closed. */
const unavailableStorage: ImageStoragePort = {
  putObject: () => Promise.reject(new StorageUnavailableError()),
  deleteObject: () => Promise.reject(new StorageUnavailableError()),
  getSignedUrl: () => Promise.reject(new StorageUnavailableError()),
};

/**
 * Real Supabase Storage from SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and STORAGE_BUCKET_DONATION_IMAGES.
 * When any is unset, image calls fail closed with STORAGE_UNAVAILABLE.
 */
export function buildImageStorage(
  env: NodeJS.ProcessEnv = process.env,
): ImageStoragePort {
  return HttpSupabaseStorage.fromEnvironment(env) ?? unavailableStorage;
}

/** Validates outbox payloads against `libs/contracts/events/<Type>.v<n>.schema.json` where a schema exists. */
export function contractPayloadRegistry(): PayloadSchemaRegistry {
  return {
    validatorFor: (eventType, schemaVersion): PayloadValidator | undefined =>
      hasEventPayloadSchema(eventType, schemaVersion)
        ? (payload) => validateEventPayload(eventType, schemaVersion, payload)
        : undefined,
  };
}

export interface DonationApi {
  readonly publicApi: DonationsRouterDeps;
  readonly internalApi: InternalRouterDeps;
}

export interface DonationApiInput {
  readonly config: ServiceConfig;
  readonly uow: DonationUnitOfWork;
  readonly authProvider?: AuthProvider;
  readonly organization?: OrganizationIntegration;
  readonly storage?: ImageStoragePort;
  readonly reEncoder?: ImageReEncoderPort;
  readonly serviceIdentityVerifier?: ServiceIdentityVerifier;
  readonly onImageCleanupFailure?: (key: string) => void;
  readonly now?: () => Date;
}

/**
 * Builds the dependencies of the two routers. Chain order is fixed: user token, then account status, then
 * tenant scope (SEC-001, SEC-002). Anything not injected is built from the configuration.
 */
export function createDonationApi(input: DonationApiInput): DonationApi {
  const { config, uow } = input;
  const policy = policyFromConfig(config);
  const organization =
    input.organization ?? buildOrganizationIntegration(config);

  const token: RequestHandler = userTokenMiddleware(
    input.authProvider ?? buildAuthProvider(config),
  );
  const account = accountStatusMiddleware(organization.accounts);
  const tenant = tenantScopeMiddleware({
    organizationContext: organization.organizationContext,
    audit: createDeniedAuditRecorder(uow),
  });

  const now = input.now !== undefined ? { now: input.now } : {};
  return {
    publicApi: {
      uow,
      policy,
      authChain: [token, account, tenant],
      userAuthChain: [token, account],
      tenantScopeChain: [tenant],
      storage: input.storage ?? buildImageStorage(),
      reEncoder: input.reEncoder ?? new SharpImageReEncoder(),
      ...(input.onImageCleanupFailure !== undefined && {
        onImageCleanupFailure: input.onImageCleanupFailure,
      }),
      ...now,
    },
    internalApi: {
      uow,
      policy,
      internalAuth: createInternalAuth({
        verifier:
          input.serviceIdentityVerifier ?? buildServiceIdentityVerifier(config),
      }),
      ...now,
    },
  };
}

/** Unit of work over the runtime-role Prisma client, with audit and outbox writers on the same transaction. */
export function createUnitOfWork(
  config: ServiceConfig,
  onCommitCallbackError?: (error: unknown) => void,
): {
  uow: DonationUnitOfWork;
  disconnect: () => Promise<void>;
  outbox: PrismaOutboxStore;
} {
  if (config.DONATION_DATABASE_URL === undefined) {
    throw new Error(
      "DONATION_DATABASE_URL is required to run donation-service",
    );
  }
  const prisma = createPrismaClient({
    databaseUrl: config.DONATION_DATABASE_URL,
  });
  const schemas = contractPayloadRegistry();
  const uow = new UnitOfWork<DonationRepositories, DonationTx>({
    client: asTransactionalClient(prisma),
    factories: {
      repositories: createRepositories,
      audit: (tx) => new AuditWriter(tx, new OutboxWriter(tx, { schemas })),
      outbox: (tx) => new OutboxWriter(tx, { schemas }),
    },
    ...(onCommitCallbackError !== undefined && { onCommitCallbackError }),
  });
  return {
    uow,
    outbox: new PrismaOutboxStore(prisma),
    disconnect: () => prisma.$disconnect(),
  };
}

export interface DonationRuntime extends DonationApi {
  /** Starts the sweeper, the relay and the consumer. Returns at once, the broker connects in the background. */
  start(): void;
  /** Stops the sweeper, relay and consumer, then closes the database. Safe to call twice. */
  stop(): Promise<void>;
}

/** Builds the full runtime from the environment. Throws when the database URL is missing or not the runtime role. */
export function createDonationRuntime(
  config: ServiceConfig,
  logger: Logger,
): DonationRuntime {
  const { uow, outbox, disconnect } = createUnitOfWork(config, (error) => {
    logger.warn("commit callback failed", {
      error: error instanceof Error ? error.name : "unknown",
    });
  });
  const api = createDonationApi({
    config,
    uow,
    onImageCleanupFailure: () => {
      // The key is opaque, yet logging it adds nothing a person could act on. Reconciliation reads Storage.
      logger.warn("image cleanup failed", {});
    },
  });

  const sweeper = new ExpirationSweeper({
    intervalSeconds: config.DONATION_EXPIRATION_SWEEP_INTERVAL_SECONDS,
    sweep: (shouldStop) =>
      runExpirationSweep({
        uow,
        shouldStop,
        onDonationError: () => {
          logger.warn("expiration of one donation failed", {});
        },
      }),
    onResult: (result) => {
      if (result.expiredIds.length > 0 || result.failedIds.length > 0) {
        logger.info("expiration sweep finished", {
          expired: result.expiredIds.length,
          failed: result.failedIds.length,
        });
      }
    },
    onError: (error) => {
      logger.error("expiration sweep failed", {
        error: error instanceof Error ? error.name : "unknown",
      });
    },
  });

  const messaging =
    config.RABBITMQ_URL === undefined
      ? undefined
      : new MessagingRuntime({
          rabbitmqUrl: config.RABBITMQ_URL,
          outboxStore: outbox,
          consumerDeps: { uow, logger },
          logger,
        });
  if (messaging === undefined) {
    logger.warn(
      "RABBITMQ_URL is not set: events are not published or consumed",
    );
  }

  let stopped: Promise<void> | undefined;
  return {
    ...api,
    start() {
      sweeper.start();
      messaging?.start();
    },
    stop() {
      stopped ??= (async () => {
        await sweeper.stop();
        await messaging?.stop();
        await disconnect();
      })();
      return stopped;
    },
  };
}
