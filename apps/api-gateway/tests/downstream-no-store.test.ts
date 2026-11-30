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
import { createApp } from "../src/app.ts";
import type { PlatformRole } from "../src/clients/organization-service-client.ts";
import { StubOrganizationServiceClient } from "../src/clients/organization-service-client.ts";
import { serviceConfigSchema } from "../src/config/config.ts";
import { createObservability } from "../src/observability/observability.ts";
import { isLocationDisclosurePath } from "../src/middleware/downstream-proxy.ts";

/** Fake, synthetic address. Must never reach a gateway log. */
const FAKE_ADDRESS = "Plot 42, Fake Lane, Synthetic Nagar, Ahmedabad 380001";

async function startStub(
  cacheControl: string | undefined,
): Promise<{ server: Server; url: string }> {
  const server = createServer((_req, res) => {
    res.writeHead(200, {
      "content-type": "application/json",
      ...(cacheControl === undefined ? {} : { "cache-control": cacheControl }),
    });
    res.end(JSON.stringify({ address: FAKE_ADDRESS }));
  });
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  const { port } = server.address() as AddressInfo;
  return { server, url: `http://127.0.0.1:${port}` };
}

async function stopServer(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

async function withGateway(
  role: PlatformRole,
  fulfillmentUrl: string,
  run: (url: string, auth: Record<string, string>) => Promise<void>,
): Promise<string[]> {
  const lines: string[] = [];
  const config = loadConfig(serviceConfigSchema, {
    SERVICE_NAME: "api-gateway",
    PORT: "3000",
    NODE_ENV: "test",
    LOG_LEVEL: "debug",
    FULFILLMENT_SERVICE_URL: fulfillmentUrl,
  });
  const logger = createLogger({
    service: "api-gateway",
    level: "debug",
    write: (line: string) => {
      lines.push(line);
    },
  });
  const { metrics } = createObservability(config);
  const authProvider = await TestAuthProvider.create();
  const userId = "00000000-0000-4000-8000-0000000000bb";
  const token = await authProvider.issueToken({ sub: userId });
  const organizationServiceClient = new StubOrganizationServiceClient();
  organizationServiceClient.setSnapshot(userId, {
    accountStatus: "ACTIVE",
    platformRoles: [],
    memberships: [
      {
        organizationId: "org-1",
        organizationType:
          role === "DELIVERY_ADMIN" ? "DELIVERY_PARTNER" : "NGO",
        role,
        organizationStatus: "VERIFIED",
      },
    ],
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
    await run(`http://127.0.0.1:${port}`, { authorization: `Bearer ${token}` });
  } finally {
    await stopServer(server);
  }
  return lines;
}

const CASES: readonly [PlatformRole, string][] = [
  ["NGO_ADMIN", "/api/v1/reservations/abc/pickup-details"],
  ["DELIVERY_ADMIN", "/api/v1/delivery-tasks/abc/route-details"],
];

describe("no-store responses through the downstream proxy (R30, S4)", () => {
  for (const [role, path] of CASES) {
    test(`${path}: no-store is preserved and the body never reaches a log`, async () => {
      const stub = await startStub("no-store");
      try {
        const lines = await withGateway(role, stub.url, async (url, auth) => {
          const res = await fetch(`${url}${path}`, { headers: auth });
          assert.equal(res.status, 200);
          assert.equal(res.headers.get("cache-control"), "no-store");
          assert.match(await res.text(), /Synthetic Nagar/);
        });
        assert.ok(lines.length > 0, "expected captured log lines");
        assert.ok(
          lines.some((l) => l.includes("Request forwarded")),
          "expected the forwarded-request log line",
        );
        for (const line of lines) {
          assert.ok(!line.includes("Synthetic Nagar"), line);
          assert.ok(!line.includes("Fake Lane"), line);
        }
      } finally {
        await stopServer(stub.server);
      }
    });

    test(`${path}: a missing or weaker upstream Cache-Control is raised to no-store`, async () => {
      for (const upstream of [undefined, "max-age=60", "public, max-age=5"]) {
        const stub = await startStub(upstream);
        try {
          await withGateway(role, stub.url, async (url, auth) => {
            const res = await fetch(`${url}${path}`, { headers: auth });
            assert.equal(res.status, 200);
            assert.equal(res.headers.get("cache-control"), "no-store");
          });
        } finally {
          await stopServer(stub.server);
        }
      }
    });
  }

  test("a no-store directive with other directives is forwarded unchanged", async () => {
    const stub = await startStub("private, no-store");
    try {
      await withGateway("NGO_ADMIN", stub.url, async (url, auth) => {
        const res = await fetch(`${url}${CASES[0]?.[1] ?? ""}`, {
          headers: auth,
        });
        assert.equal(res.headers.get("cache-control"), "private, no-store");
      });
    } finally {
      await stopServer(stub.server);
    }
  });

  test("isLocationDisclosurePath matches only the two ADR-0002 endpoints", () => {
    assert.ok(
      isLocationDisclosurePath("/api/v1/reservations/a/pickup-details"),
    );
    assert.ok(
      isLocationDisclosurePath("/api/v1/delivery-tasks/a/route-details/"),
    );
    assert.ok(!isLocationDisclosurePath("/api/v1/reservations/a"));
    assert.ok(!isLocationDisclosurePath("/api/v1/donations/a/pickup-details"));
  });
});
