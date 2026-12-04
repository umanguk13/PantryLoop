// Middleware tests (task 6.2): stable codes for missing, expired and invalid tokens,
// and non-Admin_Role organization preference writes rejected before any database work.
// Recipient-scope derivation cases live in tests/recipient-scope.test.ts.
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { loadConfig } from "@pantryloop/backend-common";
import type { AuthProvider } from "@pantryloop/backend-common";
import { createApp } from "../../src/app.ts";
import { serviceConfigSchema } from "../../src/config/config.ts";
import { UnitOfWork } from "../../src/modules/notification/infrastructure/prisma/unit-of-work.ts";
import type { PrismaClient } from "../../src/modules/notification/infrastructure/prisma/generated/client.ts";
import { createObservability } from "../../src/observability/observability.ts";

const auth: AuthProvider = {
  verifyAccessToken: async (token) =>
    token === "staff"
      ? {
          userId: "user-staff",
          provider: "supabase",
          claims: {},
          expiresAt: 9999999999,
        }
      : { reason: token === "expired" ? "expired" : "invalid" },
};

// These paths must reject before any repository call; a database hit is a bug.
const noDatabase = new UnitOfWork({
  $transaction: () =>
    Promise.reject(new Error("The database must not be reached.")),
} as unknown as PrismaClient);

test("token failures and non-admin organization writes map to stable codes", async () => {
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
      auth,
      uow: noDatabase,
      memberships: {
        getMembershipSnapshot: async () => ({
          accountStatus: "ACTIVE",
          memberships: [{ organizationId: "org-1", role: "NGO_STAFF" }],
        }),
      },
    },
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  const codeOf = async (response: Response) =>
    ((await response.json()) as { error: { code: string } }).error.code;
  try {
    const missing = await fetch(`${base}/notifications`);
    assert.equal(missing.status, 401);
    assert.equal(await codeOf(missing), "UNAUTHENTICATED");
    const expired = await fetch(`${base}/preferences/me`, {
      headers: { authorization: "Bearer expired" },
    });
    assert.equal(expired.status, 401);
    assert.equal(await codeOf(expired), "TOKEN_EXPIRED");
    const invalid = await fetch(`${base}/activity`, {
      headers: { authorization: "Bearer garbage" },
    });
    assert.equal(invalid.status, 401);
    assert.equal(await codeOf(invalid), "UNAUTHENTICATED");
    // FR-045: a staff member writing an organization-level Preference is FORBIDDEN.
    const staffWrite = await fetch(`${base}/preferences/organizations/org-1`, {
      method: "PUT",
      headers: {
        authorization: "Bearer staff",
        "x-active-organization-id": "org-1",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        category: "SYSTEM",
        channel: "IN_APP",
        enabled: false,
      }),
    });
    assert.equal(staffWrite.status, 403);
    assert.equal(await codeOf(staffWrite), "FORBIDDEN");
    // A mismatched path organization is NOT_FOUND, not merely forbidden.
    const mismatched = await fetch(`${base}/preferences/organizations/org-2`, {
      method: "PUT",
      headers: {
        authorization: "Bearer staff",
        "x-active-organization-id": "org-1",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        category: "SYSTEM",
        channel: "IN_APP",
        enabled: false,
      }),
    });
    assert.equal(mismatched.status, 404);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
