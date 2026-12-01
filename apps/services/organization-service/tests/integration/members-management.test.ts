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
import { createManageMembers } from "../../src/modules/organization/application/manage-members.ts";
import type { OrganizationRole } from "../../src/modules/organization/domain/role-compatibility.ts";
import { createDenialAuditRecorder } from "../../src/modules/organization/presentation/middleware/denial-audit.ts";
import { createMembersRouter } from "../../src/modules/organization/presentation/routes/members.router.ts";
import { SKIP_REASON } from "./db.ts";
import { createHarness, type Harness } from "./harness.ts";

// PL-003 task 9.2. AC-007 to AC-010, FR-041, FR-051 to FR-056, PRV-008 through the real router,
// unit of work, repositories, audit writer and outbox writer on the local PostGIS container.

interface Json {
  error?: { code: string };
  members?: Array<{ membershipId: string; userId: string; role: string }>;
  role?: string;
  status?: string;
}

describe("member management", { skip: SKIP_REASON }, () => {
  let h: Harness;
  let provider: TestAuthProvider;
  let server: Server;
  let base = "";
  // MembershipChanged requires a UUID user id, so test users are UUIDs keyed by a readable name.
  const users = new Map<string, string>();
  const user = (name: string): string => {
    let id = users.get(name);
    if (id === undefined) {
      id = randomUUID();
      users.set(name, id);
    }
    return id;
  };

  before(async () => {
    h = await createHarness();
    provider = await TestAuthProvider.create();
    const manageMembers = createManageMembers({ uow: h.uow });
    const app = express();
    app.use(correlationIdMiddleware());
    app.use(
      createMembersRouter({
        auth: {
          authProvider: provider,
          accounts: { findForInternal: () => Promise.resolve(null) },
        },
        memberships: {
          findActiveMembership: (organizationId, userId) =>
            h.uow.run(async ({ repositories }) => {
              const m = await repositories.memberships.findActiveForInternal(
                organizationId,
                userId,
              );
              const o =
                await repositories.organizations.findByIdForInternal(
                  organizationId,
                );
              return m === null || o === null
                ? null
                : { role: m.role, organizationStatus: o.status };
            }),
        },
        denialAudit: createDenialAuditRecorder(h.uow),
        manageMembers,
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
      const actors = [...users.values()];
      await h.admin.query(
        "DELETE FROM organization.outbox WHERE payload->'payload'->>'actor' = ANY($1::text[])",
        [actors],
      );
      await h.admin.query(
        "DELETE FROM organization.audit_event WHERE actor = ANY($1::text[])",
        [actors],
      );
    }
    await h?.close();
  });

  async function call(
    method: string,
    path: string,
    as: string,
    body?: unknown,
  ): Promise<{ status: number; json: Json }> {
    const token = await provider.issueToken({ sub: as });
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "x-correlation-id": `corr-${h.tag}`,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return {
      status: response.status,
      json: (await response.json()) as Json,
    };
  }

  /** Creates an organization whose first admin is `admin`, then adds the other members. */
  async function fixture(
    admin: string,
    others: Array<[string, OrganizationRole]> = [],
    type: "DONOR" | "NGO" = "DONOR",
  ): Promise<{ orgId: string; ids: Record<string, string> }> {
    const orgId = await h.newOrganization(admin, type);
    const ids: Record<string, string> = {};
    for (const [u, role] of others) {
      const m = await h.uow.run(({ repositories }) =>
        repositories.memberships.add(h.scopeFor(orgId, admin), u, role),
      );
      ids[u] = m.id;
    }
    const first = await h.admin.query(
      "SELECT id FROM organization.membership WHERE organization_id = $1 AND user_id = $2",
      [orgId, admin],
    );
    ids[admin] = first.rows[0]?.["id"] as string;
    return { orgId, ids };
  }

  const count = async (sql: string, args: unknown[]): Promise<number> =>
    (await h.admin.query(sql, args)).rows[0]?.["n"] as number;

  const activeAdmins = (orgId: string): Promise<number> =>
    count(
      "SELECT count(*)::int AS n FROM organization.membership WHERE organization_id = $1 AND status = 'ACTIVE' AND role::text LIKE '%\\_ADMIN'",
      [orgId],
    );

  test("members read: admin and staff list ACTIVE members", async () => {
    const a = user("list-a");
    const s = user("list-s");
    const { orgId } = await fixture(a, [[s, "DONOR_STAFF"]]);
    for (const who of [a, s]) {
      const r = await call(
        "GET",
        `/api/v1/organizations/${orgId}/members`,
        who,
      );
      assert.equal(r.status, 200);
      assert.equal(r.json.members?.length, 2);
    }
  });

  test("FR-051: role change applies, appends history, audits and emits MembershipChanged", async () => {
    const a = user("rc-a");
    const s = user("rc-s");
    const { orgId, ids } = await fixture(a, [[s, "DONOR_STAFF"]]);
    const r = await call(
      "PATCH",
      `/api/v1/organizations/${orgId}/members/${ids[s]}`,
      a,
      { role: "DONOR_ADMIN" },
    );
    assert.equal(r.status, 200);
    assert.equal(r.json.role, "DONOR_ADMIN");
    const history = await h.admin.query(
      "SELECT role::text AS role, action, actor_user_id FROM organization.membership_history WHERE membership_id = $1",
      [ids[s]],
    );
    assert.equal(history.rowCount, 1);
    assert.equal(history.rows[0]?.["action"], "ROLE_CHANGED");
    assert.equal(history.rows[0]?.["role"], "DONOR_ADMIN");
    assert.equal(history.rows[0]?.["actor_user_id"], a);
    const event = await h.admin.query(
      "SELECT payload FROM organization.outbox WHERE payload->>'eventType' = 'MembershipChanged' AND payload->>'aggregateId' = $1",
      [orgId],
    );
    assert.equal(event.rowCount, 1);
    const payload = event.rows[0]?.["payload"] as {
      payload: Record<string, unknown>;
      correlationId: string;
    };
    assert.equal(payload.payload["action"], "ROLE_CHANGED");
    assert.equal(payload.payload["userId"], s);
    assert.equal(payload.correlationId, `corr-${h.tag}`);
    assert.equal(
      await count(
        "SELECT count(*)::int AS n FROM organization.audit_event WHERE actor = $1 AND action = 'membership.role_change'",
        [a],
      ),
      1,
    );
  });

  test("AC-007: a staff member calling an Admin_Role route gets 403 FORBIDDEN and nothing changes", async () => {
    const a = user("ac7-a");
    const s = user("ac7-s");
    const { orgId, ids } = await fixture(a, [[s, "DONOR_STAFF"]]);
    const patch = await call(
      "PATCH",
      `/api/v1/organizations/${orgId}/members/${ids[a]}`,
      s,
      { role: "DONOR_STAFF" },
    );
    assert.equal(patch.status, 403);
    assert.equal(patch.json.error?.code, "FORBIDDEN");
    const del = await call(
      "DELETE",
      `/api/v1/organizations/${orgId}/members/${ids[a]}`,
      s,
    );
    assert.equal(del.status, 403);
    assert.equal(del.json.error?.code, "FORBIDDEN");
    assert.equal(
      await count(
        "SELECT count(*)::int AS n FROM organization.membership WHERE organization_id = $1 AND status = 'ACTIVE'",
        [orgId],
      ),
      2,
    );
    assert.equal(
      await count(
        "SELECT count(*)::int AS n FROM organization.audit_event WHERE actor = $1 AND outcome = 'DENIED'",
        [s],
      ),
      2,
    );
  });

  test("AC-008: every incompatible role is 422 for DONOR and NGO organizations, and nothing changes", async () => {
    const roles = [
      "DONOR_ADMIN",
      "DONOR_STAFF",
      "NGO_ADMIN",
      "NGO_STAFF",
      "DELIVERY_ADMIN",
      "DELIVERY_OPERATOR",
      "PLATFORM_ADMIN",
    ];
    for (const type of ["DONOR", "NGO"] as const) {
      const prefix = type === "DONOR" ? "DONOR_" : "NGO_";
      const a = user(`ac8-${type}-a`);
      const s = user(`ac8-${type}-s`);
      const { orgId, ids } = await fixture(
        a,
        [[s, `${prefix}STAFF` as OrganizationRole]],
        type,
      );
      for (const role of roles.filter((r) => !r.startsWith(prefix))) {
        const r = await call(
          "PATCH",
          `/api/v1/organizations/${orgId}/members/${ids[s]}`,
          a,
          { role },
        );
        assert.equal(r.status, 422, `${type} x ${role}`);
        assert.equal(
          r.json.error?.code,
          "ROLE_INCOMPATIBLE_WITH_ORGANIZATION_TYPE",
        );
      }
      assert.equal(
        await count(
          "SELECT count(*)::int AS n FROM organization.membership_history WHERE organization_id = $1",
          [orgId],
        ),
        0,
      );
    }
  });

  test("AC-009: the only admin cannot demote, remove or leave", async () => {
    const a = user("ac9-a");
    const s = user("ac9-s");
    const { orgId, ids } = await fixture(a, [[s, "DONOR_STAFF"]]);
    const base1 = `/api/v1/organizations/${orgId}/members`;
    const demote = await call("PATCH", `${base1}/${ids[a]}`, a, {
      role: "DONOR_STAFF",
    });
    const remove = await call("DELETE", `${base1}/${ids[a]}`, a);
    const leave = await call("POST", `${base1}/me/leave`, a);
    for (const r of [demote, remove, leave]) {
      assert.equal(r.status, 409);
      assert.equal(r.json.error?.code, "LAST_ADMIN_PROTECTED");
    }
    assert.equal(await activeAdmins(orgId), 1);
    assert.equal(
      await count(
        "SELECT count(*)::int AS n FROM organization.membership_history WHERE organization_id = $1",
        [orgId],
      ),
      0,
    );
  });

  test("AC-009: two admins demoting each other at once leave exactly one admin", async () => {
    for (let round = 0; round < 3; round += 1) {
      const a = user(`ac9c-${round}-a`);
      const b = user(`ac9c-${round}-b`);
      const { orgId, ids } = await fixture(a, [[b, "DONOR_ADMIN"]]);
      const path = (id: string | undefined) =>
        `/api/v1/organizations/${orgId}/members/${id}`;
      const results = await Promise.all([
        call("PATCH", path(ids[b]), a, { role: "DONOR_STAFF" }),
        call("PATCH", path(ids[a]), b, { role: "DONOR_STAFF" }),
      ]);
      // Whichever request commits second sees a state where it either lost its own admin role
      // (FORBIDDEN) or would remove the last one (LAST_ADMIN_PROTECTED). Never two successes.
      const statuses = results.map((r) => r.status).sort();
      assert.equal(statuses[0], 200, JSON.stringify(results));
      assert.ok([403, 409].includes(statuses[1] as number));
      assert.equal(await activeAdmins(orgId), 1);
    }
  });

  test("AC-009: two admins demoting themselves at once leave exactly one admin (409 for the loser)", async () => {
    for (let round = 0; round < 3; round += 1) {
      const a = user(`ac9s-${round}-a`);
      const b = user(`ac9s-${round}-b`);
      const { orgId, ids } = await fixture(a, [[b, "DONOR_ADMIN"]]);
      const path = (id: string | undefined) =>
        `/api/v1/organizations/${orgId}/members/${id}`;
      const results = await Promise.all([
        call("PATCH", path(ids[a]), a, { role: "DONOR_STAFF" }),
        call("PATCH", path(ids[b]), b, { role: "DONOR_STAFF" }),
      ]);
      assert.deepEqual(
        results.map((r) => r.status).sort(),
        [200, 409],
        JSON.stringify(results),
      );
      assert.equal(
        results.find((r) => r.status === 409)?.json.error?.code,
        "LAST_ADMIN_PROTECTED",
      );
      assert.equal(await activeAdmins(orgId), 1);
    }
  });

  test("AC-009: two admins leaving at once leave exactly one admin", async () => {
    const a = user("ac9l-a");
    const b = user("ac9l-b");
    const { orgId } = await fixture(a, [[b, "DONOR_ADMIN"]]);
    const path = `/api/v1/organizations/${orgId}/members/me/leave`;
    const results = await Promise.all([
      call("POST", path, a),
      call("POST", path, b),
    ]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
    assert.equal(await activeAdmins(orgId), 1);
  });

  test("AC-010 and PRV-008: a removed member's next request fails and the membership leaves the snapshot", async () => {
    const a = user("ac10-a");
    const s = user("ac10-s");
    const { orgId, ids } = await fixture(a, [[s, "DONOR_STAFF"]]);
    const listPath = `/api/v1/organizations/${orgId}/members`;
    assert.equal((await call("GET", listPath, s)).status, 200);
    const removed = await call("DELETE", `${listPath}/${ids[s]}`, a);
    assert.equal(removed.status, 200);
    assert.equal(removed.json.status, "REMOVED");

    const next = await call("GET", listPath, s);
    assert.equal(next.status, 404);
    const snapshot = await h.uow.run(({ repositories }) =>
      repositories.memberships.listActiveForCallerForInternal(s),
    );
    assert.equal(snapshot.length, 0);

    const row = await h.admin.query(
      "SELECT status::text AS status FROM organization.membership WHERE id = $1",
      [ids[s]],
    );
    assert.equal(row.rows[0]?.["status"], "REMOVED");
    const history = await h.admin.query(
      "SELECT action FROM organization.membership_history WHERE membership_id = $1",
      [ids[s]],
    );
    assert.deepEqual(
      history.rows.map((x) => x["action"]),
      ["REMOVED"],
    );
    const events = await h.admin.query(
      "SELECT payload->'payload'->>'action' AS action FROM organization.outbox WHERE payload->>'eventType' = 'MembershipChanged' AND payload->>'aggregateId' = $1",
      [orgId],
    );
    assert.deepEqual(
      events.rows.map((x) => x["action"]),
      ["REMOVED"],
    );
  });

  test("FR-052: a member leaving is recorded as LEFT", async () => {
    const a = user("left-a");
    const s = user("left-s");
    const { orgId, ids } = await fixture(a, [[s, "DONOR_STAFF"]]);
    const r = await call(
      "POST",
      `/api/v1/organizations/${orgId}/members/me/leave`,
      s,
    );
    assert.equal(r.status, 200);
    const history = await h.admin.query(
      "SELECT action, actor_user_id FROM organization.membership_history WHERE membership_id = $1",
      [ids[s]],
    );
    assert.equal(history.rows[0]?.["action"], "LEFT");
    assert.equal(history.rows[0]?.["actor_user_id"], s);
  });

  test("FR-056: a SUSPENDED organization rejects member writes with ORGANIZATION_SUSPENDED, but a member can leave", async () => {
    const a = user("susp-a");
    const s = user("susp-s");
    const { orgId, ids } = await fixture(a, [[s, "DONOR_STAFF"]]);
    await h.admin.query(
      "UPDATE organization.organization SET status = 'SUSPENDED', status_before_suspension = 'PENDING' WHERE id = $1",
      [orgId],
    );
    const path = `/api/v1/organizations/${orgId}/members`;
    const patch = await call("PATCH", `${path}/${ids[s]}`, a, {
      role: "DONOR_ADMIN",
    });
    const del = await call("DELETE", `${path}/${ids[s]}`, a);
    for (const r of [patch, del]) {
      assert.equal(r.status, 403);
      assert.equal(r.json.error?.code, "ORGANIZATION_SUSPENDED");
    }
    assert.equal((await call("GET", path, a)).status, 200);
    assert.equal((await call("POST", `${path}/me/leave`, s)).status, 200);
  });

  test("a membership id from another organization is 404", async () => {
    const a = user("x-a");
    const b = user("x-b");
    const one = await fixture(a);
    const two = await fixture(b);
    const r = await call(
      "DELETE",
      `/api/v1/organizations/${one.orgId}/members/${two.ids[b]}`,
      a,
    );
    assert.equal(r.status, 404);
    assert.equal(await activeAdmins(two.orgId), 1);
  });
});
