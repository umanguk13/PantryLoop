import {
  AppError,
  ServiceIdentitySigner,
  getCorrelationId,
} from "@pantryloop/backend-common";
import type { Logger } from "@pantryloop/backend-common";
import {
  hasEventPayloadSchema,
  validateEventPayload,
} from "@pantryloop/contracts";
import type { ServiceConfig } from "./config/config.ts";
import { policyCatalogFromConfig } from "./config/config.ts";
import {
  MatchingMessagingRuntime,
  messagingOptionsFromConfig,
} from "./messaging/runtime.ts";
import { rebuildProjection } from "./modules/matching/application/rebuild-projection.ts";
import type { RebuildProjectionFunction } from "./modules/matching/application/ports/rebuild-projection-port.ts";
import {
  SnapshotSourceError,
  type SnapshotSource,
} from "./modules/matching/application/ports/snapshot-source.ts";
import { buildOrganizationContextReaders } from "./modules/matching/infrastructure/organization-context/organization-context-readers.ts";
import { DEFAULT_SERVICE_TOKEN_TTL_SECONDS } from "./modules/matching/infrastructure/organization-context/service-token-provider.ts";
import type {
  PayloadSchemaRegistry,
  PayloadValidator,
} from "./modules/matching/infrastructure/outbox/outbox-writer.ts";
import { PrismaOutboxStore } from "./modules/matching/infrastructure/outbox/prisma-outbox-store.ts";
import type { DonationProjectionRecord } from "./modules/matching/infrastructure/prisma/donation-projection.repository.ts";
import type { NgoProjectionRecord } from "./modules/matching/infrastructure/prisma/ngo-projection.repository.ts";
import { createMatchingRuntime } from "./modules/matching/infrastructure/prisma/runtime.ts";
import type { MatchingUnitOfWork } from "./modules/matching/infrastructure/prisma/repositories.ts";
import { readMaxRefreshLagMilliseconds } from "./modules/matching/infrastructure/read-models/refresh-lag.ts";
import { DonationServiceClient } from "./modules/matching/infrastructure/snapshot-clients/donation-service-client.ts";
import { OrganizationServiceClient } from "./modules/matching/infrastructure/snapshot-clients/organization-service-client.ts";
import {
  createMatchingRouters,
  type MatchingRouters,
} from "./modules/matching/presentation/create-matching-routers.ts";
import { rebuildNotConfigured } from "./modules/matching/presentation/errors.ts";
import {
  buildAuthProvider,
  buildServiceIdentityVerifier,
} from "./modules/matching/presentation/middleware/auth-factories.ts";
import type { Observability } from "./observability/observability.ts";
import { ProjectionStalenessSampler } from "./observability/projection-staleness.ts";

/**
 * Composition root of matching-service (task 11.1). Every function here only builds objects: nothing connects
 * until `MatchingServiceRuntime.start()`. An unconfigured integration fails closed with a stable error and
 * never falls back to a stub or to an unauthenticated mode.
 *
 * Mount order (design.md, app.ts): marketplace, matches, match-policies, then `/internal/v1`. Each router
 * carries its own authentication and authorization (see `create-matching-routers.ts`).
 */

/** Validates outbox payloads against `libs/contracts/events/<Type>.v<n>.schema.json` where a schema exists. */
export function contractPayloadRegistry(): PayloadSchemaRegistry {
  return {
    validatorFor: (eventType, schemaVersion): PayloadValidator | undefined =>
      hasEventPayloadSchema(eventType, schemaVersion)
        ? (payload) => validateEventPayload(eventType, schemaVersion, payload)
        : undefined,
  };
}

/** A snapshot source that is never read: only the source of the requested target is fetched. */
const unusedSource: SnapshotSource<never> = {
  fetchPage: () =>
    Promise.reject(
      new SnapshotSourceError(
        "SNAPSHOT_SOURCE_UNAVAILABLE",
        "This snapshot source is not used by the requested rebuild",
      ),
    ),
};

export interface RebuildBuildInput {
  readonly config: ServiceConfig;
  readonly uow: MatchingUnitOfWork;
  readonly logger: Logger;
  /** Replaces the global `fetch` of the snapshot clients in tests. */
  readonly fetch?: typeof fetch;
}

export interface BackgroundRebuild {
  /** Starts the rebuild in the background and resolves once it is accepted. Throws 503 when not configured. */
  readonly rebuild: RebuildProjectionFunction;
  /** Resolves when every rebuild started so far has ended. Never rejects. */
  settled(): Promise<void>;
}

/**
 * The rebuild behind `POST /api/v1/match-policies/rebuild-projections` (FR-007). The route answers 202 as soon
 * as the rebuild is accepted, and the rebuild runs in the background. Failures are logged by error name and
 * code only (never a message, a URL or a snapshot), and the persisted cursor lets the next call resume.
 *
 * Fail closed: the batch size, the owner's URL, the signing key and, for donations, the coordinate precision
 * have no defaults. When one the target needs is unset, nothing is fetched and the route answers
 * 503 REBUILD_NOT_CONFIGURED.
 */
export function buildBackgroundRebuild(
  input: RebuildBuildInput,
): BackgroundRebuild {
  const { config, uow, logger } = input;
  const running = new Set<Promise<void>>();
  const fetchOption = input.fetch === undefined ? {} : { fetch: input.fetch };

  const httpOptions = (
    baseUrl: string,
    privateKeyPem: string,
  ): ConstructorParameters<typeof OrganizationServiceClient>[0] => ({
    baseUrl,
    // A malformed PEM fails at the first signature inside the background run and is logged there.
    signer: new ServiceIdentitySigner({ privateKeyPem }),
    tokenTtlSeconds:
      config.INTERNAL_TOKEN_TTL_SECONDS ?? DEFAULT_SERVICE_TOKEN_TTL_SECONDS,
    timeoutMs: config.MATCHING_SNAPSHOT_TIMEOUT_MS,
    ...fetchOption,
  });

  const rebuild: RebuildProjectionFunction = (target, actor) => {
    const batchSize = config.MATCHING_REBUILD_BATCH_SIZE;
    const key = config.SERVICE_IDENTITY_PRIVATE_KEY;
    if (batchSize === undefined || key === undefined) {
      return Promise.reject(rebuildNotConfigured());
    }
    let sources: {
      donation: SnapshotSource<DonationProjectionRecord>;
      organization: SnapshotSource<NgoProjectionRecord>;
    };
    if (target === "organization") {
      if (config.ORGANIZATION_SERVICE_URL === undefined) {
        return Promise.reject(rebuildNotConfigured());
      }
      sources = {
        donation: unusedSource,
        organization: new OrganizationServiceClient(
          httpOptions(config.ORGANIZATION_SERVICE_URL, key),
        ),
      };
    } else {
      if (
        config.DONATION_SERVICE_URL === undefined ||
        config.MATCHING_DONATION_COORDINATE_PRECISION_METERS === undefined
      ) {
        return Promise.reject(rebuildNotConfigured());
      }
      sources = {
        donation: new DonationServiceClient({
          ...httpOptions(config.DONATION_SERVICE_URL, key),
          approxPrecisionMeters:
            config.MATCHING_DONATION_COORDINATE_PRECISION_METERS,
        }),
        organization: unusedSource,
      };
    }
    const correlationId = getCorrelationId();
    const run: Promise<void> = rebuildProjection(
      { uow, sources, batchSize },
      {
        kind: target,
        actor: actor.userId,
        ...(correlationId === undefined ? {} : { correlationId }),
      },
    )
      .then((result) => {
        logger.info("projection rebuild finished", {
          target,
          batches: result.batches,
          rowsApplied: result.rowsApplied,
          rowsSkipped: result.rowsSkipped,
        });
      })
      .catch((error: unknown) => {
        logger.error("projection rebuild failed", {
          target,
          error: error instanceof Error ? error.name : "unknown",
          ...(error instanceof SnapshotSourceError || error instanceof AppError
            ? { code: error.code }
            : {}),
        });
      })
      .finally(() => {
        running.delete(run);
      });
    running.add(run);
    return Promise.resolve({ accepted: true });
  };

  return {
    rebuild,
    settled: async () => {
      await Promise.allSettled([...running]);
    },
  };
}

export interface MatchingServiceRuntime {
  /** The four routers for `createApp({ matchingApi })`. */
  readonly routers: MatchingRouters;
  /** Starts the consumers, the outbox relay and the staleness sampler. Returns at once. */
  start(): void;
  /**
   * Stops them, then closes the database. Safe to call twice. A rebuild still running is not awaited: it
   * fails on the closed connection, logs the failure, and the stored cursor lets the next call resume it.
   */
  stop(): Promise<void>;
}

/**
 * Builds the full runtime from the environment. Throws when `MATCHING_DATABASE_URL` is missing or is not the
 * runtime role (DO-002). The message never carries the URL.
 */
export function createMatchingServiceRuntime(
  config: ServiceConfig,
  observability: Pick<Observability, "logger" | "staleness">,
): MatchingServiceRuntime {
  const { logger, staleness } = observability;
  if (config.MATCHING_DATABASE_URL === undefined) {
    throw new Error(
      "MATCHING_DATABASE_URL is required to run matching-service",
    );
  }
  const { prisma, unitOfWork } = createMatchingRuntime({
    databaseUrl: config.MATCHING_DATABASE_URL,
    schemas: contractPayloadRegistry(),
  });
  const readers = buildOrganizationContextReaders(config, unitOfWork);
  const background = buildBackgroundRebuild({
    config,
    uow: unitOfWork,
    logger,
  });
  const routers = createMatchingRouters({
    store: unitOfWork,
    catalog: policyCatalogFromConfig(config),
    authProvider: buildAuthProvider(config),
    serviceIdentityVerifier: buildServiceIdentityVerifier(config),
    ngoProjectionReader: readers.ngoProjectionReader,
    platformAccountReader: readers.platformAccountReader,
    rebuildProjection: background.rebuild,
  });
  const sampler = new ProjectionStalenessSampler({
    gauge: staleness,
    read: () => unitOfWork.run((ctx) => readMaxRefreshLagMilliseconds(ctx.tx)),
    intervalMs: config.MATCHING_STALENESS_SAMPLE_INTERVAL_SECONDS * 1000,
    onError: (error) => {
      logger.warn("staleness sample failed", { error });
    },
  });
  const messagingOptions = messagingOptionsFromConfig(config, {
    uow: unitOfWork,
    logger,
    outboxStore: new PrismaOutboxStore(prisma),
  });
  const messaging =
    messagingOptions === undefined
      ? undefined
      : new MatchingMessagingRuntime(messagingOptions);
  if (messaging === undefined) {
    logger.warn(
      "RABBITMQ_URL is not set: events are not published or consumed",
    );
  }
  let stopped: Promise<void> | undefined;
  return {
    routers,
    start() {
      sampler.start();
      messaging?.start();
    },
    stop() {
      stopped ??= (async () => {
        await sampler.stop();
        await messaging?.stop();
        await prisma.$disconnect();
      })();
      return stopped;
    },
  };
}
