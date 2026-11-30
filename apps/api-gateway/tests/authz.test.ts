import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, test } from "node:test";
import { TestAuthProvider, loadConfig } from "@pantryloop/backend-common";
import { createApp } from "../src/app.ts";
import type { OrganizationContext } from "../src/authorization/organization-context.ts";
import {
  ROUTE_POLICIES,
  resolveRoutePolicy,
} from "../src/authorization/route-policy.ts";
import type { RoutePolicy } from "../src/authorization/route-policy.ts";
import { StubOrganizationServiceClient } from "../src/clients/organization-service-client.ts";
import type {
  Membership,
  PlatformRole,
} from "../src/clients/organization-service-client.ts";
import { serviceConfigSchema } from "../src/config/config.ts";
import { evaluateAuthorization } from "../src/middleware/authz.ts";
import { createObservability } from "../src/observability/observability.ts";
import { entryOf } from "./policy-entry.ts";

const membership = (
  role: PlatformRole,
  organizationStatus: Membership["organizationStatus"] = "VERIFIED",
): Membership => ({
  organizationId: "org-1",
  organizationType: "DONOR",
  role,
  organizationStatus,
});

const context = (
  role: PlatformRole | undefined,
  overrides: Partial<OrganizationContext> = {},
  status: Membership["organizationStatus"] = "VERIFIED",
): OrganizationContext => ({
  accountStatus: "ACTIVE",
  platformRoles: [],
  memberships: role === undefined ? [] : [membership(role, status)],
  activeOrganizationId: role === undefined ? undefined : "org-1",
  roles: role === undefined ? [] : [role],
  ...overrides,
});

const policy: RoutePolicy = {
  service: "donation-service",
  requiresAuth: true,
  allowedRoles: ["DONOR_ADMIN"],
  requiresActiveOrganization: true,
};

const code = (e: Error | undefined): string | undefined =>
  (e as { code?: string } | undefined)?.code;

describe("evaluateAuthorization", () => {
  const donorRoute = entryOf(policy);

  test("disabled account is refused before any other check", () => {
    const result = evaluateAuthorization({
      entry: entryOf({ requiresAuth: true }),
      method: "GET",
      hasIdentity: true,
      organization: context("DONOR_ADMIN", { accountStatus: "DISABLED" }),
    });
    assert.equal(code(result), "FORBIDDEN");
  });

  test("PUBLIC skips the account check and authentication (A1.D4 steps 0 and 1)", () => {
    // Changed by Amendment A1: task 10.1 refused a disabled account even on a public policy.
    assert.equal(
      evaluateAuthorization({
        entry: entryOf({ requiresAuth: false }),
        method: "POST",
        hasIdentity: true,
        organization: context("DONOR_ADMIN", { accountStatus: "DISABLED" }),
      }),
      undefined,
    );
    assert.equal(
      evaluateAuthorization({
        entry: entryOf({ requiresAuth: false }),
        method: "POST",
        hasIdentity: false,
        organization: undefined,
      }),
      undefined,
    );
  });

  test("missing identity on a protected route is UNAUTHENTICATED", () => {
    assert.equal(
      code(
        evaluateAuthorization({
          entry: donorRoute,
          method: "GET",
          hasIdentity: false,
          organization: undefined,
        }),
      ),
      "UNAUTHENTICATED",
    );
  });

  test("a role outside the listed roles is FORBIDDEN, a listed role is allowed", () => {
    assert.equal(
      code(
        evaluateAuthorization({
          entry: donorRoute,
          method: "GET",
          hasIdentity: true,
          organization: context("NGO_STAFF"),
        }),
      ),
      "FORBIDDEN",
    );
    assert.equal(
      evaluateAuthorization({
        entry: donorRoute,
        method: "GET",
        hasIdentity: true,
        organization: context("DONOR_ADMIN"),
      }),
      undefined,
    );
  });

  test("a suspended active organization gives ORGANIZATION_SUSPENDED (403) under BLOCK_ALL", () => {
    for (const method of ["GET", "HEAD", "OPTIONS", "POST"]) {
      const result = evaluateAuthorization({
        entry: donorRoute,
        method,
        hasIdentity: true,
        organization: context("DONOR_ADMIN", {}, "SUSPENDED"),
      });
      assert.equal(code(result), "ORGANIZATION_SUSPENDED", method);
      assert.equal((result as { status?: number }).status, 403);
    }
  });

  test("BLOCK_UNSAFE_METHODS lets GET, HEAD and OPTIONS through for a suspended organization (R48, A36)", () => {
    const entry = entryOf(policy, "BLOCK_UNSAFE_METHODS");
    const suspended = context("DONOR_ADMIN", {}, "SUSPENDED");
    for (const method of ["GET", "HEAD", "OPTIONS"]) {
      assert.equal(
        evaluateAuthorization({
          entry,
          method,
          hasIdentity: true,
          organization: suspended,
        }),
        undefined,
        method,
      );
    }
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      assert.equal(
        code(
          evaluateAuthorization({
            entry,
            method,
            hasIdentity: true,
            organization: suspended,
          }),
        ),
        "ORGANIZATION_SUSPENDED",
        method,
      );
    }
  });

  test("PLATFORM_ADMIN needs platformRoles, a membership role does not count (R47, A35)", () => {
    const entry = {
      access: { kind: "PLATFORM_ADMIN" },
      suspendedMode: "BLOCK_ALL",
    } as const;
    const evaluate = (organization: OrganizationContext) =>
      evaluateAuthorization({
        entry,
        method: "GET",
        hasIdentity: true,
        organization,
      });
    assert.equal(code(evaluate(context("PLATFORM_ADMIN"))), "FORBIDDEN");
    assert.equal(code(evaluate(context("NGO_ADMIN"))), "FORBIDDEN");
    assert.equal(
      evaluate(
        context(undefined, {
          platformRoles: ["PLATFORM_ADMIN"],
          roles: ["PLATFORM_ADMIN"],
        }),
      ),
      undefined,
    );
  });

  test("ROLES accepts a role held through platformRoles with no active organization (R68)", () => {
    const entry = entryOf({
      requiresAuth: true,
      allowedRoles: ["PLATFORM_ADMIN"],
    });
    assert.equal(
      evaluateAuthorization({
        entry,
        method: "GET",
        hasIdentity: true,
        organization: context(undefined, { platformRoles: ["PLATFORM_ADMIN"] }),
      }),
      undefined,
    );
  });

  test("the Gateway never requires an active organization (activeOrganization is OPTIONAL)", () => {
    // Changed by Amendment A1: task 10.1 had `requiresActiveOrganization`, answered FORBIDDEN.
    assert.equal(
      evaluateAuthorization({
        entry: entryOf({ requiresAuth: true }),
        method: "POST",
        hasIdentity: true,
        organization: context(undefined),
      }),
      undefined,
    );
  });
});

describe("ROUTE_POLICIES", () => {
  const prefixes = [
    "organizations",
    "donations",
    "marketplace",
    "match-policies",
    "reservations",
    "fulfillments",
    "delivery-tasks",
    "notifications",
    "activity",
    "preferences",
    "impact",
    "dashboards",
    "audit",
    "ai",
  ];

  // Changed by Amendment A1: `/memberships`, `/verifications`, `/service-areas`, `/capabilities`
  // and a `/matches` prefix are not registry routes (A1.4 serves PL-003 under `/organizations`
  // and lists two `/matches` routes), so the view no longer carries them.
  const anyAuthenticated = new Set([
    "organizations",
    "notifications",
    "activity",
    "preferences",
  ]);

  test("every prefix of the registry has a protected policy", () => {
    for (const name of prefixes) {
      const resolved = resolveRoutePolicy(`/api/v1/${name}/x`);
      assert.ok(resolved, name);
      assert.equal(resolved.policy.requiresAuth, true, name);
      if (!anyAuthenticated.has(name)) {
        assert.ok(resolved.policy.allowedRoles?.length, name);
      }
    }
    assert.ok(ROUTE_POLICIES.size >= prefixes.length);
  });

  test("registry-removed legacy prefixes are default-denied", () => {
    for (const name of [
      "memberships",
      "verifications",
      "service-areas",
      "capabilities",
    ]) {
      assert.equal(resolveRoutePolicy(`/api/v1/${name}/x`), undefined, name);
    }
  });

  test("ADR-0002 exception routes go to fulfillment-service", () => {
    assert.equal(
      resolveRoutePolicy("/api/v1/reservations/abc/pickup-details")?.policy
        .service,
      "fulfillment-service",
    );
    assert.equal(
      resolveRoutePolicy("/api/v1/delivery-tasks/abc/route-details")?.policy
        .service,
      "fulfillment-service",
    );
    assert.equal(
      resolveRoutePolicy("/api/v1/reservations/abc/pickup-details/")?.policy
        .service,
      "fulfillment-service",
    );
    assert.equal(
      resolveRoutePolicy("/api/v1/reservations/abc/approve")?.policy.service,
      "reservation-service",
    );
  });

  test("unlisted paths resolve to nothing", () => {
    for (const path of [
      "/api/v1/unknown",
      "/api/v1",
      "/api/v1/organizationsX",
      "/internal/v1/ping",
    ]) {
      assert.equal(resolveRoutePolicy(path), undefined, path);
    }
  });
});

describe("gateway wiring", () => {
  async function withGateway<T>(
    setup: (client: StubOrganizationServiceClient) => void,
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
    const userId = "00000000-0000-4000-8000-0000000000bb";
    const token = await authProvider.issueToken({ sub: userId });
    const client = new StubOrganizationServiceClient();
    setup(client);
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
  const USER = "00000000-0000-4000-8000-0000000000bb";
  const codeOf = async (res: Response): Promise<string> =>
    ((await res.json()) as { error: { code: string } }).error.code;

  test("unlisted prefix is 404, protected prefix without token is 401", async () => {
    await withGateway(
      () => undefined,
      async (url, token) => {
        const unlisted = await fetch(`${url}/api/v1/nope`, {
          headers: { authorization: `Bearer ${token}` },
        });
        assert.equal(unlisted.status, 404);
        const anon = await fetch(`${url}/api/v1/donations`);
        assert.equal(anon.status, 401);
        assert.equal(await codeOf(anon), "UNAUTHENTICATED");
      },
    );
  });

  test("a caller with no memberships is FORBIDDEN on a role route but can read /me", async () => {
    await withGateway(
      () => undefined,
      async (url, token) => {
        const headers = { authorization: `Bearer ${token}` };
        const res = await fetch(`${url}/api/v1/donations`, { headers });
        assert.equal(res.status, 403);
        assert.equal(await codeOf(res), "FORBIDDEN");
        const me = await fetch(`${url}/api/v1/me`, { headers });
        assert.equal(me.status, 200);
      },
    );
  });

  test("disabled account and suspended organization are refused", async () => {
    await withGateway(
      (client) => client.setDisabled(USER),
      async (url, token) => {
        const res = await fetch(`${url}/api/v1/donations`, {
          headers: { authorization: `Bearer ${token}` },
        });
        assert.equal(res.status, 403);
        assert.equal(await codeOf(res), "FORBIDDEN");
      },
    );
    await withGateway(
      (client) =>
        client.setSnapshot(USER, {
          accountStatus: "ACTIVE",
          platformRoles: [],
          memberships: [membership("DONOR_ADMIN", "SUSPENDED")],
        }),
      async (url, token) => {
        const res = await fetch(`${url}/api/v1/donations`, {
          headers: { authorization: `Bearer ${token}` },
        });
        assert.equal(res.status, 403);
        assert.equal(await codeOf(res), "ORGANIZATION_SUSPENDED");
      },
    );
  });

  test("an allowed caller reaches the proxy (503 because no downstream URL is set)", async () => {
    await withGateway(
      (client) =>
        client.setSnapshot(USER, {
          accountStatus: "ACTIVE",
          platformRoles: [],
          memberships: [membership("DONOR_ADMIN")],
        }),
      async (url, token) => {
        const res = await fetch(`${url}/api/v1/donations`, {
          headers: { authorization: `Bearer ${token}` },
        });
        assert.equal(res.status, 503);
        assert.equal(await codeOf(res), "UPSTREAM_UNAVAILABLE");
      },
    );
  });
});
