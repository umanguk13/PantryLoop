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
import { createManageOrganizationStatus } from "../../src/modules/organization/application/manage-organization-status.ts";
import { createDenialAuditRecorder } from "../../src/modules/organization/presentation/middleware/denial-audit.ts";
import { createStatusRouter } from "../../src/modules/organization/presentation/routes/status.router.ts";
import { SKIP_REASON } from "./db.ts";
import { createHarness, type Harness } from "./harness.ts";

// PL-003 task 11.1. AC-018, AC-019, FR-056, FR-083 to FR-086 through the real router, unit of work,
// repositories, audit writer and outbox writer on the local PostGIS container.

describe(
  "organization suspension and reactivation",
  { skip: SKIP_REASON },
  () => {
    let h: Harness;
    let provider: TestAuthProvider;
    let server: Server;
    let base = "";
    let orgId = "";
    let rejectedOrgId = "";
    const platformAdmin = randomUUID();
    const orgAdmin = randomUUID();
    const outsider = randomUUID();
    const users = [platformAdmin, orgAdmin, outsider];

    before(async () => {
      h = await createHarness();
      provider = await TestAuthProvider.create();
      await h.admin.query(
        "INSERT INTO organization.platform_role_assignment (user_id, role) VALUES ($1, 'PLATFORM_ADMIN')",
        [platformAdmin],
      );
      orgId = await h.newOrganization(orgAdmin);
      rejectedOrgId = await h.newOrganization(orgAdmin);
      await h.admin.query(
        "UPDATE organization.organization SET status = 'VERIFIED' WHERE id = $1",
        [orgId],
      );
      await h.admin.query(
        "UPDATE organization.organization SET status = 'REJECTED' WHERE id = $1",
        [rejectedOrgId],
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
        createStatusRouter({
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
          manageStatus: createManageOrganizationStatus({ uow: h.uow }),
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

    async function call(
      method: "GET" | "POST",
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
      return {
        status: response.status,
        json: (await response.json()) as Record<string, unknown>,
      };
    }
    const suspend = (
      sub: string,
      id = orgId,
      reason: unknown = "abuse report",
    ) => call("POST", `/api/v1/organizations/${id}/suspend`, sub, { reason });
    const reactivate = (
      sub: string,
      id = orgId,
      reason: unknown = "appeal accepted",
    ) =>
      call("POST", `/api/v1/organizations/${id}/reactivate`, sub, { reason });
    const orgRow = async (id = orgId) =>
      (
        await h.admin.query(
          "SELECT status, status_before_suspension, aggregate_version FROM organization.organization WHERE id = $1",
          [id],
        )
      ).rows[0] as {
        status: string;
        status_before_suspension: string | null;
        aggregate_version: number;
      };
    const code = (r: { json: Record<string, unknown> }) =>
      (r.json["error"] as { code: string }).code;
    const eventsFor = async (id: string, type: string) =>
      (
        await h.admin.query(
          "SELECT payload FROM organization.outbox WHERE payload->>'aggregateId' = $1 AND event_type = $2 ORDER BY created_at",
          [id, type],
        )
      ).rows as Array<{ payload: { payload: Record<string, unknown> } }>;

    test("AC-018: suspend stores previous status, writes history, audit and OrganizationSuspended without the reason", async () => {
      const before = await orgRow();
      const r = await suspend(platformAdmin, orgId, "  abuse report  ");
      assert.equal(r.status, 200);
      assert.deepEqual(r.json, {
        organizationId: orgId,
        status: "SUSPENDED",
        aggregateVersion: before.aggregate_version + 1,
      });
      const row = await orgRow();
      assert.equal(row.status, "SUSPENDED");
      assert.equal(row.status_before_suspension, "VERIFIED");

      const hist = await h.admin.query(
        "SELECT from_status, to_status, reason, actor_user_id FROM organization.status_history WHERE organization_id = $1",
        [orgId],
      );
      assert.deepEqual(hist.rows, [
        {
          from_status: "VERIFIED",
          to_status: "SUSPENDED",
          reason: "abuse report",
          actor_user_id: platformAdmin,
        },
      ]);
      const events = await eventsFor(orgId, "OrganizationSuspended");
      assert.equal(events.length, 1);
      assert.deepEqual(events[0]?.payload.payload, {
        organizationId: orgId,
        aggregateVersion: before.aggregate_version + 1,
        previousStatus: "VERIFIED",
      });
      assert.equal(JSON.stringify(events).includes("abuse report"), false);
      const audit = await h.admin.query(
        "SELECT actor, outcome, metadata FROM organization.audit_event WHERE actor = $1 AND action = 'organization.suspend'",
        [platformAdmin],
      );
      assert.equal(audit.rows.length, 1);
      assert.equal(JSON.stringify(audit.rows).includes("abuse report"), false);
    });

    test("suspending an already suspended organization is 409 and writes nothing more", async () => {
      const r = await suspend(platformAdmin);
      assert.equal(r.status, 409);
      assert.equal(code(r), "INVALID_STATE_TRANSITION");
      assert.equal((await eventsFor(orgId, "OrganizationSuspended")).length, 1);
    });

    test("non Platform_Admin callers get 403 and nothing changes (member, outsider)", async () => {
      assert.equal((await reactivate(orgAdmin)).status, 403);
      assert.equal((await reactivate(outsider)).status, 403);
      assert.equal((await suspend(orgAdmin)).status, 403);
      assert.equal((await orgRow()).status, "SUSPENDED");
    });

    test("status-history: Platform_Admin sees reason and actor, Admin_Role sees transitions only, outsider gets 404", async () => {
      const all = await call(
        "GET",
        `/api/v1/organizations/${orgId}/status-history`,
        platformAdmin,
      );
      assert.equal(all.status, 200);
      const items = all.json["items"] as Array<Record<string, unknown>>;
      assert.equal(items.length, 1);
      assert.equal(items[0]?.["reason"], "abuse report");
      assert.equal(items[0]?.["actorUserId"], platformAdmin);

      const own = await call(
        "GET",
        `/api/v1/organizations/${orgId}/status-history`,
        orgAdmin,
      );
      assert.equal(own.status, 200);
      const ownItems = own.json["items"] as Array<Record<string, unknown>>;
      assert.equal(ownItems.length, 1);
      assert.deepEqual(Object.keys(ownItems[0] ?? {}).sort(), [
        "fromStatus",
        "id",
        "occurredAt",
        "toStatus",
      ]);

      const denied = await call(
        "GET",
        `/api/v1/organizations/${orgId}/status-history`,
        outsider,
      );
      assert.equal(denied.status, 404);
    });

    test("AC-019: reactivate restores the previous status, adds the second history row and OrganizationReactivated", async () => {
      const r = await reactivate(platformAdmin, orgId, "appeal accepted");
      assert.equal(r.status, 200);
      assert.equal(r.json["status"], "VERIFIED");
      const row = await orgRow();
      assert.equal(row.status, "VERIFIED");
      assert.equal(row.status_before_suspension, null);
      assert.equal(row.aggregate_version, r.json["aggregateVersion"]);

      const hist = await h.admin.query(
        "SELECT from_status, to_status, reason FROM organization.status_history WHERE organization_id = $1 ORDER BY occurred_at, to_status",
        [orgId],
      );
      assert.equal(hist.rows.length, 2);
      const events = await eventsFor(orgId, "OrganizationReactivated");
      assert.equal(events.length, 1);
      assert.equal(events[0]?.payload.payload["restoredStatus"], "VERIFIED");
      assert.equal(JSON.stringify(events).includes("appeal accepted"), false);

      const again = await reactivate(platformAdmin);
      assert.equal(again.status, 409);
      assert.equal(code(again), "INVALID_STATE_TRANSITION");
    });

    test("a PENDING organization round-trips to PENDING", async () => {
      const pendingOrg = await h.newOrganization(orgAdmin);
      assert.equal((await suspend(platformAdmin, pendingOrg)).status, 200);
      const r = await reactivate(platformAdmin, pendingOrg);
      assert.equal(r.json["status"], "PENDING");
      assert.equal((await orgRow(pendingOrg)).status, "PENDING");
    });

    test("a REJECTED organization cannot be suspended (FR-086)", async () => {
      const r = await suspend(platformAdmin, rejectedOrgId);
      assert.equal(r.status, 409);
      assert.equal(code(r), "INVALID_STATE_TRANSITION");
      assert.equal((await orgRow(rejectedOrgId)).status, "REJECTED");
    });

    test("a missing or blank reason is 400 and changes nothing; unknown organization is 404", async () => {
      for (const reason of [null, "", "   ", 7]) {
        const r = await suspend(platformAdmin, orgId, reason);
        assert.equal(r.status, 400);
      }
      assert.equal((await orgRow()).status, "VERIFIED");
      assert.equal((await suspend(platformAdmin, randomUUID())).status, 404);
    });

    test("concurrent suspensions commit exactly one", async () => {
      const racing = await h.newOrganization(orgAdmin);
      const results = await Promise.all([
        suspend(platformAdmin, racing),
        suspend(platformAdmin, racing),
      ]);
      assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
      const hist = await h.admin.query(
        "SELECT count(*)::int AS n FROM organization.status_history WHERE organization_id = $1",
        [racing],
      );
      assert.equal((hist.rows[0] as { n: number }).n, 1);
    });
  },
);
