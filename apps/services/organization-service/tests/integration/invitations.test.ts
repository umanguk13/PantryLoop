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
import { createManageInvitations } from "../../src/modules/organization/application/manage-invitations.ts";
import type { OrganizationRole } from "../../src/modules/organization/domain/role-compatibility.ts";
import { createDenialAuditRecorder } from "../../src/modules/organization/presentation/middleware/denial-audit.ts";
import { createInvitationsRouter } from "../../src/modules/organization/presentation/routes/invitations.router.ts";
import { SKIP_REASON } from "./db.ts";
import { createHarness, type Harness } from "./harness.ts";

// PL-003 task 9.1. AC-011 to AC-013, FR-044 to FR-050, SEC-006, SEC-007 through the real router,
// unit of work, repositories, audit writer and outbox writer on the local PostGIS container.
// The policy values below are test-only configuration, not product defaults (OD-03).

const SECRET = "integration-test-secret-0123456789abcdef";
const LIMIT = 3;
const LIFETIME_SECONDS = 3600;

interface Json {
  error?: { code: string };
  code?: string;
  invitationId?: string;
  status?: string;
  role?: string;
  organizationId?: string;
  membershipId?: string;
  invitations?: Array<Record<string, unknown>>;
}

describe("invitations", { skip: SKIP_REASON }, () => {
  let h: Harness;
  let provider: TestAuthProvider;
  let server: Server;
  let base = "";
  let clock = (): Date => new Date();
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
    const manageInvitations = createManageInvitations({
      uow: h.uow,
      policy: {
        invitationLifetimeSeconds: LIFETIME_SECONDS,
        invitationFailedAttemptLimit: LIMIT,
      },
      hashSecret: SECRET,
      now: () => clock(),
    });
    const app = express();
    app.use(correlationIdMiddleware());
    app.use(
      createInvitationsRouter({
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
        manageInvitations,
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
      const actors = [...users.values()];
      await h.admin.query(
        "DELETE FROM organization.outbox WHERE payload->>'aggregateId' = ANY($1::text[])",
        [h.orgIds],
      );
      await h.admin.query(
        "DELETE FROM organization.outbox WHERE payload->'payload'->>'actor' = ANY($1::text[])",
        [actors],
      );
      await h.admin.query(
        "DELETE FROM organization.audit_event WHERE actor = ANY($1::text[])",
        [actors],
      );
      await h.admin.query(
        "DELETE FROM organization.invitation WHERE organization_id = ANY($1::uuid[])",
        [h.orgIds],
      );
    }
    await h?.close();
  });

  async function call(
    method: string,
    path: string,
    as: string,
    body?: unknown,
  ): Promise<{ status: number; json: Json; raw: string }> {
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
    const raw = await response.text();
    return { status: response.status, json: JSON.parse(raw) as Json, raw };
  }

  async function fixture(
    admin: string,
    others: Array<[string, OrganizationRole]> = [],
    type: "DONOR" | "NGO" = "DONOR",
  ): Promise<string> {
    const orgId = await h.newOrganization(admin, type);
    for (const [u, role] of others) {
      await h.uow.run(({ repositories }) =>
        repositories.memberships.add(h.scopeFor(orgId, admin), u, role),
      );
    }
    return orgId;
  }

  const count = async (sql: string, args: unknown[]): Promise<number> =>
    (await h.admin.query(sql, args)).rows[0]?.["n"] as number;

  const activeMembers = (orgId: string, userId?: string): Promise<number> =>
    count(
      "SELECT count(*)::int AS n FROM organization.membership WHERE organization_id = $1 AND status = 'ACTIVE' AND ($2::text IS NULL OR user_id = $2)",
      [orgId, userId ?? null],
    );

  async function invite(
    orgId: string,
    admin: string,
    role = "DONOR_STAFF",
  ): Promise<{ code: string; invitationId: string }> {
    const r = await call(
      "POST",
      `/api/v1/organizations/${orgId}/invitations`,
      admin,
      { role },
    );
    assert.equal(r.status, 201, r.raw);
    return {
      code: r.json.code as string,
      invitationId: r.json.invitationId as string,
    };
  }

  const accept = (as: string, code: string) =>
    call("POST", "/api/v1/organizations/invitations/accept", as, { code });

  test("AC-013: the code is returned once, stored only as a keyed hash and never read back", async () => {
    const a = user("c-admin");
    const orgId = await fixture(a);
    const created = await call(
      "POST",
      `/api/v1/organizations/${orgId}/invitations`,
      a,
      { role: "DONOR_STAFF" },
    );
    assert.equal(created.status, 201);
    const code = created.json.code as string;
    assert.ok(code.length >= 16);

    const listed = await call(
      "GET",
      `/api/v1/organizations/${orgId}/invitations`,
      a,
    );
    assert.equal(listed.status, 200);
    assert.equal(listed.json.invitations?.length, 1);
    assert.equal(listed.raw.includes(code), false);
    assert.equal("code" in (listed.json.invitations?.[0] ?? {}), false);

    const row = await h.admin.query(
      "SELECT i::text AS dump, code_hash FROM organization.invitation i WHERE organization_id = $1",
      [orgId],
    );
    assert.equal(row.rows.length, 1);
    assert.equal((row.rows[0]?.["dump"] as string).includes(code), false);
    assert.match(row.rows[0]?.["code_hash"] as string, /^[0-9a-f]{64}$/);
    // Audit rows hold no code either.
    const audit = await h.admin.query(
      "SELECT count(*)::int AS n FROM organization.audit_event WHERE actor = $1 AND metadata::text LIKE '%' || $2 || '%'",
      [a, code],
    );
    assert.equal(audit.rows[0]?.["n"], 0);
  });

  test("create: staff cannot, incompatible role is 422", async () => {
    const a = user("p-admin");
    const s = user("p-staff");
    const orgId = await fixture(a, [[s, "DONOR_STAFF"]]);
    const asStaff = await call(
      "POST",
      `/api/v1/organizations/${orgId}/invitations`,
      s,
      { role: "DONOR_STAFF" },
    );
    assert.equal(asStaff.status, 403);
    const wrongType = await call(
      "POST",
      `/api/v1/organizations/${orgId}/invitations`,
      a,
      { role: "NGO_STAFF" },
    );
    assert.equal(wrongType.status, 422);
    assert.equal(
      wrongType.json.error?.code,
      "ROLE_INCOMPATIBLE_WITH_ORGANIZATION_TYPE",
    );
    assert.equal(
      await count(
        "SELECT count(*)::int AS n FROM organization.invitation WHERE organization_id = $1",
        [orgId],
      ),
      0,
    );
  });

  test("FR-046: accept creates the ACTIVE membership with the invited role and marks the invitation ACCEPTED", async () => {
    const a = user("a-admin");
    const u = user("a-user");
    const orgId = await fixture(a);
    const { code, invitationId } = await invite(orgId, a, "DONOR_ADMIN");
    const r = await accept(u, code);
    assert.equal(r.status, 200, r.raw);
    assert.equal(r.json.organizationId, orgId);
    assert.equal(r.json.role, "DONOR_ADMIN");
    const m = await h.admin.query(
      "SELECT role::text AS role, status::text AS status FROM organization.membership WHERE organization_id = $1 AND user_id = $2",
      [orgId, u],
    );
    assert.deepEqual(m.rows, [{ role: "DONOR_ADMIN", status: "ACTIVE" }]);
    const inv = await h.admin.query(
      "SELECT status::text AS status, accepted_by_user_id FROM organization.invitation WHERE id = $1",
      [invitationId],
    );
    assert.deepEqual(inv.rows, [
      { status: "ACCEPTED", accepted_by_user_id: u },
    ]);
    const events = await h.admin.query(
      "SELECT count(*)::int AS n FROM organization.outbox WHERE payload->>'eventType' = 'MembershipChanged' AND payload->'payload'->>'userId' = $1 AND payload->'payload'->>'action' = 'ADDED'",
      [u],
    );
    assert.equal(events.rows[0]?.["n"], 1);
  });

  test("AC-011: a second acceptance of the same code creates no second membership", async () => {
    const a = user("s-admin");
    const orgId = await fixture(a);
    const { code } = await invite(orgId, a);
    const first = await accept(user("s-one"), code);
    const second = await accept(user("s-two"), code);
    assert.equal(first.status, 200);
    assert.equal(second.status, 404);
    assert.equal(second.json.error?.code, "INVITATION_INVALID");
    assert.equal(await activeMembers(orgId), 2);
  });

  test("AC-011 / FR-050: concurrent acceptances of one code create exactly one membership", async () => {
    const a = user("k-admin");
    const orgId = await fixture(a);
    const { code } = await invite(orgId, a);
    const racers = Array.from({ length: 6 }, (_, i) => user(`k-racer-${i}`));
    const results = await Promise.all(racers.map((r) => accept(r, code)));
    const statuses = results.map((r) => r.status).sort();
    assert.deepEqual(statuses, [200, 404, 404, 404, 404, 404]);
    assert.equal(await activeMembers(orgId), 2);
    for (const r of results.filter((x) => x.status !== 200)) {
      assert.equal(r.json.error?.code, "INVITATION_INVALID");
    }
  });

  test("AC-012: unknown, expired, revoked and used codes give identical status and body", async () => {
    const a = user("u-admin");
    const orgId = await fixture(a);

    const unknown = await accept(user("u-1"), "Z".repeat(32));

    const used = await invite(orgId, a);
    await accept(user("u-2"), used.code);
    const usedAgain = await accept(user("u-3"), used.code);

    const revoked = await invite(orgId, a);
    const del = await call(
      "DELETE",
      `/api/v1/organizations/${orgId}/invitations/${revoked.invitationId}`,
      a,
    );
    assert.equal(del.status, 200);
    assert.equal(del.json.status, "REVOKED");
    const revokedTry = await accept(user("u-4"), revoked.code);

    const expiring = await invite(orgId, a);
    const realNow = clock;
    clock = () => new Date(Date.now() + (LIFETIME_SECONDS + 5) * 1000);
    let expiredTry;
    try {
      expiredTry = await accept(user("u-5"), expiring.code);
    } finally {
      clock = realNow;
    }

    const bodies = [unknown, usedAgain, revokedTry, expiredTry].map((r) => ({
      status: r.status,
      body: r.json.error,
    }));
    for (const b of bodies) {
      assert.equal(b.status, 404);
      assert.equal(b.body?.code, "INVITATION_INVALID");
    }
    const normalized = [unknown, usedAgain, revokedTry, expiredTry].map((r) =>
      JSON.stringify({
        ...r.json,
        error: { ...r.json.error, correlationId: undefined },
      }),
    );
    assert.equal(new Set(normalized).size, 1, normalized.join("\n"));

    const exp = await h.admin.query(
      "SELECT status::text AS status FROM organization.invitation WHERE id = $1",
      [expiring.invitationId],
    );
    assert.equal(exp.rows[0]?.["status"], "EXPIRED");
    assert.equal(await activeMembers(orgId), 2);
  });

  test("FR-048: an existing member gets 409 and the invitation stays unused", async () => {
    const a = user("d-admin");
    const orgId = await fixture(a);
    const { code, invitationId } = await invite(orgId, a);
    const r = await accept(a, code);
    assert.equal(r.status, 409);
    assert.equal(r.json.error?.code, "MEMBERSHIP_ALREADY_EXISTS");
    const inv = await h.admin.query(
      "SELECT status::text AS status FROM organization.invitation WHERE id = $1",
      [invitationId],
    );
    assert.equal(inv.rows[0]?.["status"], "PENDING");
    // Still usable by someone else.
    assert.equal((await accept(user("d-other"), code)).status, 200);
  });

  test("FR-049: a revoked invitation is unusable; a non-pending one cannot be revoked", async () => {
    const a = user("r-admin");
    const orgId = await fixture(a);
    const { code, invitationId } = await invite(orgId, a);
    const path = `/api/v1/organizations/${orgId}/invitations/${invitationId}`;
    assert.equal((await call("DELETE", path, a)).status, 200);
    assert.equal((await accept(user("r-user"), code)).status, 404);
    const again = await call("DELETE", path, a);
    assert.equal(again.status, 409);
    assert.equal(again.json.error?.code, "INVALID_STATE_TRANSITION");
  });

  test("SEC-004: another tenant's invitation id is 404 for revoke and list", async () => {
    const a = user("t-a");
    const b = user("t-b");
    const orgA = await fixture(a);
    const orgB = await fixture(b);
    const { invitationId } = await invite(orgB, b);
    const r = await call(
      "DELETE",
      `/api/v1/organizations/${orgA}/invitations/${invitationId}`,
      a,
    );
    assert.equal(r.status, 404);
    const l = await call("GET", `/api/v1/organizations/${orgB}/invitations`, a);
    assert.equal(l.status, 404);
  });

  test("SEC-007: failures over the limit answer 429 RATE_LIMITED, even for a valid code", async () => {
    const a = user("l-admin");
    const orgId = await fixture(a);
    const { code } = await invite(orgId, a);
    const u = user("l-user");
    for (let i = 0; i < LIMIT; i += 1) {
      const bad = await accept(u, `B${String(i).padStart(31, "0")}`);
      assert.equal(bad.status, 404);
    }
    const limited = await accept(u, code);
    assert.equal(limited.status, 429);
    assert.equal(limited.json.error?.code, "RATE_LIMITED");
    assert.equal(await activeMembers(orgId, u), 0);
    // Another user is unaffected.
    assert.equal((await accept(user("l-other"), code)).status, 200);
  });

  test("AC-023: an unset lifetime is POLICY_NOT_CONFIGURED and writes nothing", async () => {
    const a = user("n-admin");
    const orgId = await fixture(a);
    const unset = createManageInvitations({
      uow: h.uow,
      policy: {},
      hashSecret: SECRET,
    });
    await assert.rejects(
      unset.create({
        scope: h.scopeFor(orgId, a),
        role: "DONOR_STAFF",
        correlationId: `corr-${h.tag}`,
      }),
      (e: unknown) => (e as { code?: string }).code === "POLICY_NOT_CONFIGURED",
    );
    assert.equal(
      await count(
        "SELECT count(*)::int AS n FROM organization.invitation WHERE organization_id = $1",
        [orgId],
      ),
      0,
    );
  });
});
