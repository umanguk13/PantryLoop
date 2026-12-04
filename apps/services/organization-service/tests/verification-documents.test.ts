import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import sharp from "sharp";
import { VERIFICATION_DOCUMENTS_BUCKET } from "../src/modules/organization/infrastructure/storage/document-storage.ts";
import { InMemoryDocumentStorage } from "../src/modules/organization/infrastructure/storage/in-memory-storage.ts";
import { SKIP_REASON } from "./integration/db.ts";
import {
  TEST_POLICY,
  TYPE,
  code,
  createVerificationApp,
  type VerificationApp,
} from "./support/verification-app.ts";
import {
  GPS_MARKER,
  jpegWithGps,
  pdfBytes,
} from "./support/verification-fixtures.ts";

// PL-003 task 10.5 (document part): FR-070 to FR-073, FR-090, AC-020, AC-021, AC-023 (unset policy),
// FS-018, FS-028, PRV-004. Real Sharp sanitizer, in-memory storage, PostGIS.

describe("verification document upload", { skip: SKIP_REASON }, () => {
  let app: VerificationApp;
  before(async () => {
    app = await createVerificationApp();
  });
  after(async () => {
    await app?.close();
  });
  const pdf = () => ({ bytes: pdfBytes(), type: "application/pdf" });
  const fresh = () => {
    app.policy = TEST_POLICY;
    app.storage = new InMemoryDocumentStorage();
    app.cleanupFailures.length = 0;
    return app.draft(false);
  };

  test("AC-020 / FS-018: disallowed type, mismatched magic bytes and oversize are refused and store nothing", async () => {
    const d = await fresh();
    const jpeg = await jpegWithGps();

    const disallowed = await app.upload(d.org, d.caseId, d.admin, {
      bytes: Buffer.from("plain text"),
      type: "text/plain",
    });
    assert.equal(disallowed.status, 422);
    assert.equal(code(disallowed), "DOCUMENT_REJECTED");

    const exe = await app.upload(d.org, d.caseId, d.admin, {
      bytes: Buffer.from("MZ\x90\x00"),
      type: "application/x-msdownload",
    });
    assert.equal(exe.status, 422);

    // Declared PNG, JPEG bytes. Declared JPEG, PDF bytes. Declared PDF, JPEG bytes.
    for (const file of [
      { bytes: jpeg, type: "image/png" },
      { bytes: pdfBytes(), type: "image/jpeg" },
      { bytes: jpeg, type: "application/pdf" },
    ]) {
      const r = await app.upload(d.org, d.caseId, d.admin, file);
      assert.equal(r.status, 422, file.type);
      assert.equal(code(r), "DOCUMENT_REJECTED");
    }

    const big = Buffer.concat([pdfBytes(), Buffer.alloc(150_000, 0x41)]);
    const oversize = await app.upload(d.org, d.caseId, d.admin, {
      bytes: big,
      type: "application/pdf",
    });
    assert.equal(oversize.status, 413);
    assert.equal(code(oversize), "PAYLOAD_TOO_LARGE");

    assert.equal(app.storage.size, 0, "no byte stored");
    assert.equal(await app.docCount(d.caseId), 0, "no metadata row");
    const audits = await app.rows(
      "SELECT count(*)::int AS n FROM organization.audit_event WHERE action = 'document.upload' AND resource = $1",
      [`verification_case:${d.caseId}`],
    );
    assert.equal(audits[0]?.["n"], 0);

    // The same case still accepts a valid file.
    assert.equal(
      (await app.upload(d.org, d.caseId, d.admin, pdf())).status,
      201,
    );
  });

  test("AC-021 / PRV-004: a JPEG with GPS is stored without EXIF or GPS", async () => {
    const d = await fresh();
    const original = await jpegWithGps();
    assert.ok(original.includes("Exif"), "fixture carries EXIF");
    assert.ok((await sharp(original).metadata()).exif !== undefined);

    const r = await app.upload(d.org, d.caseId, d.admin, {
      bytes: original,
      type: "image/jpeg",
    });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    const [row] = await app.rows(
      "SELECT storage_key, content_type FROM organization.verification_document WHERE verification_case_id = $1",
      [d.caseId],
    );
    const stored = app.storage.get(
      VERIFICATION_DOCUMENTS_BUCKET,
      row?.["storage_key"] as string,
    );
    assert.ok(stored, "object is in the private bucket");
    assert.equal(stored.bytes.includes("Exif"), false);
    assert.equal(stored.bytes.includes(GPS_MARKER), false);
    const meta = await sharp(stored.bytes).metadata();
    assert.equal(meta.exif, undefined);
    assert.equal(meta.format, "jpeg");
    assert.equal(meta.width, 8, "pixels survive");
    assert.equal(
      JSON.stringify(r.json).includes(row?.["storage_key"] as string),
      false,
    );
  });

  test("AC-023 / FR-073: unset policy returns 503 POLICY_NOT_CONFIGURED and leaves no partial write", async () => {
    const d = await fresh();
    for (const unset of [
      {},
      { ...TEST_POLICY, verificationAllowedContentTypes: undefined },
      { ...TEST_POLICY, verificationMaxDocumentBytes: undefined },
    ]) {
      app.policy = unset;
      const r = await app.upload(d.org, d.caseId, d.admin, pdf());
      assert.equal(r.status, 503, JSON.stringify(r.json));
      assert.equal(code(r), "POLICY_NOT_CONFIGURED");
      assert.equal(app.storage.size, 0);
      assert.equal(await app.docCount(d.caseId), 0);
    }
    app.policy = TEST_POLICY;
    assert.equal(
      (await app.upload(d.org, d.caseId, d.admin, pdf())).status,
      201,
    );
  });

  test("FS-028: orphan cleanup after a failed commit removes the stored object and leaves no row", async () => {
    const d = await fresh();
    app.resetUowCalls();
    // Between the pre-check and the commit the case is submitted, so the commit refuses.
    app.beforeCommit = async () => {
      await app.h.admin.query(
        "UPDATE organization.verification_case SET status = 'SUBMITTED' WHERE id = $1",
        [d.caseId],
      );
    };
    const r = await app.upload(d.org, d.caseId, d.admin, pdf());
    assert.equal(r.status, 409);
    assert.equal(code(r), "INVALID_STATE_TRANSITION");
    assert.equal(app.storage.size, 0, "orphan object deleted");
    assert.equal(await app.docCount(d.caseId), 0);
    assert.deepEqual(app.cleanupFailures, []);
  });

  test("FS-028: when the compensating delete also fails, the orphan key is reported", async () => {
    const d = await fresh();
    app.resetUowCalls();
    app.beforeCommit = async () => {
      await app.h.admin.query(
        "UPDATE organization.verification_case SET status = 'SUBMITTED' WHERE id = $1",
        [d.caseId],
      );
      app.storage.failWith = new Error("storage down");
    };
    const r = await app.upload(d.org, d.caseId, d.admin, pdf());
    app.storage.failWith = undefined;
    assert.equal(r.status, 409);
    assert.equal(app.cleanupFailures.length, 1);
    assert.match(
      app.cleanupFailures[0] ?? "",
      new RegExp(`^${d.org}/${d.caseId}/`),
    );
    assert.equal(app.storage.size, 1, "orphan remains and is named");
    assert.equal(await app.docCount(d.caseId), 0);
    app.cleanupFailures.length = 0;
  });

  test("a requirement type outside the policy list is refused; only DRAFT cases accept uploads", async () => {
    const d = await fresh();
    const wrong = await app.upload(
      d.org,
      d.caseId,
      d.admin,
      pdf(),
      "SOMETHING_ELSE",
    );
    assert.equal(wrong.status, 422);
    assert.equal(code(wrong), "DOCUMENT_REJECTED");
    assert.equal(app.storage.size, 0);
    assert.equal(
      (await app.upload(d.org, d.caseId, d.admin, pdf(), TYPE)).status,
      201,
    );
    await app.h.admin.query(
      "UPDATE organization.verification_case SET status = 'SUBMITTED' WHERE id = $1",
      [d.caseId],
    );
    const late = await app.upload(d.org, d.caseId, d.admin, pdf());
    assert.equal(late.status, 409);
    assert.equal(app.storage.size, 1);
  });
});
