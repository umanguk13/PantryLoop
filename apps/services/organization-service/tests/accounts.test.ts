/**
 * Task 11.2 unit tests (no database): account disable/enable route gating and validation
 * (FR-100, FR-101, FR-102, AC-035) and the use case logic against an in-memory repository.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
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
import {
  accountContextOf,
  createManageAccounts,
  validateAccountReason,
  type ChangeAccountStatusInput,
  type ManageAccounts,
} from "../src/modules/organization/application/manage-accounts.ts";
import type { OrganizationRepositories } from "../src/modules/organization/infrastructure/prisma/repositories.ts";
import type {
  AuditRecordInput,
  OrganizationUnitOfWork,
} from "../src/modules/organization/infrastructure/prisma/unit-of-work.ts";
import type {
  DenialAuditRecorder,
  DenialRecord,
} from "../src/modules/organization/presentation/middleware/denial-audit.ts";
import { createAccountsRouter } from "../src/modules/organization/presentation/routes/accounts.router.ts";
import { createAuditHistory } from "../src/modules/organization/application/audit-history.ts";
import { createManageInvitations } from "../src/modules/organization/application/manage-invitations.ts";
import { createManageMembers } from "../src/modules/organization/application/manage-members.ts";
import { createReadOrganization } from "../src/modules/organization/application/read-organization.ts";
import { createRegisterOrganization } from "../src/modules/organization/application/register-organization.ts";
import { createUpdateProfile } from "../src/modules/organization/application/update-profile.ts";
import { createDenialAuditRecorder } from "../src/modules/organization/presentation/middleware/denial-audit.ts";
import { createAuditRouter } from "../src/modules/organization/presentation/routes/audit.router.ts";
import { createInvitationsRouter } from "../src/modules/organization/presentation/routes/invitations.router.ts";
import { createMembersRouter } from "../src/modules/organization/presentation/routes/members.router.ts";
import { createOrganizationsRouter } from "../src/modules/organization/presentation/routes/organizations.router.ts";
import { SKIP_REASON } from "./integration/db.ts";
import { createHarness, type Harness } from "./integration/harness.ts";

const ADMIN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const MEMBER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const DISABLED_ADMIN = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const TARGET = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

describe("accounts router (no database)", () => {
  let provider: TestAuthProvider;
  let server: Server;
  let base = "";
  let calls: Array<{ action: string; input: ChangeAccountStatusInput }> = [];
  let denials: DenialRecord[] = [];

  before(async () => {
    provider = await TestAuthProvider.create();
    const record = (action: string) => (input: ChangeAccountStatusInput) => {
      validateAccountReason(input.reason);
      calls.push({ action, input });
      return Promise.resolve({
        userId: input.targetUserId,
        accountStatus:
          action === "disableAccount"
            ? ("DISABLED" as const)
            : ("ACTIVE" as const),
      });
    };
    const manageAccounts = {
      disableAccount: record("disableAccount"),
      enableAccount: record("enableAccount"),
      readAccountContext: () =>
        Promise.resolve({
          accountStatus: "ACTIVE" as const,
          platformRoles: [],
        }),
    } satisfies ManageAccounts;
    const denialAudit: DenialAuditRecorder = {
      recordDenied: (r) => {
        denials.push(r);
        return Promise.resolve();
      },
    };
    const app = express();
    app.use(correlationIdMiddleware());
    app.use(
      createAccountsRouter({
        auth: {
          authProvider: provider,
          accounts: {
            findForInternal: (userId: string) =>
              Promise.resolve(
                userId === DISABLED_ADMIN ? { status: "DISABLED" } : null,
              ),
          },
        },
        platformRoles: {
          isPlatformAdminForInternal: (userId: string) =>
            Promise.resolve(userId === ADMIN || userId === DISABLED_ADMIN),
        },
        denialAudit,
        manageAccounts,
      }),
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
    calls = [];
    denials = [];
  });

  async function post(
    path: string,
    body: unknown,
    sub: string | null = ADMIN,
  ): Promise<{ status: number; json: Record<string, unknown> }> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
    };
    if (sub !== null)
      headers["authorization"] = `Bearer ${await provider.issueToken({ sub })}`;
    const response = await fetch(`${base}${path}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
    const text = await response.text();
    let json: Record<string, unknown> = {};
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      // Unmatched routes answer with Express's HTML 404.
    }
    return { status: response.status, json };
  }
  const code = (r: { json: Record<string, unknown> }): unknown =>
    (r.json["error"] as { code?: unknown } | undefined)?.code;
  const disable = `/api/v1/organizations/accounts/${TARGET}/disable`;
  const enable = `/api/v1/organizations/accounts/${TARGET}/enable`;

  it("lets a Platform_Admin disable and enable, recording the admin's own identity (FR-102)", async () => {
    const d = await post(disable, { reason: "abuse report" });
    assert.equal(d.status, 200);
    assert.deepEqual(d.json, { userId: TARGET, accountStatus: "DISABLED" });
    const e = await post(enable, { reason: "appeal accepted" });
    assert.equal(e.status, 200);
    assert.deepEqual(e.json, { userId: TARGET, accountStatus: "ACTIVE" });
    assert.deepEqual(
      calls.map((c) => [c.action, c.input.actorUserId, c.input.targetUserId]),
      [
        ["disableAccount", ADMIN, TARGET],
        ["enableAccount", ADMIN, TARGET],
      ],
    );
  });

  it("returns 401 without a token", async () => {
    const r = await post(disable, { reason: "x" }, null);
    assert.equal(r.status, 401);
    assert.equal(calls.length, 0);
  });

  it("returns 403 and records a denial for a caller without PLATFORM_ADMIN", async () => {
    const r = await post(disable, { reason: "x" }, MEMBER);
    assert.equal(r.status, 403);
    assert.equal(code(r), "FORBIDDEN");
    assert.equal(calls.length, 0);
    assert.deepEqual(
      denials.map((d) => [d.actorUserId, d.reason]),
      [[MEMBER, "NOT_PLATFORM_ADMIN"]],
    );
  });

  it("returns 403 for a Platform_Admin whose own account is disabled", async () => {
    const r = await post(disable, { reason: "x" }, DISABLED_ADMIN);
    assert.equal(r.status, 403);
    assert.equal(calls.length, 0);
  });

  it("rejects a malformed user id and a missing or blank reason", async () => {
    const badId = await post(
      "/api/v1/organizations/accounts/not-a-uuid/disable",
      { reason: "x" },
    );
    assert.equal(badId.status, 400);
    for (const body of [{}, { reason: "   " }, { reason: 5 }]) {
      const r = await post(disable, body);
      assert.equal(r.status, 400);
      assert.equal(code(r), "VALIDATION_FAILED");
    }
    assert.equal(calls.length, 0);
  });

  it("exposes no route that grants or revokes PLATFORM_ADMIN (FR-101)", async () => {
    for (const path of [
      `/api/v1/organizations/accounts/${TARGET}/grant-platform-admin`,
      `/api/v1/organizations/accounts/${TARGET}/platform-role`,
      "/api/v1/organizations/platform-admins",
    ]) {
      const r = await post(path, { role: "PLATFORM_ADMIN" });
      assert.equal(r.status, 404, path);
    }
  });
});

describe("validateAccountReason", () => {
  it("trims and accepts a normal reason", () => {
    assert.equal(validateAccountReason("  spam  "), "spam");
  });
  it("rejects empty, non-string and over-long reasons", () => {
    for (const bad of ["", "  ", undefined, 3, "x".repeat(501)]) {
      assert.throws(() => validateAccountReason(bad), {
        code: "VALIDATION_FAILED",
      });
    }
  });
});

describe("manage accounts use case (in-memory repositories)", () => {
  const disabled = new Map<
    string,
    { status: string; reason: string | null; changedBy: string }
  >();
  const admins = new Set<string>([ADMIN]);
  const audits: AuditRecordInput[] = [];
  const repositories = {
    accountStatus: {
      findForInternal: (userId: string) => {
        const row = disabled.get(userId);
        return Promise.resolve(
          row === undefined
            ? null
            : {
                userId,
                status: row.status,
                reason: row.reason,
                changedByUserId: row.changedBy,
                changedAt: new Date(0),
              },
        );
      },
      disableForInternal: (
        userId: string,
        reason: string | null,
        by: string,
      ) => {
        disabled.set(userId, { status: "DISABLED", reason, changedBy: by });
        return Promise.resolve();
      },
      enableForInternal: (userId: string) =>
        Promise.resolve(disabled.delete(userId)),
    },
    platformRoles: {
      isPlatformAdminForInternal: (userId: string) =>
        Promise.resolve(admins.has(userId)),
    },
  } as unknown as OrganizationRepositories;
  const uow = {
    run: (work: (c: unknown) => Promise<unknown>) =>
      work({
        repositories,
        audit: {
          record: (a: AuditRecordInput) => {
            audits.push(a);
            return Promise.resolve();
          },
        },
      }),
  } as unknown as OrganizationUnitOfWork<OrganizationRepositories>;
  const accounts = createManageAccounts({ uow });
  const base = { actorUserId: ADMIN, targetUserId: TARGET, correlationId: "c" };

  beforeEach(() => {
    disabled.clear();
    audits.length = 0;
  });

  it("disable stores the reason and admin, audits under the admin, and shows in the account context", async () => {
    await accounts.disableAccount({ ...base, reason: "fraud" });
    assert.deepEqual(disabled.get(TARGET), {
      status: "DISABLED",
      reason: "fraud",
      changedBy: ADMIN,
    });
    assert.equal(audits.length, 1);
    assert.equal(audits[0]?.actor, ADMIN);
    assert.equal(audits[0]?.action, "account.status_change");
    assert.deepEqual(await accounts.readAccountContext(TARGET), {
      accountStatus: "DISABLED",
      platformRoles: [],
    });
  });

  it("enable restores ACTIVE; enabling or disabling twice is INVALID_STATE_TRANSITION", async () => {
    await assert.rejects(accounts.enableAccount({ ...base, reason: "r" }), {
      code: "INVALID_STATE_TRANSITION",
    });
    await accounts.disableAccount({ ...base, reason: "r" });
    await assert.rejects(accounts.disableAccount({ ...base, reason: "r" }), {
      code: "INVALID_STATE_TRANSITION",
    });
    await accounts.enableAccount({ ...base, reason: "r" });
    assert.equal(
      (await accounts.readAccountContext(TARGET)).accountStatus,
      "ACTIVE",
    );
    assert.equal(audits.length, 2);
  });

  it("reads platform roles for the snapshot", async () => {
    assert.deepEqual(await accountContextOf(repositories, ADMIN), {
      accountStatus: "ACTIVE",
      platformRoles: ["PLATFORM_ADMIN"],
    });
  });
});

// PL-003 task 11.4 (accounts part). AC-035, FR-100: a disabled account is refused on every public
// route (self-service and tenant-scoped), with no side effects, and works again once enabled.
// Real routers, use cases, unit of work and repositories on the local PostGIS container.
describe("disabled account across public routes", { skip: SKIP_REASON }, () => {
  let h: Harness;
  let provider: TestAuthProvider;
  let server: Server;
  let base = "";
  let orgId = "";
  const platformAdmin = randomUUID();
  const victim = randomUUID();
  const users = [platformAdmin, victim];

  before(async () => {
    h = await createHarness();
    provider = await TestAuthProvider.create();
    await h.admin.query(
      "INSERT INTO organization.platform_role_assignment (user_id, role) VALUES ($1, 'PLATFORM_ADMIN')",
      [platformAdmin],
    );
    orgId = await h.newOrganization(victim);
    await h.admin.query(
      "UPDATE organization.organization SET status = 'VERIFIED' WHERE id = $1",
      [orgId],
    );
    const auth = {
      authProvider: provider,
      accounts: {
        findForInternal: (userId: string) =>
          h.uow.run(({ repositories }) =>
            repositories.accountStatus.findForInternal(userId),
          ),
      },
    };
    const memberships = {
      findActiveMembership: (organizationId: string, userId: string) =>
        h.uow.run(async ({ repositories }) => {
          const member = await repositories.memberships.findActiveForInternal(
            organizationId,
            userId,
          );
          if (member === null) return null;
          const found =
            await repositories.organizations.findByIdForInternal(
              organizationId,
            );
          return found === null
            ? null
            : { role: member.role, organizationStatus: found.status };
        }),
    };
    const denialAudit = createDenialAuditRecorder(h.uow);
    const platformRoles = {
      isPlatformAdminForInternal: (userId: string) =>
        h.uow.run(({ repositories }) =>
          repositories.platformRoles.isPlatformAdminForInternal(userId),
        ),
    };
    const app = express();
    app.use(correlationIdMiddleware());
    app.use(
      createAccountsRouter({
        auth,
        platformRoles,
        denialAudit,
        manageAccounts: createManageAccounts({ uow: h.uow }),
      }),
    );
    app.use(
      createOrganizationsRouter({
        auth,
        registerOrganization: createRegisterOrganization({ uow: h.uow }),
        readOrganization: createReadOrganization({ uow: h.uow }),
        updateProfile: createUpdateProfile({ uow: h.uow }),
        tenant: { memberships, denialAudit },
      }),
    );
    app.use(
      createMembersRouter({
        auth,
        memberships,
        denialAudit,
        manageMembers: createManageMembers({ uow: h.uow }),
      }),
    );
    app.use(
      createInvitationsRouter({
        auth,
        memberships,
        denialAudit,
        manageInvitations: createManageInvitations({
          uow: h.uow,
          policy: {
            invitationLifetimeSeconds: 3600,
            invitationFailedAttemptLimit: 3,
          },
          hashSecret: "accounts-test-secret-0123456789abcdef",
        }),
      }),
    );
    app.use(
      createAuditRouter({
        auth,
        platformRoles,
        memberships,
        denialAudit,
        auditHistory: createAuditHistory({ db: h.prisma }),
      }),
    );
    app.use(errorHandler(createLogger({ service: "test", level: "silent" })));
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    server?.close();
    if (h !== undefined) {
      await h.admin.query(
        "DELETE FROM organization.outbox WHERE payload->>'aggregateId' = ANY($1::text[])",
        [h.orgIds],
      );
      await h.admin.query(
        "DELETE FROM organization.outbox WHERE payload->'payload'->>'actor' = ANY($1::text[])",
        [users],
      );
      await h.admin.query(
        "DELETE FROM organization.outbox WHERE payload->'payload'->>'registeredByUserId' = ANY($1::text[])",
        [users],
      );
      await h.admin.query(
        "DELETE FROM organization.idempotency_record WHERE user_id = ANY($1::text[])",
        [users],
      );
      await h.admin.query(
        "DELETE FROM organization.audit_event WHERE actor = ANY($1::text[])",
        [users],
      );
      await h.admin.query(
        "DELETE FROM organization.account_status WHERE user_id = ANY($1::text[])",
        [users],
      );
      await h.admin.query(
        "DELETE FROM organization.platform_role_assignment WHERE user_id = ANY($1::text[])",
        [users],
      );
      await h.close();
    }
  });

  async function call(
    method: string,
    path: string,
    sub: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<{ status: number; json: Record<string, unknown> }> {
    const token = await provider.issueToken({ sub });
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    let json: Record<string, unknown> = {};
    try {
      json =
        text.length === 0 ? {} : (JSON.parse(text) as Record<string, unknown>);
    } catch {
      // non-JSON body
    }
    return { status: response.status, json };
  }
  const o = (id: string) => `/api/v1/organizations/${id}`;
  const routes = (): Array<{
    name: string;
    method: string;
    path: string;
    body?: unknown;
    headers?: Record<string, string>;
  }> => [
    {
      name: "list own organizations",
      method: "GET",
      path: "/api/v1/organizations",
    },
    {
      name: "register organization",
      method: "POST",
      path: "/api/v1/organizations",
      body: {
        organizationType: "DONOR",
        legalName: "Legal",
        displayName: "Display",
      },
      headers: { "idempotency-key": randomUUID() },
    },
    {
      name: "public profile",
      method: "GET",
      path: `${o(orgId)}/public-profile`,
    },
    { name: "member read", method: "GET", path: o(orgId) },
    {
      name: "profile update",
      method: "PATCH",
      path: `${o(orgId)}/profile`,
      body: { displayName: "Blocked" },
    },
    { name: "member list", method: "GET", path: `${o(orgId)}/members` },
    { name: "leave", method: "POST", path: `${o(orgId)}/members/me/leave` },
    {
      name: "invitation accept",
      method: "POST",
      path: "/api/v1/organizations/invitations/accept",
      body: { code: "x".repeat(24) },
    },
    { name: "audit history", method: "GET", path: `${o(orgId)}/audit-events` },
  ];
  const memberCount = async () =>
    (
      (
        await h.admin.query(
          "SELECT count(*)::int AS n FROM organization.membership WHERE organization_id = $1 AND status = 'ACTIVE'",
          [orgId],
        )
      ).rows[0] as { n: number }
    ).n;

  it("AC-035: once disabled, every public route answers 403 and nothing changes; after enable the routes work again", async () => {
    const ok = await call("GET", "/api/v1/organizations", victim);
    assert.equal(ok.status, 200);

    const disabled = await call(
      "POST",
      `${o("accounts")}/${victim}/disable`,
      platformAdmin,
      { reason: "abuse report" },
    );
    assert.equal(disabled.status, 200);

    const membersBefore = await memberCount();
    const orgsBefore = (
      (
        await h.admin.query(
          "SELECT count(*)::int AS n FROM organization.membership WHERE user_id = $1",
          [victim],
        )
      ).rows[0] as { n: number }
    ).n;
    for (const route of routes()) {
      const r = await call(
        route.method,
        route.path,
        victim,
        route.body,
        route.headers,
      );
      assert.equal(r.status, 403, `${route.name} returned ${r.status}`);
      assert.equal(
        (r.json["error"] as { code?: string } | undefined)?.code,
        "FORBIDDEN",
        route.name,
      );
    }
    assert.equal(
      await memberCount(),
      membersBefore,
      "leave must not have removed the member",
    );
    const orgsAfter = (
      (
        await h.admin.query(
          "SELECT count(*)::int AS n FROM organization.membership WHERE user_id = $1",
          [victim],
        )
      ).rows[0] as { n: number }
    ).n;
    assert.equal(
      orgsAfter,
      orgsBefore,
      "register must not have created an organization",
    );

    const enabled = await call(
      "POST",
      `${o("accounts")}/${victim}/enable`,
      platformAdmin,
      { reason: "appeal accepted" },
    );
    assert.equal(enabled.status, 200);
    assert.equal(
      (await call("GET", "/api/v1/organizations", victim)).status,
      200,
    );
    assert.equal((await call("GET", o(orgId), victim)).status, 200);
  });
});
