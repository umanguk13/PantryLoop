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

// PL-003 task 15.3. AC-016, AC-017, FR-081, FR-085, FR-086, EVT-008 through the composed app:
// repeated approve, suspend and reactivate create no duplicate history, event or audit row, and
// every invalid actor or state transition fails with a stable code.

type OrgStatus = "PENDING" | "VERIFIED" | "REJECTED" | "SUSPENDED";
const STATUSES: readonly OrgStatus[] = [
  "PENDING",
  "VERIFIED",
  "REJECTED",
  "SUSPENDED",
];
const REASON = "Registration number could not be matched";

describe("lifecycle: status and verification", { skip: SKIP_REASON }, () => {
  let h: Harness;
  let app: LifecycleApp;
  const reviewer = randomUUID();
  const reviewer2 = randomUUID();
  const plainUser = randomUUID();
  const actors: string[] = [reviewer, reviewer2, plainUser];

  before(async () => {
    h = await createHarness();
    app = await startLifecycleApp(h);
    for (const user of [reviewer, reviewer2]) {
      await h.admin.query(
        "INSERT INTO organization.platform_role_assignment (user_id, role) VALUES ($1, 'PLATFORM_ADMIN')",
        [user],
      );
    }
  });
  after(async () => {
    await app?.close();
    if (h !== undefined) await cleanupLifecycle(h, actors);
    await h?.close();
  });

  const code = (r: Reply): string | undefined => r.json["error"]?.code;
  const rows = async (sql: string, args: unknown[] = []) =>
    (await h.admin.query(sql, args)).rows;
  const count = async (sql: string, args: unknown[]): Promise<number> =>
    (await rows(sql, args))[0]?.["n"] as number;
  const orgRow = async (id: string) =>
    (
      await rows(
        "SELECT status, aggregate_version FROM organization.organization WHERE id = $1",
        [id],
      )
    )[0] as { status: string; aggregate_version: number };
  const events = (org: string, type: string) =>
    count(
      "SELECT count(*)::int AS n FROM organization.outbox WHERE payload->>'aggregateId' = $1 AND event_type = $2",
      [org, type],
    );
  const auditCount = (actor: string, action: string, resource?: string) =>
    count(
      "SELECT count(*)::int AS n FROM organization.audit_event WHERE actor = $1 AND action = $2 AND outcome = 'SUCCESS' AND ($3::text IS NULL OR resource = $3)",
      [actor, action, resource ?? null],
    );

  async function newAdmin(): Promise<string> {
    const id = randomUUID();
    actors.push(id);
    return id;
  }

  /** A PENDING organization (type NGO) whose first admin is returned. */
  async function ngo(): Promise<{ admin: string; org: string }> {
    const admin = await newAdmin();
    const org = await h.newOrganization(admin, "NGO");
    return { admin, org };
  }

  const casesPath = (org: string) =>
    `/api/v1/organizations/${org}/verification-cases`;
  const review = (
    action: "start-review" | "approve" | "reject",
    caseId: string,
    sub: string,
  ) =>
    app.call(
      sub,
      "POST",
      `/api/v1/verification-cases/${caseId}/${action}`,
      action === "reject" ? { reason: REASON } : undefined,
    );

  /** A SUBMITTED case with its document, ready for review. */
  async function submitted(): Promise<{
    admin: string;
    org: string;
    caseId: string;
  }> {
    const { admin, org } = await ngo();
    const opened = await app.call(admin, "POST", casesPath(org));
    assert.equal(opened.status, 201, JSON.stringify(opened.json));
    const caseId = opened.json["id"] as string;
    const up = await app.uploadDocument(org, caseId, admin);
    assert.equal(up.status, 201, JSON.stringify(up.json));
    const sent = await app.call(
      admin,
      "POST",
      `${casesPath(org)}/${caseId}/submit`,
    );
    assert.equal(sent.status, 200, JSON.stringify(sent.json));
    return { admin, org, caseId };
  }
  async function inReview() {
    const s = await submitted();
    const started = await review("start-review", s.caseId, reviewer);
    assert.equal(started.status, 200, JSON.stringify(started.json));
    return s;
  }

  test("AC-014 / FR-081: a repeated approve is 409 INVALID_STATE_TRANSITION and adds no history, event or audit row", async () => {
    const { org, caseId } = await inReview();
    const approved = await review("approve", caseId, reviewer);
    assert.equal(approved.status, 200, JSON.stringify(approved.json));
    const before = await footprint(h, org, actors);
    const version = (await orgRow(org)).aggregate_version;

    for (const again of [
      await review("approve", caseId, reviewer),
      await review("approve", caseId, reviewer),
      await review("reject", caseId, reviewer),
      await review("start-review", caseId, reviewer),
    ]) {
      assert.equal(again.status, 409, JSON.stringify(again.json));
      assert.equal(code(again), "INVALID_STATE_TRANSITION");
    }
    assert.deepEqual(await footprint(h, org, actors), before);
    assert.equal((await orgRow(org)).aggregate_version, version);
    assert.equal(await events(org, "OrganizationVerified"), 1);
    assert.equal(await events(org, "OrganizationRejected"), 0);
    // Start review and the approval are the only two decision audit rows.
    assert.equal(
      await auditCount(
        reviewer,
        "verification.decision",
        `verification_case:${caseId}`,
      ),
      2,
    );
    assert.equal(
      await count(
        "SELECT count(*)::int AS n FROM organization.audit_event WHERE actor = $1 AND action = 'verification.decision' AND metadata->>'decision' = 'APPROVED' AND resource = $2",
        [reviewer, `verification_case:${caseId}`],
      ),
      1,
    );
    assert.equal(before.statusHistory, 1);
  });

  test("AC-016: two racing decisions commit one and answer the other 409 INVALID_STATE_TRANSITION", async () => {
    const { org, caseId } = await inReview();
    const results = await Promise.all([
      review("approve", caseId, reviewer),
      review("reject", caseId, reviewer),
    ]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
    const loser = results.find((r) => r.status === 409) as Reply;
    assert.equal(code(loser), "INVALID_STATE_TRANSITION");
    assert.equal(
      await count(
        "SELECT count(*)::int AS n FROM organization.status_history WHERE organization_id = $1",
        [org],
      ),
      1,
    );
    assert.equal(
      (await events(org, "OrganizationVerified")) +
        (await events(org, "OrganizationRejected")),
      1,
    );
  });

  test("invalid actor: non-admin, non-reviewer and member-reviewer decisions fail with FORBIDDEN and change nothing", async () => {
    const { admin, org, caseId } = await inReview();
    const before = await footprint(h, org, actors);
    const asPlain = await review("approve", caseId, plainUser);
    assert.equal(asPlain.status, 403);
    const asOrgAdmin = await review("approve", caseId, admin);
    assert.equal(asOrgAdmin.status, 403);
    const asOtherReviewer = await review("approve", caseId, reviewer2);
    assert.equal(asOtherReviewer.status, 403);
    assert.equal(code(asOtherReviewer), "FORBIDDEN");
    assert.equal((await orgRow(org)).status, "PENDING");
    assert.equal(
      (await footprint(h, org, actors)).statusHistory,
      before.statusHistory,
    );
    assert.equal(await events(org, "OrganizationVerified"), 0);
  });

  test("a decision before review starts is 409 INVALID_STATE_TRANSITION", async () => {
    const { org, caseId } = await submitted();
    const r = await review("approve", caseId, reviewer);
    assert.equal(r.status, 409);
    assert.equal(code(r), "INVALID_STATE_TRANSITION");
    assert.equal((await orgRow(org)).status, "PENDING");
  });

  test("AC-018: repeated suspend and reactivate are 409 INVALID_STATE_TRANSITION and add no history, event or audit row", async () => {
    const { org } = await ngo();
    await h.admin.query(
      "UPDATE organization.organization SET status = 'VERIFIED' WHERE id = $1",
      [org],
    );
    const path = (a: string) => `/api/v1/organizations/${org}/${a}`;
    const act = (a: "suspend" | "reactivate") =>
      app.call(reviewer, "POST", path(a), { reason: "policy review" });

    assert.equal((await act("suspend")).status, 200);
    const afterSuspend = await footprint(h, org, actors);
    for (let i = 0; i < 2; i += 1) {
      const again = await act("suspend");
      assert.equal(again.status, 409);
      assert.equal(code(again), "INVALID_STATE_TRANSITION");
    }
    assert.deepEqual(await footprint(h, org, actors), afterSuspend);
    assert.equal(await events(org, "OrganizationSuspended"), 1);

    assert.equal((await act("reactivate")).status, 200);
    const afterReactivate = await footprint(h, org, actors);
    for (let i = 0; i < 2; i += 1) {
      const again = await act("reactivate");
      assert.equal(again.status, 409);
      assert.equal(code(again), "INVALID_STATE_TRANSITION");
    }
    assert.deepEqual(await footprint(h, org, actors), afterReactivate);
    assert.equal(await events(org, "OrganizationReactivated"), 1);
    assert.equal((await orgRow(org)).status, "VERIFIED");
    assert.equal(afterReactivate.statusHistory, 2);
  });

  test("invalid actor: an organization admin and an outsider cannot suspend or reactivate", async () => {
    const { admin, org } = await ngo();
    const before = await footprint(h, org, actors);
    for (const who of [admin, plainUser]) {
      for (const action of ["suspend", "reactivate"]) {
        const r = await app.call(
          who,
          "POST",
          `/api/v1/organizations/${org}/${action}`,
          { reason: "x" },
        );
        assert.equal(r.status, 403, `${who} ${action}`);
      }
    }
    assert.deepEqual(await footprint(h, org, actors), before);
    assert.equal((await orgRow(org)).status, "PENDING");
  });

  test("AC-017 / FR-086: of every status pair via suspend and reactivate, exactly the allowed transitions succeed", async () => {
    // Allowed: PENDING->SUSPENDED, VERIFIED->SUSPENDED, SUSPENDED->(status held before suspension).
    for (const from of STATUSES) {
      const { org } = await ngo();
      await h.admin.query(
        "UPDATE organization.organization SET status = $2::organization.organization_status, status_before_suspension = $3::organization.organization_status WHERE id = $1",
        [org, from, from === "SUSPENDED" ? "VERIFIED" : null],
      );
      const suspend = await app.call(
        reviewer,
        "POST",
        `/api/v1/organizations/${org}/suspend`,
        { reason: "sweep" },
      );
      const canSuspend = from === "PENDING" || from === "VERIFIED";
      assert.equal(
        suspend.status,
        canSuspend ? 200 : 409,
        `suspend from ${from}`,
      );
      if (!canSuspend) assert.equal(code(suspend), "INVALID_STATE_TRANSITION");

      // Reactivate from the state now held: only SUSPENDED may leave through it.
      const reactivate = await app.call(
        reviewer,
        "POST",
        `/api/v1/organizations/${org}/reactivate`,
        { reason: "sweep" },
      );
      const canReactivate =
        from === "PENDING" || from === "VERIFIED" || from === "SUSPENDED";
      assert.equal(
        reactivate.status,
        canReactivate ? 200 : 409,
        `reactivate after ${from}`,
      );
      if (!canReactivate)
        assert.equal(code(reactivate), "INVALID_STATE_TRANSITION");
      const expected =
        from === "REJECTED"
          ? "REJECTED"
          : from === "SUSPENDED"
            ? "VERIFIED"
            : from;
      assert.equal((await orgRow(org)).status, expected, `final from ${from}`);
    }
  });

  test("AC-017 / FR-085: approve and reject from every organization status permit PENDING only; SUSPENDED reports ORGANIZATION_SUSPENDED", async () => {
    for (const action of ["approve", "reject"] as const) {
      for (const status of STATUSES) {
        const { org, caseId } = await inReview();
        await h.admin.query(
          "UPDATE organization.organization SET status = $2::organization.organization_status, status_before_suspension = $3::organization.organization_status WHERE id = $1",
          [org, status, status === "SUSPENDED" ? "PENDING" : null],
        );
        const r = await review(action, caseId, reviewer);
        const label = `${action} with organization ${status}`;
        if (status === "PENDING") {
          assert.equal(r.status, 200, `${label}: ${JSON.stringify(r.json)}`);
        } else if (status === "SUSPENDED") {
          assert.equal(r.status, 403, label);
          assert.equal(code(r), "ORGANIZATION_SUSPENDED", label);
        } else {
          assert.equal(r.status, 409, label);
          assert.equal(code(r), "INVALID_STATE_TRANSITION", label);
        }
        if (status !== "PENDING") {
          assert.equal((await orgRow(org)).status, status, label);
          assert.equal(
            await count(
              "SELECT count(*)::int AS n FROM organization.status_history WHERE organization_id = $1",
              [org],
            ),
            0,
            label,
          );
        }
      }
    }
  });
});
