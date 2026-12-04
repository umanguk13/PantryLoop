import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import fc from "fast-check";
import sharp from "sharp";
import { validateAndStripEvidence } from "../../src/modules/fulfillment/infrastructure/storage/images.ts";

const policy = {
  maxSizeBytes: 100_000,
  allowedContentTypes: ["image/jpeg", "image/png"],
  signedUrlTtlSeconds: 60,
};

test("generated JPEG and PNG images lose EXIF, retain pixels and reject mismatched MIME", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.integer({ min: 1, max: 8 }),
      fc.integer({ min: 1, max: 8 }),
      fc.integer({ min: 0, max: 0xffffff }),
      fc.constantFrom("image/jpeg", "image/png"),
      async (width, height, color, contentType) => {
        const source = sharp({
          create: {
            width,
            height,
            channels: 3,
            background: `#${color.toString(16).padStart(6, "0")}`,
          },
        });
        const input = await (
          contentType === "image/jpeg" ? source.jpeg() : source.png()
        )
          .withMetadata()
          .toBuffer();
        assert.ok((await sharp(input).metadata()).exif);
        const result = await validateAndStripEvidence(
          input,
          contentType,
          policy,
        );
        const metadata = await sharp(result.bytes).metadata();
        assert.equal(metadata.exif, undefined);
        assert.equal(metadata.width, width);
        assert.equal(metadata.height, height);
        assert.equal(
          result.contentHash,
          createHash("sha256").update(result.bytes).digest("hex"),
        );
        await assert.rejects(
          validateAndStripEvidence(
            input,
            contentType === "image/jpeg" ? "image/png" : "image/jpeg",
            policy,
          ),
          { code: "EVIDENCE_REJECTED" },
        );
      },
    ),
    { numRuns: 100 },
  );
});
