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
import sharp from "sharp";
import { createVerificationWorkflow } from "../../src/modules/organization/application/verification-workflow.ts";
import type { OrganizationPolicyConfig } from "../../src/modules/organization/infrastructure/policy/policy-config.ts";
import { VERIFICATION_DOCUMENTS_BUCKET } from "../../src/modules/organization/infrastructure/storage/document-storage.ts";
import { SharpImageSanitizer } from "../../src/modules/organization/infrastructure/storage/image-sanitizer.ts";
import { InMemoryDocumentStorage } from "../../src/modules/organization/infrastructure/storage/in-memory-storage.ts";
import { createDenialAuditRecorder } from "../../src/modules/organization/presentation/middleware/denial-audit.ts";
import { createVerificationRouter } from "../../src/modules/organization/presentation/routes/verification.router.ts";
import {
  FakeImageSanitizer,
  GPS_MARKER,
  jpegWithGps,
  pdfBytes,
  plainPng,
} from "../support/verification-fixtures.ts";
import { SKIP_REASON } from "./db.ts";
import { createHarness, type Harness } from "./harness.ts";

// PL-003 task 10.1 against PostGIS: FR-070 to FR-073, FR-090, PRV-004, FS-018, FS-028,
// AC-015 (attempt numbers), AC-020, AC-021. Real router, unit of work, repositories, audit writer
// and Sharp sanitizer. Storage is the in-memory double. The policy values are TEST-ONLY (OD-01 is
// unset by the Product Owner); the first test proves the unset state fails closed.
const TEST_POLICY: OrganizationPolicyConfig = {
  verificationAllowedContentTypes: [
    "image/jpeg",
    "image/png",
    "application/pdf",
  ],
  verificationMaxDocumentBytes: 200_000,
};
const TYPE = "REGISTRATION_CERT";

describe("verification cases and documents", { skip: SKIP_REASON }, () => {
  let h: Harness;
  let provider: TestAuthProvider;
  let server: Server;
  let base = "";
  let policy: OrganizationPolicyConfig = {};
  let storage = new InMemoryDocumentStorage();
  let sanitizer: SharpImageSanitizer | FakeImageSanitizer =
    new SharpImageSanitizer();
  /** Runs once, just before the next unit-of-work call after the first (the commit). */
  let beforeCommit: (() => Promise<void>) | undefined;
  let uowCalls = 0;
  const cleanupFailures: string[] = [];

  const ngoAdmin = randomUUID();
  const ngoStaff = randomUUID();
  const otherAdmin = randomUUID();
  const outsider = randomUUID();
  const users = [ngoAdmin, ngoStaff, otherAdmin, outsider];
  let ngoOrg = "";

  before(async () => {
    h = await createHarness();
    provider = await TestAuthProvider.create();
    ngoOrg = await h.newOrganization(ngoAdmin, "NGO");
    await h.uow.run(({ repositories }) =>
      repositories.memberships.add(
        h.scopeFor(ngoOrg, ngoAdmin),
        ngoStaff,
        "NGO_STAFF",
      ),
    );
    // Wraps the real unit of work so a test can act between the pre-check and the commit.
    const uow = {
      run: async <T>(work: Parameters<typeof h.uow.run<T>>[0]): Promise<T> => {
        uowCalls += 1;
        if (uowCalls === 2 && beforeCommit !== undefined) {
          const hook = beforeCommit;
          beforeCommit = undefined;
          await hook();
        }
        return h.uow.run(work);
      },
      asCommonUnitOfWork: () => h.uow.asCommonUnitOfWork(),
    };
    const verification = createVerificationWorkflow({
      uow,
      get storage() {
        return storage;
      },
      get sanitizer() {
        return sanitizer;
      },
      policy: () => policy,
      onStorageCleanupFailure: (key) => cleanupFailures.push(key),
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
    await h.admin.query(
      "DELETE FROM organization.verification_document WHERE verification_case_id IN (SELECT id FROM organization.verification_case WHERE organization_id = ANY($1::uuid[]))",
      [orgs],
    );
    await h.admin.query(
      "DELETE FROM organization.verification_case WHERE organization_id = ANY($1::uuid[])",
      [orgs],
    );
    await h.admin.query(
      "DELETE FROM organization.outbox WHERE payload->'payload'->>'actor' = ANY($1::text[])",
      [users],
    );
    await h.admin.query(
      "DELETE FROM organization.audit_event WHERE actor = ANY($1::text[])",
      [users],
    );
    await h.close();
  });

  const code = (r: { json: Record<string, any> }) =>
    r.json["error"]?.code as string;

  async function openCase(org: string, sub: string) {
    const token = await provider.issueToken({ sub });
    const response = await fetch(
      `${base}/api/v1/organizations/${org}/verification-cases`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
      },
    );
    return {
      status: response.status,
      json: (await response.json()) as Record<string, any>,
    };
  }

  async function upload(
    org: string,
    caseId: string,
    sub: string,
    file: { bytes: Buffer; type: string } | undefined,
    documentType: string | null = TYPE,
  ) {
    const token = await provider.issueToken({ sub });
    const form = new FormData();
    if (documentType !== null) form.append("documentType", documentType);
    if (file !== undefined) {
      form.append(
        "file",
        new Blob([new Uint8Array(file.bytes)], { type: file.type }),
        "ignored-name.bin",
      );
    }
    const response = await fetch(
      `${base}/api/v1/organizations/${org}/verification-cases/${caseId}/documents`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
        body: form,
      },
    );
    return {
      status: response.status,
      json: (await response.json()) as Record<string, any>,
    };
  }

  async function remove(
    org: string,
    caseId: string,
    documentId: string,
    sub: string,
  ) {
    const token = await provider.issueToken({ sub });
    const response = await fetch(
      `${base}/api/v1/organizations/${org}/verification-cases/${caseId}/documents/${documentId}`,
      { method: "DELETE", headers: { authorization: `Bearer ${token}` } },
    );
    const text = await response.text();
    return {
      status: response.status,
      json: (text ? JSON.parse(text) : {}) as Record<string, any>,
      cacheControl: response.headers.get("cache-control"),
    };
  }

  const rows = async (sql: string, values: unknown[] = []) =>
    (await h.admin.query(sql, values)).rows;
  const docCount = async (caseId: string) =>
    (
      await rows(
        "SELECT count(*)::int AS n FROM organization.verification_document WHERE verification_case_id = $1",
        [caseId],
      )
    )[0]?.["n"] as number;

  /** Resets an org to a fresh DRAFT case. */
  async function freshCase(org: string, sub: string): Promise<string> {
    await h.admin.query(
      "UPDATE organization.verification_case SET status = 'REJECTED' WHERE organization_id = $1 AND status IN ('DRAFT','SUBMITTED','IN_REVIEW')",
      [org],
    );
    await h.admin.query(
      "UPDATE organization.organization SET status = 'REJECTED' WHERE id = $1",
      [org],
    );
    const r = await openCase(org, sub);
    assert.equal(r.status, 201, JSON.stringify(r.json));
    return r.json["id"] as string;
  }

  test("FR-073: unset policy returns 503 POLICY_NOT_CONFIGURED and leaves no partial write", async () => {
    policy = {};
    storage = new InMemoryDocumentStorage();
    const opened = await openCase(ngoOrg, ngoAdmin);
    assert.equal(opened.status, 201);
    const caseId = opened.json["id"] as string;
    const r = await upload(ngoOrg, caseId, ngoAdmin, {
      bytes: pdfBytes(),
      type: "application/pdf",
    });
    assert.equal(r.status, 503);
    assert.equal(code(r), "POLICY_NOT_CONFIGURED");
    assert.equal(storage.size, 0);
    assert.equal(await docCount(caseId), 0);
  });

  test("AC-015 / FR-070: attempt numbers increase, one open case at a time, history kept", async () => {
    policy = TEST_POLICY;
    const org = await h.newOrganization(otherAdmin, "NGO");
    const first = await openCase(org, otherAdmin);
    assert.equal(first.status, 201);
    assert.equal(first.json["attemptNumber"], 1);
    assert.equal(first.json["status"], "DRAFT");

    const duplicate = await openCase(org, otherAdmin);
    assert.equal(duplicate.status, 409);
    assert.equal(code(duplicate), "INVALID_STATE_TRANSITION");

    // The reviewer rejects attempt 1 (task 10.2 owns that path; here it is set directly).
    await h.admin.query(
      "UPDATE organization.verification_case SET status = 'REJECTED' WHERE id = $1",
      [first.json["id"]],
    );
    await h.admin.query(
      "UPDATE organization.organization SET status = 'REJECTED' WHERE id = $1",
      [org],
    );
    const second = await openCase(org, otherAdmin);
    assert.equal(second.status, 201);
    assert.equal(second.json["attemptNumber"], 2);
    const all = await rows(
      "SELECT attempt_number, status FROM organization.verification_case WHERE organization_id = $1 ORDER BY attempt_number",
      [org],
    );
    assert.deepEqual(all, [
      { attempt_number: 1, status: "REJECTED" },
      { attempt_number: 2, status: "DRAFT" },
    ]);

    // A VERIFIED organization has nothing to open.
    await h.admin.query(
      "UPDATE organization.verification_case SET status = 'APPROVED' WHERE id = $1",
      [second.json["id"]],
    );
    await h.admin.query(
      "UPDATE organization.organization SET status = 'VERIFIED' WHERE id = $1",
      [org],
    );
    const verified = await openCase(org, otherAdmin);
    assert.equal(verified.status, 409);
    assert.equal(code(verified), "INVALID_STATE_TRANSITION");
  });

  test("two concurrent opens create exactly one case", async () => {
    const org = await h.newOrganization(outsider, "NGO");
    const results = await Promise.all([
      openCase(org, outsider),
      openCase(org, outsider),
      openCase(org, outsider),
    ]);
    assert.deepEqual(results.map((r) => r.status).sort(), [201, 409, 409]);
    const n = await rows(
      "SELECT count(*)::int AS n FROM organization.verification_case WHERE organization_id = $1",
      [org],
    );
    assert.equal(n[0]?.["n"], 1);
  });

  test("non-admin member is 403, non-member is 404", async () => {
    const staff = await openCase(ngoOrg, ngoStaff);
    assert.equal(staff.status, 403);
    assert.equal(code(staff), "FORBIDDEN");
    const outside = await openCase(ngoOrg, outsider);
    assert.equal(outside.status, 404);
  });

  test("AC-020 / FS-018: disallowed type, mismatched magic bytes, oversize and empty files store nothing", async () => {
    policy = TEST_POLICY;
    storage = new InMemoryDocumentStorage();
    sanitizer = new SharpImageSanitizer();
    const caseId = await freshCase(ngoOrg, ngoAdmin);
    const jpeg = await jpegWithGps();

    const disallowed = await upload(ngoOrg, caseId, ngoAdmin, {
      bytes: Buffer.from("plain text"),
      type: "text/plain",
    });
    assert.equal(disallowed.status, 422);
    assert.equal(code(disallowed), "DOCUMENT_REJECTED");

    const mismatch = await upload(ngoOrg, caseId, ngoAdmin, {
      bytes: jpeg,
      type: "image/png",
    });
    assert.equal(mismatch.status, 422);
    assert.equal(code(mismatch), "DOCUMENT_REJECTED");

    const pdfAsJpeg = await upload(ngoOrg, caseId, ngoAdmin, {
      bytes: pdfBytes(),
      type: "image/jpeg",
    });
    assert.equal(pdfAsJpeg.status, 422);

    const empty = await upload(ngoOrg, caseId, ngoAdmin, {
      bytes: Buffer.alloc(0),
      type: "application/pdf",
    });
    assert.equal(empty.status, 422);
    assert.equal(code(empty), "DOCUMENT_REJECTED");

    const big = Buffer.concat([pdfBytes(), Buffer.alloc(300_000, 0x41)]);
    const oversize = await upload(ngoOrg, caseId, ngoAdmin, {
      bytes: big,
      type: "application/pdf",
    });
    assert.equal(oversize.status, 413);
    assert.equal(code(oversize), "PAYLOAD_TOO_LARGE");

    // A file of exactly the maximum size is accepted.
    const exact = Buffer.concat([
      pdfBytes(),
      Buffer.alloc(200_000 - pdfBytes().length, 0x41),
    ]);
    assert.equal(exact.length, 200_000);
    const ok = await upload(ngoOrg, caseId, ngoAdmin, {
      bytes: exact,
      type: "application/pdf",
    });
    assert.equal(ok.status, 201, JSON.stringify(ok.json));
    assert.equal(storage.size, 1);
    assert.equal(await docCount(caseId), 1);
  });

  test("malformed multipart bodies are 400 and store nothing", async () => {
    policy = TEST_POLICY;
    storage = new InMemoryDocumentStorage();
    const caseId = await freshCase(ngoOrg, ngoAdmin);
    const pdf = { bytes: pdfBytes(), type: "application/pdf" };
    assert.equal(
      (await upload(ngoOrg, caseId, ngoAdmin, undefined)).status,
      400,
    );
    assert.equal(
      (await upload(ngoOrg, caseId, ngoAdmin, pdf, null)).status,
      400,
    );
    assert.equal(
      (await upload(ngoOrg, caseId, ngoAdmin, pdf, "bad type!")).status,
      400,
    );
    const token = await provider.issueToken({ sub: ngoAdmin });
    const notMultipart = await fetch(
      `${base}/api/v1/organizations/${ngoOrg}/verification-cases/${caseId}/documents`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: "{}",
      },
    );
    assert.equal(notMultipart.status, 400);
    assert.equal(storage.size, 0);
    assert.equal(await docCount(caseId), 0);
  });

  test("AC-021 / PRV-004: a JPEG with GPS is stored without EXIF or GPS, metadata only in the database", async () => {
    policy = TEST_POLICY;
    storage = new InMemoryDocumentStorage();
    sanitizer = new SharpImageSanitizer();
    const caseId = await freshCase(ngoOrg, ngoAdmin);
    const original = await jpegWithGps();
    assert.ok(original.includes("Exif"));

    const r = await upload(ngoOrg, caseId, ngoAdmin, {
      bytes: original,
      type: "image/jpeg",
    });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.equal(storage.size, 1);

    const [row] = await rows(
      "SELECT id, document_type, storage_key, content_type, size_bytes, uploaded_by_user_id FROM organization.verification_document WHERE verification_case_id = $1",
      [caseId],
    );
    assert.ok(row);
    const stored = storage.get(
      VERIFICATION_DOCUMENTS_BUCKET,
      row["storage_key"] as string,
    );
    assert.ok(stored, "object exists in the private bucket");
    assert.equal(stored.bytes.includes("Exif"), false);
    assert.equal(stored.bytes.includes(GPS_MARKER), false);
    assert.equal((await sharp(stored.bytes).metadata()).exif, undefined);
    assert.equal(stored.contentType, "image/jpeg");

    assert.equal(row["document_type"], TYPE);
    assert.equal(row["content_type"], "image/jpeg");
    assert.equal(row["size_bytes"], stored.bytes.length);
    assert.equal(row["uploaded_by_user_id"], ngoAdmin);
    // Key is org/case/random: no client file name.
    assert.match(
      row["storage_key"] as string,
      new RegExp(`^${ngoOrg}/${caseId}/[0-9a-f-]{36}$`),
    );
    assert.equal(JSON.stringify(row).includes("ignored-name"), false);

    // The response carries no storage key or URL.
    assert.equal(r.json["id"], row["id"]);
    assert.equal(
      JSON.stringify(r.json).includes(row["storage_key"] as string),
      false,
    );
    assert.equal(r.json["sizeBytes"], stored.bytes.length);

    const audit = await rows(
      "SELECT metadata FROM organization.audit_event WHERE action = 'document.upload' AND actor = $1 AND resource = $2",
      [ngoAdmin, `verification_case:${caseId}`],
    );
    assert.equal(audit.length, 1);
    assert.equal(
      (audit[0]?.["metadata"] as Record<string, unknown>)["documentId"],
      row["id"],
    );
  });

  test("the sanitizer port runs for images only and its failure is DOCUMENT_REJECTED (test double)", async () => {
    policy = TEST_POLICY;
    storage = new InMemoryDocumentStorage();
    const fake = new FakeImageSanitizer();
    sanitizer = fake;
    const caseId = await freshCase(ngoOrg, ngoAdmin);

    const png = await upload(ngoOrg, caseId, ngoAdmin, {
      bytes: await plainPng(),
      type: "image/png",
    });
    assert.equal(png.status, 201);
    assert.deepEqual(
      fake.calls.map((c) => c.contentType),
      ["image/png"],
    );
    const [pngRow] = await rows(
      "SELECT storage_key, size_bytes FROM organization.verification_document WHERE verification_case_id = $1",
      [caseId],
    );
    assert.deepEqual(
      storage.get(
        VERIFICATION_DOCUMENTS_BUCKET,
        pngRow?.["storage_key"] as string,
      )?.bytes,
      fake.output,
    );
    assert.equal(pngRow?.["size_bytes"], fake.output.length);

    const pdf = await upload(ngoOrg, caseId, ngoAdmin, {
      bytes: pdfBytes(),
      type: "application/pdf",
    });
    assert.equal(pdf.status, 201);
    assert.equal(fake.calls.length, 1);

    const before = storage.size;
    fake.failWith = new (
      await import("../../src/modules/organization/infrastructure/storage/image-sanitizer.ts")
    ).ImageSanitizationError();
    const failed = await upload(ngoOrg, caseId, ngoAdmin, {
      bytes: await plainPng(),
      type: "image/png",
    });
    assert.equal(failed.status, 422);
    assert.equal(code(failed), "DOCUMENT_REJECTED");
    assert.equal(storage.size, before);
    sanitizer = new SharpImageSanitizer();
  });

  test("a document type outside the configured requirements for the organization type is rejected", async () => {
    policy = {
      ...TEST_POLICY,
      verificationDocumentRequirements: { NGO: [TYPE] },
    };
    storage = new InMemoryDocumentStorage();
    const caseId = await freshCase(ngoOrg, ngoAdmin);
    const wrong = await upload(
      ngoOrg,
      caseId,
      ngoAdmin,
      { bytes: pdfBytes(), type: "application/pdf" },
      "SOMETHING_ELSE",
    );
    assert.equal(wrong.status, 422);
    assert.equal(code(wrong), "DOCUMENT_REJECTED");
    assert.equal(storage.size, 0);
    const right = await upload(ngoOrg, caseId, ngoAdmin, {
      bytes: pdfBytes(),
      type: "application/pdf",
    });
    assert.equal(right.status, 201);
  });

  test("FS-028: when the commit fails after the object was written, the object is deleted and no row exists", async () => {
    policy = TEST_POLICY;
    storage = new InMemoryDocumentStorage();
    sanitizer = new SharpImageSanitizer();
    const caseId = await freshCase(ngoOrg, ngoAdmin);
    uowCalls = 0;
    // Between the pre-check and the commit the case is submitted, so the commit refuses.
    beforeCommit = async () => {
      await h.admin.query(
        "UPDATE organization.verification_case SET status = 'SUBMITTED' WHERE id = $1",
        [caseId],
      );
    };
    const r = await upload(ngoOrg, caseId, ngoAdmin, {
      bytes: pdfBytes(),
      type: "application/pdf",
    });
    assert.equal(r.status, 409);
    assert.equal(code(r), "INVALID_STATE_TRANSITION");
    assert.equal(storage.size, 0, "orphan object removed");
    assert.equal(await docCount(caseId), 0);
    assert.deepEqual(cleanupFailures, []);
  });

  test("FS-028: if the compensating delete also fails, the key is reported for cleanup", async () => {
    policy = TEST_POLICY;
    storage = new InMemoryDocumentStorage();
    const caseId = await freshCase(ngoOrg, ngoAdmin);
    uowCalls = 0;
    beforeCommit = async () => {
      await h.admin.query(
        "UPDATE organization.verification_case SET status = 'SUBMITTED' WHERE id = $1",
        [caseId],
      );
      storage.failWith = new Error("storage down");
    };
    const r = await upload(ngoOrg, caseId, ngoAdmin, {
      bytes: pdfBytes(),
      type: "application/pdf",
    });
    storage.failWith = undefined;
    assert.equal(r.status, 409);
    assert.equal(cleanupFailures.length, 1);
    assert.match(cleanupFailures[0] ?? "", new RegExp(`^${ngoOrg}/${caseId}/`));
    assert.equal(
      storage.size,
      1,
      "the orphan remains and is named in the report",
    );
    assert.equal(await docCount(caseId), 0);
    cleanupFailures.length = 0;
  });

  test("a storage outage on upload is 503 STORAGE_UNAVAILABLE with no row", async () => {
    policy = TEST_POLICY;
    storage = new InMemoryDocumentStorage();
    const caseId = await freshCase(ngoOrg, ngoAdmin);
    storage.failWith = new Error("storage down");
    const r = await upload(ngoOrg, caseId, ngoAdmin, {
      bytes: pdfBytes(),
      type: "application/pdf",
    });
    storage.failWith = undefined;
    assert.equal(r.status, 503);
    assert.equal(code(r), "STORAGE_UNAVAILABLE");
    assert.equal(await docCount(caseId), 0);
    cleanupFailures.length = 0;
  });

  test("upload to a submitted case is 409 and stores nothing; unknown and foreign cases are 404", async () => {
    policy = TEST_POLICY;
    storage = new InMemoryDocumentStorage();
    const caseId = await freshCase(ngoOrg, ngoAdmin);
    await h.admin.query(
      "UPDATE organization.verification_case SET status = 'SUBMITTED' WHERE id = $1",
      [caseId],
    );
    const submitted = await upload(ngoOrg, caseId, ngoAdmin, {
      bytes: pdfBytes(),
      type: "application/pdf",
    });
    assert.equal(submitted.status, 409);
    assert.equal(storage.size, 0);

    assert.equal(
      (
        await upload(ngoOrg, randomUUID(), ngoAdmin, {
          bytes: pdfBytes(),
          type: "application/pdf",
        })
      ).status,
      404,
    );
    assert.equal(
      (
        await upload(ngoOrg, "not-a-uuid", ngoAdmin, {
          bytes: pdfBytes(),
          type: "application/pdf",
        })
      ).status,
      404,
    );
    // Another organization's DRAFT case id named under the caller's own organization.
    const foreignOrg = await h.newOrganization(otherAdmin, "NGO");
    const foreign = await openCase(foreignOrg, otherAdmin);
    assert.equal(foreign.status, 201);
    const cross = await upload(ngoOrg, foreign.json["id"] as string, ngoAdmin, {
      bytes: pdfBytes(),
      type: "application/pdf",
    });
    assert.equal(cross.status, 404);
    assert.equal(storage.size, 0);
    assert.equal(await docCount(foreign.json["id"] as string), 0);
  });

  test("FR-090: delete works for DRAFT only, removes the object, marks the row, and is not repeatable", async () => {
    policy = TEST_POLICY;
    storage = new InMemoryDocumentStorage();
    const caseId = await freshCase(ngoOrg, ngoAdmin);
    const up = await upload(ngoOrg, caseId, ngoAdmin, {
      bytes: pdfBytes(),
      type: "application/pdf",
    });
    assert.equal(up.status, 201);
    const documentId = up.json["id"] as string;
    const [row] = await rows(
      "SELECT storage_key FROM organization.verification_document WHERE id = $1",
      [documentId],
    );
    const key = row?.["storage_key"] as string;
    assert.ok(storage.has(VERIFICATION_DOCUMENTS_BUCKET, key));

    // Staff cannot delete; a stranger cannot see it.
    assert.equal(
      (await remove(ngoOrg, caseId, documentId, ngoStaff)).status,
      403,
    );
    assert.equal(
      (await remove(ngoOrg, caseId, documentId, outsider)).status,
      404,
    );
    assert.ok(storage.has(VERIFICATION_DOCUMENTS_BUCKET, key));

    const deleted = await remove(ngoOrg, caseId, documentId, ngoAdmin);
    assert.equal(deleted.status, 204);
    assert.equal(deleted.cacheControl, "no-store");
    assert.equal(storage.has(VERIFICATION_DOCUMENTS_BUCKET, key), false);
    const after = await rows(
      "SELECT deleted_at FROM organization.verification_document WHERE id = $1",
      [documentId],
    );
    assert.ok(after[0]?.["deleted_at"], "metadata row marked deleted");
    assert.equal(
      (await remove(ngoOrg, caseId, documentId, ngoAdmin)).status,
      404,
    );

    const audit = await rows(
      "SELECT count(*)::int AS n FROM organization.audit_event WHERE action = 'document.delete' AND actor = $1 AND resource = $2",
      [ngoAdmin, `verification_document:${documentId}`],
    );
    assert.equal(audit[0]?.["n"], 1);

    // A SUBMITTED case keeps its documents.
    const second = await upload(ngoOrg, caseId, ngoAdmin, {
      bytes: pdfBytes(),
      type: "application/pdf",
    });
    const secondId = second.json["id"] as string;
    const [secondRow] = await rows(
      "SELECT storage_key FROM organization.verification_document WHERE id = $1",
      [secondId],
    );
    await h.admin.query(
      "UPDATE organization.verification_case SET status = 'SUBMITTED' WHERE id = $1",
      [caseId],
    );
    const refused = await remove(ngoOrg, caseId, secondId, ngoAdmin);
    assert.equal(refused.status, 409);
    assert.equal(refused.json["error"]?.code, "INVALID_STATE_TRANSITION");
    assert.ok(
      storage.has(
        VERIFICATION_DOCUMENTS_BUCKET,
        secondRow?.["storage_key"] as string,
      ),
    );
    const kept = await rows(
      "SELECT deleted_at FROM organization.verification_document WHERE id = $1",
      [secondId],
    );
    assert.equal(kept[0]?.["deleted_at"], null);
  });
});
