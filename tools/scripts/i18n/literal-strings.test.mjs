// PL-001 task 11.4 (Requirement 13.2): violating fixtures fail the literal-string check,
// compliant fixtures pass, and the real frontend sources are clean.
// Run with: node --test tools/scripts/i18n/literal-strings.test.mjs  (or `pnpm test:i18n-literals`)
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  EXEMPT_DIRECTORIES,
  checkFile,
  checkTemplate,
  checkRoots,
  findFiles,
} from "./literal-strings.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const fixtures = join(root, "tools", "fixtures", "i18n-literals");
const messages = (file) =>
  checkFile(join(fixtures, file)).map((v) => v.message);

test("inline template literals are reported", () => {
  const found = messages("violation/inline-template.component.ts");
  assert.ok(found.some((m) => m.includes("Welcome to PantryLoop")));
  assert.ok(found.some((m) => m.includes('title="Save donation"')));
  assert.ok(found.some((m) => m.includes('"Save" in interpolation')));
});

test("external .html literals are reported with line numbers", () => {
  const found = checkFile(join(fixtures, "violation/external.component.html"));
  assert.deepEqual(
    found.map((v) => v.line),
    [1, 2, 3, 4],
  );
});

test("component code literals are reported", () => {
  const found = messages("violation/code.component.ts");
  assert.equal(found.length, 3);
  assert.ok(found.some((m) => m.includes("Nearby donations")));
  assert.ok(found.some((m) => m.includes("Reserve")));
  assert.ok(found.some((m) => m.includes("confirm()")));
});

for (const file of [
  "compliant/inline-template.component.ts",
  "compliant/external.component.html",
  "compliant/code.component.ts",
]) {
  test(`${file} passes`, () => {
    assert.deepEqual(checkFile(join(fixtures, file)), []);
  });
}

test("checkTemplate accepts translated and structural-only templates", () => {
  assert.deepEqual(checkTemplate("<p>{{ 'a.b' | transloco }}</p>"), []);
  assert.deepEqual(checkTemplate("@if (ok) { <p>{{ t('a.b') }}</p> }"), []);
});

test("checkTemplate finds literals inside control-flow blocks", () => {
  assert.equal(checkTemplate("@if (ok) { <p>Hidden text</p> }").length, 1);
});

test("CLI exits non-zero on violations and zero on compliant input", () => {
  const script = join(root, "tools/scripts/i18n/check-literal-strings.mjs");
  const bad = spawnSync(
    process.execPath,
    [script, "tools/fixtures/i18n-literals/violation"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /violation\/external\.component\.html:1/);
  const good = execFileSync(
    process.execPath,
    [script, "tools/fixtures/i18n-literals/compliant"],
    { cwd: root, encoding: "utf8" },
  );
  assert.match(good, /No user-visible literal strings/);
});

test("frontend sources contain no user-visible literal strings", () => {
  const violations = checkRoots(
    [join(root, "apps", "frontend"), join(root, "libs", "frontend")],
    root,
  );
  assert.deepEqual(violations, []);
});

// PL-001 task 28.2: the configuration-error page uses static text because it renders before
// i18n exists. It is exempt only because it holds no @Component (the check scans components).
test("config-error-page.ts is plain DOM, holds no @Component and passes the check", () => {
  const file = join(
    root,
    "apps/frontend/web/src/bootstrap/config-error-page.ts",
  );
  assert.deepEqual(checkFile(file), []);
  assert.doesNotMatch(readFileSync(file, "utf8"), /@Component|@angular/);
});

// PL-001 task 28.8: the development-only gallery under src/dev holds English-only text. The
// exemption is the only reason it passes, and it covers nothing else.
test("only apps/frontend/web/src/dev is exempt, and the gallery would fail without the exemption", () => {
  assert.deepEqual(EXEMPT_DIRECTORIES, ["apps/frontend/web/src/dev"]);
  const dev = join(root, "apps/frontend/web/src/dev");
  const gallery = join(dev, "gallery/gallery.component.ts");
  // Positive control: checked directly, the gallery does hold literal strings.
  assert.ok(checkFile(gallery).length > 0);
  // Scanning the exempt directory, or its parent, finds none of its files.
  assert.deepEqual(findFiles(dev), []);
  const scanned = findFiles(join(root, "apps/frontend/web/src"));
  assert.ok(scanned.length > 0);
  assert.equal(
    scanned.some((file) => file.replaceAll("\\", "/").includes("/src/dev/")),
    false,
  );
  // Other directories are still scanned.
  const other = join(root, "tools/fixtures/i18n-literals/violation");
  assert.ok(findFiles(other).length > 0);
  assert.deepEqual(checkRoots([join(root, "apps/frontend/web/src")], root), []);
});
