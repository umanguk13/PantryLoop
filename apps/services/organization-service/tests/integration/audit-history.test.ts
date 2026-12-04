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
import { createAuditHistory } from "../../src/modules/organization/application/audit-history.ts";
import { createDenialAuditRecorder } from "../../src/modules/organization/presentation/middleware/denial-audit.ts";
import { createAuditRouter } from "../../src/modules/organization/presentation/routes/audit.router.ts";
import { SKIP_REASON } from "./db.ts";
import { createHarness, type Harness } from "./harness.ts";

// PL-003 task 11.3. FR-111, FR-112 through the real router, repositories, audit writer and database.

describe("audit history reads", { skip: SKIP_REASON }, () => {
  let h: Harness;
  let provider: TestAuthProvider;
  let server: Server;
  let base = "";
  let orgId = "";
  let otherOrgId = "";
  const platformAdmin = randomUUID();
  const orgAdmin = randomUUID();
  const staff = randomUUID();
  const outsider = randomUUID();
  const otherAdmin = randomUUID();
  const users = [platformAdmin, orgAdmin, staff, outsider, otherAdmin];
  // Visible actions written for orgId, then hidden ones.
  const visible = [
    "organization.register",
    "profile.change",
    "invitation.create",
    "membership.role_change",
    "organization.suspend",
  ];
  const hidden = ["access.denied", "private_contact.change", "document.access"];

  before(async () => {
    h = await createHarness();
    provider = await TestAuthProvider.create();
    await h.admin.query(
      "INSERT INTO organization.platform_role_assignment (user_id, role) VALUES ($1, 'PLATFORM_ADMIN')",
      [platformAdmin],
    );
    orgId = await h.newOrganization(orgAdmin);
    otherOrgId = await h.newOrganization(otherAdmin);
    await h.uow.run(({ repositories }) =>
      repositories.memberships.add(
        h.scopeFor(orgId, orgAdmin),
        staff,
        "DONOR_STAFF",
      ),
    );
    // Sequential writes so occurred_at is strictly increasing.
    for (const action of [...visible, ...hidden]) {
      await h.uow.run(({ audit }) =>
        audit.record({
          actor: orgAdmin,
          action,
          resource: `organization:${orgId}`,
          outcome: action === "access.denied" ? "DENIED" : "SUCCESS",
          metadata: { organizationId: orgId, previousStatus: "VERIFIED" },
        }),
      );
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await h.uow.run(({ audit }) =>
      audit.record({
        actor: otherAdmin,
        action: "profile.change",
        resource: `organization:${otherOrgId}`,
        outcome: "SUCCESS",
        metadata: { organizationId: otherOrgId },
      }),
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
      createAuditRouter({
        auth,
        platformRoles: {
          isPlatformAdminForInternal: (userId: string) =>
            h.uow.run(({ repositories }) =>
              repositories.platformRoles.isPlatformAdminForInternal(userId),
            ),
        },
        memberships: {
          findActiveMembership: (organizationId, userId) =>
            h.uow.run(async ({ repositories }) => {
              const member =
                await repositories.memberships.findActiveForInternal(
                  organizationId,
                  userId,
                );
              if (member === null) return null;
              const org =
                await repositories.organizations.findByIdForInternal(
                  organizationId,
                );
              return org === null
                ? null
                : { role: member.role, organizationStatus: org.status };
            }),
        },
        denialAudit: createDenialAuditRecorder(h.uow),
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
  });

  after(async () => {
    server?.close();
    if (h !== undefined) {
      await h.admin.query(
        "DELETE FROM organization.outbox WHERE payload->'payload'->>'actor' = ANY($1::text[])",
        [users],
      );
      await h.admin.query(
        "DELETE FROM organization.audit_event WHERE actor = ANY($1::text[])",
        [users],
      );
      await h.admin.query(
        "DELETE FROM organization.platform_role_assignment WHERE user_id = ANY($1::text[])",
        [users],
      );
      await h.close();
    }
  });

  async function get(
    sub: string,
    path: string,
  ): Promise<{ status: number; json: Record<string, unknown> }> {
    const token = await provider.issueToken({ sub });
    const response = await fetch(`${base}${path}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    return {
      status: response.status,
      json: (await response.json()) as Record<string, unknown>,
    };
  }
  type Item = {
    action: string;
    occurredAt: string;
    metadata: Record<string, unknown>;
  };
  const items = (json: Record<string, unknown>) => json["items"] as Item[];
  const url = (id: string, query = "") =>
    `/api/v1/organizations/${id}/audit-events${query}`;

  test("Admin_Role sees only the organization-visible set, newest first, for its own organization", async () => {
    const r = await get(orgAdmin, url(orgId));
    assert.equal(r.status, 200);
    assert.equal(r.json["nextCursor"], null);
    assert.deepEqual(
      items(r.json).map((i) => i.action),
      [...visible].reverse(),
    );
    for (const item of items(r.json))
      assert.equal(item.metadata["organizationId"], orgId);
  });

  test("Platform_Admin sees all events of that organization and none of another", async () => {
    const r = await get(platformAdmin, url(orgId));
    assert.equal(r.status, 200);
    assert.deepEqual(
      items(r.json).map((i) => i.action),
      [...visible, ...hidden].reverse(),
    );
    // The DENIED row is visible to Platform_Admin only and carries only allowlisted metadata.
    const denied = items(r.json).find((i) => i.action === "access.denied");
    assert.deepEqual(denied?.metadata, { organizationId: orgId });
  });

  test("cursor pagination walks every row exactly once", async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const r = await get(
        platformAdmin,
        url(
          orgId,
          `?limit=3${cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`}`,
        ),
      );
      assert.equal(r.status, 200);
      seen.push(...items(r.json).map((i) => i.action));
      cursor = r.json["nextCursor"] as string | null;
      pages += 1;
    } while (cursor !== null && pages < 10);
    assert.equal(pages, 3);
    assert.deepEqual(seen, [...visible, ...hidden].reverse());
  });

  test("invalid limit and cursor are 400", async () => {
    for (const q of ["?limit=0", "?limit=abc", "?limit=51", "?cursor=bogus"]) {
      const r = await get(platformAdmin, url(orgId, q));
      assert.equal(r.status, 400, q);
    }
  });

  test("a non-member gets 404 and a DENIED audit row; a staff member gets 403 and a DENIED audit row", async () => {
    const out = await get(outsider, url(orgId));
    assert.equal(out.status, 404);
    const cross = await get(otherAdmin, url(orgId));
    assert.equal(cross.status, 404);
    const forbidden = await get(staff, url(orgId));
    assert.equal(forbidden.status, 403);
    const rows = await h.admin.query(
      "SELECT actor, outcome FROM organization.audit_event WHERE action = 'access.denied' AND actor = ANY($1::text[]) ORDER BY actor",
      [[outsider, otherAdmin, staff]],
    );
    assert.equal(rows.rows.length, 3);
    for (const row of rows.rows as Array<{ outcome: string }>)
      assert.equal(row.outcome, "DENIED");
  });

  test("unauthenticated request is 401", async () => {
    const response = await fetch(`${base}${url(orgId)}`);
    assert.equal(response.status, 401);
  });
});
