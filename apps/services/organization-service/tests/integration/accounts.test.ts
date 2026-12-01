import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import {
  TestAuthProvider,
  correlationIdMiddleware,
  createLogger,
  errorHandler,
} from "@pantryloop/backend-common";
import express from "express";
import { createManageAccounts } from "../../src/modules/organization/application/manage-accounts.ts";
import { createRegisterOrganization } from "../../src/modules/organization/application/register-organization.ts";
import { createDenialAuditRecorder } from "../../src/modules/organization/presentation/middleware/denial-audit.ts";
import { createAccountsRouter } from "../../src/modules/organization/presentation/routes/accounts.router.ts";
import { createOrganizationsRouter } from "../../src/modules/organization/presentation/routes/organizations.router.ts";
import { SKIP_REASON } from "./db.ts";
import { createHarness, type Harness } from "./harness.ts";

// PL-003 task 11.2. AC-035, FR-100, FR-102, FR-061 through the real routers, unit of work,
// repositories, audit writer and outbox writer on the local PostGIS container.

describe("account status and platform roles", { skip: SKIP_REASON }, () => {
  let h: Harness;
  let provider: TestAuthProvider;
  let server: Server;
  let base = "";
  const admin = randomUUID();
  const member = randomUUID();
  const target = randomUUID();
  const users = [admin, member, target];

  before(async () => {
    h = await createHarness();
    provider = await TestAuthProvider.create();
    // Synthetic Platform_Admin for this test only (the production bootstrap is blocked on OD-07).
    await h.admin.query(
      "INSERT INTO organization.platform_role_assignment (user_id, role) VALUES ($1, 'PLATFORM_ADMIN')",
      [admin],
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
    const app = express();
    app.use(correlationIdMiddleware());
    app.use(
      createAccountsRouter({
        auth,
        platformRoles: {
          isPlatformAdminForInternal: (userId: string) =>
            h.uow.run(({ repositories }) =>
              repositories.platformRoles.isPlatformAdminForInternal(userId),
            ),
        },
        denialAudit: createDenialAuditRecorder(h.uow),
        manageAccounts: createManageAccounts({ uow: h.uow }),
      }),
    );
    app.use(
      createOrganizationsRouter({
        auth,
        registerOrganization: createRegisterOrganization({ uow: h.uow }),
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
      // Registration attempts by the disabled user must have created nothing, but be safe.
      const orgs = await h.admin.query(
        "SELECT organization_id FROM organization.membership WHERE user_id = ANY($1::text[])",
        [users],
      );
      for (const row of orgs.rows as Array<{ organization_id: string }>) {
        h.orgIds.push(row.organization_id);
      }
      await h.close();
    }
  });

  async function call(
    method: "POST",
    path: string,
    sub: string,
    body: unknown,
    headers: Record<string, string> = {},
  ): Promise<{ status: number; json: Record<string, unknown> }> {
    const token = await provider.issueToken({ sub });
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        ...headers,
      },
      body: JSON.stringify(body),
    });
    return {
      status: response.status,
      json: (await response.json()) as Record<string, unknown>,
    };
  }
  const register = (sub: string) =>
    call(
      "POST",
      "/api/v1/organizations",
      sub,
      { organizationType: "DONOR", legalName: "Legal", displayName: "Display" },
      { "idempotency-key": randomUUID() },
    );
  const disable = (sub: string, reason: unknown = "abuse report") =>
    call("POST", `/api/v1/organizations/accounts/${target}/disable`, sub, {
      reason,
    });
  const enable = (sub: string, reason: unknown = "appeal accepted") =>
    call("POST", `/api/v1/organizations/accounts/${target}/enable`, sub, {
      reason,
    });
  const context = () =>
    h.uow.run(async ({ repositories }) => ({
      status: await repositories.accountStatus.findForInternal(target),
    }));
  const auditRows = async (actor: string, action: string) =>
    (
      await h.admin.query(
        "SELECT actor, resource, outcome, metadata FROM organization.audit_event WHERE actor = $1 AND action = $2",
        [actor, action],
      )
    ).rows as Array<{
      actor: string;
      resource: string;
      outcome: string;
      metadata: Record<string, unknown>;
    }>;

  test("AC-035: disable records status and reason, audits under the admin, blocks public routes, shows in the next snapshot read", async () => {
    const accounts = createManageAccounts({ uow: h.uow });
    assert.deepEqual(await accounts.readAccountContext(target), {
      accountStatus: "ACTIVE",
      platformRoles: [],
    });

    const r = await disable(admin, "  abuse report  ");
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { userId: target, accountStatus: "DISABLED" });

    const row = await h.admin.query(
      "SELECT status, reason, changed_by_user_id FROM organization.account_status WHERE user_id = $1",
      [target],
    );
    assert.deepEqual(row.rows, [
      { status: "DISABLED", reason: "abuse report", changed_by_user_id: admin },
    ]);

    const audit = await auditRows(admin, "account.status_change");
    assert.equal(audit.length, 1);
    assert.equal(audit[0]?.resource, `account:${target}`);
    assert.equal(audit[0]?.outcome, "SUCCESS");
    assert.deepEqual(audit[0]?.metadata, {
      targetUserId: target,
      previousStatus: "ACTIVE",
      newStatus: "DISABLED",
    });
    const events = await h.admin.query(
      "SELECT count(*)::int AS n FROM organization.outbox WHERE payload->'payload'->>'actor' = $1 AND payload->'payload'->>'action' = 'account.status_change'",
      [admin],
    );
    assert.equal((events.rows[0] as { n: number }).n, 1);

    assert.deepEqual(await accounts.readAccountContext(target), {
      accountStatus: "DISABLED",
      platformRoles: [],
    });
    assert.deepEqual(await accounts.readAccountContext(admin), {
      accountStatus: "ACTIVE",
      platformRoles: ["PLATFORM_ADMIN"],
    });

    const blocked = await register(target);
    assert.equal(blocked.status, 403);
    assert.equal((blocked.json["error"] as { code: string }).code, "FORBIDDEN");
  });

  test("disabling an already disabled account is 409 INVALID_STATE_TRANSITION", async () => {
    const r = await disable(admin);
    assert.equal(r.status, 409);
    assert.equal(
      (r.json["error"] as { code: string }).code,
      "INVALID_STATE_TRANSITION",
    );
  });

  test("a caller without PLATFORM_ADMIN gets 403 and an access.denied audit row; nothing changes", async () => {
    const r = await enable(member);
    assert.equal(r.status, 403);
    const denied = await auditRows(member, "access.denied");
    assert.equal(denied.length, 1);
    assert.equal(denied[0]?.outcome, "DENIED");
    assert.equal((await context()).status?.status, "DISABLED");
  });

  test("enable restores ACTIVE, audits under the admin, and the account can use public routes again", async () => {
    const r = await enable(admin);
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { userId: target, accountStatus: "ACTIVE" });
    assert.equal((await context()).status, null);
    assert.equal((await auditRows(admin, "account.status_change")).length, 2);
    const accounts = createManageAccounts({ uow: h.uow });
    assert.equal(
      (await accounts.readAccountContext(target)).accountStatus,
      "ACTIVE",
    );

    const ok = await register(target);
    assert.equal(ok.status, 201);

    const again = await enable(admin);
    assert.equal(again.status, 409);
  });

  test("a missing reason is 400 and changes nothing", async () => {
    const r = await disable(admin, "");
    assert.equal(r.status, 400);
    assert.equal((await context()).status, null);
  });
});
