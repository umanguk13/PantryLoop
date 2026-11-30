// PL-001 task 26.2, Requirement 12.3.
import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  checkSource,
  scanRoots,
} from "./session-scope/check-session-scope.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../..");
const fixtures = join(repo, "tools/fixtures/session-scope");

describe("session scope registration check", () => {
  it("fails the deliberately unregistered fixture services", () => {
    const { violations } = scanRoots([join(fixtures, "unregistered")], repo);
    const files = violations.map((v) => v.file).sort();
    assert.deepEqual(files, [
      "tools/fixtures/session-scope/unregistered/unmarked-fetch.service.ts",
      "tools/fixtures/session-scope/unregistered/unregistered-profile.service.ts",
    ]);
    assert.match(
      violations.map((v) => v.message).join("\n"),
      /never registers/,
    );
  });

  it("passes the registered and no-session-data fixtures", () => {
    const { scanned, violations } = scanRoots(
      [join(fixtures, "registered")],
      repo,
    );
    assert.equal(scanned, 2);
    assert.deepEqual(violations, []);
  });

  it("is not fooled by markers or registration calls that only appear in comments", () => {
    const src = [
      "// registerSessionScoped(",
      "/** @holds-session-data */",
      "@Injectable({ providedIn: 'root' }) class A {}",
    ].join("\n");
    assert.equal(checkSource(src).length, 1);
  });

  it("rejects contradictory markers", () => {
    const src =
      "/** @holds-session-data @no-session-data */ @Injectable() class A { x = sessionScopedSignal(1); }";
    assert.equal(checkSource(src).length, 1);
  });

  it("passes the real repository", () => {
    const { scanned, violations } = scanRoots(
      ["libs/frontend", "apps/frontend"],
      repo,
    );
    assert.ok(scanned > 0);
    assert.deepEqual(violations, []);
  });
});
