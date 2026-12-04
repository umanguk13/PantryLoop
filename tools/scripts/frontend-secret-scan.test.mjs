// PL-001 task 44.8, Requirement 4.6. Fixtures are generated in a temp dir.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { scanText } from "./frontend-secret-scan.mjs";

const script = join(
  dirname(fileURLToPath(import.meta.url)),
  "frontend-secret-scan.mjs",
);
let base;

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

before(() => {
  base = mkdtempSync(join(tmpdir(), "secret-scan-"));
});
after(() => rmSync(base, { recursive: true, force: true }));

describe("frontend-secret-scan rules", () => {
  const positives = {
    "service-role-key-name": "const k = 'SUPABASE_SERVICE_ROLE_KEY';",
    "private-key-header": "x = '-----BEGIN RSA PRIVATE KEY-----'",
    "bearer-token-literal": "h = 'Bearer abcdefghijklmnopqrstuvwx1234'",
    "service-identity-name": "process.env.SERVICE_IDENTITY_SECRET",
  };
  for (const [rule, sample] of Object.entries(positives)) {
    it(`detects ${rule}`, () => {
      assert.ok(scanText(sample).some((h) => h.rule === rule));
    });
  }
  it("ignores a Bearer template without a literal token", () => {
    assert.deepEqual(scanText("h=`Bearer ${token}`;a='Bearer '"), []);
  });
  it("ignores ordinary bundle code", () => {
    assert.deepEqual(
      scanText("import{Component}from'@angular/core';const role='ngo';"),
      [],
    );
  });
});

describe("frontend-secret-scan CLI", () => {
  it("passes a clean output", () => {
    const dir = make("clean", {
      "main.js": "const a=1;",
      "index.html": "<html></html>",
    });
    const r = run(dir);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /no secrets found/);
  });
  it("fails on a match and does not print the matched text", () => {
    const dir = make("dirty", {
      "assets/chunk.js": "x='-----BEGIN PRIVATE KEY-----'",
    });
    const r = run(dir);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /private-key-header in .*chunk\.js:1/);
    assert.doesNotMatch(r.stderr, /BEGIN PRIVATE/);
  });
  it("skips with a message when outputs are absent", () => {
    const r = run(join(base, "does-not-exist"));
    assert.equal(r.status, 0);
    assert.match(r.stdout, /SKIP .*output not present/);
  });
});
