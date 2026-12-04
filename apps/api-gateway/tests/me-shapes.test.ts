/**
 * PL-002 task 9.3: response shapes of `/api/v1/me` and `/api/v1/me/active-organization`
 * as documented in docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md section 8
 * (R11, R12). Happy paths live in me.test.ts; this file covers shape edges.
 */
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import {
  TestAuthProvider,
  correlationIdMiddleware,
  createLogger,
  errorHandler,
} from "@pantryloop/backend-common";
import express from "express";
import { OrganizationContextResolver } from "../src/authorization/organization-context.ts";
import { StubOrganizationServiceClient } from "../src/clients/organization-service-client.ts";
import type { Membership } from "../src/clients/organization-service-client.ts";
import { authn } from "../src/middleware/authn.ts";
import { requestContext } from "../src/middleware/request-context.ts";
import { meRoutes } from "../src/routes/me.ts";

const ngoA: Membership = {
  organizationId: "org-a",
  organizationType: "NGO",
  role: "NGO_ADMIN",
  organizationStatus: "VERIFIED",
};
const donorB: Membership = {
  organizationId: "org-b",
  organizationType: "DONOR",
  role: "DONOR_STAFF",
  organizationStatus: "VERIFIED",
};

interface ErrorBody {
  error: {
    code: string;
    message: string;
    correlationId: string;
    details?: { issues: { path: string; message: string }[] };
  };
}

describe("/me response shapes", () => {
  let provider: TestAuthProvider;
  let server: Server;
  let bareServer: Server;
  let base = "";
  let bareBase = "";

  const listen = async (app: express.Express): Promise<[Server, string]> => {
    const s = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => s.once("listening", resolve));
    return [s, `http://127.0.0.1:${(s.address() as AddressInfo).port}`];
  };

  before(async () => {
    provider = await TestAuthProvider.create();
    const client = new StubOrganizationServiceClient()
      .setSnapshot("u-multi", {
        accountStatus: "ACTIVE",
        platformRoles: [],
        memberships: [ngoA, donorB],
      })
      .setSnapshot("u-single", {
        accountStatus: "ACTIVE",
        platformRoles: [],
        memberships: [ngoA],
      })
      .setNoMemberships("u-none");
    const resolver = new OrganizationContextResolver({
      client,
      cacheTtlSeconds: 0,
    });
    const logger = createLogger({ service: "test", level: "silent" });

    const app = express();
    app.use(correlationIdMiddleware());
    app.use(express.json());
    app.use(authn(provider));
    app.use(requestContext({ resolver }));
    app.use("/api/v1/me", meRoutes());
    app.use(errorHandler(logger));
    [server, base] = await listen(app);

    // Routes mounted without authn: the context is anonymous and the handlers must refuse.
    const bare = express();
    bare.use(correlationIdMiddleware());
    bare.use(express.json());
    bare.use(requestContext({ resolver }));
    bare.use("/api/v1/me", meRoutes());
    bare.use(errorHandler(logger));
    [bareServer, bareBase] = await listen(bare);
  });

  after(() => {
    server.close();
    bareServer.close();
  });

  const call = async (
    url: string,
    method: string,
    options: {
      sub?: string;
      body?: unknown;
      headers?: Record<string, string>;
    } = {},
  ) => {
    const headers: Record<string, string> = { ...options.headers };
    if (options.sub !== undefined) {
      headers["authorization"] =
        `Bearer ${await provider.issueToken({ sub: options.sub })}`;
    }
    if (options.body !== undefined) {
      headers["content-type"] = "application/json";
    }
    const response = await fetch(url, {
      method,
      headers,
      ...(options.body === undefined
        ? {}
        : { body: JSON.stringify(options.body) }),
    });
    return {
      status: response.status,
      cacheControl: response.headers.get("cache-control"),
      body: (await response.json()) as Record<string, unknown>,
    };
  };

  it("GET /me has exactly the documented keys and no permissions array", async () => {
    const r = await call(`${base}/api/v1/me`, "GET", { sub: "u-single" });
    assert.equal(r.status, 200);
    assert.deepEqual(Object.keys(r.body).sort(), [
      "activeOrganizationId",
      "memberships",
      "platformRoles",
      "provider",
      "userId",
    ]);
    assert.equal(r.body["permissions"], undefined);
    // single membership and no header: that membership is active
    assert.equal(r.body["activeOrganizationId"], "org-a");
    const membership = (r.body["memberships"] as Record<string, unknown>[])[0];
    assert.deepEqual(Object.keys(membership ?? {}).sort(), [
      "organizationId",
      "organizationStatus",
      "organizationType",
      "role",
    ]);
  });

  it("GET /me with several memberships and a valid header marks that one active", async () => {
    const r = await call(`${base}/api/v1/me`, "GET", {
      sub: "u-multi",
      headers: { "x-active-organization-id": "org-a" },
    });
    assert.equal(r.status, 200);
    assert.equal(r.body["activeOrganizationId"], "org-a");
  });

  it("zero memberships: 200, empty list, null active, no-store", async () => {
    const r = await call(`${base}/api/v1/me`, "GET", { sub: "u-none" });
    assert.equal(r.status, 200);
    assert.equal(r.cacheControl, "no-store");
    assert.equal(r.body["userId"], "u-none");
    assert.equal(r.body["provider"], "supabase");
    assert.deepEqual(r.body["memberships"], []);
    assert.equal(r.body["activeOrganizationId"], null);
  });

  it("POST active-organization has the same key set as GET /me", async () => {
    const r = await call(`${base}/api/v1/me/active-organization`, "POST", {
      sub: "u-multi",
      body: { organizationId: "org-a" },
    });
    assert.equal(r.status, 200);
    assert.deepEqual(Object.keys(r.body).sort(), [
      "activeOrganizationId",
      "memberships",
      "platformRoles",
      "provider",
      "userId",
    ]);
    assert.deepEqual(r.body["memberships"], [ngoA, donorB]);
  });

  it("POST for a zero-membership user is 403 FORBIDDEN, not a null shape", async () => {
    const r = await call(`${base}/api/v1/me/active-organization`, "POST", {
      sub: "u-none",
      body: { organizationId: "org-a" },
    });
    assert.equal(r.status, 403);
    assert.equal((r.body as unknown as ErrorBody).error.code, "FORBIDDEN");
    assert.equal(r.body["memberships"], undefined);
  });

  it("403 for a foreign organization does not echo the id or leak memberships", async () => {
    const r = await call(`${base}/api/v1/me/active-organization`, "POST", {
      sub: "u-single",
      body: { organizationId: "org-foreign-9f3" },
    });
    assert.equal(r.status, 403);
    const err = (r.body as unknown as ErrorBody).error;
    assert.equal(err.code, "FORBIDDEN");
    assert.equal(typeof err.correlationId, "string");
    const serialized = JSON.stringify(r.body);
    assert.ok(!serialized.includes("org-foreign-9f3"));
    assert.ok(!serialized.includes("org-a"));
  });

  it("validation errors: missing body, empty id and wrong type carry issues without values", async () => {
    const cases: { body: unknown; secret?: string }[] = [
      { body: {} },
      { body: { organizationId: "" } },
      {
        body: { organizationId: { nested: "leaky-value" } },
        secret: "leaky-value",
      },
      {
        body: { organizationId: "org-a", role: "PLATFORM_ADMIN" },
        secret: "PLATFORM_ADMIN",
      },
    ];
    for (const c of cases) {
      const r = await call(`${base}/api/v1/me/active-organization`, "POST", {
        sub: "u-single",
        body: c.body,
      });
      assert.equal(r.status, 400);
      const err = (r.body as unknown as ErrorBody).error;
      assert.equal(err.code, "VALIDATION_FAILED");
      assert.ok((err.details?.issues.length ?? 0) > 0);
      for (const issue of err.details?.issues ?? []) {
        assert.deepEqual(Object.keys(issue).sort(), ["message", "path"]);
      }
      if (c.secret !== undefined) {
        assert.ok(!JSON.stringify(r.body).includes(c.secret));
      }
    }
  });

  it("401 UNAUTHENTICATED without a token on both routes", async () => {
    const get = await call(`${base}/api/v1/me`, "GET");
    assert.equal(get.status, 401);
    assert.equal(
      (get.body as unknown as ErrorBody).error.code,
      "UNAUTHENTICATED",
    );
    const post = await call(`${base}/api/v1/me/active-organization`, "POST", {
      body: { organizationId: "org-a" },
    });
    assert.equal(post.status, 401);
    assert.equal(
      (post.body as unknown as ErrorBody).error.code,
      "UNAUTHENTICATED",
    );
  });

  it("401 when the handlers see an anonymous context, and no identity data leaks", async () => {
    const get = await call(`${bareBase}/api/v1/me`, "GET");
    assert.equal(get.status, 401);
    assert.equal(
      (get.body as unknown as ErrorBody).error.code,
      "UNAUTHENTICATED",
    );
    assert.equal(get.body["userId"], undefined);
    const post = await call(
      `${bareBase}/api/v1/me/active-organization`,
      "POST",
      {
        body: { organizationId: "org-a" },
      },
    );
    assert.equal(post.status, 401);
    assert.equal(post.body["memberships"], undefined);
  });
});
