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
import { createVerificationDocumentAccess } from "../../src/modules/organization/application/verification-document-access.ts";
import { createVerificationWorkflow } from "../../src/modules/organization/application/verification-workflow.ts";
import type { OrganizationPolicyConfig } from "../../src/modules/organization/infrastructure/policy/policy-config.ts";
import { VERIFICATION_DOCUMENTS_BUCKET } from "../../src/modules/organization/infrastructure/storage/document-storage.ts";
import { InMemoryDocumentStorage } from "../../src/modules/organization/infrastructure/storage/in-memory-storage.ts";
import { createDenialAuditRecorder } from "../../src/modules/organization/presentation/middleware/denial-audit.ts";
import { createVerificationRouter } from "../../src/modules/organization/presentation/routes/verification.router.ts";
import {
  FakeImageSanitizer,
  pdfBytes,
} from "../support/verification-fixtures.ts";
import { SKIP_REASON } from "./db.ts";
import { createHarness, type Harness } from "./harness.ts";

// PL-003 task 10.3 against PostGIS: FR-088, FR-089, SEC-012, NFR-004, AC-022. Real router, unit of
// work, repositories, audit writer and outbox writer; InMemoryDocumentStorage as the storage port.
// Policy values are TEST-ONLY (OD-12 is unset by the Product Owner); the first test proves the unset
// state fails closed.
const TYPE = "REGISTRATION_CERT";
const TTL = 120;
const TEST_POLICY: OrganizationPolicyConfig = {
  verificationAllowedContentTypes: ["application/pdf"],
  verificationMaxDocumentBytes: 100_000,
  verificationDocumentRequirements: { NGO: [TYPE] },
  storageSignedUrlTtlSeconds: TTL,
};

describe("verification document access", { skip: SKIP_REASON }, () => {
  let h: Harness;
  let provider: TestAuthProvider;
  let server: Server;
  let base = "";
  let policy: OrganizationPolicyConfig = TEST_POLICY;
  const storage = new InMemoryDocumentStorage();

  const reviewer = randomUUID();
  const plainUser = randomUUID();
  const outsider = randomUUID();
  const staff = randomUUID();
  const users = [reviewer, plainUser, outsider, staff];
  const admins: string[] = [];

  before(async () => {
    h = await createHarness();
    provider = await TestAuthProvider.create();
    await h.admin.query(
      "INSERT INTO organization.platform_role_assignment (user_id, role) VALUES ($1, 'PLATFORM_ADMIN')",
      [reviewer],
    );
    const verification = createVerificationWorkflow({
      uow: h.uow,
      storage,
      sanitizer: new FakeImageSanitizer(),
      policy: () => policy,
    });
    const documentAccess = createVerificationDocumentAccess({
      uow: h.uow,
      storage,
      policy: () => policy,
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
        documentAccess,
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
  const memberAccess = (
    org: string,
    caseId: string,
    documentId: string,
    sub: string,
  ) =>
    call(
      "GET",
      `${casesPath(org)}/${caseId}/documents/${documentId}/access`,
      sub,
    );
  const platformAccess = (caseId: string, documentId: string, sub: string) =>
    call(
      "GET",
      `/api/v1/verification-cases/${caseId}/documents/${documentId}/access`,
      sub,
    );

  /** New NGO with a DRAFT case holding one uploaded document. */
  async function withDocument() {
    const admin = randomUUID();
    admins.push(admin);
    const org = await h.newOrganization(admin, "NGO");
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
    const upJson = (await up.json()) as Record<string, any>;
    assert.equal(up.status, 201, JSON.stringify(upJson));
    return { admin, org, caseId, documentId: upJson["id"] as string };
  }

  const rows = async (
    sql: string,
    values: unknown[] = [],
  ): Promise<Array<Record<string, any>>> =>
    (await h.admin.query(sql, values)).rows as Array<Record<string, any>>;
  const accessAudit = (documentId: string) =>
    rows(
      "SELECT actor, outcome, resource, metadata FROM organization.audit_event WHERE action = 'document.access' AND resource = $1 ORDER BY occurred_at",
      [`verification_document:${documentId}`],
    );
  const keyOf = async (documentId: string) =>
    (
      await rows(
        "SELECT storage_key FROM organization.verification_document WHERE id = $1",
        [documentId],
      )
    )[0]?.["storage_key"] as string;

  test("FR-089 / OD-12 unset: member and Platform_Admin get 503 POLICY_NOT_CONFIGURED, no audit row, no URL", async () => {
    policy = TEST_POLICY;
    const d = await withDocument();
    const outboxBefore = await rows(
      "SELECT count(*)::int AS n FROM organization.outbox WHERE payload->'payload'->>'resource' = $1",
      [`verification_document:${d.documentId}`],
    );
    policy = { ...TEST_POLICY };
    delete (policy as { storageSignedUrlTtlSeconds?: number })
      .storageSignedUrlTtlSeconds;
    const member = await memberAccess(d.org, d.caseId, d.documentId, d.admin);
    const platform = await platformAccess(d.caseId, d.documentId, reviewer);
    for (const r of [member, platform]) {
      assert.equal(r.status, 503);
      assert.equal(code(r), "POLICY_NOT_CONFIGURED");
      assert.equal(JSON.stringify(r.json).includes("http"), false);
    }
    assert.equal((await accessAudit(d.documentId)).length, 0);
    const outboxAfter = await rows(
      "SELECT count(*)::int AS n FROM organization.outbox WHERE payload->'payload'->>'resource' = $1",
      [`verification_document:${d.documentId}`],
    );
    assert.deepEqual(outboxAfter, outboxBefore);
    policy = TEST_POLICY;
  });

  test("AC-022 / FR-088 / SEC-012: Admin_Role member gets an expiring URL, no-store, and one audit row without the URL", async () => {
    policy = TEST_POLICY;
    const d = await withDocument();
    const r = await memberAccess(d.org, d.caseId, d.documentId, d.admin);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.cacheControl, "no-store");
    assert.deepEqual(Object.keys(r.json).sort(), ["expiresInSeconds", "url"]);
    assert.equal(r.json["expiresInSeconds"], TTL);
    const url = r.json["url"] as string;
    assert.ok(
      url.includes(await keyOf(d.documentId)),
      "URL points at the stored object",
    );
    assert.ok(
      url.includes(`expiresIn=${TTL}`),
      "URL carries the configured expiry",
    );

    const audit = await accessAudit(d.documentId);
    assert.equal(audit.length, 1);
    assert.equal(audit[0]?.["actor"], d.admin);
    assert.equal(audit[0]?.["outcome"], "SUCCESS");
    assert.deepEqual(audit[0]?.["metadata"], {
      organizationId: d.org,
      documentId: d.documentId,
      verificationCaseId: d.caseId,
    });

    // NFR-004: the URL and the storage key are in no audit row and no outbox payload.
    const key = await keyOf(d.documentId);
    const auditText = JSON.stringify(
      await rows(
        "SELECT metadata::text AS m, resource FROM organization.audit_event WHERE actor = $1",
        [d.admin],
      ),
    );
    const outboxText = JSON.stringify(
      await rows(
        "SELECT payload::text AS p FROM organization.outbox WHERE payload->>'aggregateId' = $1 OR payload->'payload'->>'actor' = $2",
        [d.org, d.admin],
      ),
    );
    for (const text of [auditText, outboxText]) {
      assert.equal(text.includes(url), false);
      assert.equal(text.includes("token="), false);
      assert.equal(text.includes(key), false);
    }
    const event = await rows(
      "SELECT payload FROM organization.outbox WHERE event_type = 'AuditEventRecorded' AND payload->'payload'->>'resource' = $1",
      [`verification_document:${d.documentId}`],
    );
    assert.equal(event.length, 1);
    assert.equal(
      "metadata" in (event[0]?.["payload"]?.["payload"] ?? {}),
      false,
    );
  });

  test("Platform_Admin gets a URL for any case, audited with the reviewer as actor and the owning organization", async () => {
    policy = TEST_POLICY;
    const d = await withDocument();
    const r = await platformAccess(d.caseId, d.documentId, reviewer);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.cacheControl, "no-store");
    assert.equal(r.json["expiresInSeconds"], TTL);
    const audit = await accessAudit(d.documentId);
    assert.equal(audit.length, 1);
    assert.equal(audit[0]?.["actor"], reviewer);
    assert.deepEqual(audit[0]?.["metadata"], {
      organizationId: d.org,
      documentId: d.documentId,
      verificationCaseId: d.caseId,
    });
    assert.equal(
      (await platformAccess(randomUUID(), d.documentId, reviewer)).status,
      404,
    );
    assert.equal(
      (await platformAccess(d.caseId, randomUUID(), reviewer)).status,
      404,
    );
    assert.equal(
      (await platformAccess(d.caseId, "not-a-uuid", reviewer)).status,
      404,
    );
  });

  test("access control: staff 403, outsider 404, a non Platform_Admin 403, anonymous 401, each with no audit row", async () => {
    policy = TEST_POLICY;
    const d = await withDocument();
    await h.uow.run(({ repositories }) =>
      repositories.memberships.add(
        h.scopeFor(d.org, d.admin),
        staff,
        "NGO_STAFF",
      ),
    );
    const staffReply = await memberAccess(d.org, d.caseId, d.documentId, staff);
    assert.equal(staffReply.status, 403);
    assert.equal(code(staffReply), "FORBIDDEN");
    assert.equal(
      (await memberAccess(d.org, d.caseId, d.documentId, outsider)).status,
      404,
    );
    assert.equal(
      (await platformAccess(d.caseId, d.documentId, plainUser)).status,
      403,
    );
    assert.equal(
      (await platformAccess(d.caseId, d.documentId, d.admin)).status,
      403,
    );
    const anonymous = await fetch(
      `${base}${casesPath(d.org)}/${d.caseId}/documents/${d.documentId}/access`,
    );
    assert.equal(anonymous.status, 401);
    assert.equal(
      JSON.stringify(await anonymous.json()).includes("http"),
      false,
    );
    assert.equal((await accessAudit(d.documentId)).length, 0);
  });

  test("tenant isolation: another organization's admin cannot reach this document by any path", async () => {
    policy = TEST_POLICY;
    const a = await withDocument();
    const b = await withDocument();
    // B's admin names A's case and document under B's own organization, then under A's organization.
    assert.equal(
      (await memberAccess(b.org, a.caseId, a.documentId, b.admin)).status,
      404,
    );
    assert.equal(
      (await memberAccess(a.org, a.caseId, a.documentId, b.admin)).status,
      404,
    );
    // A's document id under B's case reads as unknown.
    assert.equal(
      (await memberAccess(b.org, b.caseId, a.documentId, b.admin)).status,
      404,
    );
    assert.equal((await accessAudit(a.documentId)).length, 0);
  });

  test("unknown, malformed and deleted documents read as 404 and write no audit row", async () => {
    policy = TEST_POLICY;
    const d = await withDocument();
    assert.equal(
      (await memberAccess(d.org, d.caseId, randomUUID(), d.admin)).status,
      404,
    );
    assert.equal(
      (await memberAccess(d.org, d.caseId, "not-a-uuid", d.admin)).status,
      404,
    );
    assert.equal(
      (await memberAccess(d.org, randomUUID(), d.documentId, d.admin)).status,
      404,
    );
    const token = await provider.issueToken({ sub: d.admin });
    const removed = await fetch(
      `${base}${casesPath(d.org)}/${d.caseId}/documents/${d.documentId}`,
      {
        method: "DELETE",
        headers: { authorization: `Bearer ${token}` },
      },
    );
    assert.equal(removed.status, 204);
    assert.equal(
      (await memberAccess(d.org, d.caseId, d.documentId, d.admin)).status,
      404,
    );
    assert.equal(
      (await platformAccess(d.caseId, d.documentId, reviewer)).status,
      404,
    );
    assert.equal((await accessAudit(d.documentId)).length, 0);
  });

  test("storage failures: outage is 503 STORAGE_UNAVAILABLE, a missing object is 404, neither writes an audit row", async () => {
    policy = TEST_POLICY;
    const d = await withDocument();
    const key = await keyOf(d.documentId);
    storage.failWith = new Error("https://storage.invalid/secret?token=leak");
    const outage = await memberAccess(d.org, d.caseId, d.documentId, d.admin);
    storage.failWith = undefined;
    assert.equal(outage.status, 503);
    assert.equal(code(outage), "STORAGE_UNAVAILABLE");
    assert.equal(JSON.stringify(outage.json).includes("leak"), false);

    await storage.delete(VERIFICATION_DOCUMENTS_BUCKET, key);
    const missing = await memberAccess(d.org, d.caseId, d.documentId, d.admin);
    assert.equal(missing.status, 404);
    assert.equal((await accessAudit(d.documentId)).length, 0);
  });

  test("each access writes its own audit row", async () => {
    policy = TEST_POLICY;
    const d = await withDocument();
    assert.equal(
      (await memberAccess(d.org, d.caseId, d.documentId, d.admin)).status,
      200,
    );
    assert.equal(
      (await platformAccess(d.caseId, d.documentId, reviewer)).status,
      200,
    );
    assert.equal(
      (await memberAccess(d.org, d.caseId, d.documentId, d.admin)).status,
      200,
    );
    assert.deepEqual(
      (await accessAudit(d.documentId)).map((a) => a["actor"]),
      [d.admin, reviewer, d.admin],
    );
  });
});
