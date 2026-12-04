// PL-001 task 11.6 (Requirement 13.5): the key-consistency check passes consistent fixtures and
// fails on a missing, an unused and an extra key.
// Run with: node --test tools/scripts/i18n/translation-keys.test.mjs  (or `pnpm test:i18n-keys`)
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkKeys, keysInTemplate } from "./translation-keys.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..", "..", "..");
const fixture = (name) => join(here, "fixtures", name);

test("consistent fixture has no violations", () => {
  const violations = checkKeys([fixture("keys-ok")], root);
  assert.deepEqual(violations, []);
});

test("violating fixture reports missing, unused and extra keys", () => {
  const messages = checkKeys([fixture("keys-bad")], root).map((v) => v.message);
  assert.equal(messages.length, 3);
  assert.ok(
    messages.some((m) =>
      m.includes('"demo.missing" is used in code but missing'),
    ),
  );
  assert.ok(
    messages.some((m) => m.includes('English key "demo.orphan" is not used')),
  );
  assert.ok(messages.some((m) => m.includes('"demo.extra" in the hi catalog')));
});

test("template scope from *transloco qualifies keys, with 1-based lines", () => {
  const used = keysInTemplate(
    `<ng-container *transloco="let t; scope: 'a'">\n<p>{{ t('k') }}</p></ng-container>`,
  );
  assert.deepEqual(used, [{ key: "a.k", line: 2 }]);
});

test("CLI exits non-zero on violations and zero on consistent input", () => {
  const script = join(here, "check-translation-keys.mjs");
  const run = (dir) =>
    spawnSync(process.execPath, [script, dir], { cwd: root, encoding: "utf8" });
  const bad = run(fixture("keys-bad"));
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /demo\.missing/);
  assert.equal(run(fixture("keys-ok")).status, 0);
});
