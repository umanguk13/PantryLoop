import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { SKIP_REASON } from "./integration/db.ts";
import {
  REASON,
  TEST_POLICY,
  TYPE,
  TTL,
  casesPath,
  code,
  createVerificationApp,
  type VerificationApp,
} from "./support/verification-app.ts";
import { pdfBytes } from "./support/verification-fixtures.ts";

// PL-003 task 10.5 (workflow part): FR-070 to FR-097, AC-014, AC-015, AC-016, AC-033, AC-034.
// End to end against PostGIS through the real router. Detailed per-endpoint cases live in
// tests/integration/verification-*.test.ts; this file covers the whole flow and the cross-cutting
// guarantees (conflict of interest on every action, unset policy leaves nothing behind).

describe("verification workflow, end to end", { skip: SKIP_REASON }, () => {
  let app: VerificationApp;
  before(async () => {
    app = await createVerificationApp();
  });
  after(async () => {
    await app?.close();
  });

  test("AC-014 / AC-015 / FR-074: reject, resubmit as attempt 2, approve", async () => {
    app.policy = TEST_POLICY;
    const d = await app.submitted();
    assert.equal(await app.orgStatus(d.org), "PENDING");

    // Attempt 1: rejected with a reason.
    assert.equal(
      (await app.review("start-review", d.caseId, app.reviewer)).status,
      200,
    );
    const rejected = await app.review("reject", d.caseId, app.reviewer);
    assert.equal(rejected.status, 200, JSON.stringify(rejected.json));
    assert.equal(rejected.json["organizationStatus"], "REJECTED");
    assert.equal((await app.caseRow(d.caseId)).decision_reason, REASON);
    assert.equal(await app.orgStatus(d.org), "REJECTED");
    assert.equal((await app.events(d.org, "OrganizationRejected")).length, 1);

    // The Admin_Role member can read the reason; a rejected case cannot be decided again.
    const own = await app.call("GET", casesPath(d.org), d.admin);
    assert.equal(own.status, 200);
    assert.equal(own.json["items"][0]["decisionReason"], REASON);
    assert.equal(
      (await app.review("approve", d.caseId, app.reviewer)).status,
      409,
    );

    // Attempt 2: new case, new document, resubmit.
    const opened = await app.call("POST", casesPath(d.org), d.admin);
    assert.equal(opened.status, 201, JSON.stringify(opened.json));
    assert.equal(opened.json["attemptNumber"], 2);
    const second = opened.json["id"] as string;
    const up = await app.upload(d.org, second, d.admin, {
      bytes: pdfBytes(),
      type: "application/pdf",
    });
    assert.equal(up.status, 201, JSON.stringify(up.json));
    const resubmitted = await app.submit(d.org, second, d.admin);
    assert.equal(resubmitted.status, 200, JSON.stringify(resubmitted.json));
    assert.equal(resubmitted.json["organizationStatus"], "PENDING");
    assert.equal(await app.orgStatus(d.org), "PENDING");

    // Approve attempt 2 (a different Platform_Admin than the one who rejected attempt 1).
    assert.equal(
      (await app.review("start-review", second, app.reviewer2)).status,
      200,
    );
    const approved = await app.review("approve", second, app.reviewer2);
    assert.equal(approved.status, 200, JSON.stringify(approved.json));
    assert.equal(approved.json["organizationStatus"], "VERIFIED");
    assert.equal(await app.orgStatus(d.org), "VERIFIED");

    assert.deepEqual(
      (await app.history(d.org)).map(
        (r) => `${r["from_status"]}>${r["to_status"]}`,
      ),
      ["PENDING>REJECTED", "REJECTED>PENDING", "PENDING>VERIFIED"],
    );
    assert.equal((await app.events(d.org, "VerificationSubmitted")).length, 2);
    assert.equal((await app.events(d.org, "OrganizationVerified")).length, 1);
    // Attempt 1 is kept as history.
    const attempts = await app.rows(
      "SELECT attempt_number, status FROM organization.verification_case WHERE organization_id = $1 ORDER BY attempt_number",
      [d.org],
    );
    assert.deepEqual(attempts, [
      { attempt_number: 1, status: "REJECTED" },
      { attempt_number: 2, status: "APPROVED" },
    ]);
    // The decision reason never reaches an event or an audit row.
    const leak = JSON.stringify(
      await app.rows(
        "SELECT payload::text AS p FROM organization.outbox WHERE payload->>'aggregateId' = $1 OR payload->'payload'->>'actor' = $2",
        [d.org, app.reviewer],
      ),
    );
    assert.equal(leak.includes(REASON), false);
    // No further submission is possible once VERIFIED.
    assert.equal(
      (await app.call("POST", casesPath(d.org), d.admin)).status,
      409,
    );
  });

  test("AC-034 / FR-082: a Platform_Admin with an ACTIVE membership is refused on start, approve, reject and contacts", async () => {
    app.policy = TEST_POLICY;
    const a = await app.submitted();
    await app.h.uow.run(({ repositories }) =>
      repositories.memberships.add(
        app.h.scopeFor(a.org, a.admin),
        app.conflicted,
        "NGO_STAFF",
      ),
    );
    const start = await app.review("start-review", a.caseId, app.conflicted);
    assert.equal(start.status, 403);
    assert.equal(code(start), "FORBIDDEN");
    assert.equal((await app.caseRow(a.caseId)).status, "SUBMITTED");

    const b = await app.submitted();
    assert.equal(
      (await app.review("start-review", b.caseId, app.conflicted)).status,
      200,
    );
    await app.h.uow.run(({ repositories }) =>
      repositories.memberships.add(
        app.h.scopeFor(b.org, b.admin),
        app.conflicted,
        "NGO_STAFF",
      ),
    );
    for (const action of ["approve", "reject"] as const) {
      const r = await app.review(action, b.caseId, app.conflicted);
      assert.equal(r.status, 403, action);
      assert.equal(code(r), "FORBIDDEN");
    }
    const contacts = await app.call(
      "GET",
      `/api/v1/verification-cases/${b.caseId}/private-contacts?purpose=VERIFICATION_REVIEW`,
      app.conflicted,
    );
    assert.equal(contacts.status, 403);
    assert.equal((await app.caseRow(b.caseId)).status, "IN_REVIEW");
    assert.equal(await app.orgStatus(b.org), "PENDING");
    assert.equal((await app.events(b.org, "OrganizationVerified")).length, 0);
    assert.equal((await app.events(b.org, "OrganizationRejected")).length, 0);
  });

  test("AC-033 / FR-097: contacts are readable only while IN_REVIEW, with the purpose, audited without contact data", async () => {
    app.policy = TEST_POLICY;
    const d = await app.submitted();
    const secret = "+4915198765432";
    await app.h.admin.query(
      "INSERT INTO organization.private_contact (organization_id, name, phone, email) VALUES ($1, 'Secret Person', $2, 'secret@example.org')",
      [d.org, secret],
    );
    const path = `/api/v1/verification-cases/${d.caseId}/private-contacts?purpose=VERIFICATION_REVIEW`;
    assert.equal(
      (await app.call("GET", path, app.reviewer)).status,
      403,
      "SUBMITTED",
    );
    assert.equal(
      (await app.review("start-review", d.caseId, app.reviewer)).status,
      200,
    );
    assert.equal(
      (
        await app.call(
          "GET",
          path.replace("?purpose=VERIFICATION_REVIEW", ""),
          app.reviewer,
        )
      ).status,
      403,
    );
    const ok = await app.call("GET", path, app.reviewer);
    assert.equal(ok.status, 200, JSON.stringify(ok.json));
    assert.equal(ok.cacheControl, "no-store");
    assert.equal(ok.json["items"][0]["phone"], secret);
    assert.equal(
      (await app.call("GET", path, app.reviewer2)).status,
      403,
      "not the recorded Reviewer",
    );
    const audit = await app.rows(
      "SELECT metadata::text AS m FROM organization.audit_event WHERE action = 'private_contact.admin_read' AND resource = $1",
      [`verification_case:${d.caseId}`],
    );
    assert.equal(audit.length, 1);
    assert.equal(JSON.stringify(audit).includes(secret), false);
    assert.equal(
      (await app.review("approve", d.caseId, app.reviewer)).status,
      200,
    );
    assert.equal(
      (await app.call("GET", path, app.reviewer)).status,
      403,
      "decided",
    );
  });

  test("FR-073 / FR-075: unset policy answers 503 POLICY_NOT_CONFIGURED on submit and leaves no partial write", async () => {
    app.policy = TEST_POLICY;
    const d = await app.draft();
    const submittedBefore = (await app.events(d.org, "VerificationSubmitted"))
      .length;
    for (const unset of [
      {},
      { ...TEST_POLICY, verificationDocumentRequirements: undefined },
      { ...TEST_POLICY, verificationDocumentRequirements: { DONOR: [TYPE] } },
    ]) {
      app.policy = unset;
      const r = await app.submit(d.org, d.caseId, d.admin);
      assert.equal(r.status, 503, JSON.stringify(r.json));
      assert.equal(code(r), "POLICY_NOT_CONFIGURED");
      assert.equal((await app.caseRow(d.caseId)).status, "DRAFT");
      assert.equal(await app.orgStatus(d.org), "PENDING");
      assert.equal((await app.history(d.org)).length, 0);
      assert.equal(
        (await app.events(d.org, "VerificationSubmitted")).length,
        submittedBefore,
      );
    }
    // Opening a case needs no policy; the same case submits once the policy is set.
    app.policy = TEST_POLICY;
    assert.equal((await app.submit(d.org, d.caseId, d.admin)).status, 200);
  });

  test("AC-022 / FR-089: signed URL is 503 POLICY_NOT_CONFIGURED when the expiry is unset, and writes no audit row", async () => {
    app.policy = TEST_POLICY;
    const d = await app.draft();
    const accessPath = `${casesPath(d.org)}/${d.caseId}/documents/${d.documentId}/access`;
    const ok = await app.call("GET", accessPath, d.admin);
    assert.equal(ok.status, 200, JSON.stringify(ok.json));
    assert.equal(ok.json["expiresInSeconds"], TTL);
    assert.equal(ok.cacheControl, "no-store");

    const { storageSignedUrlTtlSeconds: _omit, ...withoutTtl } = TEST_POLICY;
    app.policy = withoutTtl;
    const before = (
      await app.rows(
        "SELECT count(*)::int AS n FROM organization.audit_event WHERE action = 'document.access' AND resource = $1",
        [`verification_document:${d.documentId}`],
      )
    )[0]?.["n"];
    for (const [path, sub] of [
      [accessPath, d.admin],
      [
        `/api/v1/verification-cases/${d.caseId}/documents/${d.documentId}/access`,
        app.reviewer,
      ],
    ] as const) {
      const r = await app.call("GET", path, sub);
      assert.equal(r.status, 503);
      assert.equal(code(r), "POLICY_NOT_CONFIGURED");
    }
    const after = (
      await app.rows(
        "SELECT count(*)::int AS n FROM organization.audit_event WHERE action = 'document.access' AND resource = $1",
        [`verification_document:${d.documentId}`],
      )
    )[0]?.["n"];
    assert.equal(after, before);
    app.policy = TEST_POLICY;
  });

  test("access control: a non Platform_Admin cannot decide, an unknown case is 404", async () => {
    app.policy = TEST_POLICY;
    const d = await app.submitted();
    for (const action of ["start-review", "approve", "reject"] as const) {
      assert.equal(
        (await app.review(action, d.caseId, app.plainUser)).status,
        403,
      );
      assert.equal((await app.review(action, d.caseId, d.admin)).status, 403);
      assert.equal(
        (await app.review(action, randomUUID(), app.reviewer)).status,
        404,
      );
    }
    assert.equal((await app.caseRow(d.caseId)).status, "SUBMITTED");
  });
});
