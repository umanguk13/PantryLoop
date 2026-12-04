import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { hashInvitationCode } from "../src/modules/organization/application/manage-invitations.ts";
import { SKIP_REASON } from "./integration/db.ts";
import {
  HASH_SECRET,
  LIFETIME_SECONDS,
  createMembershipApp,
  type MembershipApp,
} from "./support/membership-app.ts";

// PL-003 task 9.3 (invitations half). AC-008, AC-011 to AC-013, FR-041, FR-050, SEC-006 on the
// real database, through the real router and unit of work.

const ALL_ROLES = [
  "DONOR_ADMIN",
  "DONOR_STAFF",
  "NGO_ADMIN",
  "NGO_STAFF",
  "DELIVERY_ADMIN",
  "DELIVERY_OPERATOR",
  "PLATFORM_ADMIN",
] as const;

describe("invitations (real database)", { skip: SKIP_REASON }, () => {
  let app: MembershipApp;

  before(async () => {
    app = await createMembershipApp();
  });
  after(async () => {
    await app?.close();
  });

  test("AC-008: every incompatible role is rejected at invitation creation and nothing is stored", async () => {
    for (const type of ["DONOR", "NGO"] as const) {
      const prefix = `${type}_`;
      const admin = app.user(`inc-${type}`);
      const { orgId } = await app.fixture(admin, [], type);
      for (const role of ALL_ROLES) {
        const r = await app.call(
          "POST",
          `/api/v1/organizations/${orgId}/invitations`,
          admin,
          { role },
        );
        if (role.startsWith(prefix)) {
          assert.equal(r.status, 201, `${type} x ${role}: ${r.raw}`);
        } else {
          assert.equal(r.status, 422, `${type} x ${role}`);
          assert.equal(
            r.json.error?.code,
            "ROLE_INCOMPATIBLE_WITH_ORGANIZATION_TYPE",
          );
        }
      }
      // Only the two compatible roles produced rows.
      assert.equal(
        await app.count(
          "SELECT count(*)::int AS n FROM organization.invitation WHERE organization_id = $1",
          [orgId],
        ),
        2,
      );
    }
  });

  test("AC-008: an invitation row with an incompatible role is rejected at acceptance and creates no membership", async () => {
    const admin = app.user("inj-admin");
    const user = app.user("inj-user");
    const { orgId } = await app.fixture(admin);
    const code = `Injected${randomUUID().replaceAll("-", "")}`;
    const inserted = await app.h.admin.query(
      "INSERT INTO organization.invitation (organization_id, role, code_hash, created_by_user_id, expires_at) VALUES ($1, 'NGO_STAFF', $2, $3, now() + interval '1 hour') RETURNING id",
      [orgId, hashInvitationCode(HASH_SECRET, code), admin],
    );
    const r = await app.accept(user, code);
    assert.equal(r.status, 422, r.raw);
    assert.equal(
      r.json.error?.code,
      "ROLE_INCOMPATIBLE_WITH_ORGANIZATION_TYPE",
    );
    assert.equal(
      await app.count(
        "SELECT count(*)::int AS n FROM organization.membership WHERE organization_id = $1 AND user_id = $2",
        [orgId, user],
      ),
      0,
    );
    const inv = await app.h.admin.query(
      "SELECT status::text AS status FROM organization.invitation WHERE id = $1",
      [inserted.rows[0]?.["id"]],
    );
    assert.equal(inv.rows[0]?.["status"], "PENDING");
  });

  test("AC-011 / FR-050: simultaneous acceptances of one code create one membership", async () => {
    const admin = app.user("race-admin");
    const { orgId } = await app.fixture(admin);
    const { code } = await app.invite(orgId, admin, "DONOR_STAFF");
    const a = app.user("race-a");
    const b = app.user("race-b");
    const results = await Promise.all([
      app.accept(a, code),
      app.accept(b, code),
    ]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 404]);
    assert.equal(
      results.find((r) => r.status === 404)?.json.error?.code,
      "INVITATION_INVALID",
    );
    assert.equal(
      await app.count(
        "SELECT count(*)::int AS n FROM organization.membership WHERE organization_id = $1 AND user_id IN ($2, $3)",
        [orgId, a, b],
      ),
      1,
    );
  });

  test("AC-012: an expired invitation is answered exactly like an unknown code and is stored EXPIRED", async () => {
    const admin = app.user("exp-admin");
    const user = app.user("exp-user");
    const { orgId } = await app.fixture(admin);
    const { code, invitationId } = await app.invite(
      orgId,
      admin,
      "DONOR_STAFF",
    );
    app.setClock(() => new Date(Date.now() + (LIFETIME_SECONDS + 60) * 1000));
    let expired;
    try {
      expired = await app.accept(user, code);
    } finally {
      app.setClock(() => new Date());
    }
    const unknown = await app.accept(user, "Q".repeat(32));
    assert.equal(expired.status, 404);
    assert.equal(expired.status, unknown.status);
    assert.equal(expired.json.error?.code, "INVITATION_INVALID");
    assert.deepEqual(
      { ...expired.json.error, correlationId: undefined },
      { ...unknown.json.error, correlationId: undefined },
    );
    const inv = await app.h.admin.query(
      "SELECT status::text AS status, accepted_by_user_id FROM organization.invitation WHERE id = $1",
      [invitationId],
    );
    assert.deepEqual(inv.rows, [
      { status: "EXPIRED", accepted_by_user_id: null },
    ]);
    assert.equal(
      await app.count(
        "SELECT count(*)::int AS n FROM organization.membership WHERE organization_id = $1 AND user_id = $2",
        [orgId, user],
      ),
      0,
    );
  });

  test("a SUSPENDED organization rejects acceptance with ORGANIZATION_SUSPENDED and the invitation stays usable", async () => {
    const admin = app.user("susp-admin");
    const user = app.user("susp-user");
    const { orgId } = await app.fixture(admin);
    const { code, invitationId } = await app.invite(
      orgId,
      admin,
      "DONOR_STAFF",
    );
    await app.h.admin.query(
      "UPDATE organization.organization SET status = 'SUSPENDED', status_before_suspension = 'PENDING' WHERE id = $1",
      [orgId],
    );
    const r = await app.accept(user, code);
    assert.equal(r.status, 403, r.raw);
    assert.equal(r.json.error?.code, "ORGANIZATION_SUSPENDED");
    assert.equal(
      await app.count(
        "SELECT count(*)::int AS n FROM organization.membership WHERE organization_id = $1 AND user_id = $2",
        [orgId, user],
      ),
      0,
    );
    const inv = await app.h.admin.query(
      "SELECT status::text AS status FROM organization.invitation WHERE id = $1",
      [invitationId],
    );
    assert.equal(inv.rows[0]?.["status"], "PENDING");

    await app.h.admin.query(
      "UPDATE organization.organization SET status = 'PENDING', status_before_suspension = NULL WHERE id = $1",
      [orgId],
    );
    assert.equal((await app.accept(user, code)).status, 200);
  });

  test("AC-013 / SEC-006: the plaintext code is in no table row, audit event or outbox payload, before or after acceptance", async () => {
    const admin = app.user("pt-admin");
    const user = app.user("pt-user");
    const { orgId } = await app.fixture(admin);
    const created = await app.call(
      "POST",
      `/api/v1/organizations/${orgId}/invitations`,
      admin,
      { role: "DONOR_STAFF" },
    );
    assert.equal(created.status, 201);
    const code = created.json.code as string;
    const hash = hashInvitationCode(HASH_SECRET, code);

    const scan = async (): Promise<void> => {
      const dumps = await app.h.admin.query(
        `SELECT 'invitation' AS t, i::text AS d FROM organization.invitation i WHERE organization_id = $1
         UNION ALL SELECT 'membership', m::text FROM organization.membership m WHERE organization_id = $1
         UNION ALL SELECT 'membership_history', x::text FROM organization.membership_history x WHERE organization_id = $1
         UNION ALL SELECT 'audit_event', a::text FROM organization.audit_event a WHERE actor = ANY($2::text[])
         UNION ALL SELECT 'outbox', o::text FROM organization.outbox o WHERE payload->>'aggregateId' = $3 OR payload->'payload'->>'actor' = ANY($2::text[])`,
        [orgId, [admin, user], orgId],
      );
      assert.ok(dumps.rows.length > 0);
      for (const row of dumps.rows) {
        assert.equal(
          (row["d"] as string).includes(code),
          false,
          `plaintext code found in ${String(row["t"])}`,
        );
      }
    };

    await scan();
    const stored = await app.h.admin.query(
      "SELECT code_hash FROM organization.invitation WHERE organization_id = $1",
      [orgId],
    );
    assert.equal(stored.rows[0]?.["code_hash"], hash);
    assert.notEqual(stored.rows[0]?.["code_hash"], code);

    const accepted = await app.accept(user, code);
    assert.equal(accepted.status, 200);
    assert.equal(accepted.raw.includes(code), false);
    await scan();

    const listed = await app.call(
      "GET",
      `/api/v1/organizations/${orgId}/invitations`,
      admin,
    );
    assert.equal(listed.raw.includes(code), false);
  });
});
