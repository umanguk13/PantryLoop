import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { TestAuthProvider, loadConfig } from "@pantryloop/backend-common";
import { createApp } from "../src/app.ts";
import { buildOrganizationComposition } from "../src/composition.ts";
import type { CompositionOverrides } from "../src/composition.ts";
import { serviceConfigSchema } from "../src/config/config.ts";
import { UnavailableDocumentStorage } from "../src/modules/organization/infrastructure/storage/unavailable-storage.ts";
import { buildDependencyChecks } from "../src/observability/dependency-checks.ts";
import { createObservability } from "../src/observability/observability.ts";

// PL-003 task 14.1. The service must boot with every technical setting unset and answer 401 or 503
// on protected routes (fail closed per route), while /health, /ready and /metrics keep working.

const BASE_ENV = {
  SERVICE_NAME: "organization-service",
  PORT: "3001",
  NODE_ENV: "test",
  LOG_LEVEL: "silent",
};

async function withApp<T>(
  env: Record<string, string>,
  overrides: CompositionOverrides,
  run: (url: string) => Promise<T>,
): Promise<T> {
  const config = loadConfig(serviceConfigSchema, { ...BASE_ENV, ...env });
  const { logger, metrics } = createObservability(config);
  const organization = buildOrganizationComposition(config, logger, overrides);
  const app = createApp({
    config,
    logger,
    metrics,
    checks: buildDependencyChecks(config),
    isShuttingDown: () => false,
    checkTimeoutMs: 500,
    organization,
  });
  const server = await new Promise<Server>((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  try {
    const { port } = server.address() as AddressInfo;
    return await run(`http://127.0.0.1:${port}`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await organization.close();
  }
}

interface Envelope {
  error?: { code?: string };
}

test("boots with technical settings unset and keeps health, readiness, metrics and ping", async () => {
  await withApp({}, {}, async (url) => {
    assert.equal((await fetch(`${url}/health`)).status, 200);
    assert.equal((await fetch(`${url}/ready`)).status, 200);
    assert.equal((await fetch(`${url}/metrics`)).status, 200);
    const ping = await fetch(`${url}/api/v1/organizations/ping`);
    assert.equal(ping.status, 200);
  });
});

test("every public route class rejects a request without a token (401)", async () => {
  await withApp({}, {}, async (url) => {
    const id = "11111111-1111-4111-8111-111111111111";
    const routes: Array<[string, string]> = [
      ["POST", "/api/v1/organizations"],
      ["GET", "/api/v1/organizations"],
      ["GET", `/api/v1/organizations/${id}`],
      ["GET", `/api/v1/organizations/${id}/members`],
      ["POST", `/api/v1/organizations/${id}/invitations`],
      ["POST", "/api/v1/organizations/invitations/accept"],
      ["POST", `/api/v1/organizations/${id}/service-areas`],
      ["GET", `/api/v1/organizations/${id}/capabilities/versions`],
      ["POST", `/api/v1/organizations/${id}/verification-cases`],
      ["POST", `/api/v1/organizations/${id}/suspend`],
      ["GET", `/api/v1/organizations/${id}/audit-events`],
      ["POST", `/api/v1/organizations/accounts/${id}/disable`],
    ];
    for (const [method, path] of routes) {
      const res = await fetch(`${url}${path}`, { method });
      assert.equal(res.status, 401, `${method} ${path}`);
    }
  });
});

test("a bearer token with no auth provider configured fails closed with 503", async () => {
  await withApp({}, {}, async (url) => {
    const res = await fetch(
      `${url}/api/v1/organizations/${"1".repeat(8)}-1111-4111-8111-111111111111`,
      {
        headers: { authorization: "Bearer not-a-real-token" },
      },
    );
    assert.equal(res.status, 503);
    assert.equal(
      ((await res.json()) as Envelope).error?.code,
      "AUTH_PROVIDER_UNAVAILABLE",
    );
  });
});

test("a valid user token with no database configured fails closed with 503, not 500", async () => {
  const provider = await TestAuthProvider.create();
  await withApp({}, { authProvider: provider }, async (url) => {
    const token = await provider.issueToken({
      sub: "22222222-2222-4222-8222-222222222222",
    });
    const res = await fetch(`${url}/api/v1/organizations`, {
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(res.status, 503);
    assert.equal(
      ((await res.json()) as Envelope).error?.code,
      "UPSTREAM_UNAVAILABLE",
    );
  });
});

test("the internal router is mounted and rejects missing and unknown service tokens (401)", async () => {
  await withApp({}, {}, async (url) => {
    const path = "/internal/v1/organizations/snapshots";
    assert.equal((await fetch(`${url}${path}`)).status, 401);
    const withToken = await fetch(`${url}${path}`, {
      headers: { authorization: "Bearer unknown-service-token" },
    });
    assert.equal(withToken.status, 401);
  });
});

test("an unknown path still returns the 404 envelope", async () => {
  await withApp({}, {}, async (url) => {
    const res = await fetch(`${url}/api/v1/does-not-exist`);
    assert.equal(res.status, 404);
    assert.equal(((await res.json()) as Envelope).error?.code, "NOT_FOUND");
  });
});

test("the full route inventory is mounted, with exactly five internal routes (task 13.2)", async () => {
  const config = loadConfig(serviceConfigSchema, BASE_ENV);
  const { logger } = createObservability(config);
  const composition = buildOrganizationComposition(config, logger);
  const paths: string[] = [];
  const collect = (layers: unknown): void => {
    for (const layer of layers as Array<{
      route?: { path: unknown };
      handle?: { stack?: unknown };
    }>) {
      if (typeof layer.route?.path === "string") paths.push(layer.route.path);
      if (Array.isArray(layer.handle?.stack)) collect(layer.handle.stack);
    }
  };
  for (const router of composition.routers) {
    collect((router as unknown as { stack: unknown }).stack);
  }
  assert.ok(
    paths.length > 30,
    `expected the full route inventory, got ${paths.length}`,
  );
  assert.deepEqual(paths.filter((p) => p.startsWith("/internal/v1")).sort(), [
    "/internal/v1/organizations/:id/eligibility-snapshot",
    "/internal/v1/organizations/:id/memberships/:userId",
    "/internal/v1/organizations/:id/private-location",
    "/internal/v1/organizations/snapshots",
    "/internal/v1/users/:userId/membership-snapshot",
  ]);
  assert.equal(composition.databaseConfigured, false);
});

test("storage without configuration fails closed with STORAGE_UNAVAILABLE", async () => {
  const storage = new UnavailableDocumentStorage();
  for (const call of [
    () => storage.upload(),
    () => storage.createSignedUrl(),
    () => storage.delete(),
  ]) {
    await assert.rejects(call, (error: unknown) => {
      assert.equal((error as { code?: string }).code, "STORAGE_UNAVAILABLE");
      return true;
    });
  }
});
