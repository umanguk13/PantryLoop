import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import { AppError } from "@pantryloop/backend-common";
import fc from "fast-check";
import sharp from "sharp";
import {
  createVerificationWorkflow,
  detectContentType,
  normalizeContentType,
} from "../src/modules/organization/application/verification-workflow.ts";
import { createTenantScope } from "../src/modules/organization/domain/tenant-scope.ts";
import type { OrganizationPolicyConfig } from "../src/modules/organization/infrastructure/policy/policy-config.ts";
import {
  ImageSanitizationError,
  SharpImageSanitizer,
} from "../src/modules/organization/infrastructure/storage/image-sanitizer.ts";
import { InMemoryDocumentStorage } from "../src/modules/organization/infrastructure/storage/in-memory-storage.ts";
import {
  FakeImageSanitizer,
  GPS_MARKER,
  jpegWithGps,
  pdfBytes,
  plainPng,
} from "./support/verification-fixtures.ts";

// PL-003 task 10.1. FR-071 to FR-073, PRV-004, AC-020, AC-021 at unit level (no database).

const scope = createTenantScope({
  organizationId: randomUUID(),
  callerUserId: randomUUID(),
  callerRole: "NGO_ADMIN",
});

/** A unit of work that fails the test if any code reaches the database. */
const untouchedUow = {
  run: () => assert.fail("the database must not be touched"),
  asCommonUnitOfWork: () => assert.fail("the database must not be touched"),
};

function workflowWith(policy: OrganizationPolicyConfig) {
  const storage = new InMemoryDocumentStorage();
  const sanitizer = new FakeImageSanitizer();
  const workflow = createVerificationWorkflow({
    uow: untouchedUow as never,
    storage,
    sanitizer,
    policy: () => policy,
  });
  return { workflow, storage, sanitizer };
}

describe("detectContentType", () => {
  test("recognises JPEG, PNG, WebP and PDF by signature", async () => {
    assert.equal(detectContentType(await jpegWithGps()), "image/jpeg");
    assert.equal(detectContentType(await plainPng()), "image/png");
    assert.equal(detectContentType(pdfBytes()), "application/pdf");
    const webp = await sharp({
      create: { width: 2, height: 2, channels: 3, background: "#fff" },
    })
      .webp()
      .toBuffer();
    assert.equal(detectContentType(webp), "image/webp");
  });

  test("returns null for text, empty and truncated input", () => {
    assert.equal(detectContentType(Buffer.from("hello world")), null);
    assert.equal(detectContentType(Buffer.alloc(0)), null);
    assert.equal(detectContentType(Buffer.from([0xff, 0xd8])), null);
    assert.equal(detectContentType(Buffer.from("RIFF1234WAVE")), null);
  });

  test("normalizeContentType drops parameters and case", () => {
    assert.equal(normalizeContentType("Image/JPEG; charset=x"), "image/jpeg");
  });

  test("property: bytes that start with no known signature are never detected", () => {
    fc.assert(
      fc.property(fc.uint8Array({ minLength: 0, maxLength: 64 }), (raw) => {
        const bytes = Buffer.from(raw);
        // Force a first byte that starts none of the four signatures (FF, 89, 52, 25).
        if (bytes.length > 0) bytes[0] = 0x00;
        assert.equal(detectContentType(bytes), null);
      }),
    );
  });
});

describe("SharpImageSanitizer (AC-021, PRV-004)", () => {
  test("removes EXIF and GPS from a JPEG and keeps it a decodable JPEG", async () => {
    const input = await jpegWithGps();
    assert.ok(input.includes("Exif"));
    assert.ok(input.includes(GPS_MARKER));
    const output = await new SharpImageSanitizer().sanitize(
      input,
      "image/jpeg",
    );
    const meta = await sharp(output).metadata();
    assert.equal(meta.format, "jpeg");
    assert.equal(meta.exif, undefined);
    assert.equal(output.includes("Exif"), false);
    assert.equal(output.includes(GPS_MARKER), false);
    assert.equal(detectContentType(output), "image/jpeg");
  });

  test("a PNG is re-encoded as a PNG", async () => {
    const output = await new SharpImageSanitizer().sanitize(
      await plainPng(),
      "image/png",
    );
    assert.equal(detectContentType(output), "image/png");
  });

  test("a file with a JPEG signature that is not an image is refused", async () => {
    const forged = Buffer.concat([
      Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
      Buffer.from("this is not a jpeg body"),
    ]);
    await assert.rejects(
      new SharpImageSanitizer().sanitize(forged, "image/jpeg"),
      ImageSanitizationError,
    );
  });
});

describe("upload policy is checked first (FR-073)", () => {
  const input = {
    scope,
    caseId: randomUUID(),
    documentType: "REGISTRATION_CERT",
    declaredContentType: "application/pdf",
    bytes: pdfBytes(),
    correlationId: randomUUID(),
  };

  for (const [name, policy] of [
    ["nothing set", {}],
    ["types only", { verificationAllowedContentTypes: ["application/pdf"] }],
    ["max size only", { verificationMaxDocumentBytes: 1000 }],
    [
      "max size zero",
      {
        verificationAllowedContentTypes: ["application/pdf"],
        verificationMaxDocumentBytes: 0,
      },
    ],
  ] as const) {
    test(`${name}: POLICY_NOT_CONFIGURED, no database access, nothing stored`, async () => {
      const { workflow, storage, sanitizer } = workflowWith(policy);
      await assert.rejects(workflow.uploadDocument(input), (error: unknown) => {
        assert.ok(error instanceof AppError);
        assert.equal(error.status, 503);
        assert.equal(error.code, "POLICY_NOT_CONFIGURED");
        return true;
      });
      assert.equal(storage.size, 0);
      assert.equal(sanitizer.calls.length, 0);
      assert.throws(() => workflow.maxUploadBytes(), AppError);
    });
  }
});
