import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { loadConfig } from "@pantryloop/backend-common";
import fc from "fast-check";
import sharp from "sharp";
import { serviceConfigSchema } from "../../src/config/config.ts";
import { validateAndStripEvidence } from "../../src/modules/fulfillment/infrastructure/storage/images.ts";
import { InMemoryEvidenceStorage } from "../../src/modules/fulfillment/infrastructure/storage/in-memory-storage.ts";
import { createEvidenceStorage } from "../../src/modules/fulfillment/infrastructure/storage/supabase-storage.ts";

const policy = {
  maxSizeBytes: 100_000,
  allowedContentTypes: ["image/jpeg", "image/png"],
  signedUrlTtlSeconds: 60,
};
test("reencoding removes EXIF and hashes only stripped bytes", async () => {
  const original = await sharp({
    create: { width: 3, height: 3, channels: 3, background: "#ff0000" },
  })
    .jpeg()
    .withMetadata()
    .toBuffer();
  assert.ok((await sharp(original).metadata()).exif);
  const result = await validateAndStripEvidence(original, "image/jpeg", policy);
  assert.equal((await sharp(result.bytes).metadata()).exif, undefined);
  assert.equal(
    result.contentHash,
    createHash("sha256").update(result.bytes).digest("hex"),
  );
  const storage = new InMemoryEvidenceStorage();
  await storage.put({
    key: "opaque",
    bytes: result.bytes,
    contentType: result.contentType,
  });
  result.bytes.fill(0);
  assert.notDeepEqual(storage.objects.get("opaque")?.bytes, result.bytes);
  assert.match(
    await storage.signedUrl("opaque", 60),
    /^https:\/\/evidence\.invalid\/signed\//,
  );
  await storage.remove("opaque");
  await assert.rejects(storage.signedUrl("opaque", 60));
});

test("invalid image bytes and mismatched magic never pass validation", async () => {
  await fc.assert(
    fc.asyncProperty(fc.uint8Array({ maxLength: 300 }), async (bytes) => {
      const data = Buffer.concat([Buffer.from([0]), Buffer.from(bytes)]);
      await assert.rejects(
        validateAndStripEvidence(data, "image/jpeg", policy),
        { code: "EVIDENCE_REJECTED" },
      );
    }),
    { numRuns: 100 },
  );
  await assert.rejects(
    validateAndStripEvidence(Buffer.alloc(101), "image/png", {
      ...policy,
      maxSizeBytes: 100,
    }),
    { code: "PAYLOAD_TOO_LARGE" },
  );
});

test("storage fails closed for missing config and public buckets", async () => {
  const minimal = {
    SERVICE_NAME: "fulfillment-service",
    PORT: "3005",
    NODE_ENV: "test",
  };
  await assert.rejects(
    createEvidenceStorage(loadConfig(serviceConfigSchema, minimal)).signedUrl(
      "key",
      60,
    ),
    { code: "UPSTREAM_UNAVAILABLE" },
  );
  const config = loadConfig(serviceConfigSchema, {
    ...minimal,
    SUPABASE_URL: "https://storage.invalid",
    SUPABASE_SERVICE_ROLE_KEY: "not-a-real-key",
    STORAGE_BUCKET_FULFILLMENT_EVIDENCE: "private-bucket",
  });
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return Response.json({ id: "private-bucket", public: true });
  };
  try {
    await assert.rejects(
      createEvidenceStorage(config).put({
        key: "image",
        bytes: Buffer.from("data"),
        contentType: "image/png",
      }),
      { code: "UPSTREAM_UNAVAILABLE" },
    );
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = original;
  }
});

test("private storage uses authenticated object endpoints and rejects hostile signed URLs", async () => {
  const config = loadConfig(serviceConfigSchema, {
    SERVICE_NAME: "fulfillment-service",
    PORT: "3005",
    NODE_ENV: "test",
    SUPABASE_URL: "https://storage.invalid",
    SUPABASE_SERVICE_ROLE_KEY: "not-a-real-key",
    STORAGE_BUCKET_FULFILLMENT_EVIDENCE: "private-bucket",
  });
  const original = globalThis.fetch;
  const requests: string[] = [];
  let malicious = false;
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    requests.push(`${init?.method ?? "GET"} ${url.pathname}`);
    if (url.pathname.includes("/bucket/"))
      return Response.json({ id: "private-bucket", public: false });
    if (url.pathname.includes("/object/sign/"))
      return Response.json({
        signedURL: malicious
          ? "https://attacker.invalid/"
          : "/object/sign/private-bucket/opaque?token=synthetic",
      });
    return Response.json({});
  };
  try {
    const storage = createEvidenceStorage(config);
    await storage.put({
      key: "opaque",
      bytes: Buffer.from("data"),
      contentType: "image/png",
    });
    assert.equal(
      await storage.signedUrl("opaque", 60),
      "https://storage.invalid/storage/v1/object/sign/private-bucket/opaque?token=synthetic",
    );
    malicious = true;
    await assert.rejects(storage.signedUrl("opaque", 60), {
      code: "UPSTREAM_UNAVAILABLE",
    });
    await storage.remove("opaque");
    assert.ok(
      requests.includes("DELETE /storage/v1/object/private-bucket/opaque"),
    );
    await assert.rejects(storage.signedUrl("../other", 60), {
      code: "UPSTREAM_UNAVAILABLE",
    });
  } finally {
    globalThis.fetch = original;
  }
});
