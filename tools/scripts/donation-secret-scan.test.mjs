// PL-004 task 17.6, AC-036. Fixtures are assembled from fragments at run time, so this file holds
// no real-looking secret and is not flagged by the scan itself.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { scanFileName, scanText } from "./donation-secret-scan.mjs";

const script = join(
  dirname(fileURLToPath(import.meta.url)),
  "donation-secret-scan.mjs",
);
const j = (...parts) => parts.join("");
const rand = (n) => "aB3dE5gH7jK9mN1pQ2sT4vW6yZ0xC8fR".repeat(3).slice(0, n);

let base;
before(() => {
  base = mkdtempSync(join(tmpdir(), "donation-scan-"));
});
after(() => rmSync(base, { recursive: true, force: true }));

function make(name, files) {
  const dir = join(base, name);
  mkdirSync(dir, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  return dir;
}
const run = (...dirs) =>
  spawnSync(process.execPath, [script, ...dirs], { encoding: "utf8" });

describe("donation-secret-scan content rules (positive)", () => {
  const positives = {
    "aws-access-key-id": j("k = '", "AK", "IA", "ABCDEFGH12345678", "'"),
    "aws-secret-access-key": j("aws_secret_", "access_key = '", rand(40), "'"),
    "private-key-header": j("-----BEGIN ", "RSA PRIVATE", " KEY-----"),
    jwt: j(
      "t = '",
      "ey",
      "J",
      rand(12),
      ".ey",
      "J",
      rand(12),
      ".",
      rand(16),
      "'",
    ),
    "service-role-key-literal": j(
      "SUPABASE_SERVICE_",
      "ROLE_KEY = '",
      rand(30),
      "'",
    ),
    "supabase-secret-key": j("sb_", "secret_", rand(24)),
    "provisioning-cloudformation": j(
      "AWSTemplate",
      "FormatVersion: '2010-09-09'",
    ),
    "provisioning-terraform": j('resource "', 'aws_s3_bucket" "b" {}'),
    "provisioning-cdk-pulumi": j("import * as cdk from '", "aws-cdk", "-lib';"),
  };
  for (const [rule, sample] of Object.entries(positives)) {
    it(`detects ${rule}`, () => {
      assert.ok(
        scanText(sample).some((h) => h.rule === rule),
        rule,
      );
    });
  }
});

describe("donation-secret-scan content rules (negative)", () => {
  it("ignores a service-role name without a literal value", () => {
    assert.deepEqual(
      scanText(
        "const n = 'SUPABASE_SERVICE_ROLE_KEY'; env.SUPABASE_SERVICE_ROLE_KEY",
      ),
      [],
    );
  });
  it("ignores an obvious placeholder service-role value", () => {
    assert.deepEqual(
      scanText("SUPABASE_SERVICE_ROLE_KEY: 'service-role-test-value'"),
      [],
    );
  });
  it("ignores a Bearer header with short dummy segments", () => {
    assert.deepEqual(scanText("authorization: 'Bearer a.b.c'"), []);
  });
  it("ignores ordinary service code", () => {
    assert.deepEqual(
      scanText(
        "import { z } from 'zod';\nCREATE TABLE donation.donations (id uuid);",
      ),
      [],
    );
  });
});

describe("donation-secret-scan file names", () => {
  for (const name of [
    "main.tf",
    "prod.tfvars",
    "Pulumi.dev.yaml",
    "cdk.json",
    "stack.template.json",
    "id.pem",
    ".env",
  ]) {
    it(`rejects ${name}`, () => assert.ok(scanFileName(name).length > 0));
  }
  for (const name of [
    ".env.example",
    "service.ts",
    "migration.sql",
    "Dockerfile",
  ]) {
    it(`accepts ${name}`, () => assert.deepEqual(scanFileName(name), []));
  }
});

describe("donation-secret-scan CLI", () => {
  it("passes a clean tree", () => {
    const dir = make("clean", {
      "src/a.ts": "export const a = 1;",
      "prisma/migrations/1/migration.sql": "SELECT 1;",
    });
    const r = run(dir);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /no secrets or provisioning artifacts found/);
  });
  it("fails on a secret in a test and does not print the matched text", () => {
    const dir = make("dirty", {
      "tests/x.test.ts": j("k='", "AK", "IA", "ABCDEFGH12345678'"),
    });
    const r = run(dir);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /aws-access-key-id in .*x\.test\.ts:1/);
    assert.doesNotMatch(r.stderr, /ABCDEFGH/);
  });
  it("fails on a provisioning file under prisma migrations", () => {
    const dir = make("prov", { "prisma/migrations/main.tf": "# empty" });
    const r = run(dir);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /provisioning-file-terraform/);
  });
  it("fails when the target is missing", () => {
    const r = run(join(base, "nope"));
    assert.equal(r.status, 1);
    assert.match(r.stderr, /MISSING/);
  });
});
