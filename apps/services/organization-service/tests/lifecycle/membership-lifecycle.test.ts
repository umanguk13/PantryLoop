import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { SKIP_REASON } from "../integration/db.ts";
import { createHarness, type Harness } from "../integration/harness.ts";
import {
  cleanupLifecycle,
  footprint,
  startLifecycleApp,
  type LifecycleApp,
  type Reply,
} from "../support/lifecycle-app.ts";

// PL-003 task 15.3. AC-032, EVT-008, FR-046 to FR-051, NFR-006 through the composed app: repeated
// invitation acceptance and repeated role change create no duplicate membership, event or audit
// row, and invalid actor, state and deadline transitions fail with stable codes.

describe("lifecycle: invitations and members", { skip: SKIP_REASON }, () => {
  let h: Harness;
  let app: LifecycleApp;
  const actors: string[] = [];
  const newUser = (): string => {
    const id = randomUUID();
    actors.push(id);
    return id;
  };

  before(async () => {
    h = await createHarness();
    app = await startLifecycleApp(h);
  });
  after(async () => {
    await app?.close();
    if (h !== undefined) await cleanupLifecycle(h, actors);
    await h?.close();
  });

  const code = (r: Reply): string | undefined => r.json["error"]?.code;
  const count = async (sql: string, args: unknown[]): Promise<number> =>
    (await h.admin.query(sql, args)).rows[0]?.["n"] as number;
  const membersPath = (org: string) => `/api/v1/organizations/${org}/members`;
  const invitationsPath = (org: string) =>
    `/api/v1/organizations/${org}/invitations`;

  /** A DONOR organization with `admin`, optionally with extra members added through the repository. */
  async function fixture(
    extra: Array<[string, "DONOR_STAFF" | "DONOR_ADMIN"]> = [],
  ) {
    const admin = newUser();
    const org = await h.newOrganization(admin);
    const ids: Record<string, string> = {};
    for (const [user, role] of extra) {
      const m = await h.uow.run(({ repositories }) =>
        repositories.memberships.add(h.scopeFor(org, admin), user, role),
      );
      ids[user] = m.id;
    }
    return { admin, org, ids };
  }
  async function invite(org: string, admin: string, role = "DONOR_STAFF") {
    const r = await app.call(admin, "POST", invitationsPath(org), { role });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    return {
      code: r.json["code"] as string,
      invitationId: r.json["invitationId"] as string,
    };
  }
  const accept = (user: string, invitationCode: string) =>
    app.call(user, "POST", "/api/v1/organizations/invitations/accept", {
      code: invitationCode,
    });
  const memberEvents = (org: string, userId: string, action: string) =>
    count(
      "SELECT count(*)::int AS n FROM organization.outbox WHERE payload->>'eventType' = 'MembershipChanged' AND payload->>'aggregateId' = $1 AND payload->'payload'->>'userId' = $2 AND payload->'payload'->>'action' = $3",
      [org, userId, action],
    );

  test("AC-032 / FR-050: repeated acceptance of one code by the same user creates one membership, one event and one audit row", async () => {
    const { admin, org } = await fixture();
    const user = newUser();
    const { code: invitationCode } = await invite(org, admin);
    const first = await accept(user, invitationCode);
    assert.equal(first.status, 200, JSON.stringify(first.json));
    const before = await footprint(h, org, [admin, user]);

    for (let i = 0; i < 3; i += 1) {
      const again = await accept(user, invitationCode);
      assert.equal(again.status, 404);
      assert.equal(code(again), "INVITATION_INVALID");
    }
    assert.deepEqual(await footprint(h, org, [admin, user]), before);
    assert.equal(
      await count(
        "SELECT count(*)::int AS n FROM organization.membership WHERE organization_id = $1 AND user_id = $2",
        [org, user],
      ),
      1,
    );
    assert.equal(await memberEvents(org, user, "ADDED"), 1);
    assert.equal(
      await count(
        "SELECT count(*)::int AS n FROM organization.audit_event WHERE actor = $1 AND action = 'invitation.accept' AND outcome = 'SUCCESS'",
        [user],
      ),
      1,
    );
  });

  test("simultaneous acceptances of one code by one user create one membership and one event", async () => {
    const { admin, org } = await fixture();
    const user = newUser();
    const { code: invitationCode } = await invite(org, admin);
    const results = await Promise.all(
      Array.from({ length: 4 }, () => accept(user, invitationCode)),
    );
    assert.equal(
      results.filter((r) => r.status === 200).length,
      1,
      JSON.stringify(results.map((r) => [r.status, r.json])),
    );
    for (const r of results.filter((x) => x.status !== 200)) {
      // Losers see the used code (404), or a retryable 503 when serialization retries run out.
      assert.ok(
        (r.status === 404 && code(r) === "INVITATION_INVALID") ||
          r.status === 503,
        JSON.stringify([r.status, r.json]),
      );
    }
    assert.equal(
      await count(
        "SELECT count(*)::int AS n FROM organization.membership WHERE organization_id = $1 AND user_id = $2",
        [org, user],
      ),
      1,
    );
    assert.equal(await memberEvents(org, user, "ADDED"), 1);
  });

  test("deadline: an expired invitation fails with the stable INVITATION_INVALID, is marked EXPIRED and adds no membership or event", async () => {
    const { admin, org } = await fixture();
    const user = newUser();
    const { code: invitationCode, invitationId } = await invite(org, admin);
    await h.admin.query(
      "UPDATE organization.invitation SET expires_at = now() - interval '1 minute' WHERE id = $1",
      [invitationId],
    );
    const r = await accept(user, invitationCode);
    assert.equal(r.status, 404);
    assert.equal(code(r), "INVITATION_INVALID");
    const inv = await h.admin.query(
      "SELECT status::text AS status FROM organization.invitation WHERE id = $1",
      [invitationId],
    );
    assert.equal(inv.rows[0]?.["status"], "EXPIRED");
    assert.equal(
      await count(
        "SELECT count(*)::int AS n FROM organization.membership WHERE organization_id = $1 AND user_id = $2",
        [org, user],
      ),
      0,
    );
    assert.equal(await memberEvents(org, user, "ADDED"), 0);
    // Repeating the attempt keeps the same outcome.
    const again = await accept(user, invitationCode);
    assert.equal(again.status, 404);
    assert.equal(code(again), "INVITATION_INVALID");
  });

  test("invalid state and actor: a used or revoked invitation cannot be revoked again, staff cannot invite or revoke", async () => {
    const staff = newUser();
    const { admin, org } = await fixture([[staff, "DONOR_STAFF"]]);
    const { invitationId } = await invite(org, admin);
    const path = `${invitationsPath(org)}/${invitationId}`;

    const asStaff = await app.call(staff, "DELETE", path);
    assert.equal(asStaff.status, 403);
    assert.equal(code(asStaff), "FORBIDDEN");
    assert.equal(
      (
        await app.call(staff, "POST", invitationsPath(org), {
          role: "DONOR_STAFF",
        })
      ).status,
      403,
    );

    assert.equal((await app.call(admin, "DELETE", path)).status, 200);
    const before = await footprint(h, org, actors);
    for (let i = 0; i < 2; i += 1) {
      const again = await app.call(admin, "DELETE", path);
      assert.equal(again.status, 409);
      assert.equal(code(again), "INVALID_STATE_TRANSITION");
    }
    assert.deepEqual(await footprint(h, org, actors), before);
  });

  test("invalid state: an existing member accepting gets 409 MEMBERSHIP_ALREADY_EXISTS and no second membership", async () => {
    const { admin, org } = await fixture();
    const { code: invitationCode } = await invite(org, admin);
    const before = await footprint(h, org, [admin]);
    const r = await accept(admin, invitationCode);
    assert.equal(r.status, 409);
    assert.equal(code(r), "MEMBERSHIP_ALREADY_EXISTS");
    assert.equal(
      (await footprint(h, org, [admin])).memberships,
      before.memberships,
    );
  });

  test("AC-032: a repeated role change is idempotent: one history row, one event, one audit row", async () => {
    const staff = newUser();
    const { admin, org, ids } = await fixture([[staff, "DONOR_STAFF"]]);
    const path = `${membersPath(org)}/${ids[staff]}`;
    const change = () =>
      app.call(admin, "PATCH", path, { role: "DONOR_ADMIN" });

    const first = await change();
    assert.equal(first.status, 200, JSON.stringify(first.json));
    assert.equal(first.json["role"], "DONOR_ADMIN");
    const before = await footprint(h, org, [admin, staff]);

    for (let i = 0; i < 3; i += 1) {
      const again = await change();
      assert.equal(again.status, 200, JSON.stringify(again.json));
      assert.equal(again.json["role"], "DONOR_ADMIN");
    }
    assert.deepEqual(await footprint(h, org, [admin, staff]), before);
    assert.equal(await memberEvents(org, staff, "ROLE_CHANGED"), 1);
    assert.equal(
      await count(
        "SELECT count(*)::int AS n FROM organization.membership_history WHERE membership_id = $1 AND action = 'ROLE_CHANGED'",
        [ids[staff]],
      ),
      1,
    );
    assert.equal(
      await count(
        "SELECT count(*)::int AS n FROM organization.audit_event WHERE actor = $1 AND action = 'membership.role_change' AND outcome = 'SUCCESS'",
        [admin],
      ),
      1,
    );
  });

  test("repeated removal: the second removal is 404, adds no history, event or audit row, and the member stays out", async () => {
    const staff = newUser();
    const { admin, org, ids } = await fixture([[staff, "DONOR_STAFF"]]);
    const path = `${membersPath(org)}/${ids[staff]}`;
    const first = await app.call(admin, "DELETE", path);
    assert.equal(first.status, 200, JSON.stringify(first.json));
    const before = await footprint(h, org, [admin, staff]);

    for (let i = 0; i < 2; i += 1) {
      const again = await app.call(admin, "DELETE", path);
      assert.equal(again.status, 404);
      assert.equal(code(again), "NOT_FOUND");
    }
    // A removed member can no longer use the organization, and a role change on them is 404.
    assert.equal((await app.call(staff, "GET", membersPath(org))).status, 404);
    assert.equal(
      (await app.call(admin, "PATCH", path, { role: "DONOR_ADMIN" })).status,
      404,
    );
    assert.deepEqual(await footprint(h, org, [admin, staff]), before);
    assert.equal(await memberEvents(org, staff, "REMOVED"), 1);
  });

  test("invalid actor and state: staff cannot change roles (403 FORBIDDEN); the last admin cannot be demoted (409 LAST_ADMIN_PROTECTED); a suspended organization refuses writes", async () => {
    const staff = newUser();
    const { admin, org, ids } = await fixture([[staff, "DONOR_STAFF"]]);
    const adminId = (
      await h.admin.query(
        "SELECT id FROM organization.membership WHERE organization_id = $1 AND user_id = $2",
        [org, admin],
      )
    ).rows[0]?.["id"] as string;
    const before = await footprint(h, org, [admin, staff]);

    const byStaff = await app.call(
      staff,
      "PATCH",
      `${membersPath(org)}/${ids[staff]}`,
      {
        role: "DONOR_ADMIN",
      },
    );
    assert.equal(byStaff.status, 403);
    assert.equal(code(byStaff), "FORBIDDEN");

    for (let i = 0; i < 2; i += 1) {
      const demote = await app.call(
        admin,
        "PATCH",
        `${membersPath(org)}/${adminId}`,
        {
          role: "DONOR_STAFF",
        },
      );
      assert.equal(demote.status, 409);
      assert.equal(code(demote), "LAST_ADMIN_PROTECTED");
    }
    assert.deepEqual(await footprint(h, org, [admin, staff]), before);

    await h.admin.query(
      "UPDATE organization.organization SET status = 'SUSPENDED', status_before_suspension = 'PENDING' WHERE id = $1",
      [org],
    );
    const suspended = await app.call(
      admin,
      "PATCH",
      `${membersPath(org)}/${ids[staff]}`,
      {
        role: "DONOR_ADMIN",
      },
    );
    assert.equal(suspended.status, 403);
    assert.equal(code(suspended), "ORGANIZATION_SUSPENDED");
    assert.deepEqual(await footprint(h, org, [admin, staff]), before);
  });
});
