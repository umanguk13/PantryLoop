// Packaged-binary fuse inspection (PL-001 task 39.6, Requirement 32.4).
// Run with: node --test apps/frontend/desktop/scripts/packaged-fuses.test.mjs
// Reads the fuse wire from the unpacked package produced by `nx run desktop:package-dir`. It does not build anything.
// When no unpacked package exists the tests are skipped with a message naming the target to run.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../..",
);
const packageDir = path.join(repoRoot, "dist/apps/frontend/desktop/package");

// Same sentinel and state bytes as @electron/fuses (constants.js). Fuse wire version 1 index order.
const SENTINEL = Buffer.from("dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX");
const ENABLED = 0x31;
const DISABLED = 0x30;
const FUSE_INDEX = {
  runAsNode: 0,
  enableNodeOptionsEnvironmentVariable: 2,
  enableNodeCliInspectArguments: 3,
  enableEmbeddedAsarIntegrityValidation: 4,
  onlyLoadAppFromAsar: 5,
};
const REQUIRED = {
  onlyLoadAppFromAsar: ENABLED,
  enableEmbeddedAsarIntegrityValidation: ENABLED,
  runAsNode: DISABLED,
  enableNodeOptionsEnvironmentVariable: DISABLED,
  enableNodeCliInspectArguments: DISABLED,
};

const CANDIDATES = [
  "win-unpacked/PantryLoop.exe",
  "linux-unpacked/pantryloop",
  "linux-unpacked/PantryLoop",
  "mac/PantryLoop.app/Contents/MacOS/PantryLoop",
  "mac-arm64/PantryLoop.app/Contents/MacOS/PantryLoop",
].map((p) => path.join(packageDir, p));

const binary = CANDIDATES.find((p) => existsSync(p));
const skip = binary
  ? false
  : `No unpacked package found under ${path.relative(repoRoot, packageDir)}. Run "pnpm nx run desktop:package-dir" first.`;

/** Returns the fuse state bytes that follow the sentinel and the wire version. */
function readFuseWire(file) {
  const data = readFileSync(file);
  const start = data.indexOf(SENTINEL);
  assert.notEqual(start, -1, "fuse sentinel not found in the binary");
  assert.equal(
    data.indexOf(SENTINEL, start + 1),
    -1,
    "fuse sentinel found more than once",
  );
  const versionAt = start + SENTINEL.length;
  const version = data[versionAt];
  const length = data[versionAt + 1];
  return {
    version,
    wire: data.subarray(versionAt + 2, versionAt + 2 + length),
  };
}

test("packaged binary has the required Electron fuses set", { skip }, () => {
  const { version, wire } = readFuseWire(binary);
  assert.equal(version, 1, "unexpected fuse wire version");
  for (const [name, expected] of Object.entries(REQUIRED)) {
    const actual = wire[FUSE_INDEX[name]];
    assert.equal(
      actual,
      expected,
      `${name} should be ${expected === ENABLED ? "enabled" : "disabled"} but byte is 0x${actual?.toString(16)}`,
    );
  }
});
