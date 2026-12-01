/**
 * Task 6.1 focused tests: ordered checks of the user-facing middleware chain (SEC-001, SEC-002,
 * SEC-004, FR-067, FR-068, FR-111) in a throwaway Express app with a real `TestAuthProvider`.
 */
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, it } from "node:test";
import {
  TestAuthProvider,
  correlationIdMiddleware,
  createLogger,
  errorHandler,
} from "@pantryloop/backend-common";
import express from "express";
import type { Request, Response } from "express";
import type { OrganizationRole } from "../../src/modules/organization/domain/role-compatibility.ts";
import type { OrganizationStatus } from "../../src/modules/organization/domain/organization-status.ts";
import type {
  DenialAuditRecorder,
  DenialRecord,
} from "../../src/modules/organization/presentation/middleware/denial-audit.ts";
import {
  requireAdminRole,
  requireWritableOrganization,
} from "../../src/modules/organization/presentation/middleware/require-admin-role.middleware.ts";
import { requirePlatformAdmin } from "../../src/modules/organization/presentation/middleware/require-platform-admin.middleware.ts";
import {
  authenticateCaller,
  selfServiceRoute,
} from "../../src/modules/organization/presentation/middleware/self-service-route.ts";
import {
  resolveTenantScope,
  tenantContextOf,
} from "../../src/modules/organization/presentation/middleware/tenant-scope.middleware.ts";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const ADMIN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const STAFF = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const DISABLED = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const PLATFORM = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

interface Envelope {
  error: { code: string };
}

describe("PL-003 middleware chain", () => {
  let provider: TestAuthProvider;
  let server: Server;
  let base = "";
  let denials: DenialRecord[] = [];
  const memberships = new Map<
    string,
    { role: OrganizationRole; status: OrganizationStatus }
  >();
  let lookups = 0;

  const audit: DenialAuditRecorder = {
    recordDenied: (record) => {
      denials.push(record);
      return Promise.resolve();
    },
  };

  before(async () => {
    provider = await TestAuthProvider.create();
    const deps = {
      authProvider: provider,
      accounts: {
        findForInternal: (userId: string) =>
          Promise.resolve(userId === DISABLED ? { status: "DISABLED" } : null),
      },
    };
    const tenant = resolveTenantScope({
      paramName: "id",
      audit,
      memberships: {
        findActiveMembership: (organizationId, userId) => {
          lookups += 1;
          const row = memberships.get(`${organizationId}:${userId}`);
          return Promise.resolve(
            row === undefined
              ? null
              : { role: row.role, organizationStatus: row.status },
          );
        },
      },
    });
    const app = express();
    app.use(correlationIdMiddleware());
    app.get("/self", selfServiceRoute(deps), (_req: Request, res: Response) => {
      res.json({ ok: true });
    });
    app.get(
      "/orgs/:id",
      authenticateCaller(deps),
      tenant,
      (_req: Request, res: Response) => {
        res.json({ role: tenantContextOf(res)?.scope.callerRole });
      },
    );
    app.post(
      "/orgs/:id/members",
      authenticateCaller(deps),
      tenant,
      requireAdminRole(audit),
      requireWritableOrganization(),
      (_req: Request, res: Response) => {
        res.json({ ok: true });
      },
    );
    app.get(
      "/platform",
      authenticateCaller(deps),
      requirePlatformAdmin(
        {
          isPlatformAdminForInternal: (userId) =>
            Promise.resolve(userId === PLATFORM),
        },
        audit,
      ),
      (_req: Request, res: Response) => {
        res.json({ ok: true });
      },
    );
    app.use(errorHandler(createLogger({ service: "test", level: "silent" })));
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(() => {
    server.close();
  });

  beforeEach(() => {
    denials = [];
    lookups = 0;
    memberships.clear();
    memberships.set(`${ORG_A}:${ADMIN}`, {
      role: "DONOR_ADMIN",
      status: "VERIFIED",
    });
    memberships.set(`${ORG_A}:${STAFF}`, {
      role: "DONOR_STAFF",
      status: "VERIFIED",
    });
  });

  async function call(
    method: string,
    path: string,
    sub?: string,
    extra: { token?: string } = {},
  ): Promise<{ status: number; code: string | undefined; body: unknown }> {
    const token =
      extra.token ??
      (sub === undefined ? undefined : await provider.issueToken({ sub }));
    const response = await fetch(`${base}${path}`, {
      method,
      headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
    });
    const body: unknown = await response.json();
    return {
      status: response.status,
      body,
      code: (body as Partial<Envelope>).error?.code,
    };
  }

  it("rejects a missing token and an expired token before any lookup", async () => {
    assert.equal((await call("GET", `/orgs/${ORG_A}`)).code, "UNAUTHENTICATED");
    const expired = await provider.issueToken({
      sub: ADMIN,
      expiresAt: Math.floor(Date.now() / 1000) - 60,
    });
    const result = await call("GET", `/orgs/${ORG_A}`, undefined, {
      token: expired,
    });
    assert.equal(result.code, "TOKEN_EXPIRED");
    assert.equal(lookups, 0);
  });

  it("rejects a wrong-role (non-authenticated) token", async () => {
    const token = await provider.issueToken({ sub: ADMIN, role: "anon" });
    const result = await call("GET", "/self", undefined, { token });
    assert.equal(result.status, 401);
  });

  it("returns FORBIDDEN for a DISABLED account on a self-service route", async () => {
    const result = await call("GET", "/self", DISABLED);
    assert.equal(result.status, 403);
    assert.equal(result.code, "FORBIDDEN");
  });

  it("lets an enabled user through a self-service route", async () => {
    assert.equal((await call("GET", "/self", STAFF)).status, 200);
  });

  it("resolves the tenant scope from the caller's own ACTIVE membership", async () => {
    const result = await call("GET", `/orgs/${ORG_A}`, STAFF);
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, { role: "DONOR_STAFF" });
    assert.deepEqual(denials, []);
  });

  it("returns 404 and a DENIED audit for another tenant's id", async () => {
    const result = await call("GET", `/orgs/${ORG_B}`, ADMIN);
    assert.equal(result.status, 404);
    assert.equal(result.code, "NOT_FOUND");
    assert.equal(denials.length, 1);
    assert.equal(denials[0]?.reason, "NOT_A_MEMBER");
    assert.equal(denials[0]?.actorUserId, ADMIN);
    assert.equal(denials[0]?.organizationId, ORG_B);
  });

  it("answers a malformed organization id like a missing one, without a lookup", async () => {
    const result = await call("GET", "/orgs/not-a-uuid", ADMIN);
    assert.equal(result.status, 404);
    assert.equal(lookups, 0);
    assert.equal(denials.length, 1);
    assert.equal(denials[0]?.organizationId, undefined);
  });

  it("returns 403 and a DENIED audit for staff on an Admin_Role route", async () => {
    const result = await call("POST", `/orgs/${ORG_A}/members`, STAFF);
    assert.equal(result.status, 403);
    assert.equal(result.code, "FORBIDDEN");
    assert.equal(denials[0]?.reason, "ROLE_NOT_PERMITTED");
  });

  it("lets an admin write, and blocks writes while SUSPENDED", async () => {
    assert.equal(
      (await call("POST", `/orgs/${ORG_A}/members`, ADMIN)).status,
      200,
    );
    memberships.set(`${ORG_A}:${ADMIN}`, {
      role: "DONOR_ADMIN",
      status: "SUSPENDED",
    });
    const result = await call("POST", `/orgs/${ORG_A}/members`, ADMIN);
    assert.equal(result.status, 403);
    assert.equal(result.code, "ORGANIZATION_SUSPENDED");
    // Reads stay open for a suspended organization.
    assert.equal((await call("GET", `/orgs/${ORG_A}`, ADMIN)).status, 200);
  });

  it("allows only Platform_Admin on a platform route and audits the refusal", async () => {
    assert.equal((await call("GET", "/platform", PLATFORM)).status, 200);
    const result = await call("GET", "/platform", ADMIN);
    assert.equal(result.status, 403);
    assert.equal(denials[0]?.reason, "NOT_PLATFORM_ADMIN");
  });
});
