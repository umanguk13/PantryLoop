import type { Logger } from "@pantryloop/backend-common";
import type { Router } from "express";
import { policyFromConfig, type ServiceConfig } from "./config/config.ts";
import { FulfillmentService } from "./modules/fulfillment/application/fulfillment-service.ts";
import { consumeFulfillmentEvent } from "./modules/fulfillment/application/consume-events.ts";
import { createOwnerClients } from "./modules/fulfillment/infrastructure/clients/index.ts";
import { createPrismaClient } from "./modules/fulfillment/infrastructure/prisma/client.ts";
import { createEvidenceStorage } from "./modules/fulfillment/infrastructure/storage/supabase-storage.ts";
import {
  buildAuthProvider,
  buildServiceIdentityVerifier,
} from "./modules/fulfillment/presentation/middleware/auth.ts";
import { createFulfillmentRouters } from "./modules/fulfillment/presentation/routers.ts";
import { createMessagingRuntime } from "./messaging/runtime.ts";

export interface FulfillmentRuntime {
  readonly service: FulfillmentService;
  readonly routers: readonly Router[];
  start(): Promise<void>;
  stop(): Promise<void>;
}
export function createFulfillmentRuntime(
  config: ServiceConfig,
  logger: Logger,
): FulfillmentRuntime {
  if (!config.FULFILLMENT_DATABASE_URL)
    throw new Error(
      "FULFILLMENT_DATABASE_URL is required to start fulfillment.",
    );
  const prisma = createPrismaClient({
    databaseUrl: config.FULFILLMENT_DATABASE_URL,
  });
  const policy = policyFromConfig(config);
  const service = new FulfillmentService({
    prisma,
    policy,
    logger,
    clients: createOwnerClients(config),
    ...(config.OTP_HASH_SECRET ? { otpSecret: config.OTP_HASH_SECRET } : {}),
    ...(policy.evidence ? { storage: createEvidenceStorage(config) } : {}),
  });
  const messaging = createMessagingRuntime({
    config,
    logger,
    prisma,
    consume: (event) => consumeFulfillmentEvent(service, event),
  });
  const routers = createFulfillmentRouters({
    service,
    config,
    auth: buildAuthProvider(config),
    verifier: buildServiceIdentityVerifier(config),
  });
  let stopping: Promise<void> | undefined;
  return {
    service,
    routers,
    start: async () => {
      await messaging.start();
    },
    stop() {
      stopping ??= (async () => {
        await messaging.stop();
        await prisma.$disconnect();
      })();
      return stopping;
    },
  };
}
