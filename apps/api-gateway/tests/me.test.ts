/**
 * PL-002 task 9.1 happy-path tests for request-context and the `/me` routes (R3, R11, R12, R41).
 * The dedicated property and unit tests are tasks 9.2 and 9.3.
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
import {
  buildRequestContext,
  requestContext,
  requestContextOf,
} from "../src/middleware/request-context.ts";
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

describe("request context and /me routes", () => {
  let provider: TestAuthProvider;
  let server: Server;
  let base = "";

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
      .setPlatformAdmin("u-admin")
      .setNoMemberships("u-none");
    const resolver = new OrganizationContextResolver({
      client,
      cacheTtlSeconds: 0,
    });
    const app = express();
    app.use(correlationIdMiddleware());
    app.use(express.json());
    app.use(authn(provider));
    app.use(requestContext({ resolver }));
    app.get("/ctx", (_req, res) => {
      res.json(requestContextOf(res));
    });
    app.use("/api/v1/me", meRoutes());
    app.use(errorHandler(createLogger({ service: "test", level: "silent" })));
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(() => {
    server.close();
  });

  const call = async (
    method: string,
    path: string,
    sub: string,
    options: { headers?: Record<string, string>; body?: unknown } = {},
  ) => {
    const token = await provider.issueToken({ sub });
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(options.body === undefined
          ? {}
          : { "content-type": "application/json" }),
        ...options.headers,
      },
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

  it("builds an anonymous context without identity", () => {
    const ctx = buildRequestContext({
      identity: undefined,
      organization: undefined,
      requestId: "r-1",
    });
    assert.equal(ctx.authStatus, "anonymous");
    assert.equal(ctx.userId, undefined);
    assert.equal(ctx.requestId, "r-1");
  });

  it("derives the single membership as active, with its roles and no permissions", async () => {
    const r = await call("GET", "/ctx", "u-single");
    assert.equal(r.status, 200);
    assert.equal(r.body["authStatus"], "authenticated");
    assert.equal(r.body["userId"], "u-single");
    assert.equal(r.body["provider"], "supabase");
    assert.equal(r.body["activeOrganizationId"], "org-a");
    assert.deepEqual(r.body["roles"], ["NGO_ADMIN"]);
    assert.deepEqual(r.body["permissions"], []);
    assert.equal(typeof r.body["requestId"], "string");
  });

  it("uses X-Active-Organization-Id for a multi-membership user", async () => {
    const r = await call("GET", "/ctx", "u-multi", {
      headers: { "X-Active-Organization-Id": "org-b" },
    });
    assert.equal(r.body["activeOrganizationId"], "org-b");
    assert.deepEqual(r.body["roles"], ["DONOR_STAFF"]);
  });

  it("rejects a header that is not one of the memberships with 403", async () => {
    const r = await call("GET", "/ctx", "u-multi", {
      headers: { "X-Active-Organization-Id": "org-z" },
    });
    assert.equal(r.status, 403);
  });

  it("GET /me returns the documented shape with no-store", async () => {
    const r = await call("GET", "/api/v1/me", "u-multi");
    assert.equal(r.status, 200);
    assert.equal(r.cacheControl, "no-store");
    assert.deepEqual(r.body, {
      userId: "u-multi",
      provider: "supabase",
      memberships: [ngoA, donorB],
      platformRoles: [],
      activeOrganizationId: null,
    });
  });

  it("POST /me/active-organization returns the /me shape with that organization active", async () => {
    const r = await call("POST", "/api/v1/me/active-organization", "u-multi", {
      body: { organizationId: "org-b" },
    });
    assert.equal(r.status, 200);
    assert.equal(r.cacheControl, "no-store");
    assert.equal(r.body["activeOrganizationId"], "org-b");
    assert.equal(r.body["userId"], "u-multi");
  });

  it("POST with a foreign organization is 403 FORBIDDEN", async () => {
    const r = await call("POST", "/api/v1/me/active-organization", "u-single", {
      body: { organizationId: "org-b" },
    });
    assert.equal(r.status, 403);
    assert.equal((r.body["error"] as { code: string }).code, "FORBIDDEN");
  });

  it("POST with a bad body is VALIDATION_FAILED with issues and no echoed value", async () => {
    const r = await call("POST", "/api/v1/me/active-organization", "u-single", {
      body: { organizationId: 12345, extra: "secret-value" },
    });
    assert.equal(r.status, 400);
    const error = r.body["error"] as {
      code: string;
      details: { issues: { path: string; message: string }[] };
    };
    assert.equal(error.code, "VALIDATION_FAILED");
    assert.ok(error.details.issues.length > 0);
    assert.ok(
      error.details.issues.every(
        (i) => typeof i.path === "string" && typeof i.message === "string",
      ),
    );
    const serialized = JSON.stringify(r.body);
    assert.ok(!serialized.includes("12345"));
    assert.ok(!serialized.includes("secret-value"));
  });

  it("GET /me for a user with zero memberships returns an empty list and null", async () => {
    const r = await call("GET", "/api/v1/me", "u-none");
    assert.deepEqual(r.body["memberships"], []);
    assert.equal(r.body["activeOrganizationId"], null);
  });

  it("a platform-only caller has no memberships, no active organization and the platform role (R47, R68)", async () => {
    const me = await call("GET", "/api/v1/me", "u-admin");
    assert.equal(me.status, 200);
    assert.deepEqual(me.body, {
      userId: "u-admin",
      provider: "supabase",
      memberships: [],
      platformRoles: ["PLATFORM_ADMIN"],
      activeOrganizationId: null,
    });
    const ctx = await call("GET", "/ctx", "u-admin");
    assert.equal(ctx.body["activeOrganizationId"], undefined);
    assert.deepEqual(ctx.body["roles"], ["PLATFORM_ADMIN"]);
    assert.deepEqual(ctx.body["platformRoles"], ["PLATFORM_ADMIN"]);
  });
});
