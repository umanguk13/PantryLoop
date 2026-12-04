import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { IncomingMessage, Server } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, test } from "node:test";
import {
  TestAuthProvider,
  createLogger,
  loadConfig,
} from "@pantryloop/backend-common";
import { createApp } from "../src/app.ts";
import {
  ROUTE_POLICIES,
  proxiedRouteEntries,
} from "../src/authorization/route-policy.ts";
import type { DownstreamServiceName } from "../src/authorization/route-policy.ts";
import type { PlatformRole } from "../src/clients/organization-service-client.ts";
import { StubOrganizationServiceClient } from "../src/clients/organization-service-client.ts";
import { serviceConfigSchema } from "../src/config/config.ts";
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

interface Seen {
  readonly method: string;
  readonly url: string;
  readonly headers: IncomingMessage["headers"];
  readonly body: string;
}

interface Stub {
  readonly server: Server;
  readonly url: string;
  readonly seen: Seen[];
}

async function startStub(
  service: string,
  reply: { status: number; headers?: Record<string, string>; body?: string },
): Promise<Stub> {
  const seen: Seen[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      seen.push({
        method: req.method ?? "",
        url: req.url ?? "",
        headers: req.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      });
      res.writeHead(reply.status, {
        "content-type": "application/json",
        "x-stub": service,
        ...reply.headers,
      });
      res.end(reply.body ?? JSON.stringify({ service }));
    });
  });
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  const { port } = server.address() as AddressInfo;
  return { server, url: `http://127.0.0.1:${port}`, seen };
}

async function stopServer(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

async function withGateway<T>(
  env: Record<string, string>,
  run: (url: string, auth: Record<string, string>) => Promise<T>,
  role: PlatformRole = "PLATFORM_ADMIN",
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
  const userId = "00000000-0000-4000-8000-0000000000bb";
  const token = await authProvider.issueToken({ sub: userId });
  const organizationServiceClient = new StubOrganizationServiceClient();
  organizationServiceClient.setSnapshot(
    userId,
    role === "PLATFORM_ADMIN"
      ? // A1 R47: PLATFORM_ADMIN access comes from platformRoles, with no membership.
        {
          accountStatus: "ACTIVE",
          platformRoles: ["PLATFORM_ADMIN"],
          memberships: [],
        }
      : {
          accountStatus: "ACTIVE",
          platformRoles: [],
          memberships: [
            {
              organizationId: "org-1",
              organizationType: "DONOR",
              role,
              organizationStatus: "VERIFIED",
            },
          ],
        },
  );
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
    await stopServer(server);
  }
}

describe("downstream proxy covers the full route table", () => {
  test("every proxied prefix reaches its own service base URL", async () => {
    const stubs = new Map<DownstreamServiceName, Stub>();
    for (const service of SERVICES) {
      stubs.set(service, await startStub(service, { status: 200 }));
    }
    try {
      const env: Record<string, string> = {};
      for (const service of SERVICES) {
        env[URL_VARIABLE[service]] = stubs.get(service)?.url ?? "";
      }
      const entries = proxiedRouteEntries();
      const covered = new Set(entries.map((e) => e.service));
      assert.deepEqual([...covered].sort(), [...SERVICES].sort());
      // Most routes admit PLATFORM_ADMIN. /marketplace is NGO-only (A1.4 RT-16), and the two
      // ADR-0002 routes are exercised with an NGO and a delivery role.
      const adminAdmitted = (key: string): boolean => {
        const roles = ROUTE_POLICIES.get(key)?.allowedRoles;
        return roles === undefined || roles.includes("PLATFORM_ADMIN");
      };
      const roleGroups: [PlatformRole, typeof entries][] = [
        [
          "PLATFORM_ADMIN",
          entries.filter(
            ({ key }) => !key.includes("-details") && adminAdmitted(key),
          ),
        ],
        [
          "NGO_ADMIN",
          entries.filter(
            ({ key }) =>
              key.endsWith("/pickup-details") ||
              (!key.includes("-details") && !adminAdmitted(key)),
          ),
        ],
        [
          "DELIVERY_ADMIN",
          entries.filter(({ key }) => key.endsWith("/route-details")),
        ],
      ];
      for (const [role, group] of roleGroups) {
        await withGateway(
          env,
          async (url, auth) => {
            for (const { key, service } of group) {
              const path = key.replaceAll(/\{[a-zA-Z]+\}/g, "abc");
              const stub = stubs.get(service);
              assert.ok(stub);
              const before = stub.seen.length;
              const res = await fetch(`${url}${path}?q=1`, { headers: auth });
              assert.equal(res.status, 200, path);
              assert.equal(
                res.headers.get("x-stub"),
                null,
                "unlisted header leaked",
              );
              assert.deepEqual(await res.json(), { service }, path);
              assert.equal(stub.seen.length, before + 1, path);
              assert.equal(stub.seen.at(-1)?.url, `${path}?q=1`, path);
              for (const other of SERVICES) {
                if (other === service) continue;
                const otherStub = stubs.get(other);
                assert.ok(otherStub);
                assert.ok(
                  !otherStub.seen.some((s) => s.url === `${path}?q=1`),
                  `${path} also reached ${other}`,
                );
              }
            }
          },
          role,
        );
      }
    } finally {
      for (const stub of stubs.values()) await stopServer(stub.server);
    }
  });

  test("POST, PUT and PATCH forward the JSON body with correct type and length", async () => {
    const stub = await startStub("donation-service", { status: 201 });
    try {
      await withGateway(
        { DONATION_SERVICE_URL: stub.url },
        async (url, auth) => {
          const payload = { name: "Dal ગુજરાતી", quantity: 12 };
          for (const method of ["POST", "PUT", "PATCH"]) {
            const res = await fetch(`${url}/api/v1/donations/abc`, {
              method,
              headers: {
                ...auth,
                "content-type": "application/json; charset=utf-8",
                "idempotency-key": "idem-1",
              },
              body: JSON.stringify(payload),
            });
            assert.equal(res.status, 201, method);
            const seen = stub.seen.at(-1);
            assert.equal(seen?.method, method);
            assert.deepEqual(JSON.parse(seen?.body ?? ""), payload);
            assert.equal(seen?.headers["content-type"], "application/json");
            assert.equal(
              seen?.headers["content-length"],
              String(Buffer.byteLength(seen?.body ?? "")),
            );
            assert.equal(seen?.headers["idempotency-key"], "idem-1");
          }
        },
      );
    } finally {
      await stopServer(stub.server);
    }
  });

  test("DELETE is forwarded without a body", async () => {
    const stub = await startStub("donation-service", { status: 204, body: "" });
    try {
      await withGateway(
        { DONATION_SERVICE_URL: stub.url },
        async (url, auth) => {
          const res = await fetch(`${url}/api/v1/donations/abc`, {
            method: "DELETE",
            headers: auth,
          });
          assert.equal(res.status, 204);
          assert.equal(stub.seen.at(-1)?.method, "DELETE");
          assert.equal(stub.seen.at(-1)?.body, "");
        },
      );
    } finally {
      await stopServer(stub.server);
    }
  });

  test("upstream status, content-type and Cache-Control: no-store are preserved", async () => {
    const stub = await startStub("fulfillment-service", {
      status: 422,
      headers: { "cache-control": "no-store" },
      body: JSON.stringify({ error: { code: "X" } }),
    });
    try {
      await withGateway(
        { FULFILLMENT_SERVICE_URL: stub.url },
        async (url, auth) => {
          const res = await fetch(`${url}/api/v1/fulfillments/abc`, {
            method: "POST",
            headers: { ...auth, "content-type": "application/json" },
            body: "{}",
          });
          assert.equal(res.status, 422);
          assert.equal(res.headers.get("cache-control"), "no-store");
          assert.match(res.headers.get("content-type") ?? "", /json/);
        },
      );
    } finally {
      await stopServer(stub.server);
    }
  });

  test("a non-JSON request body is refused and never forwarded", async () => {
    const stub = await startStub("donation-service", { status: 200 });
    try {
      await withGateway(
        { DONATION_SERVICE_URL: stub.url },
        async (url, auth) => {
          const res = await fetch(`${url}/api/v1/donations/abc`, {
            method: "POST",
            headers: { ...auth, "content-type": "text/plain" },
            body: "hello",
          });
          assert.equal(res.status, 415);
          assert.equal(stub.seen.length, 0);
        },
      );
    } finally {
      await stopServer(stub.server);
    }
  });

  test("a method outside the allowed set gets 405", async () => {
    const stub = await startStub("donation-service", { status: 200 });
    try {
      await withGateway(
        { DONATION_SERVICE_URL: stub.url },
        async (url, auth) => {
          const res = await fetch(`${url}/api/v1/donations/abc`, {
            method: "PROPFIND",
            headers: auth,
          });
          assert.equal(res.status, 405);
          assert.equal(stub.seen.length, 0);
        },
      );
    } finally {
      await stopServer(stub.server);
    }
  });

  test("a POST to an unreachable service gives 503 and to a hung service gives 504", async () => {
    const hung = createServer(() => undefined);
    await new Promise<void>((resolve) =>
      hung.listen(0, "127.0.0.1", () => resolve()),
    );
    try {
      const { port } = hung.address() as AddressInfo;
      await withGateway({}, async (url, auth) => {
        const res = await fetch(`${url}/api/v1/impact/abc`, {
          method: "POST",
          headers: { ...auth, "content-type": "application/json" },
          body: "{}",
        });
        assert.equal(res.status, 503);
        const body = (await res.json()) as { error: { code: string } };
        assert.equal(body.error.code, "UPSTREAM_UNAVAILABLE");
      });
      await withGateway(
        {
          IMPACT_SERVICE_URL: `http://127.0.0.1:${port}`,
          UPSTREAM_TIMEOUT_MS: "200",
        },
        async (url, auth) => {
          const res = await fetch(`${url}/api/v1/impact/abc`, {
            method: "POST",
            headers: { ...auth, "content-type": "application/json" },
            body: "{}",
          });
          assert.equal(res.status, 504);
          const body = (await res.json()) as { error: { code: string } };
          assert.equal(body.error.code, "UPSTREAM_TIMEOUT");
        },
      );
    } finally {
      await stopServer(hung);
    }
  });
});

async function startSlowStub(delayMs: number): Promise<Server> {
  const server = createServer((_req, res) => {
    setTimeout(() => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    }, delayMs);
  });
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  return server;
}

describe("per-route-class upstream timeout (R25)", () => {
  test("a short sensitive timeout gives 504 on a sensitive route and leaves a general route on the global value", async () => {
    const slow = await startSlowStub(600);
    const { port } = slow.address() as AddressInfo;
    const origin = `http://127.0.0.1:${port}`;
    try {
      await withGateway(
        {
          AI_INTELLIGENCE_SERVICE_URL: origin,
          IMPACT_SERVICE_URL: origin,
          UPSTREAM_TIMEOUT_MS: "5000",
          UPSTREAM_TIMEOUT_SENSITIVE_MS: "200",
        },
        async (url, auth) => {
          const sensitive = await fetch(`${url}/api/v1/ai/suggest`, {
            headers: auth,
          });
          assert.equal(sensitive.status, 504);
          const body = (await sensitive.json()) as { error: { code: string } };
          assert.equal(body.error.code, "UPSTREAM_TIMEOUT");
          const general = await fetch(`${url}/api/v1/impact/abc`, {
            headers: auth,
          });
          assert.equal(general.status, 200);
        },
      );
    } finally {
      await stopServer(slow);
    }
  });

  test("a short general timeout gives 504 on a general route while a longer sensitive timeout answers 200", async () => {
    const slow = await startSlowStub(600);
    const { port } = slow.address() as AddressInfo;
    const origin = `http://127.0.0.1:${port}`;
    try {
      await withGateway(
        {
          AI_INTELLIGENCE_SERVICE_URL: origin,
          IMPACT_SERVICE_URL: origin,
          UPSTREAM_TIMEOUT_MS: "5000",
          UPSTREAM_TIMEOUT_GENERAL_MS: "200",
          UPSTREAM_TIMEOUT_SENSITIVE_MS: "3000",
        },
        async (url, auth) => {
          const general = await fetch(`${url}/api/v1/impact/abc`, {
            headers: auth,
          });
          assert.equal(general.status, 504);
          const sensitive = await fetch(`${url}/api/v1/ai/suggest`, {
            headers: auth,
          });
          assert.equal(sensitive.status, 200);
        },
      );
    } finally {
      await stopServer(slow);
    }
  });
});
