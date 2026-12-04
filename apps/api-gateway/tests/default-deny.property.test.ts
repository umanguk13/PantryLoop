/**
 * Property test for default-deny on unconfigured routes (PL-002 task 10.2).
 *
 * Feature: pl-002-api-gateway-auth-authorization
 * Property 8: Default-deny holds for unconfigured routes
 *
 * For any request path with no matching entry in ROUTE_POLICIES, the gateway never
 * answers 2xx and never proxies. The answer is 404 or 403, even with a valid token and
 * an allowed membership.
 *
 * **Validates: Requirements 14**
 */
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it } from "node:test";
import { TestAuthProvider, loadConfig } from "@pantryloop/backend-common";
import fc from "fast-check";
import { createApp } from "../src/app.ts";
import {
  ROUTE_POLICIES,
  resolveRoutePolicy,
} from "../src/authorization/route-policy.ts";
import { StubOrganizationServiceClient } from "../src/clients/organization-service-client.ts";
import { serviceConfigSchema } from "../src/config/config.ts";
import { createObservability } from "../src/observability/observability.ts";

const NUM_RUNS = 120;
const USER = "00000000-0000-4000-8000-0000000000cc";

/** Paths answered by the gateway itself outside the policy table (health, metrics). */
const OPERATIONAL = new Set(["/health", "/ready", "/metrics"]);
const isOperational = (path: string): boolean =>
  OPERATIONAL.has(path.replace(/\/+$/, "").toLowerCase());

const segment = fc.stringMatching(/^[a-zA-Z0-9_-]{1,12}$/);

const policyKeys = [...ROUTE_POLICIES.keys()].filter((k) => !k.includes("{"));
const prefixNames = policyKeys.map((k) => k.slice("/api/v1/".length));

/** Lookalikes of real prefixes: suffixed, truncated, case-changed, dotted, double-slashed. */
const lookalike = fc
  .tuple(
    fc.constantFrom(...prefixNames),
    fc.constantFrom("suffix", "truncate", "upper", "dot", "prefixed"),
    segment,
  )
  .map(([name, kind, extra]) => {
    switch (kind) {
      case "suffix":
        return `/api/v1/${name}${extra}`;
      case "truncate":
        return `/api/v1/${name.slice(0, Math.max(1, name.length - 1))}`;
      case "upper":
        return `/api/v1/${name.toUpperCase()}/${extra}`;
      case "dot":
        return `/api/v1/${name}.${extra}`;
      default:
        return `/api/v1/${extra}${name}`;
    }
  });

const underApiV1 = fc
  .array(segment, { minLength: 1, maxLength: 4 })
  .map((s) => `/api/v1/${s.join("/")}`);
const outsideApiV1 = fc
  .array(segment, { minLength: 1, maxLength: 4 })
  .map((s) => `/${s.join("/")}`);
const wrongVersion = fc
  .tuple(
    fc.constantFrom("/api/v2", "/api", "/api/v10", "/v1", "/internal/v1"),
    fc.constantFrom(...prefixNames),
  )
  .map(([base, name]) => `${base}/${name}`);
const templateLookalike = fc
  .tuple(segment, fc.constantFrom("pickup-details", "route-details", "x"))
  .map(([id, tail]) => `/api/v1/unknown/${id}/${tail}`);

const unconfiguredPath = fc
  .oneof(
    lookalike,
    underApiV1,
    outsideApiV1,
    wrongVersion,
    templateLookalike,
    fc.constant("/"),
    fc.constant("/api/v1"),
  )
  .filter(
    (path) => resolveRoutePolicy(path) === undefined && !isOperational(path),
  );

async function withGateway<T>(
  run: (url: string, token: string) => Promise<T>,
): Promise<T> {
  const config = loadConfig(serviceConfigSchema, {
    SERVICE_NAME: "api-gateway",
    PORT: "3000",
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
  });
  const { logger, metrics } = createObservability(config);
  const authProvider = await TestAuthProvider.create();
  const token = await authProvider.issueToken({ sub: USER });
  const client = new StubOrganizationServiceClient();
  client.setSnapshot(USER, {
    accountStatus: "ACTIVE",
    platformRoles: [],
    memberships: [
      {
        organizationId: "org-1",
        organizationType: "DONOR",
        role: "PLATFORM_ADMIN",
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
    organizationServiceClient: client,
  });
  const server = await new Promise<Server>((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  try {
    const { port } = server.address() as AddressInfo;
    return await run(`http://127.0.0.1:${port}`, token);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe("Property 8: default-deny for unconfigured routes", () => {
  it("never answers 2xx and never proxies, with a valid token", async () => {
    await withGateway(async (url, token) => {
      await fc.assert(
        fc.asyncProperty(
          unconfiguredPath,
          fc.constantFrom("GET", "POST", "PUT", "PATCH", "DELETE"),
          fc.boolean(),
          async (path, method, withToken) => {
            const res = await fetch(`${url}${path}`, {
              method,
              redirect: "manual",
              headers: withToken ? { authorization: `Bearer ${token}` } : {},
              ...(method === "GET" ? {} : { body: "{}" }),
            });
            await res.arrayBuffer();
            assert.ok(
              res.status === 404 || res.status === 403,
              `${method} ${path} (token=${String(withToken)}) gave ${String(res.status)}`,
            );
          },
        ),
        { numRuns: NUM_RUNS },
      );
    });
  });
});
