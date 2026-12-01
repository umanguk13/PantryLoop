import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { VERIFICATION_DOCUMENTS_BUCKET as B } from "../src/modules/organization/infrastructure/storage/document-storage.ts";
import { HttpSupabaseStorage } from "../src/modules/organization/infrastructure/storage/http-supabase-storage.ts";

// Off by default. Needs RUN_STORAGE_INTEGRATION=1, SUPABASE_URL,
// SUPABASE_SERVICE_ROLE_KEY and an existing private "verification-documents" bucket.
const enabled = process.env["RUN_STORAGE_INTEGRATION"] === "1";

test(
  "HttpSupabaseStorage round trip against a real bucket",
  { skip: !enabled && "set RUN_STORAGE_INTEGRATION=1 to run" },
  async () => {
    const storage = HttpSupabaseStorage.fromEnv();
    assert.ok(storage, "SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY required");
    const key = `integration-test/${randomUUID()}.txt`;
    try {
      await storage.upload(B, key, Buffer.from("hello"), "text/plain");
      const url = await storage.createSignedUrl(B, key, 30);
      assert.equal((await fetch(url)).status, 200);
    } finally {
      await storage.delete(B, key);
    }
  },
);
