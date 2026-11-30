// PL-001 task 13.3, Requirement 30.3. Fixtures are generated in a temp dir.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { scanDirectory } from "./check-bundle-no-testkit.mjs";

const script = join(
  dirname(fileURLToPath(import.meta.url)),
  "check-bundle-no-testkit.mjs",
);
let base;

function make(name, files) {
  const dir = join(base, name);
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  return dir;
}

const clean = {
  "index.html": "<html><script src=main.js></script></html>",
  "main.js":
    'import{Component}from"@angular/core";const a=createGateway();export{a}',
  "main.js.map": '{"sources":["libs/frontend/core/api/src/index.ts"]}',
};

before(() => {
  base = mkdtempSync(join(tmpdir(), "bundle-testkit-"));
});
after(() => rmSync(base, { recursive: true, force: true }));

describe("check-bundle-no-testkit", () => {
  it("reports nothing for a clean build output", () => {
    assert.deepEqual(scanDirectory(make("clean", clean)), []);
  });

  it("does not flag similar but different identifiers", () => {
    const dir = make("lookalike", {
      "a.js": "const myFakeAuthAdapterX=1;createMockGatewayLike()",
    });
    assert.deepEqual(scanDirectory(dir), []);
  });

  it("detects a source path string in a source map", () => {
    const dir = make("path", {
      "a.js.map":
        '{"sources":["../../libs/frontend/shared/testing/src/index.ts"]}',
    });
    assert.ok(scanDirectory(dir).some((f) => f.kind === "path"));
  });

  it("detects a Windows-style path", () => {
    const dir = make("winpath", {
      "a.js": "libs\\\\frontend\\\\shared\\\\testing",
    });
    assert.ok(scanDirectory(dir).some((f) => f.kind === "path"));
  });

  it("detects the package alias", () => {
    const dir = make("alias", {
      "a.js": 'import"@pantryloop/frontend/shared/testing"',
    });
    assert.ok(scanDirectory(dir).some((f) => f.kind === "path"));
  });

  it("detects exported symbol names in nested files", () => {
    const dir = make("symbols", {
      "deep/chunk.js": "x=createMockGateway();y=new FakeAuthAdapter()",
    });
    const names = scanDirectory(dir).map((f) => f.match);
    assert.ok(names.includes("createMockGateway"));
    assert.ok(names.includes("FakeAuthAdapter"));
  });

  it("detects references inside binary-like package files", () => {
    const dir = make("binary", {
      "app.asar": "\u0000\u0001createMockGateway\u0002",
    });
    assert.ok(scanDirectory(dir).length > 0);
  });

  describe("CLI", () => {
    const run = (...dirs) =>
      spawnSync(process.execPath, [script, ...dirs], { encoding: "utf8" });

    it("exits 0 for several clean directories", () => {
      const r = run(make("c1", clean), make("c2", clean), make("c3", clean));
      assert.equal(r.status, 0, r.stderr);
    });

    it("exits 1 when any directory is polluted and names the file", () => {
      const r = run(
        make("c4", clean),
        make("p1", { "main.js": "createMockGateway()" }),
      );
      assert.equal(r.status, 1);
      assert.match(r.stderr, /main\.js \[symbol\] createMockGateway/);
    });

    it("exits 2 without arguments or for a missing directory", () => {
      assert.equal(run().status, 2);
      assert.equal(run(join(base, "does-not-exist")).status, 2);
    });
  });
});
