import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { SKIP_REASON } from "../integration/db.ts";
import {
  TEST_POLICY,
  code,
  createVerificationApp,
  type Reply,
  type VerificationApp,
} from "../support/verification-app.ts";

// PL-003 task 10.5, concurrency: AC-016, FR-081. Two decisions racing on one case commit exactly one.

describe("concurrent verification decisions", { skip: SKIP_REASON }, () => {
  let app: VerificationApp;
  before(async () => {
    app = await createVerificationApp();
    app.policy = TEST_POLICY;
  });
  after(async () => {
    await app?.close();
  });

  test("AC-016: approve racing reject (and same-action pairs) commits one, repeated", async () => {
    for (let round = 0; round < 4; round += 1) {
      for (const pair of [
        ["approve", "reject"],
        ["reject", "approve"],
        ["approve", "approve"],
        ["reject", "reject"],
      ] as const) {
        const d = await app.submitted();
        assert.equal(
          (await app.review("start-review", d.caseId, app.reviewer)).status,
          200,
        );
        const results = await Promise.all(
          pair.map((action) => app.review(action, d.caseId, app.reviewer)),
        );
        assert.deepEqual(
          results.map((r) => r.status).sort(),
          [200, 409],
          JSON.stringify(results.map((r) => r.json)),
        );
        assert.equal(
          code(results.find((r) => r.status === 409) as Reply),
          "INVALID_STATE_TRANSITION",
        );
        const winner = results.find((r) => r.status === 200) as Reply;
        assert.equal(
          (await app.caseRow(d.caseId)).status,
          winner.json["status"],
        );
        assert.equal(
          await app.orgStatus(d.org),
          winner.json["organizationStatus"],
        );
        const decisions =
          (await app.events(d.org, "OrganizationVerified")).length +
          (await app.events(d.org, "OrganizationRejected")).length;
        assert.equal(decisions, 1, "exactly one decision event");
        assert.equal(
          (await app.history(d.org)).length,
          1,
          "exactly one status history row",
        );
        const audit = await app.rows(
          "SELECT count(*)::int AS n FROM organization.audit_event WHERE action = 'verification.decision' AND resource = $1 AND metadata->>'decision' IN ('APPROVED','REJECTED')",
          [`verification_case:${d.caseId}`],
        );
        assert.equal(audit[0]?.["n"], 1, "exactly one decision audit row");
      }
    }
  });

  test("two Platform_Admins racing start-review: one becomes the Reviewer, the other gets 409", async () => {
    for (let round = 0; round < 4; round += 1) {
      const d = await app.submitted();
      const results = await Promise.all([
        app.review("start-review", d.caseId, app.reviewer),
        app.review("start-review", d.caseId, app.reviewer2),
      ]);
      assert.deepEqual(
        results.map((r) => r.status).sort(),
        [200, 409],
        JSON.stringify(results.map((r) => r.json)),
      );
      const winner = results[0]?.status === 200 ? app.reviewer : app.reviewer2;
      assert.equal((await app.caseRow(d.caseId)).reviewer_user_id, winner);
    }
  });

  test("three simultaneous submits of one case commit exactly one", async () => {
    const d = await app.draft();
    const results = await Promise.all([
      app.submit(d.org, d.caseId, d.admin),
      app.submit(d.org, d.caseId, d.admin),
      app.submit(d.org, d.caseId, d.admin),
    ]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409, 409]);
    assert.equal((await app.events(d.org, "VerificationSubmitted")).length, 1);
    assert.equal((await app.caseRow(d.caseId)).status, "SUBMITTED");
  });
});
