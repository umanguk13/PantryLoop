import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { SKIP_REASON } from "./integration/db.ts";
import {
  createMembershipApp,
  type MembershipApp,
} from "./support/membership-app.ts";

// PL-003 task 9.3 (members half). AC-008 to AC-010, FR-041, FR-053 on the real database.

const ALL_ROLES = [
  "DONOR_ADMIN",
  "DONOR_STAFF",
  "NGO_ADMIN",
  "NGO_STAFF",
  "DELIVERY_ADMIN",
  "DELIVERY_OPERATOR",
  "PLATFORM_ADMIN",
] as const;

describe("members (real database)", { skip: SKIP_REASON }, () => {
  let app: MembershipApp;

  before(async () => {
    app = await createMembershipApp();
  });
  after(async () => {
    await app?.close();
  });

  test("AC-008: every incompatible role is rejected on role change, for staff and for admin targets, and nothing changes", async () => {
    for (const type of ["DONOR", "NGO"] as const) {
      const prefix = `${type}_`;
      const admin = app.user(`rc-${type}-admin`);
      const second = app.user(`rc-${type}-second`);
      const staff = app.user(`rc-${type}-staff`);
      const { orgId, ids } = await app.fixture(
        admin,
        [
          [second, `${prefix}ADMIN` as "DONOR_ADMIN"],
          [staff, `${prefix}STAFF` as "DONOR_STAFF"],
        ],
        type,
      );
      for (const target of [staff, second]) {
        for (const role of ALL_ROLES.filter((r) => !r.startsWith(prefix))) {
          const r = await app.call(
            "PATCH",
            `/api/v1/organizations/${orgId}/members/${ids[target]}`,
            admin,
            { role },
          );
          assert.equal(r.status, 422, `${type} x ${role}: ${r.raw}`);
          assert.equal(
            r.json.error?.code,
            "ROLE_INCOMPATIBLE_WITH_ORGANIZATION_TYPE",
          );
        }
      }
      assert.equal(
        await app.count(
          "SELECT count(*)::int AS n FROM organization.membership_history WHERE organization_id = $1",
          [orgId],
        ),
        0,
      );
      const roles = await app.h.admin.query(
        "SELECT user_id, role::text AS role FROM organization.membership WHERE organization_id = $1 ORDER BY user_id",
        [orgId],
      );
      const byUser = Object.fromEntries(
        roles.rows.map((x) => [x["user_id"] as string, x["role"] as string]),
      );
      assert.equal(byUser[admin], `${prefix}ADMIN`);
      assert.equal(byUser[second], `${prefix}ADMIN`);
      assert.equal(byUser[staff], `${prefix}STAFF`);
    }
  });

  test("AC-008: compatible role changes are accepted for both organization types", async () => {
    for (const type of ["DONOR", "NGO"] as const) {
      const prefix = `${type}_`;
      const admin = app.user(`ok-${type}-admin`);
      const staff = app.user(`ok-${type}-staff`);
      const { orgId, ids } = await app.fixture(
        admin,
        [[staff, `${prefix}STAFF` as "DONOR_STAFF"]],
        type,
      );
      const r = await app.call(
        "PATCH",
        `/api/v1/organizations/${orgId}/members/${ids[staff]}`,
        admin,
        { role: `${prefix}ADMIN` },
      );
      assert.equal(r.status, 200, r.raw);
      assert.equal(r.json.role, `${prefix}ADMIN`);
    }
  });

  test("AC-010: a removed member's next request fails, for reads and for writes", async () => {
    const admin = app.user("rm-admin");
    const second = app.user("rm-second");
    const { orgId, ids } = await app.fixture(admin, [[second, "DONOR_ADMIN"]]);
    const members = `/api/v1/organizations/${orgId}/members`;
    assert.equal((await app.call("GET", members, second)).status, 200);

    const removed = await app.call(
      "DELETE",
      `${members}/${ids[second]}`,
      admin,
    );
    assert.equal(removed.status, 200, removed.raw);

    const read = await app.call("GET", members, second);
    assert.equal(read.status, 404);
    const write = await app.call("PATCH", `${members}/${ids[admin]}`, second, {
      role: "DONOR_STAFF",
    });
    assert.equal(write.status, 404);
    const invite = await app.call(
      "POST",
      `/api/v1/organizations/${orgId}/invitations`,
      second,
      { role: "DONOR_STAFF" },
    );
    assert.equal(invite.status, 404);
    assert.equal(
      await app.count(
        "SELECT count(*)::int AS n FROM organization.membership WHERE organization_id = $1 AND status = 'ACTIVE'",
        [orgId],
      ),
      1,
    );
  });

  test("AC-010: a member who left, then was re-invited, regains access only through the new membership", async () => {
    const admin = app.user("rj-admin");
    const user = app.user("rj-user");
    const { orgId } = await app.fixture(admin, [[user, "DONOR_STAFF"]]);
    const members = `/api/v1/organizations/${orgId}/members`;
    assert.equal(
      (await app.call("POST", `${members}/me/leave`, user)).status,
      200,
    );
    assert.equal((await app.call("GET", members, user)).status, 404);
    const { code } = await app.invite(orgId, admin, "DONOR_STAFF");
    assert.equal((await app.accept(user, code)).status, 200);
    assert.equal((await app.call("GET", members, user)).status, 200);
  });

  test("AC-009: the last remaining admin is protected after the other admin is removed", async () => {
    const admin = app.user("la-admin");
    const second = app.user("la-second");
    const { orgId, ids } = await app.fixture(admin, [[second, "DONOR_ADMIN"]]);
    const members = `/api/v1/organizations/${orgId}/members`;
    assert.equal(
      (await app.call("DELETE", `${members}/${ids[second]}`, admin)).status,
      200,
    );
    const demote = await app.call("PATCH", `${members}/${ids[admin]}`, admin, {
      role: "DONOR_STAFF",
    });
    assert.equal(demote.status, 409);
    assert.equal(demote.json.error?.code, "LAST_ADMIN_PROTECTED");
  });
});
