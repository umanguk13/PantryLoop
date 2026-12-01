import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { SKIP_REASON } from "../integration/db.ts";
import {
  createMembershipApp,
  type MembershipApp,
} from "../support/membership-app.ts";

// PL-003 task 9.3. Concurrency: simultaneous acceptances of one invitation code (AC-011, FR-050).

describe("concurrent invitation acceptance", { skip: SKIP_REASON }, () => {
  let app: MembershipApp;

  before(async () => {
    app = await createMembershipApp();
  });
  after(async () => {
    await app?.close();
  });

  test("two simultaneous acceptances with one code create exactly one membership, repeated", async () => {
    for (let round = 0; round < 5; round += 1) {
      const admin = app.user(`ia-${round}-admin`);
      const a = app.user(`ia-${round}-a`);
      const b = app.user(`ia-${round}-b`);
      const { orgId } = await app.fixture(admin);
      const { code, invitationId } = await app.invite(
        orgId,
        admin,
        "DONOR_STAFF",
      );

      const results = await Promise.all([
        app.accept(a, code),
        app.accept(b, code),
      ]);

      assert.deepEqual(
        results.map((r) => r.status).sort(),
        [200, 404],
        JSON.stringify(results.map((r) => r.raw)),
      );
      const loser = results.find((r) => r.status === 404);
      assert.equal(loser?.json.error?.code, "INVITATION_INVALID");
      assert.equal(
        await app.count(
          "SELECT count(*)::int AS n FROM organization.membership WHERE organization_id = $1 AND user_id IN ($2, $3)",
          [orgId, a, b],
        ),
        1,
      );
      const inv = await app.h.admin.query(
        "SELECT status::text AS status FROM organization.invitation WHERE id = $1",
        [invitationId],
      );
      assert.equal(inv.rows[0]?.["status"], "ACCEPTED");
      // One ADDED event for the single acceptance.
      assert.equal(
        await app.count(
          "SELECT count(*)::int AS n FROM organization.outbox WHERE payload->>'eventType' = 'MembershipChanged' AND payload->>'aggregateId' = $1 AND payload->'payload'->>'action' = 'ADDED' AND payload->'payload'->>'userId' IN ($2, $3)",
          [orgId, a, b],
        ),
        1,
      );
    }
  });

  test("the same user accepting one code twice at once creates one membership", async () => {
    const admin = app.user("same-admin");
    const user = app.user("same-user");
    const { orgId } = await app.fixture(admin);
    const { code } = await app.invite(orgId, admin, "DONOR_STAFF");
    const results = await Promise.all([
      app.accept(user, code),
      app.accept(user, code),
    ]);
    assert.equal(results.filter((r) => r.status === 200).length, 1);
    assert.ok(results.every((r) => [200, 404, 409].includes(r.status)));
    assert.equal(
      await app.count(
        "SELECT count(*)::int AS n FROM organization.membership WHERE organization_id = $1 AND user_id = $2",
        [orgId, user],
      ),
      1,
    );
  });
});
