import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import fc from "fast-check";
import sharp from "sharp";
import { VERIFICATION_DOCUMENTS_BUCKET } from "../src/modules/organization/infrastructure/storage/document-storage.ts";
import { InMemoryDocumentStorage } from "../src/modules/organization/infrastructure/storage/in-memory-storage.ts";
import { SKIP_REASON } from "./integration/db.ts";
import {
  TEST_POLICY,
  code,
  createVerificationApp,
  type Reply,
  type VerificationApp,
} from "./support/verification-app.ts";
import { pdfBytes } from "./support/verification-fixtures.ts";

// PL-003 task 10.6. Properties 10, 13, 14 and 15 (FR-071, FR-072, FR-081, FR-082, AC-016, AC-020,
// AC-021, AC-034, PRV-004). Real router, use cases, Sharp sanitizer, in-memory storage and PostGIS.
// Run counts are small on purpose: most runs touch the database.

const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PDF_MAGIC = Buffer.from("%PDF-1.4\n");
const MAGIC: Record<string, Buffer> = {
  "image/jpeg": JPEG_MAGIC,
  "image/png": PNG_MAGIC,
  "application/pdf": PDF_MAGIC,
};
const ALLOWED = Object.keys(MAGIC);

const startsWithKnownMagic = (b: Buffer): boolean =>
  Object.values(MAGIC).some((m) => b.subarray(0, m.length).equals(m)) ||
  b.subarray(0, 3).equals(JPEG_MAGIC.subarray(0, 3));

describe("verification properties", { skip: SKIP_REASON }, () => {
  let app: VerificationApp;
  before(async () => {
    app = await createVerificationApp();
    app.policy = TEST_POLICY;
  });
  after(async () => {
    await app?.close();
  });

  test("Property 10: concurrent decisions on an IN_REVIEW case commit exactly once", async () => {
    // Validates: Requirements FR-081, AC-016
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.constantFrom("approve", "reject"), {
          minLength: 2,
          maxLength: 3,
        }),
        async (actions) => {
          const d = await app.submitted();
          assert.equal(
            (await app.review("start-review", d.caseId, app.reviewer)).status,
            200,
          );
          const results = await Promise.all(
            actions.map((a) => app.review(a, d.caseId, app.reviewer)),
          );
          const winners = results.filter((r) => r.status === 200);
          const losers = results.filter((r) => r.status !== 200);
          assert.equal(
            winners.length,
            1,
            JSON.stringify(results.map((r) => r.json)),
          );
          for (const loser of losers as Reply[]) {
            assert.equal(loser.status, 409);
            assert.equal(code(loser), "INVALID_STATE_TRANSITION");
          }
          assert.equal(
            (await app.caseRow(d.caseId)).status,
            winners[0]?.json["status"],
          );
          const decisions =
            (await app.events(d.org, "OrganizationVerified")).length +
            (await app.events(d.org, "OrganizationRejected")).length;
          assert.equal(decisions, 1);
          assert.equal((await app.history(d.org)).length, 1);
        },
      ),
      { numRuns: 12 },
    );
  });

  test("Property 13: a Platform_Admin with an ACTIVE membership is refused on every review action", async () => {
    // Validates: Requirements FR-082, AC-034
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("beforeSubmit", "afterSubmit", "afterStart"),
        fc.constantFrom("NGO_ADMIN", "NGO_STAFF"),
        fc.constantFrom("start-review", "approve", "reject"),
        async (joined, role, action) => {
          const d = await app.draft();
          const join = () =>
            app.h.uow.run(({ repositories }) =>
              repositories.memberships.add(
                app.h.scopeFor(d.org, d.admin),
                app.conflicted,
                role,
              ),
            );
          if (joined === "beforeSubmit") await join();
          assert.equal(
            (await app.submit(d.org, d.caseId, d.admin)).status,
            200,
          );
          if (joined === "afterSubmit") await join();
          // A different Platform_Admin takes the case into review, so approve and reject reach the guard.
          const state = action === "start-review" ? "SUBMITTED" : "IN_REVIEW";
          if (state === "IN_REVIEW") {
            assert.equal(
              (await app.review("start-review", d.caseId, app.reviewer2))
                .status,
              200,
            );
          }
          if (joined === "afterStart") await join();

          const r = await app.review(action, d.caseId, app.conflicted);
          assert.equal(r.status, 403, JSON.stringify(r.json));
          assert.equal(code(r), "FORBIDDEN");
          assert.equal((await app.caseRow(d.caseId)).status, state);
          assert.equal(await app.orgStatus(d.org), "PENDING");
          assert.equal(
            (await app.events(d.org, "OrganizationVerified")).length,
            0,
          );
          assert.equal(
            (await app.events(d.org, "OrganizationRejected")).length,
            0,
          );
        },
      ),
      { numRuns: 12 },
    );
  });

  test("Property 14: a file that fails type, magic-byte or size validation stores nothing", async () => {
    // Validates: Requirements FR-071, FR-072, AC-020
    app.policy = TEST_POLICY;
    app.storage = new InMemoryDocumentStorage();
    const d = await app.draft(false);

    const randomTail = fc
      .uint8Array({ minLength: 0, maxLength: 200 })
      .map((a) => Buffer.from(a));
    const disallowedType = fc
      .tuple(
        fc.constantFrom("text", "application", "video", "audio"),
        fc.stringMatching(/^[a-z]{3,10}$/),
      )
      .map(([a, b]) => `${a}/x-${b}`)
      .filter((t) => !ALLOWED.includes(t));
    const rejected = fc.oneof(
      // Declared type is outside the allowed list, bytes look like anything.
      fc.record({
        kind: fc.constant("type" as const),
        type: disallowedType,
        bytes: fc
          .tuple(fc.constantFrom(...Object.values(MAGIC)), randomTail)
          .map(([m, t]) => Buffer.concat([m, t])),
      }),
      // Allowed declared type, bytes carry a different format's magic.
      fc
        .tuple(
          fc.constantFrom(...ALLOWED),
          fc.constantFrom(...ALLOWED),
          randomTail,
        )
        .filter(([declared, actual]) => declared !== actual)
        .map(([declared, actual, tail]) => ({
          kind: "magic" as const,
          type: declared,
          bytes: Buffer.concat([MAGIC[actual] as Buffer, tail]),
        })),
      // Allowed declared type, bytes carry no known magic at all.
      fc
        .tuple(
          fc.constantFrom(...ALLOWED),
          fc
            .uint8Array({ minLength: 1, maxLength: 200 })
            .map((a) => Buffer.from(a)),
        )
        .filter(([, bytes]) => !startsWithKnownMagic(bytes))
        .map(([declared, bytes]) => ({
          kind: "magic" as const,
          type: declared,
          bytes,
        })),
      // Allowed declared type, correct magic, over the size limit.
      fc
        .tuple(
          fc.constantFrom(...ALLOWED),
          fc.integer({ min: 100_001, max: 140_000 }),
          fc.integer({ min: 0, max: 255 }),
        )
        .map(([declared, size, fill]) => ({
          kind: "size" as const,
          type: declared,
          bytes: Buffer.concat([
            MAGIC[declared] as Buffer,
            Buffer.alloc(size - (MAGIC[declared] as Buffer).length, fill),
          ]),
        })),
    );

    await fc.assert(
      fc.asyncProperty(rejected, async (file) => {
        const r = await app.upload(d.org, d.caseId, d.admin, {
          bytes: file.bytes,
          type: file.type,
        });
        if (file.kind === "size") {
          assert.equal(r.status, 413, JSON.stringify(r.json));
          assert.equal(code(r), "PAYLOAD_TOO_LARGE");
        } else {
          assert.equal(
            r.status,
            422,
            `${file.kind} ${file.type}: ${JSON.stringify(r.json)}`,
          );
          assert.equal(code(r), "DOCUMENT_REJECTED");
        }
        assert.equal(app.storage.size, 0, "no object stored");
        assert.equal(await app.docCount(d.caseId), 0, "no metadata row");
      }),
      { numRuns: 40 },
    );
    // The case still accepts a valid file afterwards.
    assert.equal(
      (
        await app.upload(d.org, d.caseId, d.admin, {
          bytes: pdfBytes(),
          type: "application/pdf",
        })
      ).status,
      201,
    );
  });

  test("Property 15: stored images carry no EXIF or GPS metadata, whatever the original held", async () => {
    // Validates: Requirements FR-071, PRV-004, AC-021
    const dms = fc
      .tuple(
        fc.integer({ min: 0, max: 89 }),
        fc.integer({ min: 0, max: 59 }),
        fc.integer({ min: 0, max: 59 }),
      )
      .map(([d, m, s]) => `${d}/1 ${m}/1 ${s}/1`);
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("jpeg", "png"),
        fc.integer({ min: 1, max: 24 }),
        fc.integer({ min: 1, max: 24 }),
        fc.stringMatching(/^[A-Za-z0-9]{8,400}$/),
        fc.constantFrom("N", "S"),
        fc.constantFrom("E", "W"),
        dms,
        dms,
        async (format, width, height, text, latRef, lonRef, lat, lon) => {
          const marker = `mk${text}`;
          const base = sharp({
            create: { width, height, channels: 3, background: "#cc3300" },
          });
          const original = await base[format]()
            .withExif({
              IFD0: { Copyright: marker, ImageDescription: marker },
              IFD3: {
                GPSLatitudeRef: latRef,
                GPSLatitude: lat,
                GPSLongitudeRef: lonRef,
                GPSLongitude: lon,
              },
            })
            .toBuffer();
          assert.ok(
            (await sharp(original).metadata()).exif !== undefined,
            "fixture carries EXIF",
          );
          assert.ok(original.includes(marker), "fixture carries the marker");

          app.storage = new InMemoryDocumentStorage();
          const d = await app.draft(false);
          const type = `image/${format}`;
          const r = await app.upload(d.org, d.caseId, d.admin, {
            bytes: original,
            type,
          });
          assert.equal(r.status, 201, JSON.stringify(r.json));
          const [row] = await app.rows(
            "SELECT storage_key FROM organization.verification_document WHERE verification_case_id = $1",
            [d.caseId],
          );
          const stored = app.storage.get(
            VERIFICATION_DOCUMENTS_BUCKET,
            row?.["storage_key"] as string,
          );
          assert.ok(stored, "object is in the private bucket");
          assert.equal(stored.bytes.includes(marker), false, "marker removed");
          assert.equal(
            stored.bytes.includes("Exif"),
            false,
            "EXIF header removed",
          );
          const meta = await sharp(stored.bytes).metadata();
          assert.equal(meta.exif, undefined);
          assert.equal(meta.width, width, "pixels survive");
          assert.equal(meta.height, height);
        },
      ),
      { numRuns: 10 },
    );
  });
});
