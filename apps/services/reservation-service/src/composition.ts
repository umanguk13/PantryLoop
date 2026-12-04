import { ServiceIdentitySigner } from "@pantryloop/backend-common";
import type { Logger } from "@pantryloop/backend-common";
import auditSchema from "@pantryloop/contracts/events/AuditEventRecorded.v1.schema.json" with { type: "json" };
import cancelledSchema from "@pantryloop/contracts/events/ReservationCancelled.v1.schema.json" with { type: "json" };
import acceptedSchema from "@pantryloop/contracts/events/ReservationAccepted.v1.schema.json" with { type: "json" };
import expiredSchema from "@pantryloop/contracts/events/ReservationExpired.v1.schema.json" with { type: "json" };
import pickupAuthorizedSchema from "@pantryloop/contracts/events/PickupDetailsAuthorized.v1.schema.json" with { type: "json" };
import reservedSchema from "@pantryloop/contracts/events/DonationReserved.v1.schema.json" with { type: "json" };
import { createAccept } from "./modules/reservation/application/accept.ts";
import { createCancel } from "./modules/reservation/application/cancel.ts";
import { createDonorApproval } from "./modules/reservation/application/donor-approval.ts";
import {
  createExpiryPoller,
  runExpirySweep,
} from "./modules/reservation/application/expire-scheduler.ts";
import { createListNoShowPatterns } from "./modules/reservation/application/list-no-show-patterns.ts";
import { createListReservations } from "./modules/reservation/application/list-reservations.ts";
import { createNoShow } from "./modules/reservation/application/no-show.ts";
import {
  createResolveAppeal,
  createSubmitAppeal,
} from "./modules/reservation/application/no-show-appeal.ts";
import { createReadActiveReservation } from "./modules/reservation/application/read-active-reservation.ts";
import { createReadReservation } from "./modules/reservation/application/read-reservation.ts";
import { createReadStatusHistory } from "./modules/reservation/application/read-status-history.ts";
import { createReserve } from "./modules/reservation/application/reserve.ts";
import { policyFromConfig } from "./config/config.ts";
import type { ServiceConfig } from "./config/config.ts";
import { HttpDonationServiceClient } from "./modules/reservation/infrastructure/clients/donation-service-client.ts";
import type { DonationServiceClient } from "./modules/reservation/infrastructure/clients/donation-service-client.ts";
import { buildAccountContextProvider } from "./modules/reservation/infrastructure/clients/http-account-context-provider.ts";
import { HttpMatchingServiceClient } from "./modules/reservation/infrastructure/clients/matching-service-client.ts";
import type { MatchingServiceClient } from "./modules/reservation/infrastructure/clients/matching-service-client.ts";
import { HttpOrganizationServiceClient } from "./modules/reservation/infrastructure/clients/organization-service-client.ts";
import type { OrganizationServiceClient } from "./modules/reservation/infrastructure/clients/organization-service-client.ts";
import { dependencyUnavailable } from "./modules/reservation/infrastructure/clients/outbound-http.ts";
import { createAuditWriter } from "./modules/reservation/infrastructure/audit/audit-writer.ts";
import type { AuditEventBuilder } from "./modules/reservation/infrastructure/audit/audit-writer.ts";
import {
  asTransactionalClient,
  createPrismaClient,
  type ReservationTx,
} from "./modules/reservation/infrastructure/prisma/client.ts";
import { PLATFORM_ADMIN_BYPASS } from "./modules/reservation/infrastructure/prisma/access.ts";
import {
  compilePayloadValidators,
  createOutboxWriter,
} from "./modules/reservation/infrastructure/outbox/outbox-writer.ts";
import { PrismaOutboxStore } from "./modules/reservation/infrastructure/outbox/prisma-outbox-store.ts";
import {
  createReservationRepositories,
  type ReservationRepositories,
} from "./modules/reservation/infrastructure/prisma/repositories.ts";
import type { AuditEntry } from "./modules/reservation/infrastructure/prisma/unit-of-work.ts";
import { UnitOfWork } from "./modules/reservation/infrastructure/prisma/unit-of-work.ts";
import {
  buildAuthProvider,
  buildServiceIdentityVerifier,
} from "./modules/reservation/presentation/middleware/auth-factories.ts";
import { createInternalAuth } from "./modules/reservation/presentation/middleware/internal-auth.middleware.ts";
import { createReservationRouters } from "./modules/reservation/presentation/create-reservation-routers.ts";
import { messagingFromConfig } from "./messaging/runtime.ts";

const payloadValidators = compilePayloadValidators({
  AuditEventRecorded: auditSchema,
  DonationReserved: reservedSchema,
  ReservationAccepted: acceptedSchema,
  ReservationCancelled: cancelledSchema,
  ReservationExpired: expiredSchema,
  PickupDetailsAuthorized: pickupAuthorizedSchema,
});

const buildAuditEvent: AuditEventBuilder = (ctx, payload) => ({
  eventId: ctx.eventId,
  eventType: "AuditEventRecorded",
  schemaVersion: 1,
  occurredAt: ctx.occurredAt,
  correlationId: ctx.correlationId,
  causationId: ctx.causationId,
  producer: "reservation-service",
  aggregateId: payload.resource,
  payload: { ...payload },
});

export interface ReservationServiceRuntime {
  readonly routers: ReturnType<typeof createReservationRouters>;
  isExpirySchedulerRunning(): boolean;
  start(): void;
  stop(): Promise<void>;
}

function unavailableDonationClient(): DonationServiceClient {
  return {
    getReservabilitySnapshot: () =>
      Promise.reject(dependencyUnavailable("donation")),
  };
}

function unavailableOrganizationClient(): OrganizationServiceClient {
  return {
    checkMembership: () =>
      Promise.reject(dependencyUnavailable("organization")),
    getEligibilitySnapshot: () =>
      Promise.reject(dependencyUnavailable("organization")),
  };
}

function unavailableMatchingClient(): MatchingServiceClient {
  return {
    evaluateEligibility: () =>
      Promise.reject(dependencyUnavailable("matching")),
  };
}

export function createReservationServiceRuntime(
  config: ServiceConfig,
  logger: Logger,
): ReservationServiceRuntime {
  if (config.RESERVATION_DATABASE_URL === undefined) {
    throw new Error(
      "RESERVATION_DATABASE_URL is required to run reservation-service",
    );
  }
  const prisma = createPrismaClient({
    databaseUrl: config.RESERVATION_DATABASE_URL,
  });
  const unitOfWork = new UnitOfWork<ReservationRepositories, ReservationTx>({
    client: asTransactionalClient(prisma),
    factories: {
      repositories: createReservationRepositories,
      outbox: (tx) => createOutboxWriter(tx, { validators: payloadValidators }),
      audit: (tx) =>
        createAuditWriter(
          tx,
          createOutboxWriter(tx, { validators: payloadValidators }),
          {
            buildAuditEvent,
          },
        ),
    },
  });
  const policy = policyFromConfig(config);
  const signingKey = config.SERVICE_IDENTITY_PRIVATE_KEY;
  const organizationAudience = config.RESERVATION_ORGANIZATION_TOKEN_AUDIENCE;
  const signer =
    signingKey === undefined
      ? undefined
      : new ServiceIdentitySigner({ privateKeyPem: signingKey });
  const organization =
    signer !== undefined &&
    config.ORGANIZATION_SERVICE_URL !== undefined &&
    organizationAudience !== undefined
      ? new HttpOrganizationServiceClient({
          baseUrl: config.ORGANIZATION_SERVICE_URL,
          signer,
          audience: organizationAudience,
          ...(config.INTERNAL_TOKEN_TTL_SECONDS === undefined
            ? {}
            : { tokenTtlSeconds: config.INTERNAL_TOKEN_TTL_SECONDS }),
        })
      : unavailableOrganizationClient();
  const donation =
    signer !== undefined &&
    config.DONATION_SERVICE_URL !== undefined &&
    config.RESERVATION_DONATION_TOKEN_AUDIENCE !== undefined
      ? new HttpDonationServiceClient({
          baseUrl: config.DONATION_SERVICE_URL,
          signer,
          audience: config.RESERVATION_DONATION_TOKEN_AUDIENCE,
          ...(config.INTERNAL_TOKEN_TTL_SECONDS === undefined
            ? {}
            : { tokenTtlSeconds: config.INTERNAL_TOKEN_TTL_SECONDS }),
        })
      : unavailableDonationClient();
  const matching =
    signer !== undefined &&
    config.MATCHING_SERVICE_URL !== undefined &&
    config.RESERVATION_MATCHING_TOKEN_AUDIENCE !== undefined
      ? new HttpMatchingServiceClient({
          baseUrl: config.MATCHING_SERVICE_URL,
          signer,
          audience: config.RESERVATION_MATCHING_TOKEN_AUDIENCE,
          ...(config.INTERNAL_TOKEN_TTL_SECONDS === undefined
            ? {}
            : { tokenTtlSeconds: config.INTERNAL_TOKEN_TTL_SECONDS }),
        })
      : unavailableMatchingClient();
  const accounts = buildAccountContextProvider(config);
  const auth = {
    authProvider: buildAuthProvider(config),
    accounts,
  };
  const deniedAudit = {
    record: (entry: AuditEntry) =>
      unitOfWork.run(({ audit }) => audit.record(entry)),
  };
  const scope = {
    reservations: {
      findParties: (id: string) =>
        unitOfWork.run(async ({ repositories }) => {
          const row = await repositories.reservations.findById(
            PLATFORM_ADMIN_BYPASS,
            id,
          );
          return row === null
            ? null
            : {
                reservationId: row.id,
                ngoOrganizationId: row.ngoOrganizationId,
                donorOrganizationId: row.donorOrganizationId,
              };
        }),
    },
    organizations: organization,
    audit: deniedAudit,
  };
  const pageLimits = {
    defaultLimit: config.RESERVATION_LIST_DEFAULT_LIMIT,
    maxLimit: config.RESERVATION_LIST_MAX_LIMIT,
  };
  const routers = createReservationRouters({
    auth,
    scope,
    reserve: createReserve({
      unitOfWork,
      donation,
      organization,
      matching,
    }),
    listReservations: createListReservations({
      reader: {
        listPage: (listScope, query) =>
          unitOfWork.run(({ repositories }) =>
            repositories.reservations.listPage(listScope, query),
          ),
      },
      limits: pageLimits,
    }),
    readReservation: createReadReservation({
      reader: {
        findById: (tenantScope, id) =>
          unitOfWork.run(({ repositories }) =>
            repositories.reservations.findById(tenantScope, id),
          ),
      },
    }),
    listNoShowPatterns: createListNoShowPatterns({
      reader: {
        listRepeatedByOrganization: (access, query) =>
          unitOfWork.run(({ repositories }) =>
            repositories.noShows.listRepeatedByOrganization(access, query),
          ),
      },
      limits: pageLimits,
    }),
    readStatusHistory: createReadStatusHistory({
      reader: {
        listPageForReservation: (tenantScope, id, query) =>
          unitOfWork.run(({ repositories }) =>
            repositories.statusHistory.listPageForReservation(
              tenantScope,
              id,
              query,
            ),
          ),
      },
      limits: pageLimits,
    }),
    accept: createAccept({ unitOfWork }),
    donorApproval: createDonorApproval({
      unitOfWork,
      ...(policy.consentPolicyVersion === undefined
        ? {}
        : { consentPolicyVersion: policy.consentPolicyVersion }),
    }),
    cancel: createCancel({ unitOfWork }),
    noShow: createNoShow({
      unitOfWork,
      ...(policy.pickupWindowMinutes === undefined
        ? {}
        : { pickupWindowMinutes: policy.pickupWindowMinutes }),
    }),
    submitAppeal: createSubmitAppeal({
      unitOfWork,
      ...(policy.noShowAppealWindowHours === undefined
        ? {}
        : { noShowAppealWindowHours: policy.noShowAppealWindowHours }),
    }),
    resolveAppeal: createResolveAppeal({ unitOfWork }),
    internalAuth: createInternalAuth({
      verifier: buildServiceIdentityVerifier(config),
    }),
    readActiveReservation: createReadActiveReservation({
      reader: {
        findActiveByDonation: (access, donationId) =>
          unitOfWork.run(({ repositories }) =>
            repositories.reservations.findActiveByDonation(access, donationId),
          ),
      },
      access: PLATFORM_ADMIN_BYPASS,
    }),
  });
  const expiryPoller = createExpiryPoller({
    policy,
    sweep: () =>
      runExpirySweep({
        unitOfWork,
        policy,
        onCandidateError: (_reservationId, error) =>
          logger.warn("reservation expiry candidate failed", {
            error: error instanceof Error ? error.name : "unknown",
          }),
      }),
    onError: (error) =>
      logger.warn("reservation expiry sweep failed", {
        error: error instanceof Error ? error.name : "unknown",
      }),
  });
  const messaging = messagingFromConfig(config, {
    uow: unitOfWork,
    outboxStore: new PrismaOutboxStore(prisma),
    logger,
  });
  if (messaging === undefined) {
    logger.warn(
      "RABBITMQ_URL is not set: events are not published or consumed",
    );
  }
  let stopped: Promise<void> | undefined;
  return {
    routers,
    isExpirySchedulerRunning: () => expiryPoller.isRunning(),
    start() {
      expiryPoller.start();
      messaging?.start();
    },
    stop() {
      stopped ??= (async () => {
        await expiryPoller.stop();
        await messaging?.stop();
        await prisma.$disconnect();
      })();
      return stopped;
    },
  };
}
