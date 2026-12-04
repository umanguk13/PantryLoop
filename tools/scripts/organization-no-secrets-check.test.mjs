// PL-003 task 15.6 self-test (AC-038). Planted fixtures are built at runtime in a temp dir so this
// file itself contains no secret-shaped literal.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  ALLOWLIST,
  scanRoot,
  scanText,
} from "./organization-no-secrets-check.mjs";

const script = join(
  dirname(fileURLToPath(import.meta.url)),
  "organization-no-secrets-check.mjs",
);
let base;
const svc = ["apps", "services", "organization-service"];

function make(name, files) {
  const dir = join(base, name);
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  return dir;
}
const run = (root) =>
  spawnSync(process.execPath, [script, root], { encoding: "utf8" });

before(() => {
  base = mkdtempSync(join(tmpdir(), "org-no-secrets-"));
});
after(() => rmSync(base, { recursive: true, force: true }));

describe("organization no-secrets check", () => {
  it("detects a planted AWS key, JWT, private key and cloud template", () => {
    const aws = "AK" + "IA" + "ABCDEFGHIJKLMNOP";
    const jwt = [
      "eyJhbGciOiJIUzI1NiJ9",
      "eyJyb2xlIjoic2VydmljZV9yb2xlIn0",
      "abc",
    ].join(".");
    const pem = "-----BEGIN " + "RSA PRIVATE KEY-----";
    assert.equal(scanText(`const k = "${aws}";`)[0].rule, "aws-access-key");
    assert.equal(scanText(`const t = "${jwt}";`)[0].rule, "jwt-like");
    assert.equal(scanText(pem)[0].rule, "private-key");
    assert.equal(
      scanText("AWSTemplateFormatVersion: x")[0].rule,
      "cloud-template",
    );
  });

  it("exits 1 for a planted fixture in tests and for a Terraform file, never printing the value", () => {
    const aws = "AK" + "IA" + "ABCDEFGHIJKLMNOP";
    const root = make("bad", {
      [[...svc, "tests", "a.test.ts"].join("/")]: `const k = "${aws}";\n`,
      "database/organization/main.tf": "# x\n",
    });
    const r = run(root);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /a\.test\.ts:1 aws-access-key/);
    assert.match(r.stderr, /main\.tf:0 cloud-artifact-file/);
    assert.ok(!r.stderr.includes(aws));
  });

  it("passes clean sources and allows only synthetic placeholders", () => {
    const root = make("good", {
      [[...svc, "src", "ok.ts"].join("/")]:
        'const url = "postgresql://runtime:test-only-password@localhost:5432/pantryloop";\nconst role = "service_role";\n',
      [[...svc, "prisma", "migrations", "1", "migration.sql"].join("/")]:
        "CREATE TABLE t (id int);\n",
      "database/organization/.env.example": "A=\n",
    });
    const r = run(root);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(scanRoot(root), []);
  });

  it("flags a real-looking URL password and an unlisted value", () => {
    const f = scanText(
      'const u = "postgresql://app:Xk29sLq81zPv@db.internal.corp/x";',
    );
    assert.equal(f[0].rule, "url-password");
    assert.ok(ALLOWLIST.every((a) => a.value && a.rule));
  });

  it("reports a stray .env without reading it", () => {
    const root = make("env", {
      [[...svc, "tests", ".env"].join("/")]: "SECRET=1\n",
    });
    assert.deepEqual(
      scanRoot(root).map((x) => x.rule),
      ["env-file"],
    );
  });
});
