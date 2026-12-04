import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, test } from "node:test";
import {
  TestAuthProvider,
  createLogger,
  loadConfig,
} from "@pantryloop/backend-common";
import { validateErrorEnvelope } from "@pantryloop/contracts";
import { createApp } from "../src/app.ts";
import {
  ROUTE_POLICIES,
  proxiedRouteEntries,
} from "../src/authorization/route-policy.ts";
import type { DownstreamServiceName } from "../src/authorization/route-policy.ts";
import { StubOrganizationServiceClient } from "../src/clients/organization-service-client.ts";
import { serviceConfigSchema } from "../src/config/config.ts";
import { referencesInternal } from "../src/middleware/downstream-proxy.ts";
import { createObservability } from "../src/observability/observability.ts";

const URL_VARIABLE: Record<DownstreamServiceName, string> = {
  "organization-service": "ORGANIZATION_SERVICE_URL",
  "donation-service": "DONATION_SERVICE_URL",
  "matching-service": "MATCHING_SERVICE_URL",
  "reservation-service": "RESERVATION_SERVICE_URL",
  "fulfillment-service": "FULFILLMENT_SERVICE_URL",
  "notification-service": "NOTIFICATION_SERVICE_URL",
  "impact-service": "IMPACT_SERVICE_URL",
  "ai-intelligence-service": "AI_INTELLIGENCE_SERVICE_URL",
};
const SERVICES = Object.keys(URL_VARIABLE) as DownstreamServiceName[];

/** One PLATFORM_ADMIN-reachable concrete path per service. */
function samplePaths(): { service: DownstreamServiceName; path: string }[] {
  // Only routes that admit a platform-admin caller (A1.4 keeps /marketplace NGO-only).
  const entries = proxiedRouteEntries().filter(({ key }) => {
    const roles = ROUTE_POLICIES.get(key)?.allowedRoles;
    return (
      !key.includes("-details") &&
      (roles === undefined || roles.includes("PLATFORM_ADMIN"))
    );
  });
  return SERVICES.map((service) => {
    const entry = entries.find((e) => e.service === service);
    assert.ok(entry, `no plain route for ${service}`);
    return { service, path: entry.key.replaceAll(/\{[a-zA-Z]+\}/g, "abc") };
  });
}

async function withGateway<T>(
  env: Record<string, string>,
  run: (url: string, auth: Record<string, string>) => Promise<T>,
): Promise<T> {
  const config = loadConfig(serviceConfigSchema, {
    SERVICE_NAME: "api-gateway",
    PORT: "3000",
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    ...env,
  });
  const logger = createLogger({
    service: "api-gateway",
    level: "silent",
    write: () => undefined,
  });
  const { metrics } = createObservability(config);
  const authProvider = await TestAuthProvider.create();
  const userId = "00000000-0000-4000-8000-0000000000cc";
  const token = await authProvider.issueToken({ sub: userId });
  const organizationServiceClient = new StubOrganizationServiceClient();
  organizationServiceClient.setSnapshot(userId, {
    accountStatus: "ACTIVE",
    platformRoles: ["PLATFORM_ADMIN"],
    memberships: [],
  });
  const app = createApp({
    config,
    logger,
    metrics,
    checks: [],
    isShuttingDown: () => false,
    authProvider,
    organizationServiceClient,
  });
  const server = await new Promise<Server>((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  try {
    const { port } = server.address() as AddressInfo;
    return await run(`http://127.0.0.1:${port}`, {
      authorization: `Bearer ${token}`,
    });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function expectEnvelope(
  res: Response,
  status: number,
  code: string,
  label: string,
): Promise<void> {
  assert.equal(res.status, status, label);
  const text = await res.text();
  const body: unknown = JSON.parse(text);
  assert.deepEqual(validateErrorEnvelope(body), { valid: true }, label);
  assert.equal((body as { error: { code: string } }).error.code, code, label);
  for (const leak of ["ECONNREFUSED", "127.0.0.1", "fetch failed", "stack"]) {
    assert.ok(!text.includes(leak), `${label} leaked ${leak}`);
  }
}

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe("downstream failure on the full route table", () => {
  test("every service gives 503 UPSTREAM_UNAVAILABLE when its URL is unset", async () => {
    await withGateway({}, async (url, auth) => {
      for (const { service, path } of samplePaths()) {
        const res = await fetch(`${url}${path}`, {
          headers: { ...auth, "x-correlation-id": `unset-${service}` },
        });
        await expectEnvelope(res, 503, "UPSTREAM_UNAVAILABLE", path);
        assert.equal(res.headers.get("x-correlation-id"), `unset-${service}`);
      }
    });
  });

  test("every service gives 503 UPSTREAM_UNAVAILABLE when connection is refused", async () => {
    const closed = createServer();
    const origin = await listen(closed);
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    const env: Record<string, string> = {};
    for (const service of SERVICES) env[URL_VARIABLE[service]] = origin;
    await withGateway(env, async (url, auth) => {
      for (const { path } of samplePaths()) {
        const res = await fetch(`${url}${path}`, { headers: auth });
        await expectEnvelope(res, 503, "UPSTREAM_UNAVAILABLE", path);
      }
    });
  });

  test("every service gives 504 UPSTREAM_TIMEOUT when it never answers", async () => {
    const hung = createServer(() => undefined);
    const origin = await listen(hung);
    const env: Record<string, string> = { UPSTREAM_TIMEOUT_MS: "150" };
    for (const service of SERVICES) env[URL_VARIABLE[service]] = origin;
    try {
      await withGateway(env, async (url, auth) => {
        for (const { path } of samplePaths()) {
          const res = await fetch(`${url}${path}`, { headers: auth });
          await expectEnvelope(res, 504, "UPSTREAM_TIMEOUT", path);
        }
      });
    } finally {
      hung.closeAllConnections();
      await new Promise<void>((resolve) => hung.close(() => resolve()));
    }
  });
});

const INTERNAL_VARIANTS = [
  "/internal/v1/ping",
  "/INTERNAL/v1/ping",
  "/api/v1/donations/internal/v1/ping",
  "/api/v1/donations/INTERNAL/v1/ping",
  "/api/v1/donations/Internal",
  "/api/v1/donations/%2finternal/v1/ping",
  "/api/v1/donations/%2Finternal/v1/ping",
  "/api/v1/donations/x%2fINTERNAL",
  "/api/v1/donations/%69nternal/v1/ping",
  "/api/v1/donations/%49NTERNAL/v1/ping",
  "/api/v1/donations/%2f%69nternal/v1/ping",
  "/api/v1/donations/%252finternal/v1/ping",
  "/api/v1/donations/%252Finternal",
  "/api/v1/donations/%2569nternal/v1/ping",
  "/api/v1/donations/%25252finternal",
  "/api/v1/donations/%5cinternal",
  "/api/v1/donations/..%2finternal/v1/ping",
  "/api/v1/donations/%2e%2e/%2e%2e/internal/v1/ping",
];

describe("/internal is never reachable through the gateway (R2, A19)", () => {
  test("referencesInternal flags every spelling and passes ordinary paths", () => {
    for (const path of INTERNAL_VARIANTS) {
      assert.equal(referencesInternal(path), true, path);
    }
    for (const path of [
      "/api/v1/donations",
      "/api/v1/donations/abc",
      "/api/v1/donations/a%20b",
      "/api/v1/organizations/ping",
    ]) {
      assert.equal(referencesInternal(path), false, path);
    }
  });

  test("every variant gets 404 and nothing reaches the downstream", async () => {
    const seen: string[] = [];
    const stub = createServer((req, res) => {
      seen.push(req.url ?? "");
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    });
    const origin = await listen(stub);
    try {
      // Configured downstream, then unset downstream: the answer must not depend on it.
      for (const env of [{ DONATION_SERVICE_URL: origin }, {}]) {
        await withGateway(env, async (url, auth) => {
          for (const path of INTERNAL_VARIANTS) {
            const res = await fetch(`${url}${path}`, { headers: auth });
            await expectEnvelope(res, 404, "NOT_FOUND", path);
          }
        });
      }
      assert.deepEqual(seen, []);
    } finally {
      stub.closeAllConnections();
      await new Promise<void>((resolve) => stub.close(() => resolve()));
    }
  });
});
