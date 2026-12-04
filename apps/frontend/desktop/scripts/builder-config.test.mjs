// Run with: node --test apps/frontend/desktop/scripts/builder-config.test.mjs
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const SIGNING_VARS = ["CSC_LINK", "CSC_NAME"];

function loadConfig() {
  const saved = Object.fromEntries(
    SIGNING_VARS.map((k) => [k, process.env[k]]),
  );
  for (const k of SIGNING_VARS) delete process.env[k];
  const id = require.resolve("../electron-builder.config.cjs");
  delete require.cache[id];
  try {
    return require(id);
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v !== undefined) process.env[k] = v;
    }
  }
}

const names = (targets) =>
  targets.map((t) => (typeof t === "string" ? t : t.target));

test("defines the local package targets per platform", () => {
  const c = loadConfig();
  assert.deepEqual(names(c.win.target), ["nsis"]);
  assert.deepEqual(names(c.mac.target), ["dmg", "zip"]);
  assert.deepEqual(names(c.linux.target), ["AppImage", "deb"]);
});

test("is unsigned, not notarized and never publishes when signing variables are unset", () => {
  const c = loadConfig();
  assert.equal(c.win.signAndEditExecutable, false);
  assert.equal(c.mac.identity, null);
  assert.equal(c.mac.notarize, false);
  assert.equal(c.publish, null);
});

test("holds no inline secrets or update server", () => {
  const text = JSON.stringify(loadConfig());
  assert.ok(!/https?:\/\//.test(text));
  assert.equal(loadConfig().publish, null);
});

test("sets the required Electron fuses", () => {
  const f = loadConfig().electronFuses;
  assert.equal(f.onlyLoadAppFromAsar, true);
  assert.equal(f.enableEmbeddedAsarIntegrityValidation, true);
  assert.equal(f.runAsNode, false);
  assert.equal(f.enableNodeOptionsEnvironmentVariable, false);
  assert.equal(f.enableNodeCliInspectArguments, false);
});
