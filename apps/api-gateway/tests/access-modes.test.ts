/**
 * PL-002 task 21.4 (Amendment A1): acceptance criteria A34, A35 and A36.
 *
 * A34 and A35 run through `createApp` with the real registry. An allowed request reaches the
 * proxy, and with no downstream URL configured the proxy answers 503 UPSTREAM_UNAVAILABLE, which
 * is how these tests tell "forwarded" from a refusal.
 *
 * A36: no registry entry declares `BLOCK_UNSAFE_METHODS` yet (every row uses `BLOCK_ALL`), so the
 * real `authz` middleware runs in a small Express app with an injected route resolver.
 *
 * **Validates: Requirements R46, R47, R48**
 */
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, test } from "node:test";
import {
  IDENTITY_LOCALS_KEY,
  TestAuthProvider,
  errorHandler,
  loadConfig,
} from "@pantryloop/backend-common";
import express from "express";
import { createApp } from "../src/app.ts";
import type { OrganizationContext } from "../src/authorization/organization-context.ts";
import type { RouteEntry } from "../src/authorization/route-registry.ts";
import { StubOrganizationServiceClient } from "../src/clients/organization-service-client.ts";
import type {
  Membership,
  PlatformRole,
} from "../src/clients/organization-service-client.ts";
import { serviceConfigSchema } from "../src/config/config.ts";
import { authz } from "../src/middleware/authz.ts";
import { ORGANIZATION_CONTEXT_LOCALS_KEY } from "../src/middleware/request-context.ts";
import { createObservability } from "../src/observability/observability.ts";

const USER = "00000000-0000-4000-8000-0000000000bb";

const membership = (
  role: PlatformRole,
  organizationStatus: Membership["organizationStatus"] = "VERIFIED",
): Membership => ({
  organizationId: "org-1",
  organizationType: "NGO",
  role,
  organizationStatus,
});

async function listen(app: express.Express): Promise<{
  readonly url: string;
  readonly close: () => Promise<void>;
}> {
  const server = await new Promise<Server>((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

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
  const token = await authProvider.issueToken({ sub: USER });
  const client = new StubOrganizationServiceClient();
  setup(client);
  const gateway = await listen(
    createApp({
      config,
      logger,
      metrics,
      checks: [],
      isShuttingDown: () => false,
      authProvider,
      organizationServiceClient: client,
    }),
  );
  try {
    return await run(gateway.url, token);
  } finally {
    await gateway.close();
  }
}

const codeOf = async (res: Response): Promise<string> =>
  ((await res.json()) as { error: { code: string } }).error.code;

describe("A34: registration by a caller with no membership", () => {
  test("a valid account with no membership reaches POST /api/v1/organizations", async () => {
    await withGateway(
      (client) =>
        client.setSnapshot(USER, {
          accountStatus: "ACTIVE",
          platformRoles: [],
          memberships: [],
        }),
      async (url, token) => {
        const res = await fetch(`${url}/api/v1/organizations`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
          },
          body: "{}",
        });
        assert.equal(res.status, 503);
        assert.equal(await codeOf(res), "UPSTREAM_UNAVAILABLE");
      },
    );
  });

  test("the same caller without a token is still UNAUTHENTICATED", async () => {
    await withGateway(
      () => undefined,
      async (url) => {
        const res = await fetch(`${url}/api/v1/organizations`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        });
        assert.equal(res.status, 401);
        assert.equal(await codeOf(res), "UNAUTHENTICATED");
      },
    );
  });
});

describe("A35: PLATFORM_ADMIN-only audit route", () => {
  const get = (url: string, token: string): Promise<Response> =>
    fetch(`${url}/api/v1/audit/events`, {
      headers: { authorization: `Bearer ${token}` },
    });

  test("a caller with platformRoles PLATFORM_ADMIN and no membership is forwarded", async () => {
    await withGateway(
      (client) =>
        client.setSnapshot(USER, {
          accountStatus: "ACTIVE",
          platformRoles: ["PLATFORM_ADMIN"],
          memberships: [],
        }),
      async (url, token) => {
        const res = await get(url, token);
        assert.equal(res.status, 503);
        assert.equal(await codeOf(res), "UPSTREAM_UNAVAILABLE");
      },
    );
  });

  test("a caller holding NGO_ADMIN gets 403 FORBIDDEN", async () => {
    await withGateway(
      (client) =>
        client.setSnapshot(USER, {
          accountStatus: "ACTIVE",
          platformRoles: [],
          memberships: [membership("NGO_ADMIN")],
        }),
      async (url, token) => {
        const res = await get(url, token);
        assert.equal(res.status, 403);
        assert.equal(await codeOf(res), "FORBIDDEN");
      },
    );
  });
});

describe("A36: BLOCK_UNSAFE_METHODS with a suspended active organization", () => {
  const entry: RouteEntry = {
    id: "TEST-A36",
    methods: "ALL",
    pattern: "/api/v1/test/**",
    owner: "donation-service",
    access: { kind: "ANY_AUTHENTICATED" },
    activeOrganization: "OPTIONAL",
    suspendedMode: "BLOCK_UNSAFE_METHODS",
    rateClass: "general",
    bodyClass: "default",
    timeoutClass: "default",
  };
  const suspended: OrganizationContext = {
    accountStatus: "ACTIVE",
    platformRoles: [],
    memberships: [membership("NGO_ADMIN", "SUSPENDED")],
    activeOrganizationId: "org-1",
    roles: ["NGO_ADMIN"],
  };

  async function withAuthz<T>(
    run: (url: string) => Promise<T>,
    resolved: RouteEntry = entry,
  ): Promise<T> {
    const config = loadConfig(serviceConfigSchema, {
      SERVICE_NAME: "api-gateway",
      PORT: "3000",
      NODE_ENV: "test",
      LOG_LEVEL: "silent",
    });
    const { logger } = createObservability(config);
    const app = express();
    app.use((_req, res, next) => {
      res.locals[IDENTITY_LOCALS_KEY] = { userId: USER, provider: "supabase" };
      res.locals[ORGANIZATION_CONTEXT_LOCALS_KEY] = suspended;
      next();
    });
    app.use(authz({ resolve: () => resolved }));
    app.use((_req, res) => {
      res.status(200).json({ forwarded: true });
    });
    app.use(errorHandler(logger));
    const server = await listen(app);
    try {
      return await run(server.url);
    } finally {
      await server.close();
    }
  }

  test("GET is forwarded and POST is 403 ORGANIZATION_SUSPENDED", async () => {
    await withAuthz(async (url) => {
      const get = await fetch(`${url}/api/v1/test/x`);
      assert.equal(get.status, 200);
      const post = await fetch(`${url}/api/v1/test/x`, { method: "POST" });
      assert.equal(post.status, 403);
      assert.equal(await codeOf(post), "ORGANIZATION_SUSPENDED");
    });
  });

  test("the same suspended caller gets 403 on GET when the entry is BLOCK_ALL", async () => {
    await withAuthz(
      async (url) => {
        const get = await fetch(`${url}/api/v1/test/x`);
        assert.equal(get.status, 403);
        assert.equal(await codeOf(get), "ORGANIZATION_SUSPENDED");
      },
      { ...entry, suspendedMode: "BLOCK_ALL" },
    );
  });
});
