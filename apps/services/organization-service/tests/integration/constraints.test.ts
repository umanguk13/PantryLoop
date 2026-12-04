import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  RT_URL,
  SKIP_REASON,
  UNIQUE_VIOLATION,
  connect,
  sqlState,
  type DbClient,
} from "./db.ts";

// PL-003 task 3.4. Covers FR-042 (one ACTIVE membership per organization and user) and FR-070 (one open
// verification case per organization). Runs as organization_rt, which has DML on these mutable tables.
// Every test creates its own organization with a random id and deletes it (and its children) afterwards.

describe("organization database constraints", { skip: SKIP_REASON }, () => {
  let admin: DbClient;
  const created: string[] = [];

  async function newOrganization(): Promise<string> {
    const id = randomUUID();
    await admin.query(
      `INSERT INTO organization.organization (id, organization_type, updated_at)
       VALUES ($1, 'DONOR', now())`,
      [id],
    );
    created.push(id);
    return id;
  }

  async function cleanup(ids: string[]): Promise<void> {
    for (const id of ids) {
      await admin.query(
        "DELETE FROM organization.membership WHERE organization_id = $1",
        [id],
      );
      await admin.query(
        "DELETE FROM organization.verification_case WHERE organization_id = $1",
        [id],
      );
      await admin.query("DELETE FROM organization.organization WHERE id = $1", [
        id,
      ]);
    }
  }

  before(async () => {
    admin = await connect(RT_URL as string);
  });
  after(async () => {
    try {
      await cleanup(created);
    } finally {
      await admin?.end();
    }
  });

  const insertMembership = (
    c: DbClient,
    org: string,
    user: string,
    status = "ACTIVE",
  ) =>
    c.query(
      `INSERT INTO organization.membership (organization_id, user_id, role, status)
       VALUES ($1, $2, 'DONOR_ADMIN', $3::organization.membership_status)`,
      [org, user, status],
    );

  const insertCase = (org: string, attempt: number, status: string) =>
    admin.query(
      `INSERT INTO organization.verification_case (organization_id, attempt_number, status)
       VALUES ($1, $2, $3::organization.verification_case_status)`,
      [org, attempt, status],
    );

  test("two concurrent inserts of an ACTIVE membership for one pair: exactly one succeeds", async () => {
    const org = await newOrganization();
    const user = `user-${randomUUID()}`;
    const [a, b] = await Promise.all([
      connect(RT_URL as string),
      connect(RT_URL as string),
    ]);
    try {
      const results = await Promise.allSettled([
        insertMembership(a, org, user),
        insertMembership(b, org, user),
      ]);
      const ok = results.filter((r) => r.status === "fulfilled");
      const failed = results.filter(
        (r): r is PromiseRejectedResult => r.status === "rejected",
      );
      assert.equal(ok.length, 1, "exactly one insert succeeds");
      assert.equal(failed.length, 1);
      assert.equal(
        (failed[0]?.reason as { code?: string }).code,
        UNIQUE_VIOLATION,
      );
      const count = await admin.query(
        "SELECT count(*)::int AS n FROM organization.membership WHERE organization_id = $1 AND user_id = $2 AND status = 'ACTIVE'",
        [org, user],
      );
      assert.equal(count.rows[0]?.["n"], 1);
    } finally {
      await a.end();
      await b.end();
    }
  });

  test("a REMOVED membership does not block a new ACTIVE one for the same pair", async () => {
    const org = await newOrganization();
    const user = `user-${randomUUID()}`;
    await insertMembership(admin, org, user, "REMOVED");
    await insertMembership(admin, org, user, "ACTIVE");
    assert.equal(
      await sqlState(
        admin,
        `INSERT INTO organization.membership (organization_id, user_id, role)
       VALUES ('${org}', '${user}', 'DONOR_STAFF')`,
      ),
      UNIQUE_VIOLATION,
    );
  });

  test("a second open verification case for one organization is rejected", async () => {
    const org = await newOrganization();
    await insertCase(org, 1, "DRAFT");
    for (const [attempt, status] of [
      [2, "DRAFT"],
      [3, "SUBMITTED"],
      [4, "IN_REVIEW"],
    ] as const) {
      const state = await sqlState(
        admin,
        `INSERT INTO organization.verification_case (organization_id, attempt_number, status)
         VALUES ('${org}', ${attempt}, '${status}')`,
      );
      assert.equal(state, UNIQUE_VIOLATION, `attempt ${attempt} ${status}`);
    }
  });

  test("a new case is allowed once the previous one is closed, and other organizations are unaffected", async () => {
    const org = await newOrganization();
    await insertCase(org, 1, "REJECTED");
    await insertCase(org, 2, "DRAFT");
    const other = await newOrganization();
    await insertCase(other, 1, "DRAFT");
  });
});
