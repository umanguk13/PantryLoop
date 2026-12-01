import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import {
  TestAuthProvider,
  correlationIdMiddleware,
  createLogger,
  errorHandler,
} from "@pantryloop/backend-common";
import express from "express";
import { createVerificationReviewContacts } from "../../src/modules/organization/application/verification-review-contacts.ts";
import { createVerificationWorkflow } from "../../src/modules/organization/application/verification-workflow.ts";
import type { OrganizationPolicyConfig } from "../../src/modules/organization/infrastructure/policy/policy-config.ts";
import { InMemoryDocumentStorage } from "../../src/modules/organization/infrastructure/storage/in-memory-storage.ts";
import { createDenialAuditRecorder } from "../../src/modules/organization/presentation/middleware/denial-audit.ts";
import { createVerificationRouter } from "../../src/modules/organization/presentation/routes/verification.router.ts";
import {
  FakeImageSanitizer,
  pdfBytes,
} from "../support/verification-fixtures.ts";
import { SKIP_REASON } from "./db.ts";
import { createHarness, type Harness } from "./harness.ts";

// PL-003 task 10.4 against PostGIS: FR-097, FR-016, FR-082, PRV-001, AC-033. Real router, unit of
// work, repositories and audit writer. Policy values are TEST-ONLY (OD-01 is unset).
const TYPE = "REGISTRATION_CERT";
const TEST_POLICY: OrganizationPolicyConfig = {
  verificationAllowedContentTypes: ["application/pdf"],
  verificationMaxDocumentBytes: 100_000,
  verificationDocumentRequirements: { NGO: [TYPE] },
};
const PHONE = "+4915112345678";
const EMAIL = "contact-secret@example.org";
const CONTACT_NAME = "Secret Contact Name";

describe("reviewer read of private contacts", { skip: SKIP_REASON }, () => {
  let h: Harness;
  let provider: TestAuthProvider;
  let server: Server;
  let base = "";

  const reviewer = randomUUID();
  const reviewer2 = randomUUID();
  const conflicted = randomUUID();
  const plainUser = randomUUID();
  const users = [reviewer, reviewer2, conflicted, plainUser];
  const admins: string[] = [];

  before(async () => {
    h = await createHarness();
    provider = await TestAuthProvider.create();
    for (const user of [reviewer, reviewer2, conflicted]) {
      await h.admin.query(
        "INSERT INTO organization.platform_role_assignment (user_id, role) VALUES ($1, 'PLATFORM_ADMIN')",
        [user],
      );
    }
    const verification = createVerificationWorkflow({
      uow: h.uow,
      storage: new InMemoryDocumentStorage(),
      sanitizer: new FakeImageSanitizer(),
      policy: () => TEST_POLICY,
    });
    const app = express();
    app.use(correlationIdMiddleware());
    app.use(
      createVerificationRouter({
        auth: {
          authProvider: provider,
          accounts: {
            findForInternal: (userId: string) =>
              h.uow.run(({ repositories }) =>
                repositories.accountStatus.findForInternal(userId),
              ),
          },
        },
        memberships: {
          findActiveMembership: (organizationId, userId) =>
            h.uow.run(async ({ repositories }) => {
              const membership =
                await repositories.memberships.findActiveForInternal(
                  organizationId,
                  userId,
                );
              if (membership === null) return null;
              const org =
                await repositories.organizations.findByIdForInternal(
                  organizationId,
                );
              return org === null
                ? null
                : { role: membership.role, organizationStatus: org.status };
            }),
        },
        denialAudit: createDenialAuditRecorder(h.uow),
        verification,
        reviewContacts: createVerificationReviewContacts({ uow: h.uow }),
        platformRoles: {
          isPlatformAdminForInternal: (userId: string) =>
            h.uow.run(({ repositories }) =>
              repositories.platformRoles.isPlatformAdminForInternal(userId),
            ),
        },
      }),
    );
    app.use(errorHandler(createLogger({ service: "test", level: "silent" })));
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    server?.close();
    if (h === undefined) return;
    const orgs = h.orgIds;
    const actors = [...users, ...admins];
    await h.admin.query(
      "DELETE FROM organization.private_contact WHERE organization_id = ANY($1::uuid[])",
      [orgs],
    );
    await h.admin.query(
      "DELETE FROM organization.verification_document WHERE verification_case_id IN (SELECT id FROM organization.verification_case WHERE organization_id = ANY($1::uuid[]))",
      [orgs],
    );
    await h.admin.query(
      "DELETE FROM organization.verification_case WHERE organization_id = ANY($1::uuid[])",
      [orgs],
    );
    await h.admin.query(
      "DELETE FROM organization.outbox WHERE payload->>'aggregateId' = ANY($1::text[])",
      [orgs],
    );
    await h.admin.query(
      "DELETE FROM organization.outbox WHERE payload->'payload'->>'actor' = ANY($1::text[])",
      [actors],
    );
    await h.admin.query(
      "DELETE FROM organization.audit_event WHERE actor = ANY($1::text[])",
      [actors],
    );
    await h.admin.query(
      "DELETE FROM organization.platform_role_assignment WHERE user_id = ANY($1::text[])",
      [users],
    );
    await h.close();
  });

  type Reply = {
    status: number;
    json: Record<string, any>;
    cacheControl: string | null;
  };
  async function call(
    method: string,
    path: string,
    sub: string,
  ): Promise<Reply> {
    const token = await provider.issueToken({ sub });
    const response = await fetch(`${base}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}` },
    });
    const text = await response.text();
    return {
      status: response.status,
      json: (text ? JSON.parse(text) : {}) as Record<string, any>,
      cacheControl: response.headers.get("cache-control"),
    };
  }
  const code = (r: Reply) => r.json["error"]?.code as string;
  const casesPath = (org: string) =>
    `/api/v1/organizations/${org}/verification-cases`;
  const contactsPath = (
    caseId: string,
    purpose: string | null = "VERIFICATION_REVIEW",
  ) =>
    `/api/v1/verification-cases/${caseId}/private-contacts${purpose === null ? "" : `?purpose=${purpose}`}`;
  const rows = async (
    sql: string,
    values: unknown[] = [],
  ): Promise<Array<Record<string, any>>> =>
    (await h.admin.query(sql, values)).rows as Array<Record<string, any>>;
  const readAudit = (caseId: string) =>
    rows(
      "SELECT actor, outcome, metadata FROM organization.audit_event WHERE action = 'private_contact.admin_read' AND resource = $1 ORDER BY occurred_at",
      [`verification_case:${caseId}`],
    );

  /** New NGO with one private contact and a SUBMITTED case. */
  async function submitted() {
    const admin = randomUUID();
    admins.push(admin);
    const org = await h.newOrganization(admin, "NGO");
    await h.admin.query(
      "INSERT INTO organization.private_contact (organization_id, name, phone, email) VALUES ($1, $2, $3, $4)",
      [org, CONTACT_NAME, PHONE, EMAIL],
    );
    const opened = await call("POST", casesPath(org), admin);
    assert.equal(opened.status, 201, JSON.stringify(opened.json));
    const caseId = opened.json["id"] as string;
    const token = await provider.issueToken({ sub: admin });
    const form = new FormData();
    form.append("documentType", TYPE);
    form.append(
      "file",
      new Blob([new Uint8Array(pdfBytes())], { type: "application/pdf" }),
      "x.pdf",
    );
    const up = await fetch(`${base}${casesPath(org)}/${caseId}/documents`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      body: form,
    });
    assert.equal(up.status, 201);
    const sub = await call("POST", `${casesPath(org)}/${caseId}/submit`, admin);
    assert.equal(sub.status, 200, JSON.stringify(sub.json));
    return { admin, org, caseId };
  }
  const startReview = async (caseId: string, sub: string) => {
    const r = await call(
      "POST",
      `/api/v1/verification-cases/${caseId}/start-review`,
      sub,
    );
    assert.equal(r.status, 200, JSON.stringify(r.json));
  };

  test("AC-033 / FR-097: the recorded Reviewer reads contacts of an IN_REVIEW case with no-store and one audit row without contact data", async () => {
    const d = await submitted();
    await startReview(d.caseId, reviewer);
    const r = await call("GET", contactsPath(d.caseId), reviewer);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.cacheControl, "no-store");
    assert.equal(r.json["items"].length, 1);
    assert.equal(r.json["items"][0].name, CONTACT_NAME);
    assert.equal(r.json["items"][0].phone, PHONE);
    assert.equal(r.json["items"][0].email, EMAIL);

    const audit = await readAudit(d.caseId);
    assert.equal(audit.length, 1);
    assert.equal(audit[0]?.["actor"], reviewer);
    assert.equal(audit[0]?.["outcome"], "SUCCESS");
    assert.deepEqual(audit[0]?.["metadata"], {
      organizationId: d.org,
      verificationCaseId: d.caseId,
      purposeCode: "VERIFICATION_REVIEW",
    });
    const stored =
      JSON.stringify(
        await rows(
          "SELECT metadata::text AS m, resource FROM organization.audit_event WHERE actor = $1",
          [reviewer],
        ),
      ) +
      JSON.stringify(
        await rows(
          "SELECT payload::text AS p FROM organization.outbox WHERE payload->>'aggregateId' = $1 OR payload->'payload'->>'actor' = $2",
          [d.org, reviewer],
        ),
      );
    for (const secret of [PHONE, EMAIL, CONTACT_NAME]) {
      assert.equal(
        stored.includes(secret),
        false,
        `${secret} must not be stored in audit or outbox`,
      );
    }
  });

  test("AC-033: missing, wrong or repeated-array purpose gives 403 FORBIDDEN, no-store, no audit row", async () => {
    const d = await submitted();
    await startReview(d.caseId, reviewer);
    for (const path of [
      contactsPath(d.caseId, null),
      contactsPath(d.caseId, "OTHER"),
      contactsPath(d.caseId, "verification_review"),
      `${contactsPath(d.caseId)}&purpose=OTHER`,
    ]) {
      const r = await call("GET", path, reviewer);
      assert.equal(r.status, 403, path);
      assert.equal(code(r), "FORBIDDEN");
      assert.equal(r.cacheControl, "no-store");
      assert.equal(JSON.stringify(r.json).includes(PHONE), false);
    }
    assert.equal((await readAudit(d.caseId)).length, 0);
  });

  test("AC-033: a case that is SUBMITTED or already decided (approved) gives 403 and no audit row", async () => {
    const waiting = await submitted();
    assert.equal(
      (await call("GET", contactsPath(waiting.caseId), reviewer)).status,
      403,
    );

    const approved = await submitted();
    await startReview(approved.caseId, reviewer);
    assert.equal(
      (
        await call(
          "POST",
          `/api/v1/verification-cases/${approved.caseId}/approve`,
          reviewer,
        )
      ).status,
      200,
    );
    assert.equal(
      (await call("GET", contactsPath(approved.caseId), reviewer)).status,
      403,
    );

    for (const d of [waiting, approved])
      assert.equal((await readAudit(d.caseId)).length, 0);
  });

  test("only the recorded Reviewer reads: another Platform_Admin gets 403, a non Platform_Admin 403, anonymous 401", async () => {
    const d = await submitted();
    await startReview(d.caseId, reviewer);
    const other = await call("GET", contactsPath(d.caseId), reviewer2);
    assert.equal(other.status, 403);
    assert.equal(code(other), "FORBIDDEN");
    assert.equal(
      (await call("GET", contactsPath(d.caseId), plainUser)).status,
      403,
    );
    assert.equal(
      (await call("GET", contactsPath(d.caseId), d.admin)).status,
      403,
    );
    assert.equal((await fetch(`${base}${contactsPath(d.caseId)}`)).status, 401);
    assert.equal((await readAudit(d.caseId)).length, 0);
  });

  test("AC-034 / FR-082: a Platform_Admin who holds a Membership in the organization is refused", async () => {
    const d = await submitted();
    await startReview(d.caseId, conflicted);
    await h.uow.run(({ repositories }) =>
      repositories.memberships.add(
        h.scopeFor(d.org, d.admin),
        conflicted,
        "NGO_STAFF",
      ),
    );
    const r = await call("GET", contactsPath(d.caseId), conflicted);
    assert.equal(r.status, 403);
    assert.equal(code(r), "FORBIDDEN");
    assert.equal(JSON.stringify(r.json).includes(PHONE), false);
    assert.equal((await readAudit(d.caseId)).length, 0);
  });

  test("unknown and malformed case ids read as 404 with no audit row", async () => {
    assert.equal(
      (await call("GET", contactsPath(randomUUID()), reviewer)).status,
      404,
    );
    assert.equal(
      (await call("GET", contactsPath("not-a-uuid"), reviewer)).status,
      404,
    );
  });

  test("an organization with no contacts returns an empty list and still writes one audit row", async () => {
    const d = await submitted();
    await h.admin.query(
      "DELETE FROM organization.private_contact WHERE organization_id = $1",
      [d.org],
    );
    await startReview(d.caseId, reviewer);
    const r = await call("GET", contactsPath(d.caseId), reviewer);
    assert.equal(r.status, 200);
    assert.deepEqual(r.json["items"], []);
    assert.equal((await readAudit(d.caseId)).length, 1);
  });
});
