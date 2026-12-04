import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { SKIP_REASON } from "./db.ts";
import { createHarness, type Harness } from "./harness.ts";

// PL-003 task 4.7. SEC-004 (tenant isolation at the data layer) and NFR-006 with the real Prisma
// repositories: a scope for organization A never reads or changes rows that belong to organization B,
// even when the caller passes B's row identifiers.

describe("tenant-scoped repositories", { skip: SKIP_REASON }, () => {
  let h: Harness;
  let orgA: string;
  let orgB: string;
  let userA: string;
  let userB: string;
  let membershipB: string;

  before(async () => {
    h = await createHarness();
    userA = `${h.tag}-ua`;
    userB = `${h.tag}-ub`;
    orgA = await h.newOrganization(userA);
    orgB = await h.newOrganization(userB);
    membershipB = await h.uow.run(async ({ repositories }) => {
      const m = await repositories.memberships.findActiveForInternal(
        orgB,
        userB,
      );
      assert.ok(m);
      return m.id;
    });
  });
  after(async () => {
    await h?.close();
  });

  test("a scope for A reads A's own data", async () => {
    await h.uow.run(async ({ repositories }) => {
      const scope = h.scopeFor(orgA, userA);
      assert.equal(
        (await repositories.organizations.findById(scope))?.id,
        orgA,
      );
      assert.ok(await repositories.organizations.getPrivateProfile(scope));
      assert.equal(
        (await repositories.organizations.getOwnPublicProfile(scope))
          ?.organizationId,
        orgA,
      );
      const members = await repositories.memberships.listActive(scope);
      assert.deepEqual(
        members.map((m) => m.userId),
        [userA],
      );
    });
  });

  test("B's identifiers used with A's scope return nothing", async () => {
    await h.uow.run(async ({ repositories }) => {
      const scope = h.scopeFor(orgA, userA);
      const m = repositories.memberships;
      assert.equal(await m.findActiveById(scope, membershipB), null);
      assert.equal(await m.findActiveByUser(scope, userB), null);
      assert.ok(
        !(await m.listActive(scope)).some((x) => x.organizationId === orgB),
      );
      assert.deepEqual(await m.listHistory(scope), []);
    });
  });

  test("a scope for A cannot change or remove B's membership", async () => {
    await h.uow.run(async ({ repositories }) => {
      const scope = h.scopeFor(orgA, userA);
      assert.equal(
        await repositories.memberships.changeRole(
          scope,
          membershipB,
          "DONOR_STAFF",
        ),
        false,
      );
      assert.equal(
        await repositories.memberships.remove(scope, membershipB),
        false,
      );
    });
    const r = await h.admin.query(
      "SELECT role, status FROM organization.membership WHERE id = $1",
      [membershipB],
    );
    assert.deepEqual(r.rows[0], { role: "DONOR_ADMIN", status: "ACTIVE" });
  });

  test("a stale-version profile update under A's scope returns false and leaves B unchanged", async () => {
    await h.uow.run(async ({ repositories }) => {
      // A's scope with A's version: only A is touched.
      const scope = h.scopeFor(orgA, userA);
      const before = await repositories.organizations.findById(scope);
      assert.ok(before);
      assert.equal(
        await repositories.organizations.updatePublicProfile(
          scope,
          before.aggregateVersion + 99,
          { displayName: "x" },
        ),
        false,
      );
    });
    const r = await h.admin.query(
      "SELECT o.aggregate_version, p.display_name FROM organization.organization o JOIN organization.public_profile p ON p.organization_id = o.id WHERE o.id = $1",
      [orgB],
    );
    assert.equal(r.rows[0]?.["aggregate_version"], 1);
    assert.equal(r.rows[0]?.["display_name"], `Display ${h.tag}`);
  });

  test("a scope for an unknown organization finds nothing", async () => {
    await h.uow.run(async ({ repositories }) => {
      const scope = h.scopeFor(randomUUID(), userA);
      assert.equal(await repositories.organizations.findById(scope), null);
      assert.equal(
        await repositories.organizations.getPrivateProfile(scope),
        null,
      );
      assert.deepEqual(await repositories.memberships.listActive(scope), []);
    });
  });

  test("public read returns nothing for an organization that is not VERIFIED", async () => {
    await h.uow.run(async ({ repositories }) => {
      assert.equal(
        await repositories.organizations.getPublicProfileForPublic(orgB),
        null,
      );
    });
  });

  test("a new membership added under A's scope is invisible under B's scope", async () => {
    const extra = `${h.tag}-extra`;
    await h.uow.run(async ({ repositories }) => {
      await repositories.memberships.add(
        h.scopeFor(orgA, userA),
        extra,
        "DONOR_STAFF",
      );
    });
    await h.uow.run(async ({ repositories }) => {
      assert.equal(
        await repositories.memberships.findActiveByUser(
          h.scopeFor(orgB, userB),
          extra,
        ),
        null,
      );
      assert.ok(
        await repositories.memberships.findActiveByUser(
          h.scopeFor(orgA, userA),
          extra,
        ),
      );
    });
  });
});
