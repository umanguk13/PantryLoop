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
import {
  ORGANIZATION_VISIBLE_AUDIT_ACTIONS,
  createAuditHistory,
} from "../src/modules/organization/application/audit-history.ts";
import { createManageAccounts } from "../src/modules/organization/application/manage-accounts.ts";
import { createManageOrganizationStatus } from "../src/modules/organization/application/manage-organization-status.ts";
import { createRegisterOrganization } from "../src/modules/organization/application/register-organization.ts";
import { createUpdateProfile } from "../src/modules/organization/application/update-profile.ts";
import { createDenialAuditRecorder } from "../src/modules/organization/presentation/middleware/denial-audit.ts";
import type { TenantMembershipLookup } from "../src/modules/organization/presentation/middleware/tenant-scope.middleware.ts";
import { createAccountsRouter } from "../src/modules/organization/presentation/routes/accounts.router.ts";
import { createAuditRouter } from "../src/modules/organization/presentation/routes/audit.router.ts";
import { createOrganizationsRouter } from "../src/modules/organization/presentation/routes/organizations.router.ts";
import { createStatusRouter } from "../src/modules/organization/presentation/routes/status.router.ts";
import { SKIP_REASON } from "./integration/db.ts";
import { createHarness, type Harness } from "./integration/harness.ts";

// PL-003 task 11.4 (audit part). FR-111, FR-112, OD-16. Audit events are produced by real
// operations (registration, suspension, denial) and read back through the real audit router, so
// visibility is checked against what the service actually writes. Needs the local PostGIS container.

interface Item {
  id: string;
  actor: string;
  action: string;
  outcome: string;
  occurredAt: string;
  metadata: Record<string, unknown>;
}

describe("audit history visibility per actor", { skip: SKIP_REASON }, () => {
  let h: Harness;
  let provider: TestAuthProvider;
  let server: Server;
  let base = "";
  let orgId = "";
  let otherOrgId = "";
  const platformAdmin = randomUUID();
  const disabledPlatformAdmin = randomUUID();
  const orgAdmin = randomUUID();
  const staff = randomUUID();
  const otherAdmin = randomUUID();
  const outsider = randomUUID();
  const users = [
    platformAdmin,
    disabledPlatformAdmin,
    orgAdmin,
    staff,
    otherAdmin,
    outsider,
  ];
  const REASON = "confidential-reason-text";

  before(async () => {
    h = await createHarness();
    provider = await TestAuthProvider.create();
    for (const admin of [platformAdmin, disabledPlatformAdmin]) {
      await h.admin.query(
        "INSERT INTO organization.platform_role_assignment (user_id, role) VALUES ($1, 'PLATFORM_ADMIN')",
        [admin],
      );
    }
    orgId = await h.newOrganization(orgAdmin);
    otherOrgId = await h.newOrganization(otherAdmin);
    await h.admin.query(
      "UPDATE organization.organization SET status = 'VERIFIED' WHERE id = ANY($1::uuid[])",
      [[orgId, otherOrgId]],
    );
    await h.uow.run(({ repositories }) =>
      repositories.memberships.add(
        h.scopeFor(orgId, orgAdmin),
        staff,
        "DONOR_STAFF",
      ),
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
    const memberships: TenantMembershipLookup = {
      findActiveMembership: (organizationId, userId) =>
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
    const platformRoles = {
      isPlatformAdminForInternal: (userId: string) =>
        h.uow.run(({ repositories }) =>
          repositories.platformRoles.isPlatformAdminForInternal(userId),
        ),
    };
    const denialAudit = createDenialAuditRecorder(h.uow);
    const app = express();
    app.use(correlationIdMiddleware());
    app.use(
      createStatusRouter({
        auth,
        platformRoles,
        memberships,
        denialAudit,
        manageStatus: createManageOrganizationStatus({ uow: h.uow }),
      }),
    );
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
        updateProfile: createUpdateProfile({ uow: h.uow }),
        tenant: { memberships, denialAudit },
      }),
    );
    app.use(
      createAuditRouter({
        auth,
        platformRoles,
        memberships,
        denialAudit,
        auditHistory: createAuditHistory({
          db: h.prisma,
          defaultLimit: 20,
          maxLimit: 50,
        }),
      }),
    );
    app.use(errorHandler(createLogger({ service: "test", level: "silent" })));
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    // Real operations that write audit rows for orgId.
    const versionOf = async (id: string): Promise<number> =>
      (
        (
          await h.admin.query(
            "SELECT aggregate_version AS v FROM organization.organization WHERE id = $1",
            [id],
          )
        ).rows[0] as { v: number }
      ).v;
    assert.equal(
      (
        await call("PATCH", `${org(orgId)}/profile`, orgAdmin, {
          expectedVersion: await versionOf(orgId),
          displayName: "Renamed",
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await call("PATCH", `${org(orgId)}/profile`, staff, {
          displayName: "Nope",
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await call("POST", `${org(orgId)}/suspend`, platformAdmin, {
          reason: REASON,
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await call("POST", `${org(orgId)}/reactivate`, platformAdmin, {
          reason: REASON,
        })
      ).status,
      200,
    );
    // A platform-side account action by the same admin must not appear in any organization history.
    assert.equal(
      (
        await call(
          "POST",
          `${org("accounts")}/${staff}/disable`,
          platformAdmin,
          { reason: REASON },
        )
      ).status,
      200,
    );
    assert.equal(
      (
        await call(
          "POST",
          `${org("accounts")}/${staff}/enable`,
          platformAdmin,
          { reason: REASON },
        )
      ).status,
      200,
    );
    // Another organization's activity.
    assert.equal(
      (
        await call("PATCH", `${org(otherOrgId)}/profile`, otherAdmin, {
          expectedVersion: await versionOf(otherOrgId),
          displayName: "Other",
        })
      ).status,
      200,
    );
    // Disabled Platform_Admin, set up last so the calls above are not affected.
    await h.admin.query(
      "INSERT INTO organization.account_status (user_id, status, reason, changed_by_user_id) VALUES ($1, 'DISABLED', 'test', $2)",
      [disabledPlatformAdmin, platformAdmin],
    );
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

  const org = (id: string) => `/api/v1/organizations/${id}`;
  async function call(
    method: string,
    path: string,
    sub: string,
    body?: unknown,
  ): Promise<{ status: number; json: Record<string, unknown> }> {
    const token = await provider.issueToken({ sub });
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    return {
      status: response.status,
      json:
        text.length === 0 ? {} : (JSON.parse(text) as Record<string, unknown>),
    };
  }
  const items = (r: { json: Record<string, unknown> }) =>
    r.json["items"] as Item[];
  const actions = (r: { json: Record<string, unknown> }) =>
    items(r).map((i) => i.action);
  const history = (sub: string, id = orgId, query = "") =>
    call("GET", `${org(id)}/audit-events${query}`, sub);

  test("Admin_Role sees only organization-visible actions; Platform_Admin sees strictly more for the same organization", async () => {
    const own = await history(orgAdmin);
    const all = await history(platformAdmin);
    assert.equal(own.status, 200);
    assert.equal(all.status, 200);

    const ownActions = actions(own);
    const allActions = actions(all);
    for (const action of ownActions)
      assert.ok(ORGANIZATION_VISIBLE_AUDIT_ACTIONS.includes(action), action);
    for (const expected of [
      "profile.change",
      "organization.suspend",
      "organization.reactivate",
    ]) {
      assert.ok(ownActions.includes(expected), `admin view lacks ${expected}`);
    }
    assert.ok(!ownActions.includes("access.denied"));
    assert.ok(!ownActions.includes("account.status_change"));

    assert.ok(
      allActions.includes("access.denied"),
      "platform view must include the DENIED row",
    );
    assert.ok(allActions.length > ownActions.length);
    // Every event the organization can see, the Platform_Admin sees too.
    const allIds = new Set(items(all).map((i) => i.id));
    for (const item of items(own)) assert.ok(allIds.has(item.id));
    // Platform-side account actions are never part of an organization's history.
    assert.ok(!allActions.includes("account.status_change"));
  });

  test("the DENIED row names the denied staff member and is visible to Platform_Admin only", async () => {
    const all = items(await history(platformAdmin)).filter(
      (i) => i.action === "access.denied",
    );
    assert.equal(all.length, 1);
    assert.equal(all[0]?.actor, staff);
    assert.equal(all[0]?.outcome, "DENIED");
    assert.equal(
      items(await history(orgAdmin)).some((i) => i.outcome === "DENIED"),
      false,
    );
  });

  test("no view carries a suspension reason or other free text", async () => {
    for (const sub of [orgAdmin, platformAdmin]) {
      const r = await history(sub);
      const text = JSON.stringify(r.json);
      assert.equal(text.includes(REASON), false);
      assert.equal(
        text.includes("Renamed"),
        false,
        "profile values must not be copied into audit metadata",
      );
    }
  });

  test("organizations are isolated: each view contains only its own organization's events", async () => {
    const otherAll = await history(platformAdmin, otherOrgId);
    assert.equal(otherAll.status, 200);
    for (const item of items(otherAll)) {
      assert.ok(
        item.metadata["organizationId"] === otherOrgId ||
          item.actor === otherAdmin,
        `${item.action} does not belong to the other organization`,
      );
    }
    assert.ok(!items(otherAll).some((i) => i.actor === orgAdmin));
    assert.ok(
      !items(await history(platformAdmin)).some((i) => i.actor === otherAdmin),
    );
    assert.equal((await history(orgAdmin, otherOrgId)).status, 404);
    assert.equal((await history(otherAdmin, orgId)).status, 404);
  });

  test("staff gets 403, an outsider 404, a disabled Platform_Admin 403, and none of them receive events", async () => {
    for (const [sub, status] of [
      [staff, 403],
      [outsider, 404],
      [disabledPlatformAdmin, 403],
    ] as const) {
      const r = await history(sub);
      assert.equal(r.status, status, sub);
      assert.equal(r.json["items"], undefined);
    }
  });

  test("pagination through each view yields exactly that view's events, newest first, with no gaps", async () => {
    for (const sub of [orgAdmin, platformAdmin]) {
      const full = items(await history(sub)).map((i) => i.id);
      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const query = `?limit=2${cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`}`;
        const page = await history(sub, orgId, query);
        assert.equal(page.status, 200);
        seen.push(...items(page).map((i) => i.id));
        cursor = page.json["nextCursor"] as string | null;
      } while (cursor !== null);
      assert.deepEqual(seen, full);
      assert.equal(new Set(seen).size, seen.length);
    }
  });
});
