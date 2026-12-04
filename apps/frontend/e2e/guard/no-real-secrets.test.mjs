// Guard test (PL-001 task 42.5, Requirement 31.6, NFR-6): the E2E suite and the Test_Kit contain no
// real Supabase credential, real Gateway endpoint or hard-coded secret. Run with `node --test`.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { isAllowedHost, scanRepository, scanText } from "./scan.mjs";

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const strict = { allowSyntheticLiterals: false };
const rules = (text, options = strict) =>
  scanText(text, options).map((f) => f.rule);

test("E2E sources and Test_Kit fixtures hold no real-looking secret or endpoint", () => {
  assert.deepEqual(scanRepository(ROOT), []);
});

test("the scanner flags what it must", () => {
  const jwt =
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop";
  assert.ok(rules(`const a = "${jwt}";`).includes("jwt-like"));
  assert.ok(
    rules('fetch("https://abcdefgh.supabase.co/auth/v1")').includes(
      "supabase-host",
    ),
  );
  assert.ok(
    rules('const u = "https://api.pantryloop.in/v1";').includes(
      "real-endpoint",
    ),
  );
  assert.ok(
    rules("const k = process.env.SUPABASE_URL;").includes("real-env-read"),
  );
  assert.ok(
    rules('const x = "' + "a1".repeat(24) + '";').includes(
      "opaque-long-literal",
    ),
  );
  assert.ok(
    rules('const body = { accessToken: "fixture-access-token" };').includes(
      "fixed-credential-literal",
    ),
  );
});

test("the scanner accepts synthetic values", () => {
  assert.deepEqual(rules('const u = "http://127.0.0.1:4300";'), []);
  assert.deepEqual(rules('const u = "https://secret-gateway.invalid";'), []);
  assert.deepEqual(rules("const t = fakeToken(`e2e-${role}`);"), []);
  assert.deepEqual(
    rules('accessToken: "fixture-access-token"', {
      allowSyntheticLiterals: true,
    }),
    [],
  );
  assert.ok(
    rules('accessToken: "sk-abc123"', {
      allowSyntheticLiterals: true,
    }).includes("fixed-credential-literal"),
  );
  assert.equal(isAllowedHost("gateway.pantryloop.example"), true);
  assert.equal(isAllowedHost("api.example.com.evil.io"), false);
});
