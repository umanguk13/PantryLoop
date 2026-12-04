import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { loadConfig } from "@pantryloop/backend-common";
import { createApp } from "../src/app.ts";
import { serviceConfigSchema } from "../src/config/config.ts";
import { createPrismaClient } from "../src/modules/notification/infrastructure/prisma/client.ts";
import { UnitOfWork } from "../src/modules/notification/infrastructure/prisma/unit-of-work.ts";
import { createObservability } from "../src/observability/observability.ts";

test("database connection failure returns a safe correlated 503", async () => {
  const prisma = createPrismaClient(
    "postgresql://notification_rt:synthetic@127.0.0.1:1/pantryloop?schema=notification",
  );
  const config = loadConfig(serviceConfigSchema, {
    SERVICE_NAME: "notification-service",
    PORT: "3006",
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
  });
  const { logger, metrics } = createObservability(config);
  const app = createApp({
    config,
    logger,
    metrics,
    checks: [],
    isShuttingDown: () => false,
    notification: {
      auth: {
        verifyAccessToken: async () => ({
          userId: "test-user",
          provider: "supabase",
          claims: {},
          expiresAt: 9999999999,
        }),
      },
      uow: new UnitOfWork(prisma),
      memberships: {
        getMembershipSnapshot: async () => ({
          accountStatus: "ACTIVE",
          memberships: [],
        }),
      },
    },
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const port = (server.address() as AddressInfo).port;
    const response = await fetch(
      `http://127.0.0.1:${port}/api/v1/notifications`,
      {
        headers: {
          authorization: "Bearer test",
          "x-correlation-id": "database-test",
        },
      },
    );
    assert.equal(response.status, 503);
    const body = await response.text();
    assert.match(body, /UPSTREAM_UNAVAILABLE/);
    assert.match(body, /database-test/);
    assert.doesNotMatch(body, /synthetic|127\.0\.0\.1/);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await prisma.$disconnect();
  }
});
