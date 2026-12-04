// Middleware and report-range tests (tasks 7.4, 8.1, 8.2 example part): stable auth
// codes, platform-only gating, DISABLED account rejection and range validation —
// all rejected before any database work (a database hit fails the test).
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { loadConfig } from "@pantryloop/backend-common";
import type { AuthProvider } from "@pantryloop/backend-common";
import { createApp } from "../../src/app.ts";
import {
  policyFromConfig,
  serviceConfigSchema,
} from "../../src/config/config.ts";
import type { PrismaClient } from "../../src/modules/impact/infrastructure/prisma/generated/client.ts";
import { createObservability } from "../../src/observability/observability.ts";

const auth: AuthProvider = {
  verifyAccessToken: async (token) =>
    ["staff", "disabled", "platform"].includes(token)
      ? {
          userId: `user-${token}`,
          provider: "supabase",
          claims: {},
          expiresAt: 9999999999,
        }
      : { reason: token === "expired" ? "expired" : "invalid" },
};

const memberships = {
  getMembershipFacts: async (userId: string) => ({
    accountStatus:
      userId === "user-disabled" ? ("DISABLED" as const) : ("ACTIVE" as const),
    isPlatformAdmin: userId === "user-platform",
    memberships: userId === "user-staff" ? [{ organizationId: "org-1" }] : [],
  }),
};

const noDatabase = {
  $transaction: () =>
    Promise.reject(new Error("The database must not be reached.")),
} as unknown as PrismaClient;

async function withServer(
  env: Record<string, string>,
  run: (base: string) => Promise<void>,
): Promise<void> {
  const config = loadConfig(serviceConfigSchema, {
    SERVICE_NAME: "impact-service",
    PORT: "3007",
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    ...env,
  });
  const { logger, metrics } = createObservability(config);
  const app = createApp({
    config,
    logger,
    metrics,
    checks: [],
    isShuttingDown: () => false,
    impact: {
      auth,
      memberships,
      client: noDatabase,
      policy: policyFromConfig(config),
    },
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    await run(
      `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`,
    );
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

const codeOf = async (response: Response) =>
  ((await response.json()) as { error: { code: string } }).error.code;

test("token failures and platform-only routes map to stable codes before any query", async () => {
  await withServer({}, async (base) => {
    const missing = await fetch(`${base}/dashboards/donor`);
    assert.equal(missing.status, 401);
    assert.equal(await codeOf(missing), "UNAUTHENTICATED");
    const expired = await fetch(`${base}/impact/summary`, {
      headers: { authorization: "Bearer expired" },
    });
    assert.equal(expired.status, 401);
    assert.equal(await codeOf(expired), "TOKEN_EXPIRED");
    const disabled = await fetch(`${base}/dashboards/donor`, {
      headers: { authorization: "Bearer disabled" },
    });
    assert.equal(disabled.status, 403);
    // FR-052: platform-only routes reject non-admin callers uniformly.
    for (const path of [
      "/dashboards/platform",
      "/impact/exceptions",
      "/impact/audit-events",
    ]) {
      const refused = await fetch(`${base}${path}`, {
        headers: { authorization: "Bearer staff" },
      });
      assert.equal(refused.status, 403, path);
      assert.equal(await codeOf(refused), "FORBIDDEN", path);
    }
  });
});

test("report ranges validate before any query and fail closed without OD-06", async () => {
  const headers = { authorization: "Bearer staff" };
  // Without the configured maximum, a supplied range is POLICY_NOT_CONFIGURED.
  await withServer({}, async (base) => {
    const range = await fetch(
      `${base}/impact/summary?fromUtc=2026-01-01T00:00:00Z&toUtc=2026-01-02T00:00:00Z`,
      { headers },
    );
    assert.equal(range.status, 503);
    assert.equal(await codeOf(range), "POLICY_NOT_CONFIGURED");
  });
  await withServer({ IMPACT_MAX_REPORT_RANGE_DAYS: "31" }, async (base) => {
    for (const [query, label] of [
      ["fromUtc=2026-02-01T00:00:00Z&toUtc=2026-01-01T00:00:00Z", "reversed"],
      [
        "fromUtc=2026-01-01T00:00:00Z&toUtc=2026-03-15T00:00:00Z",
        "beyond the configured maximum",
      ],
      ["fromUtc=2026-01-01T00:00:00Z", "half-open"],
      ["fromUtc=yesterday&toUtc=2026-01-02T00:00:00Z", "not a timestamp"],
      ["fulfillmentMode=TELEPORT", "unsupported mode"],
    ] as const) {
      const response = await fetch(`${base}/impact/summary?${query}`, {
        headers,
      });
      assert.equal(response.status, 400, label);
      assert.equal(await codeOf(response), "VALIDATION_FAILED", label);
    }
    // An exactly-at-the-limit range passes validation; the request then (and
    // only then) reaches the database, which this test intentionally stubs
    // out, proving validation ordering.
    const boundary = await fetch(
      `${base}/impact/summary?fromUtc=2026-01-01T00:00:00Z&toUtc=2026-02-01T00:00:00Z`,
      { headers },
    );
    assert.equal(boundary.status, 500);
  });
});
