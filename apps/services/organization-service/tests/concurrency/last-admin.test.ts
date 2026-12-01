import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { SKIP_REASON } from "../integration/db.ts";
import {
  createMembershipApp,
  type MembershipApp,
} from "../support/membership-app.ts";

// PL-003 task 9.3. Concurrency: last-admin protection under simultaneous changes (AC-009, FR-053).

describe("concurrent last-admin protection", { skip: SKIP_REASON }, () => {
  let app: MembershipApp;

  before(async () => {
    app = await createMembershipApp();
  });
  after(async () => {
    await app?.close();
  });

  const activeAdmins = (orgId: string): Promise<number> =>
    app.count(
      "SELECT count(*)::int AS n FROM organization.membership WHERE organization_id = $1 AND status = 'ACTIVE' AND role::text LIKE '%\\_ADMIN'",
      [orgId],
    );

  test("two simultaneous demotions of the only two admins leave exactly one admin, repeated", async () => {
    for (let round = 0; round < 5; round += 1) {
      const a = app.user(`ld-${round}-a`);
      const b = app.user(`ld-${round}-b`);
      const { orgId, ids } = await app.fixture(a, [[b, "DONOR_ADMIN"]]);
      const path = (id: string | undefined) =>
        `/api/v1/organizations/${orgId}/members/${id}`;

      // Each admin demotes themselves, so both requests are authorised when they start.
      const results = await Promise.all([
        app.call("PATCH", path(ids[a]), a, { role: "DONOR_STAFF" }),
        app.call("PATCH", path(ids[b]), b, { role: "DONOR_STAFF" }),
      ]);

      assert.deepEqual(
        results.map((r) => r.status).sort(),
        [200, 409],
        JSON.stringify(results.map((r) => r.raw)),
      );
      assert.equal(
        results.find((r) => r.status === 409)?.json.error?.code,
        "LAST_ADMIN_PROTECTED",
      );
      assert.equal(await activeAdmins(orgId), 1);
    }
  });

  test("simultaneous mutual demotion leaves exactly one admin and never two successes", async () => {
    for (let round = 0; round < 5; round += 1) {
      const a = app.user(`lm-${round}-a`);
      const b = app.user(`lm-${round}-b`);
      const { orgId, ids } = await app.fixture(a, [[b, "DONOR_ADMIN"]]);
      const path = (id: string | undefined) =>
        `/api/v1/organizations/${orgId}/members/${id}`;
      const results = await Promise.all([
        app.call("PATCH", path(ids[b]), a, { role: "DONOR_STAFF" }),
        app.call("PATCH", path(ids[a]), b, { role: "DONOR_STAFF" }),
      ]);
      assert.equal(results.filter((r) => r.status === 200).length, 1);
      assert.equal(await activeAdmins(orgId), 1);
    }
  });

  test("a removal racing a self-demotion of the other admin leaves exactly one admin", async () => {
    for (let round = 0; round < 5; round += 1) {
      const a = app.user(`lr-${round}-a`);
      const b = app.user(`lr-${round}-b`);
      const { orgId, ids } = await app.fixture(a, [[b, "DONOR_ADMIN"]]);
      const members = `/api/v1/organizations/${orgId}/members`;
      const results = await Promise.all([
        app.call("DELETE", `${members}/${ids[b]}`, a),
        app.call("PATCH", `${members}/${ids[a]}`, b, { role: "DONOR_STAFF" }),
      ]);
      assert.ok(
        results.some((r) => r.status === 200),
        JSON.stringify(results),
      );
      assert.equal(
        await activeAdmins(orgId),
        1,
        JSON.stringify(results.map((r) => r.raw)),
      );
    }
  });

  test("two admins leaving at once leave exactly one admin", async () => {
    const a = app.user("ll-a");
    const b = app.user("ll-b");
    const { orgId } = await app.fixture(a, [[b, "DONOR_ADMIN"]]);
    const path = `/api/v1/organizations/${orgId}/members/me/leave`;
    const results = await Promise.all([
      app.call("POST", path, a),
      app.call("POST", path, b),
    ]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
    assert.equal(await activeAdmins(orgId), 1);
  });
});
